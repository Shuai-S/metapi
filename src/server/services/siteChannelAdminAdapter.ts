import { fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { stripTrailingSlashes } from '../../shared/urlNormalization.js';
import { errorMessage } from '../shared/errors.js';
import { asNonEmptyString, isRecord, parseJsonSafe } from '../shared/values.js';
import { withSiteRecordProxyRequestInit, type SiteProxyConfigLike } from './siteProxy.js';

/** 本站渠道实体类型：new-api 是「渠道」，sub2api 是「账号类型」。 */
export type SiteChannelEntityKind = 'channel' | 'account-type';
export type SiteChannelSnapshotStatus = 'enabled' | 'disabled' | 'auto-disabled';

/** 上游渠道快照：两个平台解析后统一成这一个结构，落库侧不再写平台分支。 */
export type SiteChannelSnapshot = {
  externalId: string;
  entityKind: SiteChannelEntityKind;
  name: string;
  status: SiteChannelSnapshotStatus;
  groups: string[];
  models: string[];
  keyMasked: string | null;
  billingMode: string | null;
  pricing: unknown;
  raw: unknown;
  upstreamUpdatedAt: string | null;
};

export type SiteChannelListResult = {
  entityKind: SiteChannelEntityKind;
  channels: SiteChannelSnapshot[];
  total: number | null;
};

/** 适配器只需要站点上的代理/请求头字段，其余列不参与。 */
export type SiteChannelAdminSite = SiteProxyConfigLike & {
  id: number;
  name: string;
  url: string;
  platform: string | null;
};

export type SiteChannelAdminContext = {
  site: SiteChannelAdminSite;
  authKind: string;
  secret: string;
  /** 测试注入用：默认走 undici fetch。 */
  fetchImpl?: SiteChannelFetchLike;
  timeoutMs?: number;
};

export type SiteChannelFetchResponse = {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
};

export type SiteChannelFetchLike = (
  url: string,
  init?: UndiciRequestInit,
) => Promise<SiteChannelFetchResponse>;

export type SiteChannelUpstreamErrorKind = 'unauthorized' | 'unreachable' | 'http' | 'malformed';

/** 上游失败：401/403 与网络失败必须分开，提示用户换密钥还是查代理。 */
export class SiteChannelUpstreamError extends Error {
  readonly kind: SiteChannelUpstreamErrorKind;
  readonly httpStatus: number | null;

  constructor(kind: SiteChannelUpstreamErrorKind, message: string, httpStatus: number | null = null) {
    super(message);
    this.name = 'SiteChannelUpstreamError';
    this.kind = kind;
    this.httpStatus = httpStatus;
  }
}

/** 服务层错误：形状对齐 sub2apiPool 的 {success,code,message}。 */
export class SiteChannelError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = 'SiteChannelError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export type SiteChannelAdminAdapter = {
  readonly platform: string;
  readonly entityKind: SiteChannelEntityKind;
  /** 只读：拉全量渠道列表（内部按上游分页）。 */
  listChannels(context: SiteChannelAdminContext): Promise<SiteChannelListResult>;
  /** 只读：验证凭据是否可用（只看第一页）。 */
  verifyCredential(context: SiteChannelAdminContext): Promise<void>;
};

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 50;

const defaultFetchImpl = undiciFetch as unknown as SiteChannelFetchLike;

function trimBaseUrl(url: string): string {
  return stripTrailingSlashes(String(url || '').trim());
}

function authHeaders(context: SiteChannelAdminContext): Record<string, string> {
  if (context.authKind === 'new-api-pat') {
    return { authorization: 'Bearer ' + context.secret };
  }
  if (context.authKind === 'sub2api-admin-key') {
    return { 'x-api-key': context.secret };
  }
  throw new SiteChannelError('CAPABILITY_UNSUPPORTED', '暂不支持的凭据类型：' + context.authKind);
}

async function fetchUpstreamJson(context: SiteChannelAdminContext, path: string): Promise<unknown> {
  const baseUrl = trimBaseUrl(context.site.url);
  if (!baseUrl) {
    throw new SiteChannelError('CAPABILITY_UNSUPPORTED', '站点地址为空，无法访问上游');
  }
  const fetchImpl = context.fetchImpl ?? defaultFetchImpl;
  const timeoutMs = Math.max(1_000, Math.trunc(context.timeoutMs ?? REQUEST_TIMEOUT_MS));
  const options: UndiciRequestInit = {
    method: 'GET',
    headers: { accept: 'application/json', ...authHeaders(context) },
    signal: AbortSignal.timeout(timeoutMs),
  };
  const requestInit = withSiteRecordProxyRequestInit(context.site, options);
  let response: SiteChannelFetchResponse;
  try {
    response = await fetchImpl(baseUrl + path, requestInit);
  } catch (error) {
    throw new SiteChannelUpstreamError('unreachable', '无法访问上游站点：' + errorMessage(error, '网络错误'));
  }
  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    throw new SiteChannelUpstreamError('unreachable', '读取上游响应失败：' + errorMessage(error, '网络错误'));
  }
  if (response.status === 401 || response.status === 403) {
    throw new SiteChannelUpstreamError(
      'unauthorized',
      '上游拒绝了该凭据（HTTP ' + response.status + '），请确认密钥类型与权限',
      response.status,
    );
  }
  if (!response.ok) {
    const detail = text.trim().slice(0, 300);
    throw new SiteChannelUpstreamError(
      'http',
      '上游返回 HTTP ' + response.status + (detail ? ('：' + detail) : ''),
      response.status,
    );
  }
  if (!text.trim()) {
    throw new SiteChannelUpstreamError('malformed', '上游返回空响应体');
  }
  const parsed = parseJsonSafe<unknown>(text);
  if (parsed === null) {
    throw new SiteChannelUpstreamError('malformed', '上游响应不是合法 JSON');
  }
  return parsed;
}

