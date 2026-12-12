import { parseRecordOrEmpty } from '../shared/values.js';
import { and, eq } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { exactTextMatch } from '../db/textComparison.js';
import {
  resolveAccountCredentialMode,
  hasOauthProvider,
  mergeAccountExtraConfig,
} from './accountExtraConfig.js';

export type RuntimeHealthState = 'healthy' | 'unhealthy' | 'degraded' | 'unknown' | 'disabled';

export type RuntimeHealthInfo = {
  state: RuntimeHealthState;
  reason: string;
  source: string;
  checkedAt: string | null;
};

/**
 * Model discovery is an availability probe, not credential health: an
 * upstream that denies one model (quota, region, plan) is still a working
 * connection. It therefore lives in its own runtime slot so the list can show
 * a red dot on the model button without flipping the connection to 异常.
 */
export type ModelProbeState = 'success' | 'failed' | 'unknown';

export type ModelProbeInfo = {
  state: ModelProbeState;
  reason: string;
  source: string;
  checkedAt: string | null;
};

const VALID_RUNTIME_HEALTH_STATES = new Set<RuntimeHealthState>([
  'healthy',
  'unhealthy',
  'degraded',
  'unknown',
  'disabled',
]);

function normalizeRuntimeHealthState(value: unknown): RuntimeHealthState | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!VALID_RUNTIME_HEALTH_STATES.has(normalized as RuntimeHealthState)) return null;
  return normalized as RuntimeHealthState;
}

function normalizeRuntimeHealthRecord(raw: unknown): RuntimeHealthInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const state = normalizeRuntimeHealthState(source.state);
  if (!state) return null;

  const reason = typeof source.reason === 'string'
    ? source.reason.trim().slice(0, 500)
    : '';
  const checkedAt = typeof source.checkedAt === 'string' && source.checkedAt.trim()
    ? source.checkedAt.trim()
    : null;
  const eventSource = typeof source.source === 'string' && source.source.trim()
    ? source.source.trim().slice(0, 64)
    : 'unknown';

  return {
    state,
    reason: reason || defaultHealthReason(state),
    source: eventSource,
    checkedAt,
  };
}

function defaultHealthReason(state: RuntimeHealthState): string {
  switch (state) {
    case 'healthy':
      return '运行状态正常';
    case 'unhealthy':
      return '最近一次检查失败';
    case 'degraded':
      return '运行状态波动';
    case 'disabled':
      return '账号或站点已禁用';
    case 'unknown':
    default:
      return '尚未检测';
  }
}

export function extractRuntimeHealth(extraConfig?: string | Record<string, unknown> | null): RuntimeHealthInfo | null {
  const parsed = parseRecordOrEmpty(extraConfig);
  return normalizeRuntimeHealthRecord(parsed.runtimeHealth);
}

const VALID_MODEL_PROBE_STATES = new Set<ModelProbeState>(['success', 'failed', 'unknown']);

function normalizeModelProbeRecord(raw: unknown): ModelProbeInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.state !== 'string') return null;
  const state = source.state.trim().toLowerCase() as ModelProbeState;
  if (!VALID_MODEL_PROBE_STATES.has(state)) return null;
  const reason = typeof source.reason === 'string' ? source.reason.trim().slice(0, 500) : '';
  const checkedAt = typeof source.checkedAt === 'string' && source.checkedAt.trim()
    ? source.checkedAt.trim()
    : null;
  const eventSource = typeof source.source === 'string' && source.source.trim()
    ? source.source.trim().slice(0, 64)
    : 'model-discovery';
  return { state, reason, source: eventSource, checkedAt };
}

export function extractModelProbe(extraConfig?: string | Record<string, unknown> | null): ModelProbeInfo | null {
  const parsed = parseRecordOrEmpty(extraConfig);
  return normalizeModelProbeRecord(parsed.modelProbe);
}

function isProxyOnlyAuthFailure(
  health: RuntimeHealthInfo | null,
  sessionCapable?: boolean,
): boolean {
  if (!health || sessionCapable !== false) return false;
  if (health.state !== 'unhealthy') return false;
  return health.source.toLowerCase() === 'auth';
}

