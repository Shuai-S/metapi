import { desc, eq, inArray } from 'drizzle-orm';
import type { RequestInit as UndiciRequestInit } from 'undici';
import { db, schema } from '../db/index.js';
import { requireInsertedRowId } from '../db/insertHelpers.js';
import { normalizePlatformAlias } from '../../shared/platformIdentity.js';
import { errorMessage } from '../shared/errors.js';
import { asTrimmedString, isRecord } from '../shared/values.js';
import { formatUtcSqlDateTime } from './localTimeService.js';
import { withSiteRecordProxyRequestInit } from './siteProxy.js';
import {
  SiteChannelError,
  SiteChannelUpstreamError,
} from './siteChannelAdminAdapter.js';
import {
  getOwnSiteOrThrow,
  getSiteCredentialView,
  markSiteCredentialInvalid,
  markSiteCredentialVerified,
  requireSiteChannelAdminSession,
  type SiteChannelCredentialView,
} from './siteChannelCredentialService.js';

const LOW_BALANCE_THRESHOLD = 1;
const MAX_SYNC_PAGES = 200;
const MAX_PAGE_SIZE = 100;
const REQUEST_TIMEOUT_MS = 15_000;

type SiteRow = typeof schema.sites.$inferSelect;
type SiteStateRow = typeof schema.customerBalanceSiteStates.$inferSelect;

export type CustomerBalanceSnapshotSummary = {
  id: number;
  siteAccountId: number | null;
  siteId: number;
  platform: string;
  totalUsers: number;
  activeUsers: number;
  totalBalance: number;
  lowBalanceUsers: number;
  negativeBalanceUsers: number;
  zeroBalanceUsers: number;
  createdAt: string | null;
};

/** 自营站点的客户余额视图：凭据来自 site_admin_credentials，不再有独立站点账号。 */
export type CustomerBalanceSiteSummary = {
  siteId: number;
  siteName: string;
  siteUrl: string;
  platform: string;
  siteStatus: string | null;
  credential: SiteChannelCredentialView | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  latestSnapshot: CustomerBalanceSnapshotSummary | null;
};

export type CustomerBalanceUserRow = {
  id: number;
  snapshotId: number;
  upstreamUserId: string;
  username: string | null;
  email: string | null;
  displayName: string | null;
  role: string | null;
  status: string | null;
  balance: number;
  used: number;
  quota: number;
  groupName: string | null;
  createdAt: string | null;
  lastActiveAt: string | null;
};

type UpstreamCustomerUser = Omit<CustomerBalanceUserRow, 'id' | 'snapshotId'> & {
  rawPayload: unknown;
};

type PaginatedUsers = {
  users: UpstreamCustomerUser[];
  total: number | null;
  hasMore: boolean;
};

type FetchHeaders = Record<string, string>;

function normalizePlatform(platform: string | null | undefined): string {
  return normalizePlatformAlias(platform || '');
}

function isSupportedCustomerBalancePlatform(platform: string | null | undefined): boolean {
  const normalized = normalizePlatform(platform);
  return normalized === 'new-api' || normalized === 'sub2api';
}

