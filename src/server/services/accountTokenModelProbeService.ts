import { mapWithConcurrency } from '../shared/async.js';
import { summarizeError } from '../shared/errors.js';
import { getAdapter } from './platforms/index.js';
import { withSiteProxyRequestInit } from './siteProxy.js';

/** 逐个令牌探测模型时使用的伪分组：探测结果本身就是该令牌可用的模型集合。 */
export const TOKEN_MODEL_PROBE_GROUP = '__token_probe__';

const PROBE_TTL_MS = 10 * 60 * 1000;
const PROBE_FAILURE_TTL_MS = 60 * 1000;
const PROBE_TIMEOUT_MS = 12000;
const PROBE_CONCURRENCY = 6;
/** 失败原因里保留的响应片段长度：够看清上游错误码，又不至于把整页 HTML 写进数据库。 */
const PROBE_FAILURE_DETAIL_MAX = 200;

/**
 * 一次探测的结果。失败时带上可读原因（上游状态码 + 响应片段，例如
 * 「HTTP 403：INSUFFICIENT_BALANCE」），它会被写进 `account_group_models.error_message`，
 * 页面才能区分「分组没有模型」和「令牌额度不足／被封禁」。
 */
export type TokenModelProbeOutcome = {
  models: string[] | null;
  errorMessage: string | null;
};

type ProbeEntry = TokenModelProbeOutcome & { expiresAt: number };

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

/** 响应片段去掉令牌本身与常见秘钥形状，再压平空白、按上限截断。 */
function sanitizeProbeDetail(raw: string, token: string): string {
  let detail = raw.replace(/\s+/g, ' ').trim();
  const secret = token.trim();
  if (secret.length >= 4) detail = detail.split(secret).join('[redacted]');
  detail = detail
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, 'sk-[redacted]');
  return detail.length > PROBE_FAILURE_DETAIL_MAX
    ? `${detail.slice(0, PROBE_FAILURE_DETAIL_MAX - 1)}…`
    : detail;
}

/** 从上游错误体里挖出最像「错误码」的字段：new-api 系在 error.code，部分站点在 data.code。 */
function readFailureCode(payload: unknown, depth = 0): string {
  if (!payload || typeof payload !== 'object' || depth > 2) return '';
  const record = payload as Record<string, unknown>;
  for (const key of ['code', 'message', 'type', 'error', 'detail'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value && typeof value === 'object') {
      const nested = readFailureCode(value, depth + 1);
      if (nested) return nested;
    }
  }
  return '';
}

function parseJsonBody(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/** Cloudflare 挑战页没有 JSON 错误体，只能靠状态码 + 标记回一个可读结论。 */
function isCloudflareChallenge(status: number, rawBody: string, mitigated: string | null): boolean {
  if (mitigated && /challenge/i.test(mitigated)) return true;
  if (status !== 401 && status !== 403 && status !== 429 && status !== 503) return false;
  return /cloudflare|cf-chl|checking your browser|just a moment|attention required/i.test(rawBody);
}

function buildProbeFailure(
  status: number,
  statusText: string,
  rawBody: string,
  mitigated: string | null,
  token: string,
): TokenModelProbeOutcome {
  const label = statusText.trim() ? `HTTP ${status} ${statusText.trim()}` : `HTTP ${status}`;
  if (isCloudflareChallenge(status, rawBody, mitigated)) {
    return { models: null, errorMessage: `${label}：Cloudflare 挑战` };
  }
  const code = readFailureCode(parseJsonBody(rawBody));
  const detail = sanitizeProbeDetail(code || rawBody, token);
  return { models: null, errorMessage: detail ? `${label}：${detail}` : label };
}

function probeRequestFailureMessage(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `探测超时（${Math.round(PROBE_TIMEOUT_MS / 1000)}s）`;
  }
  return `探测请求失败：${summarizeError(error, '未知错误')}`;
}

async function fetchTokenModels(siteUrl: string, token: string): Promise<TokenModelProbeOutcome> {
  const trimmed = token.trim();
  if (!trimmed) return { models: null, errorMessage: '令牌为空，无法探测模型' };
  try {
    const url = `${stripTrailingSlashes(siteUrl)}/v1/models`;
    // 站点配了系统代理或自定义请求头时要沿用同一条出口，否则容器直连会 ENOTFOUND。
    const init = await withSiteProxyRequestInit(url, {
      headers: { Authorization: `Bearer ${trimmed}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const response = await fetch(url, init as RequestInit);
    if (!response.ok) {
      const rawBody = await response.text().catch(() => '');
      return buildProbeFailure(response.status, response.statusText ?? '', rawBody, response.headers?.get('cf-mitigated') ?? null, trimmed);
    }
    return { models: extractProbeModels(await response.json()), errorMessage: null };
  } catch (error) {
    return { models: null, errorMessage: probeRequestFailureMessage(error) };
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

function readCachedOutcome(input: TokenModelProbeInput, now: number): TokenModelProbeOutcome | null {
  const groupKey = buildGroupCacheKey(input);
  if (groupKey) {
    const groupCached = probeCache.get(groupKey);
    if (groupCached && groupCached.expiresAt > now) {
      return { models: groupCached.models, errorMessage: groupCached.errorMessage };
    }
  }
  const cached = probeCache.get(buildTokenCacheKey(input));
  if (cached && cached.expiresAt > now) {
    return { models: cached.models, errorMessage: cached.errorMessage };
  }
  return null;
}

function writeCachedOutcome(input: TokenModelProbeInput, outcome: TokenModelProbeOutcome): void {
  const succeeded = !!outcome.models && outcome.models.length > 0;
  const expiresAt = Date.now() + (succeeded ? PROBE_TTL_MS : PROBE_FAILURE_TTL_MS);
  // 成功才能按分组共享；失败只记在这一个令牌上，避免一个坏 key 拖累同组其它令牌。
  const groupKey = succeeded ? buildGroupCacheKey(input) : null;
  probeCache.set(groupKey ?? buildTokenCacheKey(input), { expiresAt, ...outcome });
}

/**
 * 按令牌探测可用模型，命中缓存直接返回；失败按短 TTL 缓存，避免每次翻页都打上游。
 * 失败原因随结果一起返回并进入缓存，调用方可把它写成分组的 error_message。
 */
export async function probeTokenModelsByTokenId(
  inputs: readonly TokenModelProbeInput[],
): Promise<Map<number, TokenModelProbeOutcome>> {
  const result = new Map<number, TokenModelProbeOutcome>();
  const pending: TokenModelProbeInput[] = [];
  const seenKeys = new Set<string>();
  const now = Date.now();
  for (const input of inputs) {
    if (!supportsTokenModelProbe(input.platform)) continue;
    const cached = readCachedOutcome(input, now);
    if (cached) {
      result.set(input.tokenId, cached);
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
    const outcome = await fetchTokenModels(input.siteUrl, input.token);
    writeCachedOutcome(input, outcome);
    result.set(input.tokenId, outcome);
    // 探测成功时把结果回填给同组其它令牌，省掉重复请求。
    const groupKey = outcome.models && outcome.models.length > 0 ? buildGroupCacheKey(input) : null;
    if (groupKey) {
      for (const candidate of inputs) {
        if (buildGroupCacheKey(candidate) === groupKey) result.set(candidate.tokenId, outcome);
      }
    }
    return null;
  });
  return result;
}
