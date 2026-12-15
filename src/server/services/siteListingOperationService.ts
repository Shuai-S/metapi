import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ListingAction, ListingCreate, ListingKind, ListingPreview, ListingResult, ListingToggle } from '../../shared/siteListings.js';
import { stripTrailingSlashes } from '../../shared/urlNormalization.js';
import { db, schema } from '../db/index.js';
import { nowIso } from '../shared/dateTime.js';
import { parseRecordOrEmpty } from '../shared/values.js';
import { isAccountTokenCurrentIdentity, parseAccountTokenModelAllowlist } from './accountTokenModelPolicy.js';
import { isUsableAccountToken } from './accountTokenService.js';
import { selectSiteApiEndpointTarget } from './siteApiEndpointService.js';
import { safeSiteResourceUrl, SiteChannelError, SiteChannelUpstreamError, type SiteChannelSnapshot } from './siteChannelAdminAdapter.js';
import { getOwnSiteOrThrow, getSiteCredentialRow, requireSiteChannelAdminSession, type SiteChannelAdminSession } from './siteChannelCredentialService.js';
import { persistSiteChannelResource } from './siteChannelSyncService.js';
import { checkCreation, isResourceId, listingDigest, parseListingAction, requireListing, resourceConfig, resourceEnabled, validateCreateOptions } from './siteListingPlan.js';
import { getListingInventory } from './siteListingQueryService.js';

const { siteTokenListings: listings, siteListingOperations: operations, siteChannels: channels } = schema;
const PLAN_MS = 5 * 60_000;
const MAX_PLANS = 500;
type Plan = { action: ListingAction; scope: string; revision: string; expires: number };
const plans = new Map<string, Plan>();

/** 不缓存会话、凭据、上游响应或上游密钥。每次远端操作都从本站 ID 重新建立授权。 */
async function targetScope(siteId: number) {
  const site = await getOwnSiteOrThrow(siteId);
  const credential = await getSiteCredentialRow(siteId);
  requireListing(site.status === 'active' && credential?.status === 'verified', '请先启用自营站点并验证管理凭据');
  const siteUrl = safeSiteResourceUrl(site.url);
  requireListing(siteUrl && siteUrl === stripTrailingSlashes(site.url), '请先核对目标站点地址');
  return listingDigest([site.id, site.name, site.url, site.platform, site.updatedAt, credential.id, credential.authKind,
    credential.scopes, credential.capabilities, credential.updatedAt]);
}

async function verifyScope(siteId: number, scope: string) {
  requireListing(scope === await targetScope(siteId), '站点或管理权限已变化，请重新预览');
}

/** 预览与按对象启停只读取来源元数据。令牌值仅在创建预留成功后读取。 */
async function currentSource(tokenId: number, tokenRevision: number) {
  const { accountTokens: tokens, accounts, sites } = schema;
  const row = await db.select({
    token: { accountId: tokens.accountId, accountIdentityRevision: tokens.accountIdentityRevision,
      identityStatus: tokens.identityStatus, modelAllowlist: tokens.modelAllowlist,
      groupRefId: tokens.groupRefId, tokenGroup: tokens.tokenGroup },
    owner: { id: accounts.id, identityRevision: accounts.identityRevision },
    upstream: { id: sites.id, url: sites.url, platform: sites.platform },
  }).from(tokens).innerJoin(accounts, eq(tokens.accountId, accounts.id)).innerJoin(sites, eq(accounts.siteId, sites.id))
    .where(and(eq(tokens.id, tokenId), eq(tokens.revision, tokenRevision), eq(tokens.identityStatus, 'active'),
      eq(sites.role, 'upstream'))).get();
  requireListing(row && isAccountTokenCurrentIdentity(row.token, row.owner), '上游令牌或账号身份已变化，请刷新库存');
  return row;
}