function asTrimmedScalarString(value: unknown): string {
  if (typeof value === 'string') return asTrimmedString(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function parseNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function roundMetric(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function parseTimestamp(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 10_000_000_000 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const raw = asTrimmedScalarString(value);
  if (!raw) return null;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) {
    return parseTimestamp(numeric);
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : raw;
}

function trimBaseUrl(url: string): string {
  return String(url || '').trim().replace(/\/+$/, '');
}

async function fetchJson(
  site: SiteRow,
  path: string,
  headers: FetchHeaders,
): Promise<unknown> {
  const baseUrl = trimBaseUrl(site.url);
  if (!baseUrl) throw new SiteChannelError('SITE_URL_MISSING', '站点地址为空，无法同步客户余额', 400);
  const { fetch } = await import('undici');
  const options: UndiciRequestInit = {
    method: 'GET',
    headers: { accept: 'application/json', 'content-type': 'application/json', ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };
  let response;
  try {
    response = await fetch(baseUrl + path, withSiteRecordProxyRequestInit(site, options));
  } catch (error) {
    throw new SiteChannelUpstreamError(
      'unreachable',
      '无法访问上游站点：' + errorMessage(error, '网络错误'),
    );
  }
  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    throw new SiteChannelUpstreamError(
      'unreachable',
      '读取上游响应失败：' + errorMessage(error, '网络错误'),
    );
  }
  if (response.status === 401) {
    throw new SiteChannelUpstreamError('unauthorized', '上游拒绝了该凭据（HTTP 401），请重新配置自营站点凭据', 401);
  }
  if (response.status === 403) {
    throw new SiteChannelUpstreamError(
      'insufficient_permission',
      '凭据有效但未被授予用户列表权限（HTTP 403）',
      403,
    );
  }
  let payload: unknown = null;
  if (text.trim()) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const message = isRecord(payload)
      ? (asTrimmedScalarString(payload.message) || asTrimmedScalarString(payload.error))
      : '';
    throw new SiteChannelUpstreamError(
      'http',
      message || '上游返回 HTTP ' + response.status,
      response.status,
    );
  }
  if (!text.trim()) throw new SiteChannelUpstreamError('malformed', '上游返回空响应体');
  if (!isRecord(payload)) throw new SiteChannelUpstreamError('malformed', '上游响应不是 JSON 对象');
  const failure = extractEnvelopeError(payload);
  if (failure) throw new SiteChannelUpstreamError('http', failure);
  return payload;
}

function unwrapEnvelope(payload: Record<string, unknown>): unknown {
  if (payload.success === true && Object.prototype.hasOwnProperty.call(payload, 'data')) {
    return payload.data;
  }
  if (typeof payload.code === 'number' && payload.code === 0 && Object.prototype.hasOwnProperty.call(payload, 'data')) {
    return payload.data;
  }
  return payload;
}

function extractEnvelopeError(payload: Record<string, unknown>): string | null {
  if (payload.success === false) {
    return asTrimmedScalarString(payload.message) || asTrimmedScalarString(payload.error) || '上游返回失败';
  }
  if (typeof payload.code === 'number' && payload.code !== 0) {
    return asTrimmedScalarString(payload.message)
      || asTrimmedScalarString(payload.error)
      || '上游返回错误码 ' + payload.code;
  }
  return null;
}

function envelopeData(payload: unknown, label: string): unknown {
  if (!isRecord(payload)) throw new SiteChannelUpstreamError('malformed', label + '响应不是对象');
  const failure = extractEnvelopeError(payload);
  if (failure) throw new SiteChannelUpstreamError('http', failure);
  return unwrapEnvelope(payload);
}

function extractItemsAndTotal(payload: unknown): { items: unknown[]; total: number | null } {
  const data = envelopeData(payload, '客户列表');
  const record = isRecord(data) ? data : null;
  const candidates = [
    record?.items,
    record?.users,
    record?.list,
    isRecord(record?.data) ? record.data.items : undefined,
    isRecord(record?.data) ? record.data.users : undefined,
    isRecord(record?.data) ? record.data.list : undefined,
    Array.isArray(record?.data) ? record.data : undefined,
    Array.isArray(data) ? data : undefined,
  ];
  const items = candidates.find((candidate) => Array.isArray(candidate)) as unknown[] | undefined;
  const total = parseNumber(
    record?.total
      ?? (isRecord(record?.data) ? record.data.total : undefined)
      ?? (isRecord(payload) ? payload.total : undefined),
  );
  return {
    items: items || [],
    total: total != null && total >= 0 ? Math.trunc(total) : null,
  };
}

function convertQuotaUnit(value: unknown): number {
  const parsed = parseNumber(value);
  if (parsed == null) return 0;
  return roundMetric(parsed / 500_000);
}

function extractRole(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 10) return 'admin';
    return 'user';
  }
  return null;
}

