import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { parseSettingValue, upsertSetting } from '../db/upsertSetting.js';
import { parseTimestampOrIsoDateTime } from '../shared/dateTime.js';
import { asFiniteNumber } from '../shared/numbers.js';
import { getAdapter } from './platforms/index.js';
import {
  getSub2ApiSubscriptionFromExtraConfig,
  hasOauthProvider,
  isApiKeyConnection,
} from './accountExtraConfig.js';

/**
 * 余额门槛：把「余额不足」作为一条可观测的选路理由（reasonParts）接进 tokenRouter。
 *
 * 设计稿：docs/plans/2026-12-12-connections-tabs-redesign.md §3 D2（余额四态 + 刷新心跳）。
 *
 * 判定顺序（fail-open 优先，只拦「确定不足」的账号）：
 * 1. 余额能力：apikey 连接 / OAuth 账号 / 平台 capability supportsBalance=false 根本不观察余额 → 参与选路；
 * 2. 订阅额度：sub2api 订阅账号余额可能为 0 但有额度（SubscriptionSummary.activeCount>0）→ 豁免；
 * 3. 新鲜度：账号 lastBalanceRefresh 必须落在余额有效期（BALANCE_REFRESH_FRESHNESS_MS）内，
 *    或落在最近一轮批量刷新的心跳窗口内，否则视为未知 → 参与选路；
 * 4. 余额数值：balance<=0 → 余额不足=<金额>。
 *
 * 心跳：refreshAllBalances() 成功跑完一轮后写 settings[BALANCE_REFRESH_HEARTBEAT_KEY]；
 * 它只用来兜住「一轮批量刷新跑了很久」的边界：账号在本轮开始后刷新过也算观测到。
 * 日常新鲜度以账号自己的 lastBalanceRefresh 为准，所以手动单账号刷新（refreshBalance）立刻生效，
 * 不会出现「刷新成功但列表仍显示余额未刷新」；心跳也不需要为手动刷新伪造「全库刚刷新过」。
 * 从未刷新过、或上次刷新已超出有效期 → 未知 → 不拦。门槛只影响候选是否可选，绝不回写 accounts.status。
 */

/** settings 键：最近一轮批量余额刷新（refreshAllBalances）的成功结束时刻。 */
export const BALANCE_REFRESH_HEARTBEAT_KEY = 'balance_refresh_last_pass_at';

/** 心跳与 lastBalanceRefresh 的允许偏差：一轮批量刷新逐账号落库存在秒级到分钟级跨度。 */
export const BALANCE_HEARTBEAT_SLACK_MS = 60_000;

/**
 * 余额观察结果的有效期：覆盖默认每小时一轮的批量刷新节奏（balance_refresh_cron 默认 0 * * * *）。
 * 超过有效期说明「我们知道的那个余额已经太旧」，按未知处理（fail-open 不拦选路，列表显示余额未刷新）。
 */
export const BALANCE_REFRESH_FRESHNESS_MS = 90 * 60_000;

/** 选路热路径上的心跳快照 TTL：避免每个候选都查一次 settings，同时保证一轮刷新后十几秒内生效。 */
const HEARTBEAT_CACHE_TTL_MS = 15_000;

/** 门槛只需要账号行上已有的余额相关列，零额外查询。 */
export type BalanceGateAccount = Pick<
  typeof schema.accounts.$inferSelect,
  'balance' | 'lastBalanceRefresh' | 'extraConfig' | 'credentialMode' | 'accessToken' | 'oauthProvider'
>;

export interface BalanceGateContext {
  /** settings[BALANCE_REFRESH_HEARTBEAT_KEY]；null 表示还没有成功跑过一轮批量刷新。 */
  heartbeatAt: string | null;
  /** 账号所在站点的平台标识（accounts 表没有 platform 列，平台声明在 sites 上）。 */
  platform?: string | null;
  /** 便于测试注入的当前时刻（毫秒）。 */
  nowMs?: number;
}

/**
 * 余额门槛唯一的「该账号/这个平台是否真的有余额概念」判定点。
 *
 * 这里是将来 supportsBalance 统一能力位接管的位置：平台侧已经由
 * PlatformAdapter.supportsBalance 声明（codex / antigravity / standard-api 为 false），
 * 账号侧规则（apikey 连接、OAuth 账号）也收敛在这里，替换能力位时只改这一个函数。
 */
export function isBalanceGateApplicable(account: BalanceGateAccount, platform?: string | null): boolean {
  // apikey 连接不发管理请求：refreshBalance 直接 skipped(proxy_only)，balance 永远是列的默认值 0。
  if (isApiKeyConnection(account)) return false;
  // OAuth 账号只跑代理流量（不观察上游余额），平台能力位之外再加一道账号级保险。
  if (hasOauthProvider(account)) return false;
  return platformSupportsBalance(platform);
}

function platformSupportsBalance(platform?: string | null): boolean {
  const normalized = (platform || '').trim();
  if (!normalized) return false;
  const adapter = getAdapter(normalized);
  // 未知/未注册平台按「不适用」处理：宁可放行，也不要凭 platform 名猜。
  if (!adapter) return false;
  return adapter.supportsBalance !== false;
}

/** sub2api 订阅额度：余额为 0 但订阅仍在有效期时不能按余额不足拦。 */
function hasActiveSubscriptionQuota(account: BalanceGateAccount): boolean {
  const summary = getSub2ApiSubscriptionFromExtraConfig(account.extraConfig);
  return !!summary && summary.activeCount > 0;
}

