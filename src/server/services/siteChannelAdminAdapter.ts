import { fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import type { ListingCreate } from '../../shared/siteListings.js';
import { stripTrailingSlashes } from '../../shared/urlNormalization.js';
import { parseFiniteNumber } from '../shared/numbers.js';
import { asNonEmptyString, asRecordOrEmpty, isRecord, parseJsonSafe } from '../shared/values.js';
import {
  modelMapping, resourceAddress, resourceLabel, resourceProtocolUrls, resourceTimestamp, safeSiteResourceUrl, type SiteResourceConfig,
} from './siteChannelRemote/resourceConfig.js';
import { withSiteRecordProxyRequestInit, type SiteProxyConfigLike } from './siteProxy.js';

export { safeSiteResourceUrl };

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
  raw: SiteResourceConfig;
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

type SiteResourceCreate = ListingCreate & { baseUrl: string; token: string; operationId: string };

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
  /** 读回指定对象的公开配置；创建和启停只供确认后的投放服务调用。 */
  getResource?(context: SiteChannelAdminContext, externalId: string): Promise<SiteChannelSnapshot>;
  setResourceEnabled?(context: SiteChannelAdminContext, externalId: string, enabled: boolean): Promise<void>;
  createResource?(context: SiteChannelAdminContext, input: SiteResourceCreate): Promise<{ externalId: string }>;
};

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 50;

const defaultFetchImpl = undiciFetch as unknown as SiteChannelFetchLike;