async function createInfo(action: ListingCreate, kind: ListingKind) {
  validateCreateOptions(action, kind);
  const { siteId, tokenId, tokenRevision } = action;
  const existing = await db.select({ id: listings.id }).from(listings).where(and(
    eq(listings.siteId, siteId), eq(listings.tokenId, tokenId), eq(listings.tokenRevision, tokenRevision),
    inArray(listings.state, ['pending', 'bound']),
  )).get();
  requireListing(!existing, '此版本已有投放、人工登记或未决操作，请核对记录');
  const { items: [item] } = await getListingInventory({ siteId, tokenId });
  const { token, upstream, owner } = await currentSource(tokenId, tokenRevision);
  requireListing(item?.usable && item.tokenId === tokenId && item.tokenRevision === tokenRevision
    && item.accountId === owner.id && item.upstreamSiteId === upstream.id, '请刷新库存后选择可用令牌');
  const endpoint = await selectSiteApiEndpointTarget(upstream as typeof schema.sites.$inferSelect);
  const baseUrl = endpoint?.baseUrl;
  requireListing(baseUrl && baseUrl === safeSiteResourceUrl(baseUrl) && baseUrl === item.upstreamUrl
    && baseUrl === stripTrailingSlashes(endpoint.endpoint?.url ?? upstream.url), '请检查上游 API 地址或启用可用端点');
  const policy = parseAccountTokenModelAllowlist(token.modelAllowlist);
  const models = action.models.map((name) => action.mapping && Object.hasOwn(action.mapping, name) ? action.mapping[name] : name);
  requireListing(!policy.invalid && models.every((name) => policy.models === null || policy.models.includes(name)),
    '实际请求的模型不符合令牌白名单');
  const warnings = [
    '无投放记录不能排除原站已有相同 Key，请确认重复风险。',
    kind === 'channel' ? '新渠道将停用创建，请核对后单独启用。' : '新账号创建后即可能接收流量，请确认立即投放。',
  ];
  if (models.some((name) => !item.models.includes(name))) warnings.push('部分模型没有目录依据，请确认上游支持。');
  const revision = listingDigest([owner.id, owner.identityRevision, tokenRevision, token.groupRefId, token.tokenGroup,
    token.modelAllowlist, upstream.id, upstream.platform, upstream.url, endpoint.endpointId, baseUrl, item.models, item.modelSource]);
  return { revision, baseUrl, warnings, accountId: owner.id, accountIdentityRevision: owner.identityRevision, upstreamId: upstream.id };
}

type Position = { siteId: number; entityKind: ListingKind; externalId: string };
function atPosition(table: typeof operations | typeof listings | typeof channels, position: Position) {
  return and(eq(table.siteId, position.siteId), eq(table.entityKind, position.entityKind), eq(table.externalId, position.externalId));
}

async function lastOperation(position: Position, database = db) {
  const last = await database.select().from(operations).where(and(atPosition(operations, position),
    inArray(operations.action, ['create', 'enable', 'disable']), inArray(operations.status, ['pending', 'succeeded']),
  )).orderBy(desc(operations.id)).limit(1).get();
  requireListing(last?.status !== 'pending', '此对象有未决操作，请先核对原站');
  return last;
}

async function readResource(session: SiteChannelAdminSession, position: Position) {
  let resource: SiteChannelSnapshot;
  try {
    resource = await session.adapter.getResource!(session, position.externalId);
  } catch {
    throw new SiteChannelError('LISTING_READ_FAILED', '无法复查目标资源，请核对原站权限与状态', 409);
  }
  requireListing(resource.entityKind === position.entityKind && resource.externalId === position.externalId, '远端资源身份不一致');
  return resource;
}

function configRevision(siteUrl: string, resource: SiteChannelSnapshot) {
  return listingDigest([siteUrl, resourceConfig(resource)]);
}

