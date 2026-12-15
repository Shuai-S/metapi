import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { nowIso } from '../shared/dateTime.js';
import { isRecord, parseJsonSafe, safeJsonStringify } from '../shared/values.js';
import { SiteChannelError } from './siteChannelAdminAdapter.js';

type ChannelRow = typeof schema.siteChannels.$inferSelect;
type LinkRow = typeof schema.siteChannelGroupLinks.$inferSelect;

export type SiteChannelLinkReconcileResult = {
  linked: number;
  suggested: number;
  orphaned: number;
};

export type SiteChannelLinkReferencePrice = {
  input?: number | null;
  output?: number | null;
};

export type ReconcileChannelLinksOptions = {
  /**
   * 可选：上游分组基准价（model → {input,output}）。定价信号需要「分组价 × 倍率」做对比，
   * 本仓库没有持久化的模型价表，所以缺省时定价信号不参与打分（纯本地、不发请求）。
   */
  referencePrices?: Record<string, SiteChannelLinkReferencePrice>;
};

export type SiteChannelLinkCandidate = {
  tokenGroupId: number;
  siteId: number;
  siteName: string;
  siteUrl: string;
  groupValue: string;
  name: string;
  rateMultiplier: number | null;
  models: string[];
  /** 上游账号的 OAuth 平台（只有账号型上游分组才有）。 */
  accountPlatform: string | null;
  /** 上游账号凭据模式：auto/session/apikey。 */
  accountCredentialMode: string | null;
};

type PriceRef = { input: number | null; output: number | null };

type ScoredCandidate = {
  candidate: SiteChannelLinkCandidate;
  score: number;
  matchedBy: string;
  evidence: Record<string, unknown>;
};

type LinkTarget = ScoredCandidate & { status: 'active' | 'suggested' };

const AUTO_THRESHOLD = 70;
const SUGGEST_THRESHOLD = 40;
const PRICE_TOLERANCE = 1e-6;

function toFiniteNumber(value: unknown): number | null {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function modelKey(value: unknown): string {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  const parts = text.split('/');
  return parts[parts.length - 1]?.trim() ?? '';
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  const parsed = parseJsonSafe<unknown>(value);
  return Array.isArray(parsed) ? parsed : [];
}

function channelModels(channel: ChannelRow): string[] {
  return parseJsonArray(channel.models)
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
}

function normalizeName(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/[^0-9a-z\u4e00-\u9fff]+/g, '');
}

function stripSitePrefix(normalizedName: string, siteName: string): string {
  const normalizedSite = normalizeName(siteName);
  if (normalizedSite.length >= 3 && normalizedName.startsWith(normalizedSite)) {
    return normalizedName.slice(normalizedSite.length);
  }
  return normalizedName;
}