function extractStatus(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim().toLowerCase();
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value === 1) return 'active';
    if (value === 2) return 'disabled';
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'active' : 'disabled';
  return null;
}

function isActiveStatus(status: string | null): boolean {
  if (!status) return true;
  return status === 'active' || status === 'enabled' || status === '1';
}

function parseNewApiUser(raw: unknown): UpstreamCustomerUser | null {
  if (!isRecord(raw)) return null;
  const id = asTrimmedScalarString(raw.id) || asTrimmedScalarString(raw.user_id);
  if (!id) return null;
  const balance = convertQuotaUnit(raw.quota ?? raw.remain_quota ?? raw.balance);
  const used = convertQuotaUnit(raw.used_quota);
  const quota = roundMetric(balance + used);
  return {
    upstreamUserId: id,
    username: asTrimmedScalarString(raw.username) || null,
    email: asTrimmedScalarString(raw.email) || null,
    displayName: asTrimmedScalarString(raw.display_name) || null,
    role: extractRole(raw.role),
    status: extractStatus(raw.status),
    balance,
    used,
    quota,
    groupName: asTrimmedScalarString(raw.group) || asTrimmedScalarString(raw.group_name) || null,
    createdAt: parseTimestamp(raw.created_at),
    lastActiveAt: parseTimestamp(raw.last_login_at ?? raw.last_active_at ?? raw.last_used_at),
    rawPayload: raw,
  };
}

function parseSub2ApiUser(raw: unknown): UpstreamCustomerUser | null {
  if (!isRecord(raw)) return null;
  const id = asTrimmedScalarString(raw.id) || asTrimmedScalarString(raw.user_id);
  if (!id) return null;
  const balance = roundMetric(Math.max(0, parseNumber(raw.balance) ?? parseNumber(raw.quota) ?? 0));
  const used = roundMetric(Math.max(0, parseNumber(raw.used) ?? parseNumber(raw.used_balance) ?? 0));
  const quota = roundMetric(Math.max(balance + used, parseNumber(raw.total_balance) ?? 0));
  return {
    upstreamUserId: id,
    username: asTrimmedScalarString(raw.username) || null,
    email: asTrimmedScalarString(raw.email) || null,
    displayName: asTrimmedScalarString(raw.display_name) || asTrimmedScalarString(raw.nickname) || null,
    role: extractRole(raw.role),
    status: extractStatus(raw.status),
    balance,
    used,
    quota: quota || balance,
    groupName: asTrimmedScalarString(raw.group_name) || asTrimmedScalarString(raw.group) || null,
    createdAt: parseTimestamp(raw.created_at),
    lastActiveAt: parseTimestamp(raw.last_active_at ?? raw.last_used_at),
    rawPayload: raw,
  };
}

function calculateSummary(users: UpstreamCustomerUser[]) {
  let activeUsers = 0;
  let totalBalance = 0;
  let lowBalanceUsers = 0;
  let negativeBalanceUsers = 0;
  let zeroBalanceUsers = 0;
  for (const user of users) {
    if (isActiveStatus(user.status)) activeUsers += 1;
    totalBalance += user.balance;
    if (user.balance < 0) negativeBalanceUsers += 1;
    if (user.balance === 0) zeroBalanceUsers += 1;
    if (user.balance < LOW_BALANCE_THRESHOLD) lowBalanceUsers += 1;
  }
  return {
    totalUsers: users.length,
    activeUsers,
    totalBalance: roundMetric(totalBalance),
    lowBalanceUsers,
    negativeBalanceUsers,
    zeroBalanceUsers,
  };
}

function formatSnapshotSummary(row: typeof schema.customerBalanceSnapshots.$inferSelect): CustomerBalanceSnapshotSummary {
  return {
    id: row.id,
    siteAccountId: row.siteAccountId ?? null,
    siteId: row.siteId,
    platform: row.platform,
    totalUsers: row.totalUsers,
    activeUsers: row.activeUsers,
    totalBalance: Number(row.totalBalance || 0),
    lowBalanceUsers: row.lowBalanceUsers,
    negativeBalanceUsers: row.negativeBalanceUsers,
    zeroBalanceUsers: row.zeroBalanceUsers,
    createdAt: row.createdAt ?? null,
  };
}