export function buildRuntimeHealthForAccount(input: {
  accountStatus?: string | null;
  siteStatus?: string | null;
  credentialMode?: string | null;
  extraConfig?: string | Record<string, unknown> | null;
  sessionCapable?: boolean;
  hasDiscoveredModels?: boolean;
}): RuntimeHealthInfo {
  const accountStatus = (input.accountStatus || 'active').toLowerCase();
  const siteStatus = (input.siteStatus || 'active').toLowerCase();

  if (accountStatus === 'disabled' || siteStatus === 'disabled') {
    return {
      state: 'disabled',
      reason: defaultHealthReason('disabled'),
      source: 'system',
      checkedAt: null,
    };
  }

  if (accountStatus === 'expired') {
    const credentialMode = resolveAccountCredentialMode({ credentialMode: input.credentialMode, extraConfig: input.extraConfig });
    const usesOauthCredential = hasOauthProvider({ extraConfig: input.extraConfig });
    return {
      state: 'unhealthy',
      reason: usesOauthCredential
        ? '连接凭证已过期，请更新凭证'
        : credentialMode === 'apikey'
          ? '连接已过期，请更新 API Key'
          : (credentialMode === 'session'
            ? '访问令牌已过期'
            : '连接凭证已过期，请更新凭证'),
      source: 'auth',
      checkedAt: null,
    };
  }

  const stored = extractRuntimeHealth(input.extraConfig);
  const ignoreStoredProxyOnlyAuthFailure = isProxyOnlyAuthFailure(stored, input.sessionCapable);
  if (
    stored
    && !ignoreStoredProxyOnlyAuthFailure
    && !(input.sessionCapable === false && input.hasDiscoveredModels && stored.state === 'unknown')
  ) {
    return stored;
  }

  if (input.sessionCapable === false && input.hasDiscoveredModels) {
    return {
      state: 'healthy',
      reason: '模型探测成功',
      source: 'model-discovery',
      checkedAt: stored?.checkedAt || null,
    };
  }

  return {
    state: 'unknown',
    reason: defaultHealthReason('unknown'),
    source: 'none',
    checkedAt: null,
  };
}

function buildRuntimeHealthPatch(input: {
  state: RuntimeHealthState;
  reason?: string | null;
  source?: string | null;
  checkedAt?: string | null;
}): RuntimeHealthInfo {
  const state = input.state;
  const reason = (input.reason || '').trim().slice(0, 500) || defaultHealthReason(state);
  const source = (input.source || '').trim().slice(0, 64) || 'manual';
  const checkedAt = (input.checkedAt || '').trim() || new Date().toISOString();

  return {
    state,
    reason,
    source,
    checkedAt,
  };
}

function applyRuntimeHealthToExtraConfig(extraConfig: string | null | undefined, health: RuntimeHealthInfo): string {
  return mergeAccountExtraConfig(extraConfig, {
    runtimeHealth: health,
  });
}

const AUTHORITATIVE_HEALTH_SOURCES = new Set(['manual', 'system']);
const CREDENTIAL_HEALTH_SOURCES = new Set(['auth', 'password-relogin']);
const BALANCE_HEALTH_SOURCES = new Set(['balance']);
const MODEL_HEALTH_SOURCES = new Set(['model-discovery', 'post-refresh-probe', 'manual-probe']);

function healthSourceKey(health: RuntimeHealthInfo): string {
  return health.source.trim().toLowerCase() || 'unknown';
}

/**
 * Runtime health is written by several independent probes. A successful probe
 * may only clear failures it actually re-tested: a balance refresh proves the
 * credential, not that model discovery works, and model discovery does not
 * prove the balance is sufficient. Keep unrelated failures sticky until their
 * own source reports success (or an operator/system event overrides them).
 */
