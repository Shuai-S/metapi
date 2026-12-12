import { mapWithConcurrency } from '../shared/async.js';
import { withSiteProxyRequestInit } from './siteProxy.js';

/** 逐个令牌探测模型时使用的伪分组：探测结果本身就是该令牌可用的模型集合。 */
export const TOKEN_MODEL_PROBE_GROUP = '__token_probe__';

const PROBE_TTL_MS = 10 * 60 * 1000;
const PROBE_FAILURE_TTL_MS = 60 * 1000;
const PROBE_TIMEOUT_MS = 12000;
const PROBE_CONCURRENCY = 6;

/**
 * 只有缺少定价接口的平台才需要逐个令牌探测：sub2api 没有 /api/pricing（404），
 * 但它的 /api/v1/models 会按 key 所属分组返回可用模型，这是唯一能拿到
 * 「该令牌能用哪些模型」的通道。其它平台继续走定价目录，绝不逐行请求。
 */
const PROBE_PLATFORMS = new Set(['sub2api']);

type ProbeEntry = { expiresAt: number; models: string[] | null };

const probeCache = new Map<string, ProbeEntry>();

/** 测试与手动刷新用：清空探测缓存。 */
export function clearTokenModelProbeCache(): void {
  probeCache.clear();
}

export function supportsTokenModelProbe(platform: string | null | undefined): boolean {
  return PROBE_PLATFORMS.has((platform ?? '').trim().toLowerCase());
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
};

/**
 * 按令牌探测可用模型，命中缓存直接返回；失败按短 TTL 缓存，避免每次翻页都打上游。
 * 返回 null 表示探测不到（平台不支持、上游拒绝或网络失败），调用方按「无模型信息」处理。
 */
export async function probeTokenModelsByTokenId(
  inputs: readonly TokenModelProbeInput[],
): Promise<Map<number, string[] | null>> {
  const result = new Map<number, string[] | null>();
  const pending: TokenModelProbeInput[] = [];
  const now = Date.now();
  for (const input of inputs) {
    if (!supportsTokenModelProbe(input.platform)) continue;
    const cached = probeCache.get(`${input.siteUrl}|${input.token}`);
    if (cached && cached.expiresAt > now) {
      result.set(input.tokenId, cached.models);
      continue;
    }
    pending.push(input);
  }
  if (pending.length === 0) return result;

  await mapWithConcurrency(pending, PROBE_CONCURRENCY, async (input) => {
    const models = await fetchTokenModels(input.siteUrl, input.token);
    probeCache.set(`${input.siteUrl}|${input.token}`, {
      expiresAt: Date.now() + (models ? PROBE_TTL_MS : PROBE_FAILURE_TTL_MS),
      models,
    });
    result.set(input.tokenId, models);
    return null;
  });
  return result;
}