async function toggleInfo(action: ListingToggle, session: SiteChannelAdminSession) {
  const { siteId, siteChannelId } = action;
  const row = await db.select().from(channels).where(and(eq(channels.id, siteChannelId), eq(channels.siteId, siteId),
    eq(channels.entityKind, session.adapter.entityKind), eq(channels.syncState, 'present'))).get();
  requireListing(row && isResourceId(row.externalId), '资源不属于该站点或已经缺失');
  const position = { siteId, entityKind: session.adapter.entityKind, externalId: row.externalId };
  const expected = resourceConfig(row);
  const remote = await readResource(session, position);
  const config = resourceConfig(remote);
  const enabled = resourceEnabled(remote);
  requireListing(listingDigest(config) === listingDigest(expected) && enabled === resourceEnabled(row),
    '原站与本地快照不一致，请重新同步');
  requireListing(enabled === (action.action === 'disable'), '资源已处于目标状态');
  // 等待远端复读期间，来源可能被停用、换号或解除登记。以复读后的本地状态为准。
  const bindings = await db.select().from(listings).where(and(atPosition(listings, position), inArray(listings.state, ['bound', 'pending']))).all();
  requireListing(bindings.length <= 1, '资源有来源冲突，请先核对');
  const binding = bindings[0];
  if (binding) {
    requireListing(binding.state === 'bound' && binding.siteUrl === session.site.url, '资源有未决操作或站点已变更');
    const { owner } = await currentSource(binding.tokenId, binding.tokenRevision);
    requireListing(binding.accountIdentityRevision === owner.identityRevision, '上游身份已变化');
    // 禁用来源后仍可停用指定资源；恢复可能重新接流量，必须检查来源可用性。
    if (action.action === 'enable') {
      const { items: [item] } = await getListingInventory({ siteId, tokenId: binding.tokenId });
      requireListing(item?.usable && item.tokenRevision === binding.tokenRevision && item.accountId === owner.id,
        '上游令牌已不可用，请先核对来源');
      if (binding.source === 'receipt') {
        requireListing(item.upstreamUrl === expected.baseUrl, '上游地址已变更，请先核对');
      }
    }
  }
  const last = await lastOperation(position);
  const digest = configRevision(session.site.url, remote);
  const audit = parseRecordOrEmpty(last?.message);
  if (action.action === 'enable') {
    requireListing((last?.action === 'disable' || (last?.action === 'create' && binding?.operationId === last.operationId))
      && audit.config === digest && audit.enabled === false, '仅能恢复由 Metapi 明确停用且配置未变的资源');
  }
  if (binding?.source === 'receipt') {
    requireListing(audit.config === digest, '自建资源可见配置已变更，请先核对');
  }
  const revision = listingDigest([digest, last?.operationId, enabled, binding?.operationId, row.id, remote.upstreamUpdatedAt]);
  return { position, revision, digest, config, lastId: last?.operationId };
}

async function authorizedSession(action: ListingAction) {
  const session = await requireSiteChannelAdminSession(action.siteId);
  const { adapter } = session;
  requireListing(adapter.getResource && (action.action === 'create' ? adapter.createResource : adapter.setResourceEnabled),
    '当前站点不支持此操作');
  return session;
}

export async function previewListing(input: ListingAction): Promise<ListingPreview> {
  const action = parseListingAction(input);
  const scope = await targetScope(action.siteId);
  const session = await authorizedSession(action);
  const warnings = ['当前 Key 不可复核；原站不支持条件写入，操作期间请勿并发修改。'];
  let revision: string;
  let details: Pick<ListingPreview, 'resourceName' | 'baseUrl' | 'models' | 'groups'>;
  if (action.action === 'create') {
    const info = await createInfo(action, session.adapter.entityKind);
    revision = info.revision;
    warnings.push(...info.warnings);
    details = { resourceName: action.name, baseUrl: info.baseUrl, models: action.models, groups: action.groups };
  } else {
    const info = await toggleInfo(action, session);
    revision = info.revision;
    const { name, baseUrl, models, groups, externalId } = info.config;
    details = { resourceName: `${name} #${externalId}`, baseUrl, models, groups };
    warnings.push('本操作影响该资源的全部投放组和模型。');
  }
  await verifyScope(action.siteId, scope);
  const now = Date.now();
  for (const [key, plan] of plans) if (plan.expires <= now) plans.delete(key);
  requireListing(plans.size < MAX_PLANS, '预览过多，请稍后再试');
  const planId = randomUUID();
  const expires = now + PLAN_MS;
  plans.set(planId, { action: structuredClone(action), revision, scope, expires });
  return { action, planId, siteName: session.site.name, warnings, ...details, expiresAt: new Date(expires).toISOString() };
}