function formatUserRow(row: typeof schema.customerBalanceSnapshotUsers.$inferSelect): CustomerBalanceUserRow {
  return {
    id: row.id,
    snapshotId: row.snapshotId,
    upstreamUserId: row.upstreamUserId,
    username: row.username,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    status: row.status,
    balance: Number(row.balance || 0),
    used: Number(row.used || 0),
    quota: Number(row.quota || 0),
    groupName: row.groupName,
    createdAt: row.createdAt,
    lastActiveAt: row.lastActiveAt,
  };
}

function authHeadersFor(platform: string, secret: string): FetchHeaders {
  if (platform === 'new-api') return { authorization: 'Bearer ' + secret };
  if (platform === 'sub2api') return { 'x-api-key': secret };
  throw new SiteChannelError('CAPABILITY_UNSUPPORTED', '仅支持 New API 和 Sub2API 站点', 400);
}

function newApiUserHeaders(adminUserId: string): FetchHeaders {
  return {
    'new-api-user': adminUserId,
    'Veloera-User': adminUserId,
    'voapi-user': adminUserId,
    'User-id': adminUserId,
    'Rix-Api-User': adminUserId,
    'neo-api-user': adminUserId,
  };
}

async function resolveNewApiAdminUserId(site: SiteRow, secret: string): Promise<string> {
  const payload = await fetchJson(site, '/api/user/self', authHeadersFor('new-api', secret));
  const self = envelopeData(payload, 'new-api 当前用户');
  if (!isRecord(self)) throw new SiteChannelError('CREDENTIAL_INVALID', '无法读取 New API 管理员身份', 409);
  const role = parseNumber(self.role);
  if (role != null && role < 10) {
    throw new SiteChannelError('CREDENTIAL_NOT_ADMIN', '该 New API 凭据对应的账号不是管理员', 403);
  }
  const id = asTrimmedScalarString(self.id);
  if (!id) throw new SiteChannelError('CREDENTIAL_INVALID', 'New API 管理员缺少用户 ID', 409);
  return id;
}

async function fetchNewApiUsersPage(input: {
  site: SiteRow;
  secret: string;
  adminUserId: string;
  page: number;
  pageSize: number;
}): Promise<PaginatedUsers> {
  const query = new URLSearchParams({ p: String(input.page), page_size: String(input.pageSize) });
  const payload = await fetchJson(
    input.site,
    '/api/user/?' + query.toString(),
    { ...authHeadersFor('new-api', input.secret), ...newApiUserHeaders(input.adminUserId) },
  );
  const { items, total } = extractItemsAndTotal(payload);
  const users = items.map(parseNewApiUser).filter((item): item is UpstreamCustomerUser => !!item);
  return {
    users,
    total,
    hasMore: total != null ? input.page * input.pageSize < total : items.length >= input.pageSize,
  };
}

async function fetchSub2ApiUsersPage(input: {
  site: SiteRow;
  secret: string;
  page: number;
  pageSize: number;
}): Promise<PaginatedUsers> {
  const query = new URLSearchParams({
    page: String(input.page),
    page_size: String(input.pageSize),
    include_subscriptions: 'false',
    sort_by: 'created_at',
    sort_order: 'desc',
  });
  const payload = await fetchJson(
    input.site,
    '/api/v1/admin/users?' + query.toString(),
    authHeadersFor('sub2api', input.secret),
  );
  const { items, total } = extractItemsAndTotal(payload);
  const users = items.map(parseSub2ApiUser).filter((item): item is UpstreamCustomerUser => !!item);
  return {
    users,
    total,
    hasMore: total != null ? input.page * input.pageSize < total : items.length >= input.pageSize,
  };
}

