import { fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { stripTrailingSlashes } from '../../shared/urlNormalization.js';
import { errorMessage } from '../shared/errors.js';
import { asNonEmptyString, isRecord, parseJsonSafe } from '../shared/values.js';
import { withSiteRecordProxyRequestInit, type SiteProxyConfigLike } from './siteProxy.js';

/** 本站资源实体类型：new-api 是「渠道」，sub2api 是「账号」。 */
export type SiteChannelEntityKind = 'channel' | 'account';
export type SiteChannelSnapshotStatus = 'enabled' | 'disabled' | 'auto-disabled' | 'error' | 'expired';

/** 上游资源快照：两个平台解析后统一成这一个结构，落库侧不再写平台分支。 */
export type SiteChannelSnapshot = {
  externalId: string;
  entityKind: SiteChannelEntityKind;
  name: string;
  status: SiteChannelSnapshotStatus;
  groups: string[];
  /** null 表示本轮不更新模型清单（sub2api 账号模型按需逐账号拉取），落库时保留旧值。 */
  models: string[] | null;
  keyMasked: string | null;
  billingMode: string | null;
  pricing: unknown;
  platform: string | null;
  accountType: string | null;
  schedulable: boolean | null;
  concurrency: number | null;
  priority: number | null;
  rateMultiplier: number | null;
  cooldownUntil: string | null;
  lastUsedAt: string | null;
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

export type SiteChannelUpstreamErrorKind =
  | 'unauthorized'
  | 'insufficient_permission'
  | 'unreachable'
  | 'http'
  | 'malformed';

/** 凭据实测能力：null 表示该平台不适用或未探测；布尔值表示上游实际允许/拒绝（403）。 */
export type SiteCredentialCapabilities = {
  accountsRead: boolean | null;
  usersRead: boolean | null;
  channelsRead: boolean | null;
};

export const EMPTY_SITE_CREDENTIAL_CAPABILITIES: SiteCredentialCapabilities = {
  accountsRead: null,
  usersRead: null,
  channelsRead: null,
};

function nullableCapability(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** 解析落库的 capabilities JSON：字段缺失或类型不对一律当 null（未探测）。 */
export function parseSiteCredentialCapabilities(payload: unknown): SiteCredentialCapabilities {
  let value: unknown = payload;
  if (typeof payload === 'string') {
    try {
      value = JSON.parse(payload);
    } catch {
      return { ...EMPTY_SITE_CREDENTIAL_CAPABILITIES };
    }
  }
  if (!isRecord(value)) return { ...EMPTY_SITE_CREDENTIAL_CAPABILITIES };
  return {
    accountsRead: nullableCapability(value.accountsRead),
    usersRead: nullableCapability(value.usersRead),
    channelsRead: nullableCapability(value.channelsRead),
  };
}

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
  /** 只读：逐能力探测（accounts/users/channels），403 记 false，401 直接抛 unauthorized。 */
  probeCapabilities?(context: SiteChannelAdminContext): Promise<SiteCredentialCapabilities>;
  /** 只读：逐实体拉模型清单；只有平台支持时才实现（new-api 列表已自带 models）。 */
  fetchEntityModels?(context: SiteChannelAdminContext, externalId: string): Promise<string[]>;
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

async function fetchUpstreamJson(
  context: SiteChannelAdminContext,
  path: string,
  extraHeaders: Record<string, string> = {},
): Promise<unknown> {
  const baseUrl = trimBaseUrl(context.site.url);
  if (!baseUrl) {
    throw new SiteChannelError('CAPABILITY_UNSUPPORTED', '站点地址为空，无法访问上游');
  }
  const fetchImpl = context.fetchImpl ?? defaultFetchImpl;
  const timeoutMs = Math.max(1_000, Math.trunc(context.timeoutMs ?? REQUEST_TIMEOUT_MS));
  const options: UndiciRequestInit = {
    method: 'GET',
    headers: { accept: 'application/json', ...authHeaders(context), ...extraHeaders },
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
  if (response.status === 401) {
    throw new SiteChannelUpstreamError(
      'unauthorized',
      '上游拒绝了该凭据（HTTP ' + response.status + '），请确认密钥类型与权限',
      response.status,
    );
  }
  if (response.status === 403) {
    throw new SiteChannelUpstreamError(
      'insufficient_permission',
      '凭据有效但未被授予该操作权限（HTTP 403）',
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

/** 单个只读探针：403 与明确的「路径/方法不存在」算 false，401 与网络错误继续向上抛。 */
async function probeRead(
  context: SiteChannelAdminContext,
  path: string,
  extraHeaders: Record<string, string> = {},
): Promise<boolean> {
  try {
    await fetchUpstreamJson(context, path, extraHeaders);
    return true;
  } catch (error) {
    if (error instanceof SiteChannelUpstreamError) {
      if (error.kind === 'insufficient_permission') return false;
      if (error.kind === 'http' && [400, 404, 405, 422].includes(Number(error.httpStatus ?? 0))) {
        return false;
      }
    }
    throw error;
  }
}

function newApiUserHeaders(adminUserId: string | null): Record<string, string> {
  if (!adminUserId) return {};
  return {
    'New-Api-User': adminUserId,
    'Veloera-User': adminUserId,
    'voapi-user': adminUserId,
    'User-id': adminUserId,
    'Rix-Api-User': adminUserId,
    'neo-api-user': adminUserId,
  };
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
    platform: null,
    accountType: null,
    schedulable: null,
    concurrency: null,
    priority: null,
    rateMultiplier: null,
    cooldownUntil: null,
    lastUsedAt: null,
    raw: sortJsonValue(item),
    upstreamUpdatedAt: null,
  };
}

export function parseNewApiChannelPage(payload: unknown): { items: unknown[]; total: number | null } {
  return extractItems(payload, 'new-api');
}

function sub2ApiAccountStatus(raw: unknown): SiteChannelSnapshotStatus {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === 'active' || text === 'enabled') return 'enabled';
  if (text === 'auto-disabled' || text === 'auto_disabled') return 'auto-disabled';
  if (text === 'error') return 'error';
  if (text === 'expired') return 'expired';
  return 'disabled';
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function nullableBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** 冷却到期时间：优先临时不可调度，其次过载保护；rate_limited_at 只是起点，不能当到期时间。 */
function sub2ApiCooldownUntil(item: Record<string, unknown>): string | null {
  return asNonEmptyString(item.temp_unschedulable_until)
    || asNonEmptyString(item.overload_until)
    || null;
}

export function normalizeSub2ApiAccount(item: unknown): SiteChannelSnapshot {
  if (!isRecord(item)) {
    throw new SiteChannelUpstreamError('malformed', 'sub2api 账号条目不是对象');
  }
  const externalId = String(item.id ?? '').trim();
  if (!externalId) {
    throw new SiteChannelUpstreamError('malformed', 'sub2api 账号条目缺少 id');
  }
  return {
    externalId,
    entityKind: 'account',
    name: asNonEmptyString(item.name) || '账号 ' + externalId,
    status: sub2ApiAccountStatus(item.status),
    groups: splitList(item.group_ids),
    models: null,
    keyMasked: null,
    billingMode: null,
    pricing: null,
    platform: asNonEmptyString(item.platform) || null,
    accountType: asNonEmptyString(item.type) || null,
    schedulable: nullableBoolean(item.schedulable),
    concurrency: nullableNumber(item.concurrency),
    priority: nullableNumber(item.priority),
    rateMultiplier: nullableNumber(item.rate_multiplier),
    cooldownUntil: sub2ApiCooldownUntil(item),
    lastUsedAt: asNonEmptyString(item.last_used_at) || null,
    raw: sortJsonValue(item),
    upstreamUpdatedAt: asNonEmptyString(item.updated_at) || null,
  };
}

export function parseSub2ApiAccountPage(payload: unknown): { items: unknown[]; total: number | null } {
  return extractItems(payload, 'sub2api 账号');
}

/** sub2api 账号模型接口 data 是模型对象数组（通常是 {id, type, display_name}）。 */
export function parseSub2ApiAccountModels(payload: unknown): string[] {
  const data = parseEnvelopeData(payload, 'sub2api 账号模型');
  const items = Array.isArray(data)
    ? data
    : (isRecord(data) && Array.isArray(data.models) ? data.models as unknown[] : []);
  const models: string[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      models.push(item);
      continue;
    }
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item.id) || asNonEmptyString(item.model) || asNonEmptyString(item.name);
    if (id) models.push(id);
  }
  return normalizedModels(models);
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
    async probeCapabilities(context) {
      let adminUserId: string | null = null;
      try {
        const selfPayload = await fetchUpstreamJson(context, '/api/user/self');
        const self = parseEnvelopeData(selfPayload, 'new-api 当前用户');
        if (isRecord(self)) {
          // new-api 的 /api/user/self 用数字 id；旧版本可能是字符串，两种都接受。
          adminUserId = typeof self.id === 'number'
            ? String(self.id)
            : asNonEmptyString(self.id) || null;
          const role = Number(self.role);
          if (Number.isFinite(role) && role < 10) {
            throw new SiteChannelError('CREDENTIAL_NOT_ADMIN', '该 New API 凭据对应的账号不是管理员', 403);
          }
        }
      } catch (error) {
        if (error instanceof SiteChannelUpstreamError && error.kind === 'unauthorized') throw error;
        if (error instanceof SiteChannelError) throw error;
        // 其它失败不阻断整体探测：users 探针需要 New-Api-User，拿不到 id 时保持 null。
        adminUserId = null;
      }
      const channelsRead = await probeRead(context, '/api/channel/?p=1&page_size=1');
      const usersRead = adminUserId
        ? await probeRead(context, '/api/user/?p=1&page_size=1', newApiUserHeaders(adminUserId))
        : null;
      return { accountsRead: null, usersRead, channelsRead };
    },
  };
}

function createSub2ApiAdapter(): SiteChannelAdminAdapter {
  return {
    platform: 'sub2api',
    entityKind: 'account',
    async listChannels(context) {
      const channels: SiteChannelSnapshot[] = [];
      let total: number | null = null;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const payload = await fetchUpstreamJson(
          context,
          '/api/v1/admin/accounts?page=' + page + '&page_size=' + PAGE_SIZE + '&lite=1',
        );
        const parsed = parseSub2ApiAccountPage(payload);
        if (parsed.total !== null) total = parsed.total;
        for (const item of parsed.items) channels.push(normalizeSub2ApiAccount(item));
        if (parsed.items.length < PAGE_SIZE) break;
        if (total !== null && channels.length >= total) break;
      }
      return { entityKind: 'account', channels, total: total ?? channels.length };
    },
    async verifyCredential(context) {
      const payload = await fetchUpstreamJson(context, '/api/v1/admin/accounts?page=1&page_size=1&lite=1');
      parseSub2ApiAccountPage(payload);
    },
    async probeCapabilities(context) {
      const accountsRead = await probeRead(context, '/api/v1/admin/accounts?page=1&page_size=1&lite=1');
      const usersRead = await probeRead(
        context,
        '/api/v1/admin/users?page=1&page_size=1&include_subscriptions=false&sort_by=created_at&sort_order=desc',
      );
      const channelsRead = await probeRead(context, '/api/v1/admin/channels?page=1&page_size=1');
      return { accountsRead, usersRead, channelsRead };
    },
    async fetchEntityModels(context, externalId) {
      const payload = await fetchUpstreamJson(
        { ...context, timeoutMs: Math.min(context.timeoutMs ?? 10_000, 10_000) },
        '/api/v1/admin/accounts/' + encodeURIComponent(externalId) + '/models',
      );
      return parseSub2ApiAccountModels(payload);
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