async function reserveCreation(operationId: string, action: ListingCreate, session: SiteChannelAdminSession, info: Awaited<ReturnType<typeof createInfo>>) {
  const { siteId, tokenId, tokenRevision } = action;
  const target = { operationId, siteId, entityKind: session.adapter.entityKind, tokenId };
  try {
    return await db.transaction(async (tx) => {
      await tx.insert(listings).values({
        ...target, siteUrl: session.site.url, tokenRevision, accountIdentityRevision: info.accountIdentityRevision,
        source: 'receipt', state: 'pending', reservationKey: `${siteId}:${tokenId}:${tokenRevision}`,
      }).run();
      await tx.insert(operations).values({ ...target, action: 'create', status: 'pending',
        message: JSON.stringify({ revision: info.revision, config: listingDigest(action) }) }).run();
      const { accountTokens: tokens, accounts, sites } = schema;
      const source = await tx.select({ token: tokens }).from(tokens)
        .innerJoin(accounts, eq(tokens.accountId, accounts.id)).innerJoin(sites, eq(accounts.siteId, sites.id))
        .where(and(eq(tokens.id, tokenId), eq(tokens.revision, tokenRevision), eq(tokens.identityStatus, 'active'),
          eq(tokens.accountIdentityRevision, info.accountIdentityRevision), eq(tokens.valueStatus, 'ready'),
          eq(accounts.id, info.accountId), eq(accounts.identityRevision, info.accountIdentityRevision),
          eq(accounts.status, 'active'), eq(sites.id, info.upstreamId), eq(sites.role, 'upstream'), eq(sites.status, 'active'))).get();
      requireListing(source && isUsableAccountToken(source.token) && source.token.token && !/\s/.test(source.token.token));
      return source.token.token;
    });
  } catch {
    throw new SiteChannelError('LISTING_RESERVATION_FAILED', '预留失败，请检查并发投放或已有登记', 409);
  }
}

async function reserveToggle(operationId: string, action: ListingToggle, info: Awaited<ReturnType<typeof toggleInfo>>) {
  await db.transaction(async (tx) => {
    // 先锁同一行再检查操作历史，防止两个有效预览同时修改同一对象。
    await tx.update(channels).set({ updatedAt: sql`${channels.updatedAt}` }).where(eq(channels.id, action.siteChannelId)).run();
    const last = await lastOperation(info.position, tx);
    requireListing(last?.operationId === info.lastId);
    await tx.insert(operations).values({ ...info.position, operationId, action: action.action, status: 'pending',
      message: JSON.stringify({ config: info.digest }) }).run();
  });
}

/** 先保存唯一回执，再回读。即便回读失败或进程退出，也可按目标 ID 对账。 */
async function saveReceipt(operationId: string, target: Position) {
  await db.transaction(async (tx) => {
    // 与人工登记使用同一站点行锁，避免不同令牌并发收到同一对象 ID。
    const { sites } = schema;
    await tx.update(sites).set({ sortOrder: sql`${sites.sortOrder}` }).where(eq(sites.id, target.siteId)).run();
    const existing = await tx.select({ id: channels.id }).from(channels).where(atPosition(channels, target)).get();
    const other = await tx.select({ id: listings.id }).from(listings).where(atPosition(listings, target)).get();
    requireListing(!existing && !other, '回执 ID 与现有对象冲突');
    const result = await tx.update(listings).set({ externalId: target.externalId, updatedAt: nowIso() })
      .where(and(eq(listings.operationId, operationId), eq(listings.state, 'pending'))).run();
    requireListing(result.changes === 1);
    await tx.update(operations).set({ externalId: target.externalId, updatedAt: nowIso() })
      .where(eq(operations.operationId, operationId)).run();
  });
}