/**
 * 余额是否是「近期观测到的」：门槛判定与列表「余额四态」共用这一份新鲜度规则。
 *
 * 1. 账号自己被刷新过（手动刷新或本轮批量刷新）且落在有效期窗口内 → 观测到；
 * 2. 否则回落到心跳窗口：本轮批量刷新开始后刷新到的账号（长轮次）仍算观测到；
 * 3. 都没有 → 未知。
 */
export function isBalanceObservedRecently(
  account: BalanceGateAccount,
  heartbeatAt: string | null,
  nowMs: number,
): boolean {
  const lastRefreshIsoValue = parseTimestampOrIsoDateTime(account.lastBalanceRefresh);
  if (!lastRefreshIsoValue) return false; // 从未刷新过（apikey / 新建账号）→ 未知
  const lastRefreshMs = Date.parse(lastRefreshIsoValue);
  // 刷新时间落在未来（时钟回拨/漂移）按未知处理，避免把陈旧余额判成新鲜。
  if (lastRefreshMs > nowMs + BALANCE_HEARTBEAT_SLACK_MS) return false;
  if (nowMs - lastRefreshMs <= BALANCE_REFRESH_FRESHNESS_MS) return true;
  const heartbeatIsoValue = parseTimestampOrIsoDateTime(heartbeatAt);
  if (!heartbeatIsoValue) return false; // 没有心跳：新装 / 从未跑过 → 未知
  const heartbeatMs = Date.parse(heartbeatIsoValue);
  // 心跳落在未来（时钟回拨/漂移）按未知处理，避免把全库判成不新鲜。
  if (heartbeatMs > nowMs + BALANCE_HEARTBEAT_SLACK_MS) return false;
  return lastRefreshMs >= heartbeatMs - BALANCE_HEARTBEAT_SLACK_MS;
}

function formatBalanceAmount(balance: number): string {
  return `${balance}`;
}

/**
 * 纯函数：返回「余额不足=<金额>」理由，或 null（可用 / 未知 / 不适用）。
 * 与通道冷却（按 channel）互不覆盖：冷却理由仍由 tokenRouter 自己拼。
 */
export function resolveBalanceInsufficientReason(
  account: BalanceGateAccount,
  context: BalanceGateContext,
): string | null {
  if (!isBalanceGateApplicable(account, context.platform)) return null;
  if (hasActiveSubscriptionQuota(account)) return null;
  if (!isBalanceObservedRecently(account, context.heartbeatAt, context.nowMs ?? Date.now())) return null;
  const balance = asFiniteNumber(account.balance);
  if (balance === undefined || balance > 0) return null;
  return `余额不足=${formatBalanceAmount(balance)}`;
}

/** 设计稿同名 API：true 表示该候选应当被余额门槛排除。 */
export function isBalanceInsufficient(account: BalanceGateAccount, context: BalanceGateContext): boolean {
  return resolveBalanceInsufficientReason(account, context) !== null;
}

interface HeartbeatSnapshot {
  value: string | null;
  loadedAtMs: number;
}

let heartbeatSnapshot: HeartbeatSnapshot | null = null;
let heartbeatLoadInFlight: Promise<string | null> | null = null;

/**
 * 选路热路径读取心跳：同步返回内存快照，过期时后台刷新一次。
 * 读取失败 / 缺失一律返回 null（未知 → 不拦），绝不阻塞选路。
 */
export function getBalanceRefreshHeartbeatAt(): string | null {
  const nowMs = Date.now();
  if (!heartbeatSnapshot || nowMs - heartbeatSnapshot.loadedAtMs >= HEARTBEAT_CACHE_TTL_MS) {
    void refreshBalanceGateHeartbeat().catch(() => undefined);
  }
  return heartbeatSnapshot?.value ?? null;
}

/** 立刻从 settings 读一次心跳（测试与门控自检用），in-flight 去重。 */
export async function refreshBalanceGateHeartbeat(): Promise<string | null> {
  if (heartbeatLoadInFlight) return heartbeatLoadInFlight;
  heartbeatLoadInFlight = (async () => {
    try {
      const row = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, BALANCE_REFRESH_HEARTBEAT_KEY))
        .get();
      const parsed = parseSettingValue(row?.value ?? null);
      const value = parseTimestampOrIsoDateTime(parsed) ?? null;
      heartbeatSnapshot = { value, loadedAtMs: Date.now() };
      return value;
    } catch {
      // 读取失败按未知处理（fail-open），并写入短 TTL 快照以抑制重试风暴。
      heartbeatSnapshot = { value: heartbeatSnapshot?.value ?? null, loadedAtMs: Date.now() };
      return heartbeatSnapshot.value;
    } finally {
      heartbeatLoadInFlight = null;
    }
  })();
  return heartbeatLoadInFlight;
}

/**
 * 写心跳，只允许 refreshAllBalances() 成功跑完一轮后调用。
 *
 * passAt 取本轮**开始**时刻：本轮落库的 lastBalanceRefresh 都 >= passAt，
 * 用开始时刻才能保证长轮次里早期刷新的账号依旧算新鲜（否则长轮次会让门控静默失效）；
 * 失败 / 崩溃时不写，账号自然回到「未知 → 不拦」。
 */
export async function recordBalanceRefreshHeartbeat(passAt: string = new Date().toISOString()): Promise<void> {
  const value = parseTimestampOrIsoDateTime(passAt) ?? new Date().toISOString();
  await upsertSetting(BALANCE_REFRESH_HEARTBEAT_KEY, value);
  heartbeatSnapshot = { value, loadedAtMs: Date.now() };
}

export function __resetBalanceGateForTests(): void {
  heartbeatSnapshot = null;
  heartbeatLoadInFlight = null;
}
