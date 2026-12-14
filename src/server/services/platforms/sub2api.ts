import { fetch, type RequestInit as UndiciRequestInit } from 'undici';
import { parsePositiveInteger } from '../../shared/numbers.js';
import { parseTimestampOrIsoDateTime } from '../../shared/dateTime.js';
import {
  requireBalanceNumber,
  ApiTokenInfo,
  type ApiTokenGroupInfo,
  selectApiTokenKey,
  BasePlatformAdapter,
  CheckinResult,
  BalanceInfo,
  CreateApiTokenOptions,
  type ApiTokenCreateResult,
  LoginResult,
  type ModelDiscoveryDiagnostics,
  type PlatformDetectionContext,
  SubscriptionPlanSummary,
  SubscriptionSummary,
  type SiteAnnouncement,
  UserInfo,
  type ApiTokenFetchOptions,
  type ApiTokenFetchDiagnostics,
  type ApiTokenPlaintextFailureReason,
  classifyApiTokenPlaintextError,
  isMaskedApiTokenKey,
  mergeApiTokenPlaintextFailure,
  recordApiTokenPlaintextFailure,
} from './base.js';
import { stripTrailingSlashes } from '../../../shared/urlNormalization.js';
import { sub2ApiPrimaryUrlCandidates } from '../sub2apiPrimaryUrl.js';
import {
  buildEndpointModelContextLengthScope,
  extractContextLengthsFromPayload,
  setModelContextLengths,
} from '../modelContextLengthCache.js';

import { withSiteRecordProxyRequestInit } from '../siteProxy.js';

type Sub2ApiLoginSession = {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  platformUserId?: number;
  displayName?: string;
};

type Sub2ApiFailure = {
  status?: number;
  code?: string;
  message: string;
};

type Sub2ApiTokenItem = {
  id: number;
  key: string;
  name: string;
  enabled: boolean;
  tokenGroup: string | null;
  tokenGroupName?: string | null;
  tokenGroupRateMultiplier?: number | null;
};

/** Split the `HTTP <status>: <body>` error thrown by `fetchJson` into fields. */
function parseSub2ApiVerificationFailure(error: unknown): Sub2ApiFailure {
  const rawMessage = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : '';
  const httpMatch = rawMessage.match(/^HTTP\s+(\d+):\s*([\s\S]*)$/i);
  const status = httpMatch ? Number.parseInt(httpMatch[1] || '', 10) : undefined;
  const bodyText = httpMatch?.[2]?.trim() || '';

  let payload: Record<string, unknown> | null = null;
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      // Plain-text body: the raw text is the message.
    }
  }

  const reason = typeof payload?.reason === 'string' && payload.reason.trim()
    ? payload.reason.trim()
    : typeof payload?.code === 'string' && payload.code.trim()
      ? payload.code.trim()
      : undefined;
  const message = typeof payload?.message === 'string'
    ? payload.message.trim()
    : bodyText && !payload
      ? bodyText.slice(0, 240)
      : '';

  return {
    ...(Number.isFinite(status) ? { status } : {}),
    ...(reason ? { code: reason } : {}),
    message: message || rawMessage.trim(),
  };
}

/** Describe one model-endpoint failure for the discovery diagnostics channel. */
export function formatSub2ApiModelFailure(error: unknown): string {
  const failure = parseSub2ApiVerificationFailure(error);
  const status = Number.isFinite(failure.status) ? `HTTP ${failure.status}` : '';
  const code = failure.code?.trim() || '';
  const message = failure.message?.trim() || '';
  const head = [status, code].filter(Boolean).join(' ');
  const detail = message && message !== code ? message : '';
  const causeCode = readErrorCauseCode(error);
  const text = head
    ? (detail ? `${head}: ${detail}` : head)
    : `${detail || '模型接口请求失败'}${causeCode ? ` (${causeCode})` : ''}`;
  return text.slice(0, 300);
}

/** Preserve the transport cause code (ENOTFOUND, ECONNREFUSED, ...). */
function readErrorCauseCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const cause = (error as Error & { cause?: unknown }).cause;
  if (!cause || typeof cause !== 'object') return undefined;
  const code = (cause as { code?: unknown }).code;
  return typeof code === 'string' && code.trim() ? code.trim() : undefined;
}

function recordModelDiscoveryFailure(
  diagnostics: ModelDiscoveryDiagnostics | undefined,
  error: unknown,
): void {
  if (!diagnostics) return;
  const failure = formatSub2ApiModelFailure(error);
  if (failure && !diagnostics.failures.includes(failure)) diagnostics.failures.push(failure);
}

/**
 * Sub2API adapter.
 *
 * Sub2API uses JWT-based auth with endpoints under /api/v1/*.
 * Login exchanges an email and password for an access token and an optional
 * refresh token via `POST /api/v1/auth/login`.
 * Balance is derived from a USD amount returned by /api/v1/auth/me.
 */
export class Sub2ApiAdapter extends BasePlatformAdapter {
  readonly platformName = 'sub2api';
  override readonly supportsCheckinPresets = true;
  override readonly tokenModelProbe: boolean = true;
  /**
   * JWT 会话的 GET /api/v1/keys 直接返回 key 原文；OAuth 会话的列表与详情
   * 都刻意把 key 置空，明文只走 POST /api/v1/keys/{id}/reveal（要求 OAuth
   * 客户端授权与归属校验），因此这两个通道都要尝试。
   */
  override readonly tokenPlaintext = {
    strategy: 'listed' as const,
    detail: 'GET /api/v1/keys 返回明文；列表为空或打码时依次尝试 GET /api/v1/keys/{id} 与 POST /api/v1/keys/{id}/reveal',
  };

  private roundCurrency(value: number): number {
    return Math.round(value * 1_000_000) / 1_000_000;
  }

  private parseNonNegativeInteger(raw: unknown): number | undefined {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.trunc(raw);
    if (typeof raw === 'string') {
      const parsed = Number.parseInt(raw.trim(), 10);
      if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
    }
    return undefined;
  }

