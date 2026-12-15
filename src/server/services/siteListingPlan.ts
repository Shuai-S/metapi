import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ListingAction, ListingCreate, ListingKind } from '../../shared/siteListings.js';
import { isRecord, parseJsonSafe, parseRecordOrEmpty } from '../shared/values.js';
import type { schema } from '../db/index.js';
import { safeSiteResourceUrl, SiteChannelError, type SiteChannelSnapshot } from './siteChannelAdminAdapter.js';
import { resourceLabel, resourceProtocolUrls } from './siteChannelRemote/resourceConfig.js';

const id = z.int().positive();
const label = z.string().trim().min(1).max(200).refine((text) => resourceLabel(text) === text);
const item = label.regex(/^[^,]+$/);
const model = item.regex(/^[^*?]+$/).refine((s) => !['__proto__', 'constructor', 'prototype'].includes(s));
const create = z.strictObject({
  action: z.literal('create'), siteId: id, tokenId: id, tokenRevision: id, name: label,
  groups: z.array(item).min(1).max(100), models: z.array(model).min(1).max(500),
  mapping: z.record(model, model).optional(), channelType: id.optional(), platform: item.optional(),
  priority: z.int().min(0).max(1_000_000).optional(), weight: z.int().min(0).max(10_000).optional(),
  concurrency: id.max(10_000).optional(),
});
const toggle = z.strictObject({ action: z.enum(['enable', 'disable']), siteId: id, siteChannelId: id });
export const listingActionBody = z.union([create, toggle]);

export function requireListing(condition: unknown, message = '配置已变化，请重新预览'): asserts condition {
  if (!condition) throw new SiteChannelError('LISTING_CONFLICT', message, 409);
}

/** 只接受用户能在预览中逐项确认的字段。地址、凭据和远端 ID 均由服务端解析。 */
export function parseListingAction(input: unknown): ListingAction {
  const result = listingActionBody.safeParse(input);
  if (!result.success) throw new SiteChannelError('INVALID_LISTING', '请检查站点、令牌、投放组、模型与操作参数');
  const action = result.data;
  if (action.action === 'create') {
    const { models, groups, mapping = {} } = action;
    requireListing(new Set(groups).size === groups.length && new Set(models).size === models.length, '投放组和模型不能重复');
    for (const [source, target] of Object.entries(mapping)) {
      requireListing(models.includes(source) && (!Object.hasOwn(mapping, target) || mapping[target] === target),
        '仅支持所选模型的直接映射');
    }
  }
  return action;
}

export function isResourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

export function validateCreateOptions(action: ListingCreate, kind: ListingKind) {
  if (kind === 'channel') {
    requireListing([1, 14, 24].includes(action.channelType ?? 1) && !action.platform && action.concurrency == null,
      '不支持此渠道类型或账号参数');
  } else {
    requireListing(['openai', 'anthropic', 'gemini'].includes(action.platform ?? 'openai')
      && action.channelType == null && action.weight == null && action.groups.every(isResourceId),
    '请选择支持的账号平台并指定目标站点的正整数投放组 ID');
  }
}

export function listingDigest(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

type Local = typeof schema.siteChannels.$inferSelect;
type Resource = Local | SiteChannelSnapshot;

/** 只比较公开配置，账号按目标组 ID 比较；账号运行时目录、最近使用时间均不属于配置。 */
export function resourceConfig(resource: Resource) {
  const raw = isRecord(resource.raw) ? resource.raw : parseRecordOrEmpty(typeof resource.raw === 'string' ? resource.raw : null);
  requireListing(raw.is_multi_key === false, '多 Key 或位置不明的资源请在原站操作');
  requireListing(raw.base_url_redacted !== true, '资源地址不可完整确认，请在原站操作');
  requireListing(isRecord(raw.model_mapping), '模型映射不可见，请核对权限并重新同步');
  const mapping = Object.entries(raw.model_mapping).sort(([a], [b]) => a.localeCompare(b));
  const account = resource.entityKind === 'account';
  const local = 'syncState' in resource;
  const groups = account ? raw.group_ids : local ? parseJsonSafe<string[]>(resource.groups) : resource.groups;
  const models = account ? mapping.map(([source]) => source) : local ? parseJsonSafe<string[]>(resource.models) : resource.models;
  requireListing(Array.isArray(groups) && Array.isArray(models), '无法确认资源的投放组或模型');
  return {
    kind: resource.entityKind, externalId: resource.externalId, name: resource.name,
    created: raw.created_time ?? raw.created_at ?? null, baseUrl: safeSiteResourceUrl(raw.base_url),
    groups: groups.map(String).sort(), models: [...models].sort(), mapping,
    protocolUrls: resourceProtocolUrls(raw.api_base_urls),
    type: raw.type ?? null, weight: raw.weight ?? null, priority: resource.priority,
    accountType: resource.accountType, platform: resource.platform, concurrency: resource.concurrency,
    rateMultiplier: resource.rateMultiplier,
  };
}

export function resourceEnabled(resource: Resource): boolean {
  if (resource.entityKind === 'account') {
    requireListing(resource.status === 'enabled' && typeof resource.schedulable === 'boolean'
      && (!resource.cooldownUntil || Date.parse(resource.cooldownUntil) <= Date.now()),
    '账号已受保护、停用或调度状态不明，请在原站核对');
    return resource.schedulable;
  }
  requireListing(resource.status === 'enabled' || resource.status === 'disabled', '渠道受自动保护，请在原站核对');
  return resource.status === 'enabled';
}

export function checkCreation(action: ListingCreate, baseUrl: string, remote: SiteChannelSnapshot) {
  const config = resourceConfig(remote);
  const account = config.kind === 'account';
  const mapping = account
    ? action.models.map((name) => [name, action.mapping && Object.hasOwn(action.mapping, name) ? action.mapping[name] : name])
    : Object.entries(action.mapping ?? {});
  requireListing(config.name === action.name && config.baseUrl === baseUrl && resourceEnabled(remote) === account
    && listingDigest(config.groups) === listingDigest([...action.groups].sort())
    && listingDigest(config.models) === listingDigest([...action.models].sort())
    && listingDigest(config.mapping) === listingDigest(mapping.sort(([a], [b]) => a.localeCompare(b)))
    && config.priority === (action.priority ?? 0));
  if (account) {
    requireListing(config.platform === (action.platform ?? 'openai') && config.accountType === 'apikey'
      && config.concurrency === (action.concurrency ?? 1));
  } else {
    requireListing(config.type === (action.channelType ?? 1) && config.weight === (action.weight ?? 0));
  }
}