async function fetchAllUsers(site: SiteRow, platform: string, secret: string): Promise<UpstreamCustomerUser[]> {
  const pageSize = MAX_PAGE_SIZE;
  const adminUserId = platform === 'new-api' ? await resolveNewApiAdminUserId(site, secret) : null;
  const users: UpstreamCustomerUser[] = [];
  for (let page = 1; page <= MAX_SYNC_PAGES; page += 1) {
    const pageResult = platform === 'new-api'
      ? await fetchNewApiUsersPage({ site, secret, adminUserId: adminUserId as string, page, pageSize })
      : await fetchSub2ApiUsersPage({ site, secret, page, pageSize });
    users.push(...pageResult.users);
    if (!pageResult.hasMore) break;
  }
  return users;
}

async function getLatestSnapshotBySiteIds(siteIds: number[]): Promise<Map<number, CustomerBalanceSnapshotSummary>> {
  const result = new Map<number, CustomerBalanceSnapshotSummary>();
  if (siteIds.length === 0) return result;
  const rows = await db.select()
    .from(schema.customerBalanceSnapshots)
    .where(inArray(schema.customerBalanceSnapshots.siteId, siteIds))
    .orderBy(desc(schema.customerBalanceSnapshots.createdAt))
    .all();
  for (const row of rows) {
    if (!result.has(row.siteId)) result.set(row.siteId, formatSnapshotSummary(row));
  }
  return result;
}

async function readSiteStates(siteIds: number[]): Promise<Map<number, SiteStateRow>> {
  if (siteIds.length === 0) return new Map<number, SiteStateRow>();
  const rows = await db.select()
    .from(schema.customerBalanceSiteStates)
    .where(inArray(schema.customerBalanceSiteStates.siteId, siteIds))
    .all();
  return new Map(rows.map((row) => [row.siteId, row]));
}

async function writeSiteState(
  siteId: number,
  input: { lastSyncedAt?: string | null; lastError: string | null; consecutiveFailures: number },
): Promise<void> {
  const stamp = formatUtcSqlDateTime(new Date());
  const existing = await db.select()
    .from(schema.customerBalanceSiteStates)
    .where(eq(schema.customerBalanceSiteStates.siteId, siteId))
    .get();
  if (existing) {
    await db.update(schema.customerBalanceSiteStates)
      .set({
        ...(input.lastSyncedAt !== undefined ? { lastSyncedAt: input.lastSyncedAt } : {}),
        lastError: input.lastError,
        consecutiveFailures: input.consecutiveFailures,
        updatedAt: stamp,
      })
      .where(eq(schema.customerBalanceSiteStates.siteId, siteId))
      .run();
    return;
  }
  await db.insert(schema.customerBalanceSiteStates)
    .values({
      siteId,
      lastSyncedAt: input.lastSyncedAt ?? null,
      lastError: input.lastError,
      consecutiveFailures: input.consecutiveFailures,
      updatedAt: stamp,
    })
    .run();
}

/** 站点列表：只列自营站点；凭据状态与最近快照都按 siteId 聚合。 */
export async function listCustomerBalanceSites(): Promise<CustomerBalanceSiteSummary[]> {
  const sites = await db.select()
    .from(schema.sites)
    .where(eq(schema.sites.role, 'own'))
    .all();
  const supported = sites.filter((site) => isSupportedCustomerBalancePlatform(site.platform));
  const siteIds = supported.map((site) => site.id);
  const [states, latestSnapshots] = await Promise.all([
    readSiteStates(siteIds),
    getLatestSnapshotBySiteIds(siteIds),
  ]);
  const summaries: CustomerBalanceSiteSummary[] = [];
  for (const site of supported) {
    const state = states.get(site.id);
    summaries.push({
      siteId: site.id,
      siteName: site.name,
      siteUrl: site.url,
      platform: normalizePlatform(site.platform),
      siteStatus: site.status ?? null,
      credential: await getSiteCredentialView(site.id),
      lastSyncedAt: state?.lastSyncedAt ?? null,
      lastError: state?.lastError ?? null,
      consecutiveFailures: Number(state?.consecutiveFailures ?? 0),
      latestSnapshot: latestSnapshots.get(site.id) ?? null,
    });
  }
  return summaries;
}