  private parseNonNegativeNumber(raw: unknown): number | undefined {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return this.roundCurrency(raw);
    }
    if (typeof raw === 'string') {
      const parsed = Number(raw.trim());
      if (Number.isFinite(parsed) && parsed >= 0) {
        return this.roundCurrency(parsed);
      }
    }
    return undefined;
  }

  private parseSubscriptionItem(raw: unknown): SubscriptionPlanSummary | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

    const item = raw as Record<string, unknown>;
    const group = item.group && typeof item.group === 'object' && !Array.isArray(item.group)
      ? item.group as Record<string, unknown>
      : null;

    const normalized: SubscriptionPlanSummary = {};

    const id = parsePositiveInteger(item.id);
    if (id) normalized.id = id;

    const groupId = parsePositiveInteger(item.group_id ?? item.groupId ?? group?.id);
    if (groupId) normalized.groupId = groupId;

    const groupNameCandidates = [
      item.group_name,
      item.groupName,
      item.name,
      item.title,
      group?.name,
      group?.title,
    ];
    for (const candidate of groupNameCandidates) {
      if (typeof candidate !== 'string') continue;
      const trimmed = candidate.trim();
      if (!trimmed) continue;
      normalized.groupName = trimmed;
      break;
    }

    if (typeof item.status === 'string' && item.status.trim()) {
      normalized.status = item.status.trim();
    }

    const expiresAt = parseTimestampOrIsoDateTime(
      item.expires_at
      ?? item.expiresAt
      ?? item.expired_at
      ?? item.expiredAt
      ?? item.end_at
      ?? item.endAt
      ?? item.end_time
      ?? item.endTime
      ?? item.current_period_end
      ?? item.currentPeriodEnd,
    );
    if (expiresAt) normalized.expiresAt = expiresAt;

    const dailyUsedUsd = this.parseNonNegativeNumber(item.daily_used_usd ?? item.dailyUsedUsd);
    if (dailyUsedUsd !== undefined) normalized.dailyUsedUsd = dailyUsedUsd;

    const dailyLimitUsd = this.parseNonNegativeNumber(item.daily_limit_usd ?? item.dailyLimitUsd);
    if (dailyLimitUsd !== undefined) normalized.dailyLimitUsd = dailyLimitUsd;

    const weeklyUsedUsd = this.parseNonNegativeNumber(item.weekly_used_usd ?? item.weeklyUsedUsd);
    if (weeklyUsedUsd !== undefined) normalized.weeklyUsedUsd = weeklyUsedUsd;

    const weeklyLimitUsd = this.parseNonNegativeNumber(item.weekly_limit_usd ?? item.weeklyLimitUsd);
    if (weeklyLimitUsd !== undefined) normalized.weeklyLimitUsd = weeklyLimitUsd;

    const monthlyUsedUsd = this.parseNonNegativeNumber(
      item.monthly_used_usd
      ?? item.monthlyUsedUsd
      ?? item.used_usd
      ?? item.usedUsd
      ?? item.total_used_usd
      ?? item.totalUsedUsd,
    );
    if (monthlyUsedUsd !== undefined) normalized.monthlyUsedUsd = monthlyUsedUsd;

    const monthlyLimitUsd = this.parseNonNegativeNumber(
      item.monthly_limit_usd
      ?? item.monthlyLimitUsd
      ?? item.limit_usd
      ?? item.limitUsd
      ?? item.total_limit_usd
      ?? item.totalLimitUsd,
    );
    if (monthlyLimitUsd !== undefined) normalized.monthlyLimitUsd = monthlyLimitUsd;

    return Object.keys(normalized).length > 0 ? normalized : null;
  }

  private parseSubscriptionItems(raw: unknown): SubscriptionPlanSummary[] {
    const rawItems = (() => {
      if (Array.isArray(raw)) return raw;
      if (raw && typeof raw === 'object') {
        const body = raw as Record<string, unknown>;
        if (Array.isArray(body.subscriptions)) return body.subscriptions;
        if (Array.isArray(body.items)) return body.items;
        if (Array.isArray(body.list)) return body.list;
        if (Array.isArray(body.data)) return body.data;
      }
      return [];
    })();

    return rawItems
      .map((item) => this.parseSubscriptionItem(item))
      .filter((item): item is SubscriptionPlanSummary => !!item);
  }

  private buildSubscriptionSummary(payload: unknown): SubscriptionSummary {
    const body = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? payload as Record<string, unknown>
      : {};
    const subscriptions = this.parseSubscriptionItems(payload);
    const activeCount = this.parseNonNegativeInteger(body.active_count ?? body.activeCount);
    const totalUsedUsd = this.parseNonNegativeNumber(body.total_used_usd ?? body.totalUsedUsd);
    const inferredUsedUsd = subscriptions.reduce((sum, item) => sum + (item.monthlyUsedUsd || 0), 0);

    return {
      activeCount: activeCount ?? subscriptions.length,
      totalUsedUsd: totalUsedUsd ?? this.roundCurrency(inferredUsedUsd),
      subscriptions,
    };
  }

  private async fetchSubscriptionSummary(baseUrl: string, accessToken: string): Promise<SubscriptionSummary | undefined> {
    const headers = this.buildAuthHeader(accessToken);
    const summaryEndpoint = '/api/v1/subscriptions/summary';

    try {
      const res = await this.fetchJson<any>(`${baseUrl}${summaryEndpoint}`, { headers });
      const data = this.parseSub2ApiEnvelope<any>(res, summaryEndpoint);
      return this.buildSubscriptionSummary(data);
    } catch {}

    const fallbackEndpoints = ['/api/v1/subscriptions/active'];
    for (const endpoint of fallbackEndpoints) {
      try {
        const res = await this.fetchJson<any>(`${baseUrl}${endpoint}`, { headers });
        const data = this.parseSub2ApiEnvelope<any>(res, endpoint);
        return this.buildSubscriptionSummary(data);
      } catch {}
    }

    return undefined;
  }

  private stripBearerPrefix(value?: string | null): string {
    const trimmed = (value || '').trim();
    if (!trimmed) return '';
    return trimmed.replace(/^bearer\s+/i, '').trim();
  }

  private normalizeTokenKeyForCompare(value?: string | null): string {
    return this.stripBearerPrefix(value);
  }

  private buildAuthHeader(accessToken: string): Record<string, string> {
    const normalized = this.stripBearerPrefix(accessToken);
    return { Authorization: `Bearer ${normalized}` };
  }

  private parseTokenEnabled(status: unknown): boolean {
    if (typeof status === 'boolean') return status;
    if (typeof status === 'number') return status === 1;
    if (typeof status !== 'string') return true;
    const normalized = status.trim().toLowerCase();
    if (!normalized) return true;
    if (['inactive', 'disabled', 'false', '0', 'off'].includes(normalized)) return false;
    if (['active', 'enabled', 'true', '1', 'on'].includes(normalized)) return true;
    return true;
  }

  private parseGroupRateMultiplier(...candidates: unknown[]): number | undefined {
    for (const candidate of candidates) {
      const parsed = this.parseNonNegativeNumber(candidate);
      if (parsed !== undefined) return parsed;
    }
    return undefined;
  }
  private parseGroupDetail(raw: unknown): ApiTokenGroupInfo | null {
    if (raw == null) return null;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      const value = String(Math.trunc(raw));
      return { value, id: value, name: value };
    }
    if (typeof raw === 'string') {
      const value = raw.trim();
      return value ? { value, name: value } : null;
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) return null;

    const item = raw as Record<string, unknown>;
    const numericId = parsePositiveInteger(
      item.id
      ?? item.group_id
      ?? item.groupId
      ?? item.value,
    );
    const id = numericId ? String(numericId) : undefined;

    const nameCandidates = [
      item.name,
      item.group_name,
      item.groupName,
      item.title,
      item.label,
      item.code,
    ];
    const name = nameCandidates
      .map((candidate) => (typeof candidate === 'string' ? candidate.trim() : ''))
      .find(Boolean);

    const valueCandidate = (() => {
      if (id) return id;
      for (const candidate of [item.value, item.code, item.key]) {
        if (typeof candidate !== 'string') continue;
        const normalized = candidate.trim();
        if (normalized) return normalized;
      }
      return name || '';
    })();

    if (!valueCandidate) return null;

    const rateMultiplier = this.parseGroupRateMultiplier(
      item.rate_multiplier,
      item.rateMultiplier,
      item.multiplier,
      item.ratio,
      item.group_ratio,
      item.groupRatio,
      item.rate,
    );

    const description = (() => {
      for (const candidate of [item.description, item.desc, item.remark, item.note]) {
        if (typeof candidate !== 'string') continue;
        const normalized = candidate.trim();
        if (normalized) return normalized;
      }
      return undefined;
    })();

    return {
      value: valueCandidate,
      ...(id ? { id } : {}),
      name: name || valueCandidate,
      ...(description ? { description } : {}),
      ...(rateMultiplier !== undefined ? { rateMultiplier } : {}),
    };
  }
  private normalizeGroupDetails(groups: ApiTokenGroupInfo[]): ApiTokenGroupInfo[] {
    const byValue = new Map<string, ApiTokenGroupInfo>();
    for (const group of groups) {
      const value = String(group.value || '').trim();
      if (!value) continue;
      const name = String(group.name || value).trim() || value;
      const description = typeof group.description === 'string' ? group.description.trim() : '';
      const normalized: ApiTokenGroupInfo = {
        value,
        name,
        ...(description ? { description } : {}),
        ...(group.id ? { id: String(group.id).trim() } : {}),
        ...(typeof group.rateMultiplier === 'number' && Number.isFinite(group.rateMultiplier)
          ? { rateMultiplier: group.rateMultiplier }
          : {}),
      };
      const existing = byValue.get(value);
      if (!existing) {
        byValue.set(value, normalized);
        continue;
      }
      byValue.set(value, {
        ...existing,
        id: existing.id || normalized.id,
        name: existing.name === existing.value && normalized.name !== normalized.value
          ? normalized.name
          : existing.name,
        description: existing.description || normalized.description,
        rateMultiplier: existing.rateMultiplier ?? normalized.rateMultiplier,
      });
    }
    return Array.from(byValue.values());
  }
  private findGroupDetail(groups: ApiTokenGroupInfo[], value?: string | null): ApiTokenGroupInfo | null {
    const normalized = (value || '').trim();
    if (!normalized) return null;
    return groups.find((group) => {
      const candidates = [group.value, group.id, group.name]
        .map((candidate) => String(candidate || '').trim())
        .filter(Boolean);
      return candidates.includes(normalized);
    }) || null;
  }
  private parseTokenItems(
    payload: any,
    options?: { includeEmptyKey?: boolean },
  ): Sub2ApiTokenItem[] {
    const source = payload?.data ?? payload;
    const rawItems = (() => {
      if (Array.isArray(source)) return source;
      if (Array.isArray(source?.items)) return source.items;
      if (Array.isArray(source?.list)) return source.list;
      if (Array.isArray(source?.data)) return source.data;
      return [];
    })();

    const items: Sub2ApiTokenItem[] = [];
    for (const item of rawItems) {
      const key = typeof item?.key === 'string' ? item.key.trim() : '';
      // 列表为空 key 的行（OAuth 会话）也要保留 id，才能用详情端点兜底或记录失败原因。
      if (!key && !options?.includeEmptyKey) continue;
      const id = Number.parseInt(String(item?.id), 10);
      if (!Number.isFinite(id) || id <= 0) continue;
      const name = typeof item?.name === 'string' && item.name.trim()
        ? item.name.trim()
        : `token-${id}`;
      const groupDetail = this.parseGroupDetail(item?.group);
      const tokenGroup = (() => {
        const fromNumeric = Number.parseInt(String(item?.group_id ?? item?.groupId ?? groupDetail?.id ?? ''), 10);
        if (Number.isFinite(fromNumeric) && fromNumeric > 0) return String(fromNumeric);
        if (groupDetail?.value) return groupDetail.value;
        const fromText = typeof item?.group_name === 'string'
          ? item.group_name.trim()
          : (typeof item?.group === 'string' ? item.group.trim() : '');
        return fromText || null;
      })();
      const tokenGroupName = (() => {
        const candidates = [
          item?.group_name,
          item?.groupName,
          groupDetail?.name,
        ];
        for (const candidate of candidates) {
          if (typeof candidate !== 'string') continue;
          const normalized = candidate.trim();
          if (normalized) return normalized;
        }
        return null;
      })();
      const tokenGroupRateMultiplier = this.parseGroupRateMultiplier(
        item?.group_rate_multiplier,
        item?.groupRateMultiplier,
        item?.rate_multiplier,
        item?.rateMultiplier,
        item?.multiplier,
        item?.ratio,
        groupDetail?.rateMultiplier,
      );
      items.push({
        id,
        key,
        name,
        enabled: this.parseTokenEnabled(item?.status),
        tokenGroup,
        ...(tokenGroupName ? { tokenGroupName } : {}),
        ...(tokenGroupRateMultiplier !== undefined ? { tokenGroupRateMultiplier } : {}),
      });
    }
    return items;
  }

  private parseGroupItems(payload: any): ApiTokenGroupInfo[] {
    const source = payload?.data ?? payload;
    const rawItems = (() => {
      if (Array.isArray(source)) return source;
      if (Array.isArray(source?.items)) return source.items;
      if (Array.isArray(source?.list)) return source.list;
      if (Array.isArray(source?.groups)) return source.groups;
      if (Array.isArray(source?.data)) return source.data;
      return [];
    })();

    return this.normalizeGroupDetails(
      rawItems
        .map((item: unknown) => this.parseGroupDetail(item))
        .filter((item: ApiTokenGroupInfo | null): item is ApiTokenGroupInfo => !!item),
    );
  }

  private async listGroupDetails(baseUrl: string, accessToken: string): Promise<ApiTokenGroupInfo[]> {
    const endpoints = [
      '/api/v1/groups/available',
      '/api/v1/groups?page=1&page_size=100',
      '/api/v1/groups',
      '/api/v1/group?page=1&page_size=100',
      '/api/v1/group',
    ];

    const headers = this.buildAuthHeader(accessToken);
    for (const endpoint of endpoints) {
      try {
        const res = await this.fetchJson<any>(`${baseUrl}${endpoint}`, {
          headers,
        });
        const parsed = (() => {
          try {
            return this.parseSub2ApiEnvelope<any>(res, endpoint);
          } catch {
            return res;
          }
        })();
        const groups = this.parseGroupItems(parsed);
        if (groups.length > 0) return groups;
      } catch {}
    }

    return [];
  }

  private parseGroupDetailsFromTokenPayload(payload: any): ApiTokenGroupInfo[] {
    return this.normalizeGroupDetails(
      this.parseTokenItems(payload)
        .map((token) => {
          const value = (token.tokenGroup || token.tokenGroupName || '').trim();
          if (!value) return null;
          return {
            value,
            name: (token.tokenGroupName || token.tokenGroup || value).trim() || value,
            ...(token.tokenGroupRateMultiplier !== undefined
              ? { rateMultiplier: token.tokenGroupRateMultiplier }
              : {}),
          } satisfies ApiTokenGroupInfo;
        })
        .filter((item): item is ApiTokenGroupInfo => !!item),
    );
  }

  private async inferGroupDetailsFromKeys(baseUrl: string, accessToken: string): Promise<ApiTokenGroupInfo[]> {
    const endpoints = [
      '/api/v1/keys?page=1&page_size=100',
      '/api/v1/api-keys?page=1&page_size=100',
    ];

    const headers = this.buildAuthHeader(accessToken);
    for (const endpoint of endpoints) {
      try {
        const res = await this.fetchJson<any>(`${baseUrl}${endpoint}`, {
          headers,
        });
        const parsed = (() => {
          try {
            return this.parseSub2ApiEnvelope<any>(res, endpoint);
          } catch {
            return res;
          }
        })();
        const groups = this.parseGroupDetailsFromTokenPayload(parsed);
        if (groups.length > 0) return groups;
      } catch {}
    }

    return [];
  }

  private extractModelIds(payload: any): string[] {
    const source = payload?.data ?? payload;
    const rawModels = (() => {
      if (Array.isArray(source)) return source;
      if (Array.isArray(source?.items)) return source.items;
      if (Array.isArray(source?.models)) return source.models;
      return [];
    })();

    const models = rawModels
      .map((item: any) => (typeof item === 'string' ? item : item?.id ?? item?.name))
      .map((value: unknown) => String(value || '').trim())
      .map((value: string) => value.replace(/^models\//i, ''))
      .filter(Boolean);
    return Array.from(new Set(models));
  }

  private resolveModelEndpoints(baseUrl: string): string[] {
    const normalizedBase = stripTrailingSlashes(baseUrl);
    if (!normalizedBase) return [];
    if (/\/models$/i.test(normalizedBase)) return [normalizedBase];
    if (/\/antigravity$/i.test(normalizedBase)) {
      return [
        `${normalizedBase}/v1/models`,
        `${normalizedBase}/v1beta/models`,
      ];
    }
    // A version suffix can be an API root or part of the deployment path.
    const isVersioned = /\/(?:antigravity\/)?v\d+(?:\.\d+)?(?:beta)?$/i.test(normalizedBase);
    return [
      ...(isVersioned ? [`${normalizedBase}/models`] : []),
      `${normalizedBase}/v1/models`,
      `${normalizedBase}/api/v1/models`,
      `${normalizedBase}/v1beta/models`,
      `${normalizedBase}/antigravity/v1beta/models`,
    ];
  }

  private resolveManagementBaseUrl(baseUrl: string): string {
    let normalizedBase = stripTrailingSlashes(baseUrl);
    if (!normalizedBase) return normalizedBase;

    const suffixes = [
      '/models',
      '/antigravity',
      '/antigravity/v1beta',
      '/antigravity/v1',
      '/api/v1',
      '/v1beta',
      '/v1',
    ];

    let changed = true;
    while (changed) {
      changed = false;
      for (const suffix of suffixes) {
        if (!normalizedBase.toLowerCase().endsWith(suffix)) continue;
        const trimmed = stripTrailingSlashes(normalizedBase.slice(0, -suffix.length));
        if (!trimmed || trimmed === normalizedBase) continue;
        normalizedBase = trimmed;
        changed = true;
        break;
      }
    }

    return normalizedBase;
  }

  private async listApiKeys(
    baseUrl: string,
    accessToken: string,
    includeEmptyKey = false,
  ): Promise<Sub2ApiTokenItem[]> {
    const endpoints = [
      '/api/v1/keys?page=1&page_size=100',
      '/api/v1/api-keys?page=1&page_size=100',
    ];

    const headers = this.buildAuthHeader(accessToken);
    for (const endpoint of endpoints) {
      try {
        const res = await this.fetchJson<any>(`${baseUrl}${endpoint}`, {
          headers,
        });
        const data = this.parseSub2ApiEnvelope<any>(res, endpoint);
        const items = this.parseTokenItems(data, { includeEmptyKey });
        if (items.length > 0) return items;
      } catch {}
    }

    return [];
  }

  private async fetchModelsByToken(
    baseUrl: string,
    token: string,
    contextSourceScope?: string,
    diagnostics?: ModelDiscoveryDiagnostics,
  ): Promise<string[]> {
    const authToken = this.normalizeTokenKeyForCompare(token);
    if (!authToken) {
      recordModelDiscoveryFailure(diagnostics, new Error('缺少可用的 API Token'));
      return [];
    }

    for (const url of this.resolveModelEndpoints(baseUrl)) {
      try {
        const res = await this.fetchJson<any>(url, {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (diagnostics) diagnostics.successfulResponse = true;
        setModelContextLengths(
          extractContextLengthsFromPayload(res),
          contextSourceScope || buildEndpointModelContextLengthScope(baseUrl),
        );
        const models = this.extractModelIds(res);
        if (models.length > 0) return models;
      } catch (error) {
        recordModelDiscoveryFailure(diagnostics, error);
      }
    }

    return [];
  }

  private resolveExpiresInDays(expiredTime?: number): number | undefined {
    if (!Number.isFinite(expiredTime)) return undefined;
    const raw = Math.trunc(expiredTime as number);
    if (raw <= 0) return undefined;
    const expiresAtMs = raw > 10_000_000_000 ? raw : raw * 1000;
    const deltaMs = expiresAtMs - Date.now();
    const days = Math.max(1, Math.ceil(deltaMs / (24 * 60 * 60 * 1000)));
    return Number.isFinite(days) ? Math.min(days, 3650) : undefined;
  }

  async detect(url: string, context?: PlatformDetectionContext): Promise<boolean> {
    return url.toLowerCase().includes('sub2api') || !!await this.detectPrimaryUrl(url, context);
  }

  async detectPrimaryUrl(url: string, context?: PlatformDetectionContext): Promise<string | undefined> {
    return this.probePrimaryUrls(sub2ApiPrimaryUrlCandidates(url), context);
  }

  async resolvePrimaryUrl(url: string, { preserveVersionPrefix = false } = {}): Promise<string> {
    const candidates = sub2ApiPrimaryUrlCandidates(url);
    const [normalized, deployment] = candidates;
    if (preserveVersionPrefix) return deployment;
    if (normalized === deployment) return normalized;
    // A bare version segment is ambiguous. Recheck on save rather than trusting
    // a client-supplied deployment prefix or stripping a verified installation.
    return await this.probePrimaryUrls(candidates) ?? normalized;
  }

  private async probePrimaryUrls(candidates: [string, string], context?: PlatformDetectionContext): Promise<string | undefined> {
    const signal = AbortSignal.timeout(5000);
    const bases = [...new Set(candidates)].filter(Boolean);
    const matches = await Promise.all(bases.map((base) => this.probePrimaryUrl(base, signal, context)));
    return bases.find((_, index) => matches[index]);
  }

  private async probePrimaryUrl(base: string, signal: AbortSignal, context?: PlatformDetectionContext): Promise<boolean> {
    const probeEndpoint = async (path: string) => {
      try {
        const requestInit: UndiciRequestInit = {
          method: 'GET',
          // Redirected responses are not evidence for the requested deployment base.
          redirect: 'manual',
          signal,
        };
        return await fetch(
`${base}${path}`,
          context?.siteProxy
            ? withSiteRecordProxyRequestInit(context.siteProxy, requestInit)
            : requestInit,
        );
      } catch {
        return null;
      }
    };

    const matchSub2ApiErrorEnvelope = async (res: Awaited<ReturnType<typeof probeEndpoint>>): Promise<boolean> => {
      if (!res) return false;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('application/json') || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel().catch(() => {});
        return false;
      }
      const body = await res.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body !== 'object') return false;
      const rawCode = body.code;
      const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
      const message = typeof body.message === 'string' ? body.message.trim().toLowerCase() : '';

      if (code === 'UNAUTHORIZED' || code === 'API_KEY_REQUIRED') return true;
      if (
        message.includes('authorization header is required')
        || message.includes('api key is required')
      ) {
        return true;
      }

      // Some Sub2API variants return numeric success envelope for authorized calls.
      if (typeof rawCode === 'number' && rawCode === 0) {
        return Object.prototype.hasOwnProperty.call(body, 'data');
      }

      return false;
    };

    const authProbe = await probeEndpoint('/api/v1/auth/me');
    if (await matchSub2ApiErrorEnvelope(authProbe)) return true;

    const modelsProbe = await probeEndpoint('/v1/models');
    if (await matchSub2ApiErrorEnvelope(modelsProbe)) return true;

    // Last fallback: many Sub2API UIs expose an identifying title on root.
    const rootProbe = await probeEndpoint('/');
    if (!rootProbe) return false;
    const rootType = rootProbe.headers.get('content-type') || '';
    if (!rootProbe.ok || !rootType.toLowerCase().includes('text/html')) {
      await rootProbe.body?.cancel().catch(() => {});
      return false;
    }
    const rootText = await rootProbe.text().catch(() => '');
    return /<title[^>]*>\s*sub2api\b/i.test(rootText);
  }

  /**
   * Parse the Sub2API { code, message, data } envelope.
   * code === 0 means success; anything else is an error.
   */
  private parseSub2ApiEnvelope<T>(body: any, endpoint: string): T {
    if (!body || typeof body !== 'object') {
      throw new Error(`Invalid response from ${endpoint}`);
    }
    if (typeof body.code !== 'number') {
      throw new Error(`Invalid response format from ${endpoint}`);
    }
    if (body.code !== 0) {
      const message = typeof body.message === 'string' && body.message.trim()
        ? body.message.trim()
        : `Error code ${body.code} from ${endpoint}`;
      throw new Error(message);
    }
    if (body.data === undefined) {
      throw new Error(`Missing data in response from ${endpoint}`);
    }
    return body.data as T;
  }

  /**
   * Extract display name: prefer username, fall back to email local part.
   */
  private getDisplayName(username?: string, email?: string): string {
    const name = (username || '').trim();
    if (name) return name;
    const mail = (email || '').trim();
    if (!mail) return '';
    const atIndex = mail.indexOf('@');
    return atIndex > 0 ? mail.slice(0, atIndex) : mail;
  }

  /**
   * Fetch user data from /api/v1/auth/me.
   */
  private async fetchAuthMe(baseUrl: string, accessToken: string): Promise<{
    id: number;
    username: string;
    email: string;
    balance: unknown;
  }> {
    const endpoint = '/api/v1/auth/me';
    const res = await this.fetchJson<any>(`${baseUrl}${endpoint}`, {
      headers: this.buildAuthHeader(accessToken),
    });
    const data = this.parseSub2ApiEnvelope<any>(res, endpoint);

    const id = typeof data.id === 'number' ? data.id
      : typeof data.id === 'string' ? Number.parseInt(data.id, 10)
      : NaN;
    if (!Number.isFinite(id) || id <= 0) {
      throw new Error(`Invalid user ID in response from ${endpoint}`);
    }

    return {
      id,
      username: typeof data.username === 'string' ? data.username : '',
      email: typeof data.email === 'string' ? data.email : '',
      balance: data.balance,
    };
  }

  /**
   * Convert USD balance to internal quota unit.
   * Uses the same conversion factor as all-api-hub (500000 per USD).
   */
  private usdToQuota(balanceUsd: number): number {
    return Math.round(Math.max(0, balanceUsd) * 500000);
  }

  // --- Login: email + password (JWT session) ---
  //
  // Sub2API exposes `POST /api/v1/auth/login` (JSON: Email + Password) and
  // answers `{ code: 0, data: { access_token, refresh_token, expires_in, user } }`.
  // Login used to be hard-coded as unsupported, which forced users to log in
  // through a browser and copy the session by hand; the refresh token issued
  // here lets the caller renew the session automatically.
  override async login(
    baseUrl: string,
    username: string,
    password: string,
  ): Promise<LoginResult> {
    const identifier = username.trim();
    if (!identifier || !password) {
      return { success: false, message: '请输入 Sub2API 站点的邮箱和密码' };
    }

    const normalizedBase = stripTrailingSlashes(baseUrl);
    const endpoint = '/api/v1/auth/login';

    let session: Sub2ApiLoginSession | null = null;
    let envelopeMessage = '';
    let envelopeCode = '';
    try {
      const payload = await this.fetchJson<unknown>(`${normalizedBase}${endpoint}`, {
        method: 'POST',
        body: JSON.stringify({ email: identifier, password }),
      });
      session = this.parseSub2ApiLoginSession(payload);
      if (!session && this.isSub2ApiTotpChallenge(payload)) {
        return {
          success: false,
          message: '该账号启用了两步验证 (TOTP)，登录需要动态验证码；请先关闭 2FA 或改用 Session 方式绑定',
        };
      }
      if (!session) {
        envelopeMessage = this.readEnvelopeString(payload, ['message', 'error', 'reason']);
        envelopeCode = this.readEnvelopeString(payload, ['reason', 'code']);
      }
    } catch (error) {
      const failure = parseSub2ApiVerificationFailure(error);
      const rawMessage = failure.message || (error instanceof Error ? error.message : '');
      const retryAfter = error instanceof Error && 'retryAfter' in error ? error.retryAfter : null;
      return {
        success: false,
        ...(failure.code ? { code: failure.code } : {}),
        ...(failure.status ? { status: failure.status } : {}),
        ...(typeof retryAfter === 'string' ? { headers: { 'retry-after': retryAfter } } : {}),
        message: this.describeSub2ApiLoginFailure(rawMessage, failure.code),
      };
    }

    if (!session) {
      return { success: false, ...(envelopeCode ? { code: envelopeCode } : {}), message: this.describeSub2ApiLoginFailure(envelopeMessage, envelopeCode) };
    }

    // The login payload already carries `user`; only fill the gaps from
    // /api/v1/auth/me, and never fail the login when that probe fails.
    let platformUserId = session.platformUserId;
    let displayName = session.displayName || '';
    if (!platformUserId || !displayName) {
      try {
        const me = await this.fetchAuthMe(normalizedBase, session.accessToken);
        platformUserId = platformUserId ?? me.id;
        displayName = displayName || this.getDisplayName(me.username, me.email);
      } catch {
        // Best-effort enrichment only.
      }
    }

    return {
      success: true,
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      ...(session.tokenExpiresAt ? { tokenExpiresAt: session.tokenExpiresAt } : {}),
      username: displayName || identifier,
      loginIdentifier: identifier,
      ...(platformUserId ? { platformUserId } : {}),
    };
  }

  private readEnvelopeString(payload: unknown, keys: string[]): string {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
    const envelope = payload as Record<string, unknown>;
    for (const key of keys) {
      const value = envelope[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  }

  private readEnvelopeNumber(payload: Record<string, unknown>, keys: string[]): number {
    for (const key of keys) {
      const value = payload[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value.trim());
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return Number.NaN;
  }

  /**
   * Parse `{ code: 0, data: { access_token, refresh_token, expires_in } }`.
   *
   * `expires_in` is the documented shape; when a deployment omits it we fall
   * back to the JWT `exp` claim so callers still get a renewal deadline.
   */
  private parseSub2ApiLoginSession(payload: unknown): Sub2ApiLoginSession | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const envelope = payload as Record<string, unknown>;
    const code = typeof envelope.code === 'number'
      ? envelope.code
      : typeof envelope.code === 'string'
        ? Number.parseInt(envelope.code.trim(), 10)
        : Number.NaN;
    if (!Number.isFinite(code) || code !== 0) return null;

    const data = envelope.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const body = data as Record<string, unknown>;

    const accessToken = this.readEnvelopeString(body, ['access_token', 'accessToken', 'token']);
    const refreshToken = this.readEnvelopeString(body, ['refresh_token', 'refreshToken']);
    if (!accessToken) return null;

    const expiresInSeconds = this.readEnvelopeNumber(body, ['expires_in', 'expiresIn']);
    const tokenExpiresAt = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
      ? Date.now() + Math.trunc(expiresInSeconds) * 1000
      : this.resolveJwtExpiryMs(accessToken);

    // AuthResponse carries `user`, which saves an /api/v1/auth/me round trip.
    const user = body.user && typeof body.user === 'object' && !Array.isArray(body.user)
      ? body.user as Record<string, unknown>
      : null;
    const platformUserId = user ? parsePositiveInteger(user.id) : undefined;
    const displayName = user
      ? this.getDisplayName(
        typeof user.username === 'string' ? user.username : '',
        typeof user.email === 'string' ? user.email : '',
      )
      : '';

    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
      ...(platformUserId ? { platformUserId } : {}),
      ...(displayName ? { displayName } : {}),
    };
  }

  private isSub2ApiTotpChallenge(payload: unknown): boolean {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    const data = (payload as Record<string, unknown>).data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    return (data as Record<string, unknown>).requires_2fa === true;
  }

  private resolveJwtExpiryMs(token: string): number | undefined {
    const parts = token.split('.');
    if (parts.length < 3 || !parts[1]) return undefined;
    try {
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown;
      if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return undefined;
      const exp = (claims as Record<string, unknown>).exp;
      const expSeconds = typeof exp === 'number'
        ? exp
        : typeof exp === 'string'
          ? Number.parseInt(exp.trim(), 10)
          : Number.NaN;
      if (!Number.isFinite(expSeconds) || expSeconds <= 0) return undefined;
      return Math.trunc(expSeconds) * 1000;
    } catch {
      return undefined;
    }
  }

  private describeSub2ApiLoginFailure(message: string, reason?: string): string {
    const text = message.trim();
    const reasonText = (reason || '').trim();
    const suffix = reasonText ? ` (${reasonText})` : '';
    const lowered = text.toLowerCase();
    if (/invalid email or password|invalid credentials|incorrect (email|password|username)/.test(lowered)) {
      return `Sub2API 登录失败：邮箱或密码不正确${suffix}`;
    }
    if (/turnstile|captcha|challenge|risk/i.test(lowered)) {
      return `Sub2API 登录被站点验证码/风控拦截，请在站点侧完成验证后重试${suffix}`;
    }
    if (text) return `Sub2API 登录失败：${text}`;
    return 'Sub2API 登录失败：站点未返回可用会话';
  }

  // --- User Info ---
  override async getUserInfo(baseUrl: string, accessToken: string): Promise<UserInfo | null> {
    try {
      const user = await this.fetchAuthMe(baseUrl, accessToken);
      return {
        username: this.getDisplayName(user.username, user.email),
        email: user.email || undefined,
      };
    } catch {
      return null;
    }
  }

  // --- Check-in: Not supported ---
  async checkin(
    _baseUrl: string,
    _accessToken: string,
  ): Promise<CheckinResult> {
    return { success: false, message: 'Check-in is not supported by Sub2API' };
  }

  // --- Balance ---
  async getBalance(baseUrl: string, accessToken: string): Promise<BalanceInfo> {
    const normalizedBase = stripTrailingSlashes(baseUrl);
    const [user, subscriptionSummary] = await Promise.all([
      this.fetchAuthMe(normalizedBase, accessToken),
      this.fetchSubscriptionSummary(normalizedBase, accessToken),
    ]);
    const quotaValue = this.usdToQuota(requireBalanceNumber(user.balance));
    // Sub2API only provides current balance, no usage breakdown
    return {
      currency: 'USD',
      balance: quotaValue / 500000,
      used: 0,
      quota: quotaValue / 500000,
      subscriptionSummary,
    };
  }

  // --- Models: Standard OpenAI-compatible endpoint ---
  async getModels(
    baseUrl: string,
    apiToken: string,
    _platformUserId?: number,
    contextSourceScope?: string,
    diagnostics?: ModelDiscoveryDiagnostics,
  ): Promise<string[]> {
    const normalizedBase = stripTrailingSlashes(baseUrl);
    const directModels = await this.fetchModelsByToken(normalizedBase, apiToken, contextSourceScope, diagnostics);
    if (directModels.length > 0) return directModels;

    // Discover a user key without discarding a possible deployment prefix.
    const managementBases = new Set([normalizedBase, this.resolveManagementBaseUrl(normalizedBase)]);
    const triedTokens = new Set([this.normalizeTokenKeyForCompare(apiToken)]);
    for (const managementBase of managementBases) {
      const discoveredApiToken = await this.getApiToken(managementBase, apiToken);
      if (!discoveredApiToken) continue;
      const tokenKey = this.normalizeTokenKeyForCompare(discoveredApiToken);
      if (triedTokens.has(tokenKey)) continue;
      triedTokens.add(tokenKey);
      const models = await this.fetchModelsByToken(normalizedBase, discoveredApiToken, contextSourceScope, diagnostics);
      if (models.length > 0) return models;
    }
    return [];
  }

  override async getSiteAnnouncements(baseUrl: string, accessToken: string): Promise<SiteAnnouncement[]> {
    try {
      const endpoint = '/api/v1/announcements?page=1&page_size=100';
      const res = await this.fetchJson<any>(`${stripTrailingSlashes(baseUrl)}${endpoint}`, {
        headers: this.buildAuthHeader(accessToken),
      });
      const data = this.parseSub2ApiEnvelope<any>(res, endpoint);
      const rawItems = Array.isArray(data)
        ? data
        : (Array.isArray(data?.items) ? data.items : []);
      const rows: SiteAnnouncement[] = [];
      for (const item of rawItems) {
        const id = Number.parseInt(String(item?.id), 10);
        if (!Number.isFinite(id) || id <= 0) continue;
        const title = typeof item?.title === 'string' ? item.title.trim() : '';
        const content = typeof item?.content === 'string' ? item.content.trim() : '';
        if (!title && !content) continue;
        rows.push({
          sourceKey: `announcement:${id}`,
          title: title || `Announcement ${id}`,
          content: content || title,
          level: 'info',
          startsAt: typeof item?.starts_at === 'string' ? item.starts_at : undefined,
          endsAt: typeof item?.ends_at === 'string' ? item.ends_at : undefined,
          upstreamCreatedAt: typeof item?.created_at === 'string' ? item.created_at : undefined,
          upstreamUpdatedAt: typeof item?.updated_at === 'string' ? item.updated_at : undefined,
          rawPayload: item,
        });
      }
      return rows;
    } catch {
      return [];
    }
  }

  override async getApiTokens(
    baseUrl: string,
    accessToken: string,
    _platformUserId?: number | null,
    options?: ApiTokenFetchOptions,
  ): Promise<ApiTokenInfo[]> {
    const normalizedBase = stripTrailingSlashes(baseUrl);
    // 保留空 key 行：OAuth 会话的列表把 key 置空，需要按 id 走详情端点兜底或记录失败原因。
    const keys = await this.listApiKeys(normalizedBase, accessToken, true);
    await this.completeSub2ApiPlaintextKeys(normalizedBase, accessToken, keys, options?.diagnostics);
    const needsGroupDetails = keys.some((item) => (
      item.key
      && item.tokenGroup
      && (!item.tokenGroupName || item.tokenGroupRateMultiplier === undefined)
    ));
    const groupDetails = needsGroupDetails
      ? await this.listGroupDetails(normalizedBase, accessToken)
      : [];
    return keys
      // 空 key 既不是明文也不是可保留的打码真值，留在结果里会污染持久层。
      .filter((item) => !!item.key)
      .map((item) => {
        const tokenInfo: ApiTokenInfo = {
          name: item.name,
          key: item.key,
          enabled: item.enabled,
        };
        if (item.tokenGroup) tokenInfo.tokenGroup = item.tokenGroup;
        const groupDetail = this.findGroupDetail(groupDetails, item.tokenGroup);
        const tokenGroupName = item.tokenGroupName || groupDetail?.name;
        if (tokenGroupName) tokenInfo.tokenGroupName = tokenGroupName;
        const tokenGroupRateMultiplier = item.tokenGroupRateMultiplier ?? groupDetail?.rateMultiplier;
        if (tokenGroupRateMultiplier !== undefined) tokenInfo.tokenGroupRateMultiplier = tokenGroupRateMultiplier;
        return tokenInfo;
      });
  }

  private async completeSub2ApiPlaintextKeys(
    baseUrl: string,
    accessToken: string,
    keys: Sub2ApiTokenItem[],
    diagnostics?: ApiTokenFetchDiagnostics,
  ): Promise<void> {
    const unresolved = keys.filter((item) => !item.key || isMaskedApiTokenKey(item.key));
    if (unresolved.length === 0) return;
    if (diagnostics) diagnostics.masked += unresolved.length;
    const failures = new Map<number, ApiTokenPlaintextFailureReason>();
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < unresolved.length) {
        const item = unresolved[cursor];
        cursor += 1;
        const outcome = await this.requestSub2ApiKeyPlaintext(baseUrl, accessToken, item.id);
        if ('key' in outcome) item.key = outcome.key;
        else failures.set(item.id, outcome.reason);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, unresolved.length) }, worker));
    for (const item of unresolved) {
      if (item.key && !isMaskedApiTokenKey(item.key)) {
        if (diagnostics) diagnostics.revealed += 1;
        continue;
      }
      recordApiTokenPlaintextFailure(diagnostics, failures.get(item.id) || 'plaintext_unavailable');
    }
  }

  private async requestSub2ApiKeyPlaintext(
    baseUrl: string,
    accessToken: string,
    tokenId: number,
  ): Promise<{ key: string } | { reason: ApiTokenPlaintextFailureReason }> {
    // 上游依据（sub2api backend/internal/server/routes/user.go:86-93）：
    // - GET /api/v1/keys/{id} 对 OAuth 会话主动把 key 置空，只有密码会话返回明文；
    // - POST /api/v1/keys/{id}/reveal 是 OAuth 取明文的唯一通道（审计 + 归属校验）；
    // - /api/v1/api-keys/{id} 仅为旧路径兼容。
    const attempts: Array<{ method: 'GET' | 'POST'; path: string }> = [
      { method: 'GET', path: `/api/v1/keys/${tokenId}` },
      { method: 'POST', path: `/api/v1/keys/${tokenId}/reveal` },
      { method: 'GET', path: `/api/v1/api-keys/${tokenId}` },
    ];
    const headers = this.buildAuthHeader(accessToken);
    let reason: ApiTokenPlaintextFailureReason | undefined;
    let reached = false;
    for (const attempt of attempts) {
      try {
        const res = await this.fetchJson<any>(`${baseUrl}${attempt.path}`, {
          method: attempt.method,
          headers,
        });
        const data = this.parseSub2ApiEnvelope<any>(res, attempt.path);
        const key = this.readSub2ApiPlaintextKey(data);
        if (key) return { key };
        reached = true;
      } catch (error) {
        reason = mergeApiTokenPlaintextFailure(reason, classifyApiTokenPlaintextError(error));
      }
    }
    if (reached && !reason) return { reason: 'plaintext_unavailable' };
    return { reason: reason || 'plaintext_unavailable' };
  }

  private readSub2ApiPlaintextKey(payload: any): string | null {
    const data = payload?.data ?? payload;
    const candidates = [
      data?.key,
      data?.api_key,
      data?.apiKey,
      data?.token,
      data?.value,
      typeof data === 'string' ? data : null,
    ];
    for (const candidate of candidates) {
      if (typeof candidate !== 'string') continue;
      const key = candidate.trim();
      if (key && !isMaskedApiTokenKey(key)) return key;
    }
    return null;
  }

  override async getApiToken(baseUrl: string, accessToken: string): Promise<string | null> {
    const tokens = await this.getApiTokens(baseUrl, accessToken);
    return selectApiTokenKey(tokens);
  }

  override async getUserGroupDetails(baseUrl: string, accessToken: string): Promise<ApiTokenGroupInfo[]> {
    const normalizedBase = stripTrailingSlashes(baseUrl);
    const directGroups = await this.listGroupDetails(normalizedBase, accessToken);
    if (directGroups.length > 0) return directGroups;

    const inferredFromKeys = await this.inferGroupDetailsFromKeys(normalizedBase, accessToken);
    if (inferredFromKeys.length > 0) return inferredFromKeys;

    return [{ value: 'default', name: 'default' }];
  }

  override async getUserGroups(baseUrl: string, accessToken: string): Promise<string[]> {
    const groups = await this.getUserGroupDetails(baseUrl, accessToken);
    return groups.map((group) => group.value);
  }

  override async createApiToken(
    baseUrl: string,
    accessToken: string,
    _platformUserId?: number,
    options?: CreateApiTokenOptions,
  ): Promise<boolean | ApiTokenCreateResult> {
    const normalizedBase = stripTrailingSlashes(baseUrl);
    const payload: Record<string, unknown> = {
      name: (options?.name || '').trim() || 'metapi',
    };

    const groupId = Number.parseInt((options?.group || '').trim(), 10);
    if (Number.isFinite(groupId) && groupId > 0) {
      payload.group_id = groupId;
    }

    const expiresInDays = this.resolveExpiresInDays(options?.expiredTime);
    if (expiresInDays) {
      payload.expires_in_days = expiresInDays;
    }

    if (options?.unlimitedQuota === false && Number.isFinite(options.remainQuota)) {
      payload.quota = Math.max(0, Number(options.remainQuota));
    }

    const endpoints = ['/api/v1/keys', '/api/v1/api-keys'];
    const headers = this.buildAuthHeader(accessToken);
    for (const endpoint of endpoints) {
      try {
        const res = await this.fetchJson<any>(`${normalizedBase}${endpoint}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
        const created = this.parseSub2ApiEnvelope<any>(res, endpoint);
        const upstreamId = created?.id ?? created?.key_id ?? created?.api_key_id;
        return {
          ok: true,
          upstreamId: upstreamId === undefined || upstreamId === null ? undefined : String(upstreamId),
        };
      } catch {}
    }

    return false;
  }

  override async deleteApiToken(
    baseUrl: string,
    accessToken: string,
    tokenKey: string,
  ): Promise<boolean> {
    const targetKey = this.normalizeTokenKeyForCompare(tokenKey);
    if (!targetKey) return false;

    const normalizedBase = stripTrailingSlashes(baseUrl);
    const items = await this.listApiKeys(normalizedBase, accessToken);
    const tokenId = items.find((item) => this.normalizeTokenKeyForCompare(item.key) === targetKey)?.id;

    // Upstream key already absent means local deletion is safe.
    if (!tokenId) return true;

    const endpoints = [
      `/api/v1/keys/${tokenId}`,
      `/api/v1/api-keys/${tokenId}`,
    ];
    const headers = this.buildAuthHeader(accessToken);
    for (const endpoint of endpoints) {
      try {
        const res = await this.fetchJson<any>(`${normalizedBase}${endpoint}`, {
          method: 'DELETE',
          headers,
        });
        this.parseSub2ApiEnvelope<any>(res, endpoint);
        return true;
      } catch {}
    }

    return false;
  }
}