function splitList(value: unknown): string[] {
  const list: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown) => {
    const text = String(raw ?? '').trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    list.push(text);
  };
  if (typeof value === 'string') {
    for (const part of value.split(',')) push(part);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (Array.isArray(item)) {
        for (const nested of item) push(nested);
      } else {
        push(item);
      }
    }
  }
  return list;
}

function normalizedModels(models: string[]): string[] {
  return [...new Set(models)].sort((left, right) => left.localeCompare(right));
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (!isRecord(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortJsonValue(value[key]);
  return sorted;
}

function parseEnvelopeData(payload: unknown, label: string): unknown {
  if (!isRecord(payload)) {
    throw new SiteChannelUpstreamError('malformed', label + '响应不是对象');
  }
  if (payload.success === false) {
    const message = asNonEmptyString(payload.message) || label + '拒绝了本次请求';
    throw new SiteChannelUpstreamError('http', message);
  }
  if (payload.code !== undefined && Number(payload.code) !== 0) {
    const message = asNonEmptyString(payload.message) || label + '返回错误码 ' + String(payload.code);
    throw new SiteChannelUpstreamError('http', message);
  }
  return payload.data ?? payload;
}

function extractItems(payload: unknown, label: string): { items: unknown[]; total: number | null } {
  const data = parseEnvelopeData(payload, label);
  if (Array.isArray(data)) return { items: data, total: data.length };
  if (!isRecord(data)) {
    throw new SiteChannelUpstreamError('malformed', label + '响应缺少渠道列表');
  }
  const candidates = [data.items, data.channels, data.list, data.records];
  const items = candidates.find((candidate) => Array.isArray(candidate)) as unknown[] | undefined;
  if (!items) {
    throw new SiteChannelUpstreamError('malformed', label + '响应缺少渠道列表');
  }
  const total = Number(data.total ?? data.count ?? NaN);
  return { items, total: Number.isFinite(total) ? Math.trunc(total) : null };
}

function newApiStatus(raw: unknown): SiteChannelSnapshotStatus {
  const parsed = Number(raw);
  if (parsed === 1) return 'enabled';
  if (parsed === 3) return 'auto-disabled';
  return 'disabled';
}

export function normalizeNewApiChannel(item: unknown): SiteChannelSnapshot {
  if (!isRecord(item)) {
    throw new SiteChannelUpstreamError('malformed', 'new-api 渠道条目不是对象');
  }
  const externalId = String(item.id ?? '').trim();
  if (!externalId) {
    throw new SiteChannelUpstreamError('malformed', 'new-api 渠道条目缺少 id');
  }
  return {
    externalId,
    entityKind: 'channel',
    name: asNonEmptyString(item.name) || '渠道 ' + externalId,
    status: newApiStatus(item.status),
    groups: splitList(item.group),
    models: normalizedModels(splitList(item.models)),
    keyMasked: null,
    billingMode: null,
    pricing: null,
    raw: sortJsonValue(item),
    upstreamUpdatedAt: null,
  };
}

export function parseNewApiChannelPage(payload: unknown): { items: unknown[]; total: number | null } {
  return extractItems(payload, 'new-api');
}

function sub2ApiStatus(raw: unknown): SiteChannelSnapshotStatus {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === 'active' || text === 'enabled') return 'enabled';
  if (text === 'auto-disabled' || text === 'auto_disabled') return 'auto-disabled';
  return 'disabled';
}

function sub2ApiPricing(item: Record<string, unknown>): unknown {
  const entries = Array.isArray(item.model_pricing) ? item.model_pricing : [];
  if (entries.length === 0) return null;
  const normalized = entries.filter(isRecord).map((entry) => ({
    platform: asNonEmptyString(entry.platform) || null,
    models: normalizedModels(splitList(entry.models)),
    billingMode: asNonEmptyString(entry.billing_mode) || null,
    inputPrice: Number.isFinite(Number(entry.input_price)) ? Number(entry.input_price) : null,
    outputPrice: Number.isFinite(Number(entry.output_price)) ? Number(entry.output_price) : null,
    cacheWritePrice: Number.isFinite(Number(entry.cache_write_price)) ? Number(entry.cache_write_price) : null,
    cacheReadPrice: Number.isFinite(Number(entry.cache_read_price)) ? Number(entry.cache_read_price) : null,
    perRequestPrice: Number.isFinite(Number(entry.per_request_price)) ? Number(entry.per_request_price) : null,
  }));
  return normalized.length > 0 ? normalized : null;
}

function sub2ApiModels(item: Record<string, unknown>): string[] {
  const pricing = sub2ApiPricing(item);
  const fromPricing = Array.isArray(pricing)
    ? pricing.flatMap((entry) => (isRecord(entry) ? splitList(entry.models) : []))
    : [];
  if (fromPricing.length > 0) return normalizedModels(fromPricing);
  const mapping = isRecord(item.model_mapping) ? item.model_mapping : {};
  const mapped: string[] = [];
  for (const platformMap of Object.values(mapping)) {
    if (!isRecord(platformMap)) continue;
    for (const target of Object.values(platformMap)) {
      const text = String(target ?? '').trim();
      if (text) mapped.push(text);
    }
  }
  return normalizedModels(mapped);
}

export function normalizeSub2ApiChannel(item: unknown): SiteChannelSnapshot {
  if (!isRecord(item)) {
    throw new SiteChannelUpstreamError('malformed', 'sub2api 渠道条目不是对象');
  }
  const externalId = String(item.id ?? '').trim();
  if (!externalId) {
    throw new SiteChannelUpstreamError('malformed', 'sub2api 渠道条目缺少 id');
  }
  return {
    externalId,
    entityKind: 'account-type',
    name: asNonEmptyString(item.name) || '渠道 ' + externalId,
    status: sub2ApiStatus(item.status),
    groups: splitList(item.group_ids),
    models: sub2ApiModels(item),
    keyMasked: null,
    billingMode: asNonEmptyString(item.billing_model_source) || null,
    pricing: sub2ApiPricing(item),
    raw: sortJsonValue(item),
    upstreamUpdatedAt: asNonEmptyString(item.updated_at) || null,
  };
}

export function parseSub2ApiChannelPage(payload: unknown): { items: unknown[]; total: number | null } {
  return extractItems(payload, 'sub2api');
}

function createNewApiAdapter(): SiteChannelAdminAdapter {
  return {
    platform: 'new-api',
    entityKind: 'channel',
    async listChannels(context) {
      const channels: SiteChannelSnapshot[] = [];
      let total: number | null = null;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const payload = await fetchUpstreamJson(
          context,
          '/api/channel/?p=' + page + '&page_size=' + PAGE_SIZE,
        );
        const parsed = parseNewApiChannelPage(payload);
        if (parsed.total !== null) total = parsed.total;
        for (const item of parsed.items) channels.push(normalizeNewApiChannel(item));
        if (parsed.items.length < PAGE_SIZE) break;
        if (total !== null && channels.length >= total) break;
      }
      return { entityKind: 'channel', channels, total: total ?? channels.length };
    },
    async verifyCredential(context) {
      const payload = await fetchUpstreamJson(context, '/api/channel/?p=1&page_size=1');
      parseNewApiChannelPage(payload);
    },
  };
}