function adminBaseUrl(raw: string): string {
  const url = stripTrailingSlashes(raw.trim());
  if (safeSiteResourceUrl(url) && !/[?#]/.test(url) && !new URL(url).username && !new URL(url).password) return url;
  throw new SiteChannelError('CAPABILITY_UNSUPPORTED', '站点管理地址无效');
}

function authHeaders(context: SiteChannelAdminContext): Record<string, string> {
  if (context.authKind === 'new-api-pat') {
    return { authorization: 'Bearer ' + context.secret };
  }
  if (context.authKind === 'sub2api-admin-key') {
    return { 'x-api-key': context.secret };
  }
  throw new SiteChannelError('CAPABILITY_UNSUPPORTED', '暂不支持的管理凭据类型');
}

async function fetchUpstreamJson(
  context: SiteChannelAdminContext,
  path: string,
  extraHeaders: Record<string, string> = {},
  body?: Record<string, unknown>,
): Promise<unknown> {
  const baseUrl = adminBaseUrl(context.site.url);
  const fetchImpl = context.fetchImpl ?? defaultFetchImpl;
  const timeoutMs = Math.max(1_000, Math.trunc(context.timeoutMs ?? REQUEST_TIMEOUT_MS));
  const options: UndiciRequestInit = {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    headers: { accept: 'application/json', ...authHeaders(context), ...extraHeaders },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  };
  let response: SiteChannelFetchResponse;
  try {
    const requestInit = withSiteRecordProxyRequestInit(
      { ...context.site, customHeadersOverrideRequestHeaders: false }, options,
    );
    response = await fetchImpl(baseUrl + path, requestInit);
  } catch {
    throw new SiteChannelUpstreamError('unreachable', '无法访问上游站点');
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
  if (!response.ok || response.status < 200 || response.status >= 300) {
    throw new SiteChannelUpstreamError('http', '上游返回 HTTP ' + response.status, response.status);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new SiteChannelUpstreamError('unreachable', '读取上游响应失败');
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
    const text = resourceLabel(raw);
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

function parseEnvelopeData(payload: unknown, label: string): unknown {
  if (!isRecord(payload) || (payload.success === undefined && payload.code === undefined)) {
    throw new SiteChannelUpstreamError('malformed', label + '响应缺少操作结果');
  }
  if ((payload.success !== undefined && payload.success !== true)
      || (payload.code !== undefined && payload.code !== 0)) {
    throw new SiteChannelUpstreamError('http', label + '拒绝了本次请求');
  }
  return payload.data;
}

/** 单个只读探针：403 与明确的「路径/方法不存在」算 false，401 与网络错误继续向上抛。 */
async function probeRead(
  context: SiteChannelAdminContext,
  path: string,
  extraHeaders: Record<string, string> = {},
): Promise<boolean> {
  try {
    parseEnvelopeData(await fetchUpstreamJson(context, path, extraHeaders), '管理端');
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

function resourceId(value: unknown): string {
  const id = typeof value === 'number' ? String(value) : value;
  if (typeof id !== 'string' || !/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) {
    throw new SiteChannelUpstreamError('malformed', '远端资源 ID 无效');
  }
  return id;
}

function incompleteSnapshot(): never {
  throw new SiteChannelUpstreamError('malformed', '远端资源分页不完整或数据发生变化，请重新同步');
}

function extractItems(payload: unknown, label: string, page?: number): { items: unknown[]; total: number } {
  const data = parseEnvelopeData(payload, label);
  if (!isRecord(data) || !Array.isArray(data.items)) return incompleteSnapshot();
  const { items, total } = data;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || data.truncated === true
      || items.length > total || items.length > PAGE_SIZE) return incompleteSnapshot();
  if (page !== undefined) {
    const expected = Math.min(PAGE_SIZE, total - (page - 1) * PAGE_SIZE);
    if (total > MAX_PAGES * PAGE_SIZE || items.length !== expected
        || (data.page !== undefined && data.page !== page)
        || (data.page_size !== undefined && data.page_size !== PAGE_SIZE)
        || (data.pages !== undefined && data.pages !== Math.max(1, Math.ceil(total / PAGE_SIZE)))
        || (data.has_more !== undefined && data.has_more !== (page * PAGE_SIZE < total))) {
      return incompleteSnapshot();
    }
  }
  return { items, total };
}

/** 只有总数稳定且逐页完整的清单，才能用于判定本地记录缺失。 */
async function listResources(
  context: SiteChannelAdminContext,
  entityKind: SiteChannelEntityKind,
  path: (page: number) => string,
  normalize: (item: unknown) => SiteChannelSnapshot,
): Promise<SiteChannelListResult> {
  const channels: SiteChannelSnapshot[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = extractItems(await fetchUpstreamJson(context, path(page)), entityKind, page);
    if (total !== undefined && data.total !== total) return incompleteSnapshot();
    total = data.total;
    for (const item of data.items) {
      const snapshot = normalize(item);
      if (ids.has(snapshot.externalId)) return incompleteSnapshot();
      ids.add(snapshot.externalId);
      channels.push(snapshot);
    }
    if (channels.length === total) return { entityKind, channels, total };
  }
  return incompleteSnapshot();
}

function newApiStatus(raw: unknown): SiteChannelSnapshotStatus {
  const parsed = parseFiniteNumber(raw);
  if (parsed === 1) return 'enabled';
  if (parsed === 2) return 'disabled';
  if (parsed === 3) return 'auto-disabled';
  return 'error';
}

export function normalizeNewApiChannel(item: unknown): SiteChannelSnapshot {
  if (!isRecord(item)) {
    throw new SiteChannelUpstreamError('malformed', 'new-api 渠道条目不是对象');
  }
  const externalId = resourceId(item.id);
  const info = asRecordOrEmpty(item.channel_info);
  return {
    externalId,
    entityKind: 'channel',
    name: resourceLabel(item.name) || '渠道 ' + externalId,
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
    priority: parseFiniteNumber(item.priority) ?? null,
    rateMultiplier: null,
    cooldownUntil: null,
    lastUsedAt: null,
    raw: {
      ...resourceAddress(item.base_url),
      model_mapping: modelMapping(item.model_mapping),
      is_multi_key: info.is_multi_key === true || item.is_multi_key === true
        || (parseFiniteNumber(info.multi_key_size ?? item.multi_key_size) ?? 0) > 1,
      ...(typeof item.type === 'number' && { type: item.type }),
      ...(typeof item.weight === 'number' && { weight: item.weight }),
      ...(typeof item.created_time === 'number' && { created_time: item.created_time }),
    },
    upstreamUpdatedAt: null,
  };
}

export function parseNewApiChannelPage(payload: unknown): { items: unknown[]; total: number | null } {
  return extractItems(payload, 'new-api');
}

function sub2ApiAccountStatus(raw: unknown): SiteChannelSnapshotStatus {
  const text = asNonEmptyString(raw)?.toLowerCase();
  if (text === 'active' || text === 'enabled') return 'enabled';
  if (text === 'auto-disabled' || text === 'auto_disabled') return 'auto-disabled';
  if (text === 'disabled' || text === 'inactive') return 'disabled';
  if (text === 'expired') return 'expired';
  return 'error';
}

function nullableBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** 各保护状态可重叠，保留最晚到期时间，避免较早到期的记录遮蔽仍生效的保护。 */
function sub2ApiCooldownUntil(item: Record<string, unknown>): string | null {
  const ends = [item.temp_unschedulable_until, item.overload_until, item.rate_limit_reset_at];
  return ends.map(resourceTimestamp).reduce<string | null>((latest, next) => {
    if (!next || (latest && Date.parse(latest) >= Date.parse(next))) return latest;
    return next;
  }, null);
}

export function normalizeSub2ApiAccount(item: unknown): SiteChannelSnapshot {
  if (!isRecord(item)) {
    throw new SiteChannelUpstreamError('malformed', 'sub2api 账号条目不是对象');
  }
  const externalId = resourceId(item.id);
  const credentials = asRecordOrEmpty(item.credentials);
  const groupIds = Array.isArray(item.group_ids)
    ? item.group_ids.map((id) => Number(resourceId(id))) : [];
  const createdAt = resourceTimestamp(item.created_at);
  const apiBaseUrls = resourceProtocolUrls(credentials.api_base_urls);
  return {
    externalId,
    entityKind: 'account',
    name: resourceLabel(item.name) || '账号 ' + externalId,
    status: sub2ApiAccountStatus(item.status),
    groups: groupIds.map(String),
    models: null,
    keyMasked: null,
    billingMode: null,
    pricing: null,
    platform: resourceLabel(item.platform),
    accountType: resourceLabel(item.type),
    schedulable: nullableBoolean(item.schedulable),
    concurrency: parseFiniteNumber(item.concurrency) ?? null,
    priority: parseFiniteNumber(item.priority) ?? null,
    rateMultiplier: parseFiniteNumber(item.rate_multiplier) ?? null,
    cooldownUntil: sub2ApiCooldownUntil(item),
    lastUsedAt: resourceTimestamp(item.last_used_at),
    raw: {
      ...resourceAddress(credentials.base_url ?? item.base_url),
      ...(Object.keys(apiBaseUrls).length > 0 && { api_base_urls: apiBaseUrls }),
      model_mapping: modelMapping(credentials.model_mapping ?? item.model_mapping),
      is_multi_key: false,
      group_ids: groupIds,
      ...(createdAt && { created_at: createdAt }),
    },
    upstreamUpdatedAt: resourceTimestamp(item.updated_at),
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
    : (isRecord(data) && Array.isArray(data.models) ? data.models : null);
  if (!items) throw new SiteChannelUpstreamError('malformed', '账号模型列表不完整');
  const models = items.map((item) => {
    const id = resourceLabel(isRecord(item) ? item.id ?? item.model ?? item.name : item);
    if (!id) throw new SiteChannelUpstreamError('malformed', '账号模型标识无效');
    return id;
  });
  return normalizedModels(models);
}

function invalidResourceInput(): never {
  throw new SiteChannelError('INVALID_LISTING', '资源目标、投放配置或上游地址无效');
}

function checkAdminTarget(context: SiteChannelAdminContext, platform: 'new-api' | 'sub2api') {
  const expected = platform === 'new-api' ? 'new-api-pat' : 'sub2api-admin-key';
  if (context.site.platform?.trim().toLowerCase() !== platform || context.authKind !== expected || !context.secret) {
    invalidResourceInput();
  }
}

function validateCreate(context: SiteChannelAdminContext, input: SiteResourceCreate) {
  const invalidList = (values: string[]) => !Array.isArray(values) || !values.length
    || values.some((value) => !value || resourceLabel(value) !== value || value.includes(','))
    || new Set(values).size !== values.length;
  const mapping = modelMapping(input.mapping);
  const address = resourceAddress(input.baseUrl);
  if (input.action !== 'create' || input.siteId !== context.site.id || !input.name || resourceLabel(input.name) !== input.name
      || typeof input.token !== 'string' || !input.token || /\s/.test(input.token)
      || !input.operationId || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(input.operationId)
      || !address.base_url || address.base_url_redacted
      || invalidList(input.groups) || invalidList(input.models) || !Number.isSafeInteger(input.priority ?? 0)
      || Object.keys(mapping).length !== Object.keys(input.mapping ?? {}).length
      || Object.keys(mapping).some((alias) => !input.models.includes(alias))
      || input.models.some((model) => ['__proto__', 'prototype', 'constructor'].includes(model) || model.includes('*'))) {
    invalidResourceInput();
  }
  return mapping;
}

function invalidReceipt(): never {
  throw new SiteChannelUpstreamError('malformed', '远端操作回执无法唯一确认，请先核对操作结果');
}

function readChannelReceipt(data: unknown): string {
  if (!isRecord(data)) return invalidReceipt();
  const ids = new Set<string>();
  if (data.id !== undefined) ids.add(resourceId(data.id));
  if (data.ids !== undefined) {
    if (!Array.isArray(data.ids) || data.ids.length !== 1) return invalidReceipt();
    ids.add(resourceId(data.ids[0]));
  }
  if (data.results !== undefined) {
    if (!Array.isArray(data.results) || data.results.length !== 1
        || !isRecord(data.results[0]) || data.results[0].input_index !== 0) return invalidReceipt();
    ids.add(resourceId(data.results[0].channel_id));
  }
  if (ids.size !== 1) return invalidReceipt();
  return [...ids][0]!;
}

async function postResource(
  context: SiteChannelAdminContext, path: string, body: Record<string, unknown>, operationId?: string,
): Promise<unknown> {
  const payload = await fetchUpstreamJson(context, path, {
    'content-type': 'application/json',
    ...(operationId && { 'Idempotency-Key': operationId }),
  }, body);
  return parseEnvelopeData(payload, '管理端');
}

async function readResource(
  context: SiteChannelAdminContext, path: string, externalId: string, normalize: (item: unknown) => SiteChannelSnapshot,
): Promise<SiteChannelSnapshot> {
  const payload = await fetchUpstreamJson(context, path + resourceId(externalId));
  const snapshot = normalize(parseEnvelopeData(payload, '管理端'));
  if (snapshot.externalId !== externalId) return invalidReceipt();
  return snapshot;
}

function createNewApiAdapter(): SiteChannelAdminAdapter {
  return {
    platform: 'new-api',
    entityKind: 'channel',
    async getResource(context, externalId) {
      checkAdminTarget(context, 'new-api');
      return readResource(context, '/api/channel/', externalId, normalizeNewApiChannel);
    },
    async createResource(context, input) {
      checkAdminTarget(context, 'new-api');
      const mapping = validateCreate(context, input);
      const type = input.channelType ?? 1;
      const weight = input.weight ?? 0;
      if (![1, 14, 24].includes(type) || !Number.isSafeInteger(weight) || weight < 0
          || input.platform !== undefined || input.concurrency !== undefined) invalidResourceInput();
      const data = await postResource(context, '/api/channel/', {
        mode: 'single',
        channel: {
          name: input.name, type, key: input.token, base_url: input.baseUrl, status: 2,
          group: input.groups.join(','), models: input.models.join(','), model_mapping: JSON.stringify(mapping),
          priority: input.priority ?? 0, weight,
        },
      });
      return { externalId: readChannelReceipt(data) };
    },
    async setResourceEnabled(context, externalId, enabled) {
      checkAdminTarget(context, 'new-api');
      if (typeof enabled !== 'boolean') invalidResourceInput();
      const changed = await postResource(context, '/api/channel/' + resourceId(externalId) + '/status', {
        status: enabled ? 1 : 2,
      });
      if (changed !== true) invalidReceipt();
    },
    async listChannels(context) {
      return listResources(context, 'channel',
        (page) => '/api/channel/?p=' + page + '&page_size=' + PAGE_SIZE, normalizeNewApiChannel);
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
    async getResource(context, externalId) {
      checkAdminTarget(context, 'sub2api');
      return readResource(context, '/api/v1/admin/accounts/', externalId, normalizeSub2ApiAccount);
    },
    async createResource(context, input) {
      checkAdminTarget(context, 'sub2api');
      const mapping = validateCreate(context, input);
      const platform = input.platform ?? 'openai';
      const concurrency = input.concurrency ?? 1;
      if (!['openai', 'anthropic', 'gemini'].includes(platform) || !Number.isSafeInteger(concurrency)
          || concurrency < 1 || input.channelType !== undefined || input.weight !== undefined) invalidResourceInput();
      // 静态账号用 model_mapping 作为允许清单；未改名的模型也要有显式条目。
      const model_mapping = Object.fromEntries(input.models.map((name) => [name,
        Object.hasOwn(mapping, name) ? mapping[name] : name,
      ]));
      const data = await postResource(context, '/api/v1/admin/accounts', {
        name: input.name, platform, type: 'apikey', concurrency, priority: input.priority ?? 0,
        group_ids: input.groups.map((id) => Number(resourceId(id))),
        credentials: { api_key: input.token, base_url: input.baseUrl, model_mapping },
      }, input.operationId);
      if (!isRecord(data)) return invalidReceipt();
      return { externalId: resourceId(data.id) };
    },
    async setResourceEnabled(context, externalId, enabled) {
      checkAdminTarget(context, 'sub2api');
      if (typeof enabled !== 'boolean') invalidResourceInput();
      const data = await postResource(context, '/api/v1/admin/accounts/' + resourceId(externalId) + '/schedulable', {
        schedulable: enabled,
      });
      // 受限管理员回执只有 id/status，投放服务会再读取详情确认调度开关。
      if (!isRecord(data) || resourceId(data.id) !== externalId
          || (data.schedulable !== undefined && data.schedulable !== enabled)) invalidReceipt();
    },
    async listChannels(context) {
      return listResources(context, 'account',
        (page) => '/api/v1/admin/accounts?page=' + page + '&page_size=' + PAGE_SIZE + '&lite=1',
        normalizeSub2ApiAccount);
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
        '/api/v1/admin/accounts/' + resourceId(externalId) + '/models',
      );
      return parseSub2ApiAccountModels(payload);
    },
  };
}

const newApiAdapter = createNewApiAdapter();
const sub2ApiAdapter = createSub2ApiAdapter();

/** 仅显式声明的平台提供管理动作，其他平台返回 null。 */
export function resolveSiteChannelAdminAdapter(
  platform: string | null | undefined,
): SiteChannelAdminAdapter | null {
  const normalized = String(platform ?? '').trim().toLowerCase();
  if (normalized === 'new-api') return newApiAdapter;
  if (normalized === 'sub2api') return sub2ApiAdapter;
  return null;
}
