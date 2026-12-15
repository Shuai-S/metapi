import { errorMessage } from '../../shared/errors.js';
import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../../db/index.js';
import { insertAndGetById } from '../../db/insertHelpers.js';
import { listOAuthProviderDefinitions, type OAuthProviderDefinition } from './providers.js';
import { SITE_ROLE_UPSTREAM, siteRoleCondition } from '../siteScope.js';

function isUniqueConstraintError(error: unknown): boolean {
  if (!error) return false;
  const message = errorMessage(error);
  const normalized = message.toLowerCase();
  return normalized.includes('unique')
    || normalized.includes('duplicate')
    || normalized.includes('constraint failed');
}

async function getNextSiteSortOrder(): Promise<number> {
  const row = await db.select({
    maxSortOrder: sql<number>`COALESCE(MAX(${schema.sites.sortOrder}), -1)`,
  }).from(schema.sites).get();
  return (row?.maxSortOrder ?? -1) + 1;
}

export async function ensureOauthProviderSite(definition: OAuthProviderDefinition) {
  // 设计稿 D11：OAuth 提供方站点是接入的上游站点，查找必须限定 role='upstream'，
  // 免得同 URL 的自营站点被误当成 OAuth 上游站点复用。
  const existing = await db.select().from(schema.sites).where(and(
    eq(schema.sites.platform, definition.site.platform),
    eq(schema.sites.url, definition.site.url),
    siteRoleCondition(SITE_ROLE_UPSTREAM),
  )).get();
  if (existing) return existing;

  try {
    return await insertAndGetById<typeof schema.sites.$inferSelect>({
      table: schema.sites,
      idColumn: schema.sites.id,
      values: {
        name: definition.site.name,
        url: definition.site.url,
        platform: definition.site.platform,
        status: 'active',
        useSystemProxy: false,
        isPinned: false,
        globalWeight: 1,
        role: SITE_ROLE_UPSTREAM,
        sortOrder: await getNextSiteSortOrder(),
      },
      insertErrorMessage: `failed to create oauth provider site: ${definition.site.platform}`,
      loadErrorMessage: `failed to load created oauth provider site: ${definition.site.platform}`,
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const recovered = await db.select().from(schema.sites).where(and(
      eq(schema.sites.platform, definition.site.platform),
      eq(schema.sites.url, definition.site.url),
      siteRoleCondition(SITE_ROLE_UPSTREAM),
    )).get();
    if (recovered) return recovered;
    throw error;
  }
}

export async function ensureOauthProviderSitesExist(): Promise<void> {
  const definitions = listOAuthProviderDefinitions();
  for (const definition of definitions) {
    await ensureOauthProviderSite(definition);
  }
}