export function shouldReplaceRuntimeHealth(
  existing: RuntimeHealthInfo | null,
  incoming: RuntimeHealthInfo,
): boolean {
  if (!existing) return true;
  if (incoming.state === 'disabled') return true;
  // A previously disabled account/site became active again: let the newest
  // observation replace the synthesized disabled state.
  if (existing.state === 'disabled') return true;
  if (incoming.state === 'unhealthy') return true;

  const incomingSource = healthSourceKey(incoming);
  if (AUTHORITATIVE_HEALTH_SOURCES.has(incomingSource)) return true;
  if (incoming.state === 'unknown') return existing.state === 'unknown';
  if (existing.state !== 'unhealthy') return true;

  const existingSource = healthSourceKey(existing);
  if (AUTHORITATIVE_HEALTH_SOURCES.has(existingSource)) return false;
  if (existingSource === incomingSource) return true;
  if (BALANCE_HEALTH_SOURCES.has(incomingSource)
    && (BALANCE_HEALTH_SOURCES.has(existingSource) || CREDENTIAL_HEALTH_SOURCES.has(existingSource))) {
    return true;
  }
  if (CREDENTIAL_HEALTH_SOURCES.has(incomingSource) && CREDENTIAL_HEALTH_SOURCES.has(existingSource)) {
    return true;
  }
  if (MODEL_HEALTH_SOURCES.has(incomingSource)
    && (MODEL_HEALTH_SOURCES.has(existingSource) || CREDENTIAL_HEALTH_SOURCES.has(existingSource))) {
    return true;
  }
  // Health recorded before the source was known must not pin a failure forever.
  return existingSource === 'none' || existingSource === 'unknown';
}

export async function setAccountRuntimeHealth(
  accountId: number,
  input: {
    state: RuntimeHealthState;
    reason?: string | null;
    source?: string | null;
    checkedAt?: string | null;
    expectedIdentityRevision?: number;
  },
): Promise<RuntimeHealthInfo | null> {
  try {
    const account = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId)).get();
    if (!account) return null;
    if (input.expectedIdentityRevision !== undefined && input.expectedIdentityRevision !== account.identityRevision) return null;

    const health = buildRuntimeHealthPatch(input);
    const existingHealth = extractRuntimeHealth(account.extraConfig);
    if (!shouldReplaceRuntimeHealth(existingHealth, health)) return existingHealth;
    const nextExtraConfig = applyRuntimeHealthToExtraConfig(account.extraConfig, health);

    const saved = await db.update(schema.accounts)
      .set({
        extraConfig: nextExtraConfig,
        updatedAt: new Date().toISOString(),
      })
      .where(and(eq(schema.accounts.id, accountId), eq(schema.accounts.identityRevision, account.identityRevision), exactTextMatch(schema.accounts.extraConfig, account.extraConfig, runtimeDbDialect)))
      .run();

    return saved.changes === 1 ? health : null;
  } catch (error) {
    console.warn(`[AccountHealth] 记录账号 #${accountId} 的运行状态失败`, error instanceof Error ? error.name : typeof error);
    return null;
  }
}

function buildModelProbePatch(input: {
  state: ModelProbeState;
  reason?: string | null;
  source?: string | null;
  checkedAt?: string | null;
}): ModelProbeInfo {
  const reason = (input.reason || '').trim().slice(0, 500);
  const source = (input.source || '').trim().slice(0, 64) || 'model-discovery';
  const checkedAt = (input.checkedAt || '').trim() || new Date().toISOString();
  return { state: input.state, reason, source, checkedAt };
}

/**
 * Record the latest model-discovery outcome without touching connection health.
 * Failures must not mark the connection unhealthy: a dead credential already
 * surfaces through the balance/auth paths, and a model-level refusal is not a
 * connection fault.
 */
export async function setAccountModelProbe(
  accountId: number,
  input: {
    state: ModelProbeState;
    reason?: string | null;
    source?: string | null;
    checkedAt?: string | null;
    expectedIdentityRevision?: number;
  },
): Promise<ModelProbeInfo | null> {
  try {
    const account = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId)).get();
    if (!account) return null;
    if (input.expectedIdentityRevision !== undefined && input.expectedIdentityRevision !== account.identityRevision) return null;

    const probe = buildModelProbePatch(input);
    const nextExtraConfig = mergeAccountExtraConfig(account.extraConfig, { modelProbe: probe });
    const saved = await db.update(schema.accounts)
      .set({ extraConfig: nextExtraConfig, updatedAt: new Date().toISOString() })
      .where(and(
        eq(schema.accounts.id, accountId),
        eq(schema.accounts.identityRevision, account.identityRevision),
        exactTextMatch(schema.accounts.extraConfig, account.extraConfig, runtimeDbDialect),
      ))
      .run();
    return saved.changes === 1 ? probe : null;
  } catch (error) {
    console.warn(`[AccountHealth] 记录账号 #${accountId} 的模型探测结果失败`, error instanceof Error ? error.name : typeof error);
    return null;
  }
}