async function finish(operationId: string, action: ListingAction, status: 'succeeded' | 'failed', message: string) {
  const updatedAt = nowIso();
  await db.transaction(async (tx) => {
    if (action.action === 'create') {
      const result = await tx.update(listings).set({ updatedAt, ...(status === 'succeeded'
        ? { state: 'bound' as const } : { state: 'failed' as const, reservationKey: null }) })
        .where(and(eq(listings.operationId, operationId), eq(listings.state, 'pending'))).run();
      requireListing(result.changes === 1);
    }
    await tx.update(operations).set({ status, message, updatedAt }).where(eq(operations.operationId, operationId)).run();
  });
}

export async function executeListing(planId: string): Promise<ListingResult> {
  const plan = plans.get(planId);
  plans.delete(planId);
  requireListing(plan && Date.now() < plan.expires, '预览已失效或已执行，请重新预览');
  const { action, scope, revision } = plan;
  const { siteId } = action;
  await verifyScope(siteId, scope);
  const session = await authorizedSession(action);
  await verifyScope(siteId, scope);
  const { adapter } = session;
  const operationId = randomUUID();
  const entityKind = adapter.entityKind;
  let externalId: string | null = null;
  let write: () => Promise<string>;
  let check: (remote: SiteChannelSnapshot) => void;
  if (action.action === 'create') {
    try {
      await adapter.verifyCredential(session);
    } catch {
      throw new SiteChannelError('LISTING_READ_FAILED', '请核对目标站点的管理权限', 409);
    }
    const info = await createInfo(action, entityKind);
    requireListing(info.revision === revision);
    await verifyScope(siteId, scope);
    requireListing(Date.now() < plan.expires, '预览已过期，请重新预览');
    const token = await reserveCreation(operationId, action, session, info);
    write = async () => (await adapter.createResource!(session, { ...action, token, baseUrl: info.baseUrl, operationId })).externalId;
    check = (remote) => checkCreation(action, info.baseUrl, remote);
  } else {
    const info = await toggleInfo(action, session);
    requireListing(info.revision === revision);
    await verifyScope(siteId, scope);
    requireListing(Date.now() < plan.expires, '预览已过期，请重新预览');
    await reserveToggle(operationId, action, info);
    externalId = info.position.externalId;
    const enabled = action.action === 'enable';
    write = async () => {
      await adapter.setResourceEnabled!(session, info.position.externalId, enabled);
      return info.position.externalId;
    };
    check = (remote) => requireListing(resourceEnabled(remote) === enabled && configRevision(session.site.url, remote) === info.digest);
  }

  let acknowledged = false;
  try {
    const id = await write();
    acknowledged = true;
    requireListing(isResourceId(id));
    const position = { siteId, entityKind, externalId: id };
    if (action.action === 'create') await saveReceipt(operationId, position);
    externalId = id;
    await verifyScope(siteId, scope);
    const remote = await readResource(session, position);
    check(remote);
    await verifyScope(siteId, scope);
    await persistSiteChannelResource(siteId, remote);
    await verifyScope(siteId, scope);
    await finish(operationId, action, 'succeeded', JSON.stringify({
      config: configRevision(session.site.url, remote), enabled: resourceEnabled(remote),
    }));
    return { status: 'succeeded', externalId, message: '已回读并确认可见配置和开关，当前 Key 未复核' };
  } catch (error) {
    // 只在明确拒绝写请求时释放。回读的 401/403、超时、ID 缺失、持久化中断都不能重试。
    if (!acknowledged && error instanceof SiteChannelUpstreamError
      && (error.kind === 'unauthorized' || error.kind === 'insufficient_permission')) {
      const message = '原站拒绝操作，请检查管理权限';
      await finish(operationId, action, 'failed', message);
      return { status: 'failed', message, externalId };
    }
    return { status: 'pending', externalId, message: '结果待核对，请先在原站确认，切勿重复提交' };
  }
}
