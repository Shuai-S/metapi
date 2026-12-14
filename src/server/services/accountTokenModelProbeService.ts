import { mapWithConcurrency } from '../shared/async.js';
import { getAdapter } from './platforms/index.js';
import { withSiteProxyRequestInit } from './siteProxy.js';

/** 逐个令牌探测模型时使用的伪分组：探测结果本身就是该令牌可用的模型集合。 */
export const TOKEN_MODEL_PROBE_GROUP = '__token_probe__';

const PROBE_TTL_MS = 10 * 60 * 1000;
const PROBE_FAILURE_TTL_MS = 60 * 1000;
const PROBE_TIMEOUT_MS = 12000;
const PROBE_CONCURRENCY = 6;

type ProbeEntry = { expiresAt: number; models: string[] | null };

const probeCache = new Map<string, ProbeEntry>();

/** 测试与手动刷新用：清空探测缓存。 */
export function clearTokenModelProbeCache(): void {
  probeCache.clear();
}

/**
 * 平台是否提供「裸 API key → 可用模型」通道。能力由适配器显式声明
 * （`PlatformAdapter.tokenModelProbe`），这里只做查询，不再维护平台白名单。
 *
 * 令牌本身就是秘钥：声明了该能力的上游会按 key 所属分组返回它真的能调的模型，
 * 比运营侧的定价目录更接近真实可用集，所以模型刷新优先走这条通道。未声明的平台
 * 继续走定价目录，绝不逐行请求上游。
 */
export function supportsTokenModelProbe(platform: string | null | undefined): boolean {
  const normalized = (platform ?? '').trim();
  if (!normalized) return false;
  return getAdapter(normalized)?.tokenModelProbe === true;
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function extractProbeModels(payload: unknown): string[] | null {
  const list = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(list)) return null;
  const models = list
    .map((item) => {
      const value = (item as { id?: unknown } | null)?.id;
      return typeof value === 'string' ? value.trim() : '';
    })
    .filter(Boolean);
  return [...new Set(models)];
}

async function fetchTokenModels(siteUrl: string, token: string): Promise<string[] | null> {
  const trimmed = token.trim();
  if (!trimmed) return null;
  try {
    const url = `${stripTrailingSlashes(siteUrl)}/v1/models`;
    // 站点配了系统代理或自定义请求头时要沿用同一条出口，否则容器直连会 ENOTFOUND。
    const init = await withSiteProxyRequestInit(url, {
      headers: { Authorization: `Bearer ${trimmed}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const response = await fetch(url, init as RequestInit);
    if (!response.ok) return null;
    return extractProbeModels(await response.json());
  } catch {
    return null;
  }
}

export type TokenModelProbeInput = {
  tokenId: number;
  platform: string | null | undefined;
  siteUrl: string;
  token: string;
  /** 令牌分组：同一分组的令牌模型完全一致，用它当缓存键可以把探测次数从「每令牌」降到「每分组」。 */
  group?: string | null;
};

function buildGroupCacheKey(input: Pick<TokenModelProbeInput, 'siteUrl' | 'group'>): string | null {
  const group = (input.group ?? '').trim();
  return group ? `${input.siteUrl}|${group}` : null;
}

function buildTokenCacheKey(input: Pick<TokenModelProbeInput, 'siteUrl' | 'token'>): string {
  return `${input.siteUrl}|${input.token}`;
}

function readCachedModels(input: TokenModelProbeInput, now: number): { hit: boolean; models: string[] | null } {
  const groupKey = buildGroupCacheKey(input);
  if (groupKey) {
    const groupCached = probeCache.get(groupKey);
    if (groupCached && groupCached.expiresAt > now) return { hit: true, models: groupCached.models };
  }
  const cached = probeCache.get(buildTokenCacheKey(input));
  if (cached && cached.expiresAt > now) return { hit: true, models: cached.models };
  return { hit: false, models: null };
}

function writeCachedModels(input: TokenModelProbeInput, models: string[] | null): void {
  const expiresAt = Date.now() + (models && models.length > 0 ? PROBE_TTL_MS : PROBE_FAILURE_TTL_MS);
  // 成功才能按分组共享；失败只记在这一个令牌上，避免一个坏 key 拖累同组其它令牌。
  const groupKey = models && models.length > 0 ? buildGroupCacheKey(input) : null;
  probeCache.set(groupKey ?? buildTokenCacheKey(input), { expiresAt, models });
}

/**
 * 按令牌探测可用模型，命中缓存直接返回；失败按短 TTL 缓存，避免每次翻页都打上游。
 * 返回 null 表示探测不到（平台不支持、上游拒绝或网络失败），调用方按「无模型信息」处理。
 */
export async function probeTokenModelsByTokenId(
  inputs: readonly TokenModelProbeInput[],
): Promise<Map<number, string[] | null>> {
  const result = new Map<number, string[] | null>();
  const pending: TokenModelProbeInput[] = [];
  const seenKeys = new Set<string>();
  const now = Date.now();
  for (const input of inputs) {
    if (!supportsTokenModelProbe(input.platform)) continue;
    const cached = readCachedModels(input, now);
    if (cached.hit) {
      result.set(input.tokenId, cached.models);
      continue;
    }
    // 同站点同分组的令牌只探测一次，其余复用结果。
    const groupKey = buildGroupCacheKey(input);
    if (groupKey) {
      if (seenKeys.has(groupKey)) continue;
      seenKeys.add(groupKey);
    }
    pending.push(input);
  }
  if (pending.length === 0) return result;

  await mapWithConcurrency(pending, PROBE_CONCURRENCY, async (input) => {
    const models = await fetchTokenModels(input.siteUrl, input.token);
    writeCachedModels(input, models);
    result.set(input.tokenId, models);
    // 探测成功时把结果回填给同组其它令牌，省掉重复请求。
    const groupKey = models && models.length > 0 ? buildGroupCacheKey(input) : null;
    if (groupKey) {
      for (const candidate of inputs) {
        if (buildGroupCacheKey(candidate) === groupKey) result.set(candidate.tokenId, models);
      }
    }
    return null;
  });
  return result;
}