export async function getCustomerBalanceSnapshots(siteId?: number): Promise<CustomerBalanceSnapshotSummary[]> {
  const query = db.select().from(schema.customerBalanceSnapshots);
  const rows = siteId
    ? await query.where(eq(schema.customerBalanceSnapshots.siteId, siteId))
      .orderBy(desc(schema.customerBalanceSnapshots.createdAt))
      .all()
    : await query.orderBy(desc(schema.customerBalanceSnapshots.createdAt)).all();
  return rows.map(formatSnapshotSummary);
}

export async function getCustomerBalanceSnapshotUsers(snapshotId: number, filters?: {
  search?: string;
  status?: string;
  balance?: string;
}): Promise<CustomerBalanceUserRow[]> {
  const baseRows = await db.select()
    .from(schema.customerBalanceSnapshotUsers)
    .where(eq(schema.customerBalanceSnapshotUsers.snapshotId, snapshotId))
    .all();
  const search = String(filters?.search || '').trim().toLowerCase();
  const status = String(filters?.status || '').trim().toLowerCase();
  const balance = String(filters?.balance || '').trim().toLowerCase();
  return baseRows
    .map(formatUserRow)
    .filter((row) => {
      if (search) {
        const haystack = [
          row.upstreamUserId,
          row.username,
          row.email,
          row.displayName,
          row.groupName,
        ].join(' ').toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      if (status && row.status !== status) return false;
      if (balance === 'low' && row.balance >= LOW_BALANCE_THRESHOLD) return false;
      if (balance === 'zero' && row.balance !== 0) return false;
      if (balance === 'negative' && row.balance >= 0) return false;
      return true;
    })
    .sort((left, right) => left.balance - right.balance);
}

export async function getCustomerBalanceSnapshotDetail(snapshotId: number, filters?: {
  search?: string;
  status?: string;
  balance?: string;
}): Promise<{
  snapshot: CustomerBalanceSnapshotSummary | null;
  users: CustomerBalanceUserRow[];
}> {
  const snapshot = await db.select()
    .from(schema.customerBalanceSnapshots)
    .where(eq(schema.customerBalanceSnapshots.id, snapshotId))
    .get();
  if (!snapshot) return { snapshot: null, users: [] };
  return {
    snapshot: formatSnapshotSummary(snapshot),
    users: await getCustomerBalanceSnapshotUsers(snapshotId, filters),
  };
}

export async function clearCustomerBalanceSnapshotsBySite(siteId: number): Promise<void> {
  const snapshots = await db.select({ id: schema.customerBalanceSnapshots.id })
    .from(schema.customerBalanceSnapshots)
    .where(eq(schema.customerBalanceSnapshots.siteId, siteId))
    .all();
  if (snapshots.length > 0) {
    await db.delete(schema.customerBalanceSnapshotUsers)
      .where(inArray(schema.customerBalanceSnapshotUsers.snapshotId, snapshots.map((snapshot) => snapshot.id)))
      .run();
  }
  await db.delete(schema.customerBalanceSnapshots)
    .where(eq(schema.customerBalanceSnapshots.siteId, siteId))
    .run();
}

/** 同步一个自营站点：凭据只来自 site_admin_credentials，不再登录站点账号。 */
export async function syncCustomerBalanceSite(siteId: number): Promise<{
  snapshot: CustomerBalanceSnapshotSummary;
  users: CustomerBalanceUserRow[];
}> {
  const site = await getOwnSiteOrThrow(siteId);
  const platform = normalizePlatform(site.platform);
  if (!isSupportedCustomerBalancePlatform(platform)) {
    throw new SiteChannelError('CAPABILITY_UNSUPPORTED', '仅支持 New API 和 Sub2API 站点', 400);
  }
  try {
    const session = await requireSiteChannelAdminSession(siteId);
    const users = await fetchAllUsers(site, platform, session.secret);
    const summary = calculateSummary(users);
    const now = formatUtcSqlDateTime(new Date());
    const inserted = await db.insert(schema.customerBalanceSnapshots)
      .values({
        siteAccountId: null,
        siteId: site.id,
        platform,
        ...summary,
        rawPayload: JSON.stringify({ totalUsers: users.length, source: 'site-credential' }),
        createdAt: now,
      })
      .run();
    const snapshotId = requireInsertedRowId(inserted, '保存客户余额快照失败');
    for (const user of users) {
      await db.insert(schema.customerBalanceSnapshotUsers)
        .values({
          snapshotId,
          upstreamUserId: user.upstreamUserId,
          username: user.username,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
          status: user.status,
          balance: user.balance,
          used: user.used,
          quota: user.quota,
          groupName: user.groupName,
          createdAt: user.createdAt,
          lastActiveAt: user.lastActiveAt,
          rawPayload: JSON.stringify(user.rawPayload),
        })
        .run();
    }
    await writeSiteState(site.id, {
      lastSyncedAt: now,
      lastError: null,
      consecutiveFailures: 0,
    });
    await markSiteCredentialVerified(site.id);
    const snapshot = await db.select()
      .from(schema.customerBalanceSnapshots)
      .where(eq(schema.customerBalanceSnapshots.id, snapshotId))
      .get();
    return {
      snapshot: formatSnapshotSummary(snapshot!),
      users: await getCustomerBalanceSnapshotUsers(snapshotId),
    };
  } catch (error) {
    const message = errorMessage(error, '同步客户余额失败');
    const current = await db.select()
      .from(schema.customerBalanceSiteStates)
      .where(eq(schema.customerBalanceSiteStates.siteId, site.id))
      .get();
    await writeSiteState(site.id, {
      lastError: message,
      consecutiveFailures: Number(current?.consecutiveFailures ?? 0) + 1,
    });
    if (error instanceof SiteChannelUpstreamError && error.kind === 'unauthorized') {
      await markSiteCredentialInvalid(site.id, message);
    }
    throw error;
  }
}

let syncAllInFlight = false;
let syncAllLastFinishedAt: number | null = null;

export type CustomerBalanceSyncAllSummary = {
  sites: number;
  synced: number;
  skipped: number;
  failed: number;
};

export function isCustomerBalanceSyncRunning(): boolean {
  return syncAllInFlight;
}

export function getCustomerBalanceSyncLastFinishedAt(): number | null {
  return syncAllLastFinishedAt;
}

/** 全站串行同步：只跑自营 + 平台支持 + 凭据 verified 的站点。 */
export async function executeCustomerBalanceSyncAll(): Promise<CustomerBalanceSyncAllSummary> {
  if (syncAllInFlight) return { sites: 0, synced: 0, skipped: 0, failed: 0 };
  syncAllInFlight = true;
  const summary: CustomerBalanceSyncAllSummary = { sites: 0, synced: 0, skipped: 0, failed: 0 };
  try {
    const sites = (await db.select().from(schema.sites).where(eq(schema.sites.role, 'own')).all())
      .filter((site) => isSupportedCustomerBalancePlatform(site.platform));
    summary.sites = sites.length;
    for (const site of sites) {
      const credential = await getSiteCredentialView(site.id);
      if (!credential || credential.status !== 'verified') {
        summary.skipped += 1;
        continue;
      }
      try {
        await syncCustomerBalanceSite(site.id);
        summary.synced += 1;
      } catch (error) {
        summary.failed += 1;
        console.warn('[customer-balance-sync] site ' + site.id + ' failed: ' + errorMessage(error, 'unknown error'));
      }
    }
    return summary;
  } finally {
    syncAllInFlight = false;
    syncAllLastFinishedAt = Date.now();
  }
}
