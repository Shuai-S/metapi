import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';

/**
 * 站点作用域守卫（设计稿 D11：docs/plans/2026-12-15-upstream-rename-and-site-channels.md §5.3）。
 *
 * sites.role 把站点分成两类：
 * - 'upstream'：从别处接入的上游站点（历史站点全部属于这一类，缺省值也是它）；
 * - 'own'：本站/自营站点，由本站自己运营，渠道数据来自站点侧管理接口。
 *
 * 站点级的调度、批量刷新、探测、公告抓取等遍历入口只应该处理上游站点；
 * 自营站点的渠道同步走 siteChannel* 服务，不要混进上游侧统计与调度。
 */
export const SITE_ROLE_UPSTREAM = 'upstream';
export const SITE_ROLE_OWN = 'own';

export type SiteRole = typeof SITE_ROLE_UPSTREAM | typeof SITE_ROLE_OWN;
export const SITE_ROLE_VALUES: readonly SiteRole[] = [SITE_ROLE_UPSTREAM, SITE_ROLE_OWN];

/** 列表/查询用的角色过滤：'all' 表示不按 role 过滤。 */
export type SiteRoleFilter = SiteRole | 'all';

export type SiteScopeErrorCode = 'SITE_NOT_FOUND' | 'SITE_NOT_UPSTREAM' | 'SITE_NOT_OWN';

export class SiteScopeError extends Error {
  readonly code: SiteScopeErrorCode;
  readonly siteId: number;

  constructor(code: SiteScopeErrorCode, siteId: number, message: string) {
    super(message);
    this.name = 'SiteScopeError';
    this.code = code;
    this.siteId = siteId;
  }
}

export type SiteRow = typeof schema.sites.$inferSelect;

export function isSiteRole(value: unknown): value is SiteRole {
  if (typeof value !== 'string') return false;
  return (SITE_ROLE_VALUES as readonly string[]).includes(value.trim().toLowerCase());
}

/** 缺省/脏值一律回落 upstream：老库与老备份里没有 role 的站点都是「接入的上游站点」。 */
export function normalizeSiteRole(value: unknown): SiteRole {
  if (typeof value === 'string' && isSiteRole(value)) return value.trim().toLowerCase() as SiteRole;
  return SITE_ROLE_UPSTREAM;
}

/**
 * 解析列表接口的 ?role= 过滤值，默认 'upstream'（保持既有 UI 只看到上游站点的行为）。
 * 非法值同样回落 upstream，而不是 400，避免前端旧参数把列表打挂。
 */
export function parseSiteRoleFilter(value: unknown): SiteRoleFilter {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'all') return 'all';
    if (isSiteRole(normalized)) return normalized;
  }
  return SITE_ROLE_UPSTREAM;
}

export function isUpstreamSite(site: { role?: string | null } | null | undefined): boolean {
  return normalizeSiteRole(site?.role) === SITE_ROLE_UPSTREAM;
}

export function isOwnSite(site: { role?: string | null } | null | undefined): boolean {
  return normalizeSiteRole(site?.role) === SITE_ROLE_OWN;
}

/** 供 SQL where 复用的 role 条件；用 coalesce 兼容 role 仍为 NULL 的旧行。 */
export function siteRoleCondition(role: SiteRole) {
  return sql`coalesce(${schema.sites.role}, ${SITE_ROLE_UPSTREAM}) = ${role}`;
}

async function loadSiteRow(siteId: number): Promise<SiteRow | undefined> {
  return await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
}

function scopeError(code: SiteScopeErrorCode, siteId: number, message: string): SiteScopeError {
  return new SiteScopeError(code, siteId, message);
}

/** 要求目标是上游站点；找不到或 role 不符时抛 SiteScopeError。 */
export async function requireUpstreamSite(siteId: number): Promise<SiteRow> {
  const site = await loadSiteRow(siteId);
  if (!site) throw scopeError('SITE_NOT_FOUND', siteId, `站点 ${siteId} 不存在`);
  if (!isUpstreamSite(site)) {
    throw scopeError(
      'SITE_NOT_UPSTREAM',
      siteId,
      `站点 ${siteId} 的 role 是 ${normalizeSiteRole(site.role)}，该操作只允许上游站点（role='upstream'）`,
    );
  }
  return site;
}

/** 要求目标是自营站点；找不到或 role 不符时抛 SiteScopeError。 */
export async function requireOwnSite(siteId: number): Promise<SiteRow> {
  const site = await loadSiteRow(siteId);
  if (!site) throw scopeError('SITE_NOT_FOUND', siteId, `站点 ${siteId} 不存在`);
  if (!isOwnSite(site)) {
    throw scopeError(
      'SITE_NOT_OWN',
      siteId,
      `站点 ${siteId} 的 role 是 ${normalizeSiteRole(site.role)}，该操作只允许自营站点（role='own'）`,
    );
  }
  return site;
}

/** 上游站点 id 列表，供站点级批量入口做过滤。 */
export async function listUpstreamSiteIds(): Promise<number[]> {
  const rows = await db.select({ id: schema.sites.id })
    .from(schema.sites)
    .where(siteRoleCondition(SITE_ROLE_UPSTREAM))
    .all();
  return rows.map((row) => row.id);
}
