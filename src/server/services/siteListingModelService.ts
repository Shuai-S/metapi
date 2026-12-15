import { and, eq, inArray } from 'drizzle-orm';
import type { ListingComparison, ListingLink, ListingToken } from '../../shared/siteListings.js';
import { db, schema } from '../db/index.js';
import { asIsoDateTime } from '../shared/dateTime.js';
import { asRecordOrEmpty, asStringArray, isRecord, parseJsonSafe, parseRecordOrEmpty } from '../shared/values.js';
import { listAccountGroupModelRecords } from './accountGroupModelService.js';
import { parseAccountTokenModelAllowlist } from './accountTokenModelPolicy.js';
import { modelMapping, resourceLabel } from './siteChannelRemote/resourceConfig.js';

export type ListingModelInput = Pick<ListingToken, 'tokenId' | 'accountId' | 'groupValue'> & {
  modelAllowlist: string | null;
  current: boolean;
};

type Directory = Pick<ListingComparison, 'modelSource' | 'checkedAt' | 'upstreamModels' | 'excluded' | 'note'>;
type Discovery = Pick<typeof schema.tokenModelAvailability.$inferSelect, 'tokenId' | 'modelName' | 'checkedAt'>;
type Snapshot = Pick<typeof schema.siteChannels.$inferSelect, 'models' | 'raw' | 'entityKind' | 'modelsError'>;

function unknownDirectory(note: string): Directory {
  return { modelSource: 'unknown', checkedAt: null, upstreamModels: [], excluded: [], note };
}

/** 逐令牌发现只有行级观测，不能证明目录完整；回退只用同账号同组快照。 */
export async function loadListingModels(tokens: ListingModelInput[]): Promise<Map<number, Directory>> {
  const directories = new Map<number, Directory>();
  if (!tokens.length) return directories;
  const availability = schema.tokenModelAvailability;
  const discovered = new Map<number, Discovery[]>();
  for (let offset = 0; offset < tokens.length; offset += 500) {
    const batch = tokens.slice(offset, offset + 500);
    const rows: Discovery[] = await db.select({
      tokenId: availability.tokenId, modelName: availability.modelName, checkedAt: availability.checkedAt,
    }).from(availability).where(and(
      inArray(availability.tokenId, batch.map((token) => token.tokenId)), eq(availability.available, true),
    )).all();
    for (const row of rows) {
      const bucket = discovered.get(row.tokenId) ?? [];
      bucket.push(row);
      discovered.set(row.tokenId, bucket);
    }
  }
  const groups = await listAccountGroupModelRecords(tokens.map((token) => token.accountId));
  for (const token of tokens) {
    const policy = parseAccountTokenModelAllowlist(token.modelAllowlist);
    if (!token.current || policy.invalid) {
      directories.set(token.tokenId, unknownDirectory(policy.invalid ? '令牌模型白名单配置异常' : '账号身份已变化'));
      continue;
    }
    const direct = discovered.get(token.tokenId) ?? [];
    const group = token.groupValue ? groups.get(token.accountId)?.get(token.groupValue) : undefined;
    const fromToken = direct.length > 0;
    if (!fromToken && (!group?.models.length || !['ready', 'stale'].includes(group.status))) {
      directories.set(token.tokenId, unknownDirectory('没有可参考的模型目录，待刷新'));
      continue;
    }
    const models = fromToken ? direct.map((item) => item.modelName) : group!.models;
    const names = [...new Set(models.map(resourceLabel).filter((name): name is string => !!name))].sort();
    if (!names.length) {
      directories.set(token.tokenId, unknownDirectory('模型目录内容不可用，待刷新'));
      continue;
    }
    const allow = policy.models === null ? null : new Set(policy.models);
    directories.set(token.tokenId, {
      modelSource: fromToken ? 'token' : 'group',
      checkedAt: fromToken
        ? direct.map((item) => asIsoDateTime(item.checkedAt)).filter(Boolean).sort().at(-1) ?? null
        : group!.fetchedAt,
      upstreamModels: allow ? names.filter((name) => allow.has(name)) : names,
      excluded: allow ? names.filter((name) => !allow.has(name)) : [],
      note: fromToken ? '逐令牌发现仅供参考，版本与完整性待刷新确认'
        : group!.status === 'stale' ? '分组推算，目录待刷新' : '分组推算，仅供参考',
    });
  }
  return directories;
}

/** 显式别名可多对一；动态规则和循环不能推出目标或上游缺口。 */
function resolveTarget(local: string, mapping: Record<string, unknown>): string | null {
  const seen = new Set<string>();
  let name = local;
  while (name && !seen.has(name) && !/[*?$]/.test(name)) {
    seen.add(name);
    if (!Object.hasOwn(mapping, name)) return name;
    const target = mapping[name];
    if (typeof target !== 'string') return null;
    if (target === name) return name;
    name = target.trim();
  }
  return null;
}

export function compareListingDirectory(channel: Snapshot, source: ListingLink, directory?: Directory): ListingComparison {
  const raw = parseRecordOrEmpty(channel.raw);
  // 旧快照可能保存字符串映射或嵌套配置，只允许经适配器校验的模型 ID。
  const rules = raw.model_mapping ?? asRecordOrEmpty(raw.credentials).model_mapping;
  const parsed = typeof rules === 'string' ? parseJsonSafe<unknown>(rules) : rules;
  const mapping = modelMapping(parsed);
  const invalid = !!rules && (!isRecord(parsed) || Object.keys(mapping).length !== Object.keys(parsed).length);
  const shared = raw.is_multi_key === true || asRecordOrEmpty(raw.channel_info).is_multi_key === true;
  const localNames = asStringArray(parseJsonSafe(channel.models)) ?? [];
  const local = [...new Set(localNames.filter((name) => resourceLabel(name) === name))];
  const catalog = source.stale || !directory ? unknownDirectory('来源或快照已变化，待核对') : directory;
  const models = new Set(catalog.upstreamModels);
  const hasDynamic = Object.keys(mapping).some((key) => /[*?$]/.test(key));
  const rows = local.map((name): ListingComparison['rows'][number] => {
    const target = invalid || (hasDynamic && !Object.hasOwn(mapping, name)) ? null : resolveTarget(name, mapping);
    if (!target || catalog.modelSource === 'unknown' || channel.modelsError) return { local: name, target, status: 'unknown' };
    return { local: name, target, status: models.has(target) ? 'matched' : 'review' };
  });
  const mapped = new Set(rows.map((row) => row.target));
  const uncertain = hasDynamic || !rows.length || localNames.some((name) => !resourceLabel(name))
    || rows.some((row) => row.status === 'unknown');
  const account = channel.entityKind === 'account';
  return {
    tokenId: source.tokenId, tokenName: source.tokenName, source: source.source, stale: source.stale, ...catalog,
    rows, extra: uncertain || shared ? [] : catalog.upstreamModels.filter((name) => !mapped.has(name)),
    note: [source.source === 'manual' ? '人工登记，未核验' : '投放回执，当前值未核验',
      account && '账号目录不代表实际白名单', shared && '多 Key 位置覆盖未知', invalid && '映射待核对',
      channel.modelsError && '本站模型刷新失败', catalog.note].filter(Boolean).join('；'),
  };
}