/** 名称归一：完全相等 60；互相包含或编辑距离 ≤ 2 → 30。 */
function nameScore(
  channelName: string,
  groupName: string,
  upstreamSiteName: string,
): { score: number; strategy: string; channel: string; group: string } {
  const rawChannel = normalizeName(channelName);
  const rawGroup = normalizeName(groupName);
  const channel = stripSitePrefix(rawChannel, upstreamSiteName);
  const group = stripSitePrefix(rawGroup, upstreamSiteName);
  if (!channel || !group) return { score: 0, strategy: 'empty', channel, group };
  if (channel === group) return { score: 60, strategy: 'exact', channel, group };
  const shorter = channel.length <= group.length ? channel : group;
  const longer = channel.length <= group.length ? group : channel;
  if (shorter.length >= 3 && longer.includes(shorter)) {
    return { score: 30, strategy: 'contains', channel, group };
  }
  if (levenshteinDistance(channel, group) <= 2) {
    return { score: 30, strategy: 'edit-distance', channel, group };
  }
  return { score: 0, strategy: 'mismatch', channel, group };
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) previous[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array<number>(b.length + 1);
    current[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

/** 模型覆盖：Jaccard ≥ 0.9 → 50；≥ 0.6 → 35；> 0 → 15。 */
function modelScore(
  channelModelList: string[],
  groupModels: Set<string>,
): { score: number; jaccard: number; matched: string[] } {
  const channelSet = new Set<string>();
  for (const item of channelModelList) {
    const key = modelKey(item);
    if (key) channelSet.add(key);
  }
  if (!channelSet.size || !groupModels.size) return { score: 0, jaccard: 0, matched: [] };
  const matched: string[] = [];
  for (const model of channelSet) {
    if (groupModels.has(model)) matched.push(model);
  }
  const union = new Set<string>([...channelSet, ...groupModels]);
  const jaccard = union.size ? matched.length / union.size : 0;
  let score = 0;
  if (jaccard >= 0.9) score = 50;
  else if (jaccard >= 0.6) score = 35;
  else if (matched.length > 0) score = 15;
  return { score, jaccard, matched };
}

type PricingEntry = {
  platform: string;
  models: string[];
  inputPrice: number | null;
  outputPrice: number | null;
};

function channelPricing(channel: ChannelRow): PricingEntry[] {
  return parseJsonArray(channel.pricing)
    .filter(isRecord)
    .map((entry) => ({
      platform: String(entry.platform ?? ''),
      models: parseJsonArray(entry.models).map((item) => String(item ?? '').trim()).filter(Boolean),
      inputPrice: toFiniteNumber(entry.inputPrice),
      outputPrice: toFiniteNumber(entry.outputPrice),
    }))
    .filter((entry) => entry.models.length > 0);
}

function pricingKey(platform: string, model: string): string {
  return platform + '::' + model;
}

/** 定价信号：渠道价 == 基准价 × 倍率。基准价优先取 referencePrices，缺省退回本站同模型的最高价。 */
function priceScore(
  pricing: PricingEntry[],
  groupModels: Set<string>,
  multiplier: number,
  referencePrices: Map<string, PriceRef>,
  derivedBaselines: Map<string, PriceRef>,
): { score: number; evidence?: Record<string, unknown> } {
  let best = 0;
  let evidence: Record<string, unknown> | undefined;
  for (const entry of pricing) {
    for (const model of entry.models) {
      const key = modelKey(model);
      if (!key || !groupModels.has(key)) continue;
      const reference = referencePrices.get(key);
      const baseline = reference ?? derivedBaselines.get(pricingKey(entry.platform, key));
      if (!baseline) continue;
      const expectedInput = baseline.input !== null ? baseline.input * multiplier : null;
      const expectedOutput = baseline.output !== null ? baseline.output * multiplier : null;
      const inputOk = priceEquals(entry.inputPrice, expectedInput);
      const outputOk = priceEquals(entry.outputPrice, expectedOutput);
      let score = 0;
      if (inputOk && outputOk) score = 45;
      else if (outputOk) score = 20;
      else if (inputOk) score = 20;
      if (score > best) {
        best = score;
        evidence = {
          model: key,
          platform: entry.platform,
          actualInput: entry.inputPrice,
          actualOutput: entry.outputPrice,
          expectedInput,
          expectedOutput,
          multiplier,
          reference: reference ? 'provided' : 'derived',
        };
      }
    }
  }
  return { score: best, evidence };
}

function priceEquals(actual: number | null, expected: number | null): boolean {
  if (actual === null || expected === null) return false;
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false;
  const scale = Math.max(1, Math.abs(expected));
  return Math.abs(actual - expected) <= PRICE_TOLERANCE * scale;
}

/** 本站同平台同模型的最高价，仅在缺 referencePrices 时作为兜底基准。 */
function buildDerivedBaselines(channels: ChannelRow[]): Map<string, PriceRef> {
  const baselines = new Map<string, PriceRef>();
  for (const channel of channels) {
    for (const entry of channelPricing(channel)) {
      for (const model of entry.models) {
        const key = pricingKey(entry.platform, modelKey(model));
        const current = baselines.get(key) ?? { input: null, output: null };
        baselines.set(key, {
          input: entry.inputPrice !== null && (current.input === null || entry.inputPrice > current.input)
            ? entry.inputPrice
            : current.input,
          output: entry.outputPrice !== null && (current.output === null || entry.outputPrice > current.output)
            ? entry.outputPrice
            : current.output,
        });
      }
    }
  }
  return baselines;
}

/** 映射命中：model_mapping 的来源或目标落在分组模型集内 → 20。 */
function modelMappingPairs(rawValue: unknown): Array<{ from: string; to: string }> {
  const raw = isRecord(rawValue) ? rawValue : parseJsonSafe<unknown>(String(rawValue ?? ''));
  if (!isRecord(raw)) return [];
  const mapping = isRecord(raw.model_mapping)
    ? raw.model_mapping
    : parseJsonSafe<unknown>(typeof raw.model_mapping === 'string' ? raw.model_mapping : '');
  if (!isRecord(mapping)) return [];
  const pairs: Array<{ from: string; to: string }> = [];
  for (const [key, value] of Object.entries(mapping)) {
    if (typeof value === 'string') {
      pairs.push({ from: key, to: value });
      continue;
    }
    if (isRecord(value)) {
      for (const [from, to] of Object.entries(value)) {
        if (typeof to === 'string') pairs.push({ from, to });
      }
    }
  }
  return pairs;
}

function mappingScore(
  channel: ChannelRow,
  groupModels: Set<string>,
): { score: number; hits: string[] } {
  const hits: string[] = [];
  for (const pair of modelMappingPairs(channel.raw)) {
    const fromKey = modelKey(pair.from);
    const toKey = modelKey(pair.to);
    if (groupModels.has(fromKey) || groupModels.has(toKey)) {
      hits.push(pair.from + '->' + pair.to);
      if (hits.length >= 20) break;
    }
  }
  return { score: hits.length ? 20 : 0, hits };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function toPriceRef(value: SiteChannelLinkReferencePrice | undefined): PriceRef | null {
  if (!value) return null;
  const input = toFiniteNumber(value.input);
  const output = toFiniteNumber(value.output);
  if (input === null && output === null) return null;
  return { input, output };
}

function buildReferencePriceMap(
  referencePrices: Record<string, SiteChannelLinkReferencePrice> | undefined,
): Map<string, PriceRef> {
  const map = new Map<string, PriceRef>();
  if (!referencePrices) return map;
  for (const [model, value] of Object.entries(referencePrices)) {
    const key = modelKey(model);
    const ref = toPriceRef(value);
    if (key && ref) map.set(key, ref);
  }
  return map;
}

const PLATFORM_ALIASES: Record<string, string> = {
  anthropic: 'claude',
  'claude-code': 'claude',
  'claude_code': 'claude',
  gpt: 'openai',
  codex: 'openai',
  google: 'gemini',
  'gemini-cli': 'gemini',
  'gemini_cli': 'gemini',
};

function platformKey(value: unknown): string {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  return PLATFORM_ALIASES[text] ?? text;
}

function accountTypeKey(value: unknown): string {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  if (text.includes('apikey') || text.includes('api_key') || text.includes('api-key')) return 'apikey';
  if (text.includes('oauth') || text.includes('session') || text.includes('setup')) return 'oauth';
  return text;
}

function credentialModeToAccountType(value: unknown): string {
  const text = String(value ?? '').trim().toLowerCase();
  if (text === 'apikey') return 'apikey';
  if (text === 'session') return 'oauth';
  return '';
}

/** 账号型资源（sub2api）：分组名 55 / 模型 Jaccard 25·18·8 / 平台 15 / 类型 10。 */
function scoreAccountCandidate(
  channel: ChannelRow,
  candidate: SiteChannelLinkCandidate,
): ScoredCandidate {
  const matchedBy: string[] = [];
  const evidence: Record<string, unknown> = {};
  let score = 0;

  const name = nameScore(String(channel.name ?? ''), candidate.name || candidate.groupValue, candidate.siteName);
  if (name.score > 0) {
    const weighted = name.strategy === 'exact' ? 55 : 30;
    score += weighted;
    matchedBy.push('name');
    evidence.name = { strategy: name.strategy, score: weighted, account: name.channel, group: name.group };
  }

  const groupModels = new Set(candidate.models.map(modelKey).filter(Boolean));
  const models = accountModelScore(channelModels(channel), groupModels);
  if (models.score > 0) {
    score += models.score;
    matchedBy.push('models');
    evidence.models = {
      jaccard: Number(models.jaccard.toFixed(4)),
      matched: models.matched.slice(0, 20),
      matchedCount: models.matched.length,
      groupModelCount: groupModels.size,
    };
  }

  const channelPlatform = platformKey(channel.platform);
  const candidatePlatform = platformKey(candidate.accountPlatform);
  if (channelPlatform && candidatePlatform && channelPlatform === candidatePlatform) {
    score += 15;
    matchedBy.push('platform');
    evidence.platform = { value: channelPlatform };
  }

  const channelType = accountTypeKey(channel.accountType);
  const candidateType = accountTypeKey(credentialModeToAccountType(candidate.accountCredentialMode));
  if (channelType && candidateType && channelType === candidateType) {
    score += 10;
    matchedBy.push('type');
    evidence.type = { value: channelType };
  }

  evidence.score = score;
  evidence.matchedBy = matchedBy;
  return { candidate, score, matchedBy: matchedBy.join('+'), evidence };
}

function accountModelScore(
  channelModelList: string[],
  groupModels: Set<string>,
): { score: number; jaccard: number; matched: string[] } {
  const channelSet = new Set<string>();
  for (const item of channelModelList) {
    const key = modelKey(item);
    if (key) channelSet.add(key);
  }
  if (!channelSet.size || !groupModels.size) return { score: 0, jaccard: 0, matched: [] };
  const matched: string[] = [];
  for (const model of channelSet) {
    if (groupModels.has(model)) matched.push(model);
  }
  const union = new Set<string>([...channelSet, ...groupModels]);
  const jaccard = union.size ? matched.length / union.size : 0;
  let score = 0;
  if (jaccard >= 0.9) score = 25;
  else if (jaccard >= 0.6) score = 18;
  else if (matched.length > 0) score = 8;
  return { score, jaccard, matched };
}

function scoreCandidate(
  channel: ChannelRow,
  ownSiteUrl: string,
  candidate: SiteChannelLinkCandidate,
  referencePrices: Map<string, PriceRef>,
  derivedBaselines: Map<string, PriceRef>,
): ScoredCandidate {
  if (String(channel.entityKind) === 'account') {
    return scoreAccountCandidate(channel, candidate);
  }
  const matchedBy: string[] = [];
  const evidence: Record<string, unknown> = {};
  let score = 0;

  const name = nameScore(String(channel.name ?? ''), candidate.name || candidate.groupValue, candidate.siteName);
  if (name.score > 0) {
    score += name.score;
    matchedBy.push('name');
    evidence.name = { strategy: name.strategy, score: name.score, channel: name.channel, group: name.group };
  }

  const groupModels = new Set(candidate.models.map(modelKey).filter(Boolean));
  const models = modelScore(channelModels(channel), groupModels);
  if (models.score > 0) {
    score += models.score;
    matchedBy.push('models');
    evidence.models = {
      jaccard: Number(models.jaccard.toFixed(4)),
      matched: models.matched.slice(0, 20),
      matchedCount: models.matched.length,
      groupModelCount: groupModels.size,
    };
  }

  const multiplier = toFiniteNumber(candidate.rateMultiplier) ?? 1;
  const pricing = priceScore(channelPricing(channel), groupModels, multiplier, referencePrices, derivedBaselines);
  if (pricing.score > 0) {
    score += pricing.score;
    matchedBy.push('pricing');
    evidence.pricing = { score: pricing.score, ...pricing.evidence };
  }

  const mapping = mappingScore(channel, groupModels);
  if (mapping.score > 0) {
    score += mapping.score;
    matchedBy.push('mapping');
    evidence.mapping = { hits: mapping.hits };
  }

  const ownHost = hostOf(ownSiteUrl);
  const upstreamHost = hostOf(candidate.siteUrl);
  if (ownHost && upstreamHost && ownHost === upstreamHost) {
    score += 10;
    matchedBy.push('domain');
    evidence.domain = { sameDomain: true, host: ownHost };
  }

  evidence.score = score;
  evidence.matchedBy = matchedBy;
  return { candidate, score, matchedBy: matchedBy.join('+'), evidence };
}

const siteReconcileChains = new Map<number, Promise<unknown>>();

/** 单站点串行：同步结束后与手动 reconcile 共用同一条链路，避免并发写同一批 link 行。 */
export async function reconcileChannelLinks(
  siteId: number,
  options: ReconcileChannelLinksOptions = {},
): Promise<SiteChannelLinkReconcileResult> {
  const previous = siteReconcileChains.get(siteId) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() => reconcileChannelLinksInternal(siteId, options));
  const guarded = run.catch(() => undefined);
  siteReconcileChains.set(siteId, guarded);
  try {
    return await run;
  } finally {
    if (siteReconcileChains.get(siteId) === guarded) {
      siteReconcileChains.delete(siteId);
    }
  }
}

async function loadCandidates(): Promise<{
  activeGroupIds: Set<number>;
  candidatesByKey: Map<string, SiteChannelLinkCandidate>;
  aliasToKey: Map<number, string>;
}> {
  const groupRows = await db
    .select({
      tokenGroupId: schema.accountTokenGroups.id,
      siteId: schema.accountTokenGroups.siteId,
      groupValue: schema.accountTokenGroups.groupValue,
      name: schema.accountTokenGroups.name,
      rateMultiplier: schema.accountTokenGroups.rateMultiplier,
      siteName: schema.sites.name,
      siteUrl: schema.sites.url,
      accountPlatform: schema.accounts.oauthProvider,
      accountCredentialMode: schema.accounts.credentialMode,
    })
    .from(schema.accountTokenGroups)
    .innerJoin(schema.sites, eq(schema.sites.id, schema.accountTokenGroups.siteId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.accountTokenGroups.accountId))
    .where(and(eq(schema.sites.role, 'upstream'), eq(schema.accountTokenGroups.status, 'active')))
    .all();

  const groupModelMap = new Map<string, string[]>();
  const siteIds: number[] = Array.from(new Set<number>(groupRows.map((row) => Number(row.siteId))));
  if (siteIds.length > 0) {
    const modelRows = await db
      .select({
        siteId: schema.accountGroupModels.siteId,
        groupValue: schema.accountGroupModels.groupValue,
        models: schema.accountGroupModels.models,
      })
      .from(schema.accountGroupModels)
      .where(inArray(schema.accountGroupModels.siteId, siteIds))
      .all();
    for (const row of modelRows) {
      const key = String(row.siteId) + '::' + String(row.groupValue);
      const merged = groupModelMap.get(key) ?? [];
      for (const model of parseJsonArray(row.models)) {
        const text = String(model ?? '').trim();
        if (text) merged.push(text);
      }
      groupModelMap.set(key, merged);
    }
  }

  const activeGroupIds = new Set<number>();
  const candidatesByKey = new Map<string, SiteChannelLinkCandidate>();
  const aliasToKey = new Map<number, string>();
  for (const row of groupRows) {
    const tokenGroupId = Number(row.tokenGroupId);
    const siteId = Number(row.siteId);
    const key = siteId + '::' + String(row.groupValue ?? '');
    activeGroupIds.add(tokenGroupId);
    aliasToKey.set(tokenGroupId, key);
    const existing = candidatesByKey.get(key);
    if (existing && existing.tokenGroupId <= tokenGroupId) continue;
    candidatesByKey.set(key, {
      tokenGroupId,
      siteId,
      siteName: String(row.siteName ?? ''),
      siteUrl: String(row.siteUrl ?? ''),
      groupValue: String(row.groupValue ?? ''),
      name: String(row.name ?? ''),
      rateMultiplier: toFiniteNumber(row.rateMultiplier),
      models: groupModelMap.get(key) ?? [],
      accountPlatform: row.accountPlatform ? String(row.accountPlatform) : null,
      accountCredentialMode: row.accountCredentialMode ? String(row.accountCredentialMode) : null,
    });
  }
  return { activeGroupIds, candidatesByKey, aliasToKey };
}

function candidateKey(candidate: SiteChannelLinkCandidate): string {
  return candidate.siteId + '::' + candidate.groupValue;
}

function sameLinkValues(
  row: LinkRow,
  target: { status: string; matchedBy: string; evidence: string; confidence: number },
): boolean {
  return (
    row.matchSource === 'auto'
    && String(row.status) === target.status
    && Number(row.confidence ?? 0) === target.confidence
    && String(row.matchedBy ?? '') === target.matchedBy
    && String(row.evidence ?? '') === target.evidence
    && Boolean(row.enabled) === (target.status !== 'orphan')
  );
}

async function upsertAutoLink(
  channelId: number,
  target: LinkTarget,
): Promise<'inserted' | 'updated' | 'unchanged'> {
  const evidence = safeJsonStringify(target.evidence);
  const values = {
    matchSource: 'auto',
    status: target.status,
    confidence: target.score,
    matchedBy: target.matchedBy,
    evidence,
    enabled: target.status === 'active',
    updatedAt: nowIso(),
  };
  const existing = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(
      and(
        eq(schema.siteChannelGroupLinks.siteChannelId, channelId),
        eq(schema.siteChannelGroupLinks.tokenGroupId, target.candidate.tokenGroupId),
      ),
    )
    .get();
  if (!existing) {
    await db
      .insert(schema.siteChannelGroupLinks)
      .values({
        siteChannelId: channelId,
        tokenGroupId: target.candidate.tokenGroupId,
        createdAt: nowIso(),
        ...values,
      })
      .run();
    return 'inserted';
  }
  if (sameLinkValues(existing, {
    status: target.status,
    matchedBy: target.matchedBy,
    evidence,
    confidence: target.score,
  })) {
    return 'unchanged';
  }
  await db
    .update(schema.siteChannelGroupLinks)
    .set(values)
    .where(eq(schema.siteChannelGroupLinks.id, existing.id))
    .run();
  return 'updated';
}

async function markLinkOrphan(link: LinkRow): Promise<boolean> {
  if (String(link.status) === 'orphan') return false;
  await db
    .update(schema.siteChannelGroupLinks)
    .set({ status: 'orphan', enabled: false, updatedAt: nowIso() })
    .where(eq(schema.siteChannelGroupLinks.id, link.id))
    .run();
  return true;
}

async function reconcileChannelLinksInternal(
  siteId: number,
  options: ReconcileChannelLinksOptions,
): Promise<SiteChannelLinkReconcileResult> {
  const ownSite = await db
    .select({ id: schema.sites.id, url: schema.sites.url, name: schema.sites.name })
    .from(schema.sites)
    .where(and(eq(schema.sites.id, siteId), eq(schema.sites.role, 'own')))
    .get();
  if (!ownSite) {
    throw new SiteChannelError('SITE_NOT_OWN', '该站点不是自营站点，无法重算渠道关联', 400);
  }

  const channels = await db
    .select()
    .from(schema.siteChannels)
    .where(eq(schema.siteChannels.siteId, siteId))
    .all();
  const result: SiteChannelLinkReconcileResult = { linked: 0, suggested: 0, orphaned: 0 };
  if (channels.length === 0) return result;

  const { activeGroupIds, candidatesByKey, aliasToKey } = await loadCandidates();
  const candidates = Array.from(candidatesByKey.values());
  const referencePrices = buildReferencePriceMap(options.referencePrices);
  const derivedBaselines = buildDerivedBaselines(channels);

  const channelIds = channels.map((channel) => channel.id);
  const linkRows = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(inArray(schema.siteChannelGroupLinks.siteChannelId, channelIds))
    .all();

  // ① 上游分组消失（status 不再 active）→ link 置 orphan，保留证据不删除。
  for (const link of linkRows) {
    if (activeGroupIds.has(Number(link.tokenGroupId))) continue;
    if (await markLinkOrphan(link)) {
      result.orphaned += 1;
      // 同步内存态，避免第 ③ 步把同一条已置孤儿记录再算一次。
      (link as { status: string }).status = 'orphan';
      (link as { enabled: boolean }).enabled = false;
    }
  }
  // ② 人工关联在上游分组恢复后回到 active（自动关联由每轮目标驱动）。
  for (const link of linkRows) {
    if (String(link.matchSource) !== 'manual') continue;
    if (String(link.status) !== 'orphan') continue;
    if (!activeGroupIds.has(Number(link.tokenGroupId))) continue;
    await db
      .update(schema.siteChannelGroupLinks)
      .set({ status: 'active', enabled: true, updatedAt: nowIso() })
      .where(eq(schema.siteChannelGroupLinks.id, link.id))
      .run();
    (link as { status: string }).status = 'active';
  }

  for (const channel of channels) {
    const channelLinks = linkRows.filter((link) => Number(link.siteChannelId) === Number(channel.id));
    const channelHasManual = channelLinks.some((link) => String(link.matchSource) === 'manual');

    const scored = candidates
      .map((candidate) =>
        scoreCandidate(channel, String(ownSite.url ?? ''), candidate, referencePrices, derivedBaselines),
      )
      .filter((item) => item.score >= SUGGEST_THRESHOLD)
      .sort((a, b) => b.score - a.score);

    const targets: LinkTarget[] = [];
    if (scored.length > 0) {
      const topScore = scored[0].score;
      const topList = scored.filter((item) => item.score === topScore);
      if (topScore >= AUTO_THRESHOLD && topList.length === 1 && !channelHasManual) {
        targets.push({ ...topList[0], status: 'active' });
      } else {
        for (const item of topList) targets.push({ ...item, status: 'suggested' });
      }
    }

    const rowsByKey = new Map<string, LinkRow[]>();
    for (const link of channelLinks) {
      const key = aliasToKey.get(Number(link.tokenGroupId));
      if (!key) continue;
      const bucket = rowsByKey.get(key) ?? [];
      bucket.push(link);
      rowsByKey.set(key, bucket);
    }

    for (const target of targets) {
      const key = candidateKey(target.candidate);
      const rows = rowsByKey.get(key) ?? [];
      // 人工拒绝过的组合永久跳过（含同一上游分组下的其它账号行）。
      if (rows.some((row) => String(row.status) === 'rejected')) continue;
      // 已有人工关联时不再自动新增；同一组合的人工行永不覆盖。
      if (rows.some((row) => String(row.matchSource) === 'manual')) continue;
      const outcome = await upsertAutoLink(Number(channel.id), target);
      if (outcome === 'unchanged') continue;
      if (target.status === 'active') result.linked += 1;
      else result.suggested += 1;
    }

    // ③ 不再成立/不再领先的自动关联 → orphan（保留证据，UI 可清理）。
    const targetKeys = new Set(targets.map((target) => candidateKey(target.candidate)));
    for (const link of channelLinks) {
      if (String(link.matchSource) !== 'auto') continue;
      // 上游分组已消失的 link 已在第 ① 步处理，这里不再重复计数。
      if (!activeGroupIds.has(Number(link.tokenGroupId))) continue;
      const status = String(link.status);
      if (status !== 'active' && status !== 'suggested') continue;
      const key = aliasToKey.get(Number(link.tokenGroupId));
      if (key && targetKeys.has(key)) continue;
      if (await markLinkOrphan(link)) result.orphaned += 1;
    }
  }

  return result;
}