function createSub2ApiAdapter(): SiteChannelAdminAdapter {
  return {
    platform: 'sub2api',
    entityKind: 'account-type',
    async listChannels(context) {
      const channels: SiteChannelSnapshot[] = [];
      let total: number | null = null;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const payload = await fetchUpstreamJson(
          context,
          '/api/v1/admin/channels?page=' + page + '&page_size=' + PAGE_SIZE,
        );
        const parsed = parseSub2ApiChannelPage(payload);
        if (parsed.total !== null) total = parsed.total;
        for (const item of parsed.items) channels.push(normalizeSub2ApiChannel(item));
        if (parsed.items.length < PAGE_SIZE) break;
        if (total !== null && channels.length >= total) break;
      }
      return { entityKind: 'account-type', channels, total: total ?? channels.length };
    },
    async verifyCredential(context) {
      const payload = await fetchUpstreamJson(context, '/api/v1/admin/channels?page=1&page_size=1');
      parseSub2ApiChannelPage(payload);
    },
  };
}

const newApiAdapter = createNewApiAdapter();
const sub2ApiAdapter = createSub2ApiAdapter();

/** 平台 → 只读适配器；未覆盖的平台返回 null（路由给 CAPABILITY_UNSUPPORTED）。 */
export function resolveSiteChannelAdminAdapter(
  platform: string | null | undefined,
): SiteChannelAdminAdapter | null {
  const normalized = String(platform ?? '').trim().toLowerCase();
  if (normalized === 'new-api') return newApiAdapter;
  if (normalized === 'sub2api') return sub2ApiAdapter;
  return null;
}
