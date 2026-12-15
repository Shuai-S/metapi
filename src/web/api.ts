import type {
  ListingAction, ListingComparison, ListingInventory, ListingInventoryQuery, ListingLink,
  ListingPreview, ListingRegistration, ListingResult, ListingScope, ListingSummary,
} from '../shared/siteListings.js';
import type { AccountTokenGroupPagePayload } from "../shared/accountTokenGroups.js";
import { parseSseBlock } from './domain/sse.js';
import { runtimeSettingsSchema, checkinQuerySchema, eventsQuerySchema, announcementsQuerySchema, announcementItemSchema, webdavSchema, type RecordQuery } from './domain/operationsContracts';
import type { InsightLog, InsightLogQuery, InsightLogsResponse, DashboardInsightResponse } from '../shared/routingInsights';
export type { InsightLog, InsightLogQuery, InsightLogsResponse, DashboardInsightResponse } from '../shared/routingInsights';
import type { RouteDecision } from '../shared/tokenRouteContract';
import type { RouteSummary, ManagedRoute, ManagedRouteChannel, RouteWritePayload, RouteDraftPreview } from '../shared/routingManagement';
export type { RouteSummary, RoutingStrategy, RoutingPreset, RoutingWeights, RouteRoutingConfig, ManagedRoute, ManagedRouteChannel, RouteWritePayload, RouteDraftPreview } from '../shared/routingManagement';
import type { ModelsMarketplaceResponse } from '../shared/modelsMarketplace';
export type { ModelsMarketplaceResponse, MarketplaceModel, MarketplaceAccount, ModelPricingSource } from '../shared/modelsMarketplace';
import type { ManagementSite, ManagementAccountsResponse, ManagementToken, ManagementDownstreamKey } from '../shared/managementResources.js';
import type { CheckinDetection } from '../shared/checkinDetection.js';
import { getAuthSession, isCurrentAuthSession, persistAuthSession, type AuthSession } from './authSession.js';
import { fetchApiResponse, responseError, withApiResponse, type ApiRequestOptions, type RequestOptions } from './apiTransport.js';
export { ApiError } from './apiTransport.js';
export type { ApiRequestOptions } from './apiTransport.js';

type BufferLike = {
  from(data: ArrayBuffer): { toString(encoding: "base64"): string };
};

const nodeBuffer = (globalThis as typeof globalThis & { Buffer?: BufferLike })
  .Buffer;

function parseContentDispositionFilename(
  headerValue: string | null,
): string | null {
  if (!headerValue) return null;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const quotedMatch = /filename="([^"]+)"/i.exec(headerValue);
  if (quotedMatch?.[1]) return quotedMatch[1];
  const bareMatch = /filename=([^;]+)/i.exec(headerValue);
  return bareMatch?.[1]?.trim() || null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  if (nodeBuffer) {
    return nodeBuffer.from(buffer).toString("base64");
  }

  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function request<T = any>(
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  return withApiResponse(url, options, async (res) => {
    if (!res.ok) {
      throw await responseError(res);
    }
    return res.json() as Promise<T>;
  });
}

async function readSse(
  response: Response,
  session: AuthSession,
  signal: AbortSignal | undefined,
  onEvent: (event: string, data: string) => void,
) {
  if (!response.ok) throw await responseError(response);
  if (!response.body) throw new Error("响应未返回流式内容");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const dispatch = (frame: string) => {
    if (!isCurrentAuthSession(session) || signal?.aborted) {
      throw new DOMException('Request cancelled', 'AbortError');
    }
    const { event, data } = parseSseBlock(frame);
    if (data !== null) onEvent(event, data);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, "\n");
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) dispatch(frame);
      if (done) break;
    }
    if (buffer.trim()) dispatch(buffer);
  } finally {
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}

async function streamSse(
  url: string,
  handlers: {
    onLog?: (entry: any) => void;
    onDone?: (payload: any) => void;
    signal?: AbortSignal;
  },
) {
  const session = getAuthSession();
  const response = await fetchApiResponse(url, {
    method: "GET",
    signal: handlers.signal,
    headers: { Accept: "text/event-stream" },
    timeoutMs: 120_000,
  });
  await readSse(response, session, handlers.signal, (event, data) => {
    let payload: any = data.trim();
    try {
      payload = JSON.parse(payload);
    } catch {
      // 更新日志也可能直接发送文本。
    }
    if (event === "log") handlers.onLog?.(payload);
    else if (event === "done") handlers.onDone?.(payload);
  });
}

function buildQueryString(
  params?: Record<string, string | number | boolean | null | undefined>,
) {
  if (!params) return "";
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    searchParams.set(key, String(value));
  }
  const serialized = searchParams.toString();
  return serialized ? `?${serialized}` : "";
}

type TestChatRequestPayload = {
  model: string;
  messages: Array<{ role: string; content: string }>;
  targetFormat?: "openai" | "claude" | "responses" | "gemini";
  stream?: boolean;
  forcedChannelId?: number | null;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  seed?: number;
};

export type ProxyTestMethod = "POST" | "GET" | "DELETE";
export type ProxyTestRequestKind = "json" | "multipart" | "empty";

export type ProxyTestMultipartFile = {
  field: string;
  name: string;
  mimeType: string;
  dataUrl: string;
};

export type ProxyTestRequestEnvelope = {
  method: ProxyTestMethod;
  path: string;
  requestKind: ProxyTestRequestKind;
  stream?: boolean;
  jobMode?: boolean;
  rawMode?: boolean;
  forcedChannelId?: number | null;
  downstreamKeyId?: number;
  jsonBody?: unknown;
  rawJsonText?: string;
  multipartFields?: Record<string, string>;
  multipartFiles?: ProxyTestMultipartFile[];
};

const DEFAULT_PROXY_TEST_TIMEOUT_MS = 30_000;
const LONG_RUNNING_PROXY_TEST_TIMEOUT_MS = 150_000;

function resolveProxyTestTimeoutMs(data: ProxyTestRequestEnvelope) {
  if (data.jobMode) return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  if (data.path === "/v1/images/generations")
    return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  if (data.path === "/v1/images/edits")
    return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  if (data.path === "/v1/videos" && data.method === "POST")
    return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  return DEFAULT_PROXY_TEST_TIMEOUT_MS;
}

function proxyTestRequest(data: ProxyTestRequestEnvelope, options: ApiRequestOptions = {}) {
  return request("/api/test/proxy", {
    ...options,
    method: "POST",
    body: JSON.stringify(data),
    timeoutMs: options.timeoutMs ?? resolveProxyTestTimeoutMs(data),
  });
}

function proxyTestStreamRequest(
  data: ProxyTestRequestEnvelope,
  signal?: AbortSignal,
  timeoutMs = resolveProxyTestTimeoutMs(data),
) {
  return fetchApiResponse("/api/test/proxy/stream", {
    method: "POST",
    signal,
    body: JSON.stringify(data),
    timeoutMs,
  });
}

async function consumeProxyTestEvents(
  data: ProxyTestRequestEnvelope,
  options: { signal: AbortSignal; onEvent: (payload: unknown) => void },
) {
  const session = getAuthSession();
  const response = await proxyTestStreamRequest(data, options.signal, 0);
  await readSse(response, session, options.signal, (_event, text) => {
    if (text && text.trim() !== '[DONE]') options.onEvent(JSON.parse(text));
  });
}

export type ProxyTestJobResponse = {
  jobId: string;
  status: "pending" | "succeeded" | "failed" | "cancelled";
  result?: unknown;
  error?: unknown;
  createdAt?: string;
  updatedAt?: string;
  expiresAt?: string;
};

export type SystemProxyTestRequest = {
  proxyUrl?: string;
};

export type RuntimeRoutingWeightsPayload = {
  baseWeightFactor?: number;
  valueScoreFactor?: number;
  costWeight?: number;
  balanceWeight?: number;
  usageWeight?: number;
};

export type SiteDetectOptions = {
  proxyUrl?: string | null;
  useSystemProxy?: boolean;
};

export type RuntimeSettingsPayload = {
  workspaceName?: string;
  checkinEnabled?: boolean;
  defaultRoutePreset?: 'balanced' | 'stable' | 'cost';
  proxyRequestTimeoutSec?: number;
  proxyMaxChannelAttempts?: number;
  proxyGlobalConcurrencyLimit?: number;
  notifyEnabled?: boolean;
  notifyErrors?: boolean;
  notifyBalance?: boolean;
  notifyBalanceThresholdUsd?: number;
  clearSecrets?: string[];
  proxyToken?: string;
  systemProxyUrl?: string;
  payloadRules?: Record<string, unknown> | null;
  modelAvailabilityProbeEnabled?: boolean;
  codexUpstreamWebsocketEnabled?: boolean;
  responsesCompactFallbackToResponsesEnabled?: boolean;
  disableCrossProtocolFallback?: boolean;
  proxySessionChannelConcurrencyLimit?: number;
  proxySessionChannelQueueWaitMs?: number;
  proxyDebugTraceEnabled?: boolean;
  proxyDebugCaptureHeaders?: boolean;
  proxyDebugCaptureBodies?: boolean;
  proxyDebugCaptureStreamChunks?: boolean;
  proxyDebugTargetSessionId?: string;
  proxyDebugTargetClientKind?: string;
  proxyDebugTargetModel?: string;
  proxyDebugRetentionHours?: number;
  proxyDebugMaxBodyBytes?: number;
  checkinCron?: string;
  checkinScheduleMode?: "cron" | "interval";
  checkinIntervalHours?: number;
  balanceRefreshCron?: string;
  /** 令牌分组快照后台刷新周期（分钟，5–1440）。 */
  accountTokenGroupRefreshIntervalMinutes?: number;
  /** 令牌模型目录后台刷新周期（分钟，5–1440）。 */
  accountTokenModelRefreshIntervalMinutes?: number;
  logCleanupCron?: string;
  logCleanupUsageLogsEnabled?: boolean;
  logCleanupProgramLogsEnabled?: boolean;
  logCleanupRetentionDays?: number;
  webhookUrl?: string;
  barkUrl?: string;
  webhookEnabled?: boolean;
  barkEnabled?: boolean;
  serverChanEnabled?: boolean;
  serverChanKey?: string;
  telegramEnabled?: boolean;
  telegramApiBaseUrl?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  telegramUseSystemProxy?: boolean;
  telegramMessageThreadId?: string;
  smtpEnabled?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
  smtpTo?: string;
  notifyCooldownSec?: number;
  adminIpAllowlist?: string[] | string;
  routingFallbackUnitCost?: number;
  proxyFirstByteTimeoutSec?: number;
  tokenRouterFailureCooldownMaxSec?: number;
  routingWeights?: RuntimeRoutingWeightsPayload;
  proxyErrorKeywords?: string[] | string;
  proxyEmptyContentFailEnabled?: boolean;
  globalBlockedBrands?: string[];
  globalAllowedModels?: string[];
};

export type UpdateCenterConfig = {
  enabled: boolean;
  channel: 'stable' | 'development';
  autoCheck: boolean;
};

export type UpdateCenterReleaseAsset = {
  name: string;
  downloadUrl: string;
  size: number | null;
  contentType: string | null;
};

export type UpdateCenterRelease = {
  channel?: 'stable' | 'development';
  prerelease?: boolean;
  source: 'github-release';
  rawVersion: string;
  normalizedVersion: string;
  tagName: string;
  displayVersion: string;
  url: string | null;
  publishedAt: string | null;
  assets: UpdateCenterReleaseAsset[];
};

export type UpdateCenterInstalledVersion = {
  switchBlockedReason?: string | null;
  version: string;
  current: boolean;
  previous: boolean;
};

export type DashboardSummary = {
  generatedAt: string;
  totalBalance: number;
  totalUsed: number;
  todaySpend: number;
  todayReward: number;
  activeAccounts: number;
  totalAccounts: number;
  todayCheckin: { success: number; failed: number; total: number };
  proxy24h: { success: number; failed: number; total: number; totalTokens: number };
  performance: { windowSeconds: number; requestsPerMinute: number; tokensPerMinute: number };
};

export type UpdateCenterStatus = {
  currentChannel?: 'stable' | 'development' | null;
  updateAction?: 'upgrade' | 'switch' | null;
  updateBlockedReason?: string | null;
  supported: boolean;
  mode: string;
  reason: string | null;
  currentVersion: string;
  latestRelease: UpdateCenterRelease | null;
  installedVersions: UpdateCenterInstalledVersion[];
  updateState: 'idle' | 'checking' | 'downloading' | 'staging' | 'switching' | 'restarting' | 'healthy' | 'failed' | 'rolled_back' | 'unsupported';
  restartPending: boolean;
  canUpdate: boolean;
  canRollback: boolean;
  lastError: string | null;
  config: UpdateCenterConfig;
  runningTask?: { id: string; status: string; logs?: Array<{ message: string }> } | null;
  lastFinishedTask?: { id: string; status: string; finishedAt?: string | null; error?: string | null } | null;
  runtime?: Record<string, unknown> | null;
};

export type ProxyLogStatusFilter = "all" | "success" | "failed";
export type ProxyLogClientConfidence = "exact" | "heuristic" | "unknown" | null;
export type ProxyLogUsageSource = "upstream" | "self-log" | "unknown" | null;

export type ProxyLogBillingDetails = {
  quotaType: number;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
    billablePromptTokens: number;
    promptTokensIncludeCache: boolean | null;
  };
  pricing: {
    modelRatio: number;
    completionRatio: number;
    cacheRatio: number;
    cacheCreationRatio: number;
    groupRatio: number;
  };
  breakdown: {
    inputPerMillion: number;
    outputPerMillion: number;
    cacheReadPerMillion: number;
    cacheCreationPerMillion: number;
    inputCost: number;
    outputCost: number;
    cacheReadCost: number;
    cacheCreationCost: number;
    totalCost: number;
  };
} | null;

export type ProxyLogListItem = {
  id: number;
  createdAt: string;
  modelRequested: string;
  modelActual: string;
  status: string;
  latencyMs: number;
  isStream?: boolean | null;
  firstByteLatencyMs?: number | null;
  totalTokens: number | null;
  retryCount: number;
  accountId?: number | null;
  siteId?: number | null;
  username?: string | null;
  siteName?: string | null;
  siteUrl?: string | null;
  errorMessage?: string | null;
  downstreamKeyId?: number | null;
  downstreamKeyName?: string | null;
  downstreamKeyGroupName?: string | null;
  downstreamKeyTags?: string[];
  clientFamily?: string | null;
  clientAppId?: string | null;
  clientAppName?: string | null;
  clientConfidence?: ProxyLogClientConfidence;
  usageSource?: ProxyLogUsageSource;
  promptTokens?: number | null;
  completionTokens?: number | null;
  estimatedCost?: number | null;
};

export type ProxyLogDetail = ProxyLogListItem & {
  routeId?: number | null;
  channelId?: number | null;
  httpStatus?: number | null;
  billingDetails?: ProxyLogBillingDetails;
};

export type ProxyLogsSummary = {
  totalCount: number;
  successCount: number;
  failedCount: number;
  totalCost: number;
  totalTokensAll: number;
};

export type ProxyLogsQuery = {
  limit?: number;
  offset?: number;
  status?: ProxyLogStatusFilter;
  search?: string;
  client?: string;
  siteId?: number;
  from?: string;
  to?: string;
};

export type ProxyLogClientOption = {
  value: string;
  label: string;
};

export type ProxyLogsResponse = {
  items: ProxyLogListItem[];
  total: number;
  page: number;
  pageSize: number;
  clientOptions: ProxyLogClientOption[];
  summary: ProxyLogsSummary;
};

export type ProxyDebugTraceListItem = {
  id: number;
  createdAt: string;
  downstreamPath: string;
  clientKind?: string | null;
  sessionId?: string | null;
  requestedModel?: string | null;
  selectedChannelId?: number | null;
  finalStatus?: string | null;
  finalHttpStatus?: number | null;
  finalUpstreamPath?: string | null;
};

export type ProxyDebugTraceDetail = {
  trace: {
    id: number;
    createdAt?: string | null;
    updatedAt?: string | null;
    downstreamPath?: string | null;
    clientKind?: string | null;
    sessionId?: string | null;
    traceHint?: string | null;
    requestedModel?: string | null;
    stickySessionKey?: string | null;
    stickyHitChannelId?: number | null;
    selectedChannelId?: number | null;
    selectedRouteId?: number | null;
    selectedAccountId?: number | null;
    selectedSiteId?: number | null;
    selectedSitePlatform?: string | null;
    endpointCandidatesJson?: string | null;
    endpointRuntimeStateJson?: string | null;
    decisionSummaryJson?: string | null;
    requestHeadersJson?: string | null;
    requestBodyJson?: string | null;
    finalStatus?: string | null;
    finalHttpStatus?: number | null;
    finalUpstreamPath?: string | null;
    finalResponseHeadersJson?: string | null;
    finalResponseBodyJson?: string | null;
  };
  attempts: Array<{
    id: number;
    attemptIndex: number;
    endpoint: string;
    requestPath: string;
    targetUrl: string;
    runtimeExecutor?: string | null;
    requestHeadersJson?: string | null;
    requestBodyJson?: string | null;
    responseStatus?: number | null;
    responseHeadersJson?: string | null;
    responseBodyJson?: string | null;
    rawErrorText?: string | null;
    recoverApplied?: boolean | null;
    downgradeDecision?: boolean | null;
    downgradeReason?: string | null;
    memoryWriteJson?: string | null;
    createdAt?: string | null;
  }>;
};

export type ProxyDebugTracesResponse = {
  items: ProxyDebugTraceListItem[];
};

export type OAuthProviderInfo = {
  provider: string;
  label: string;
  platform: string;
  enabled: boolean;
  loginType: "oauth";
  requiresProjectId: boolean;
  supportsDirectAccountRouting: boolean;
  supportsCloudValidation: boolean;
  supportsNativeProxy: boolean;
};

export type OAuthProvidersResponse = {
  providers: OAuthProviderInfo[];
  defaults?: {
    systemProxyConfigured?: boolean;
  };
};

export type OAuthRouteUnitStrategy = "round_robin" | "stick_until_unavailable";

export type OAuthRouteUnitSummary = {
  id?: number;
  routeUnitId?: number;
  name: string;
  strategy: OAuthRouteUnitStrategy;
  memberCount: number;
};

export type OAuthRouteParticipation =
  | {
      kind: "single";
    }
  | ({
      kind: "route_unit";
    } & OAuthRouteUnitSummary);

export type OAuthStartInstructions = {
  redirectUri: string;
  callbackPort: number;
  callbackPath: string;
  manualCallbackDelayMs: number;
  sshTunnelCommand?: string;
  sshTunnelKeyCommand?: string;
};

export type OAuthStartResponse = {
  provider: string;
  state: string;
  authorizationUrl: string;
  instructions: OAuthStartInstructions;
};

export type OAuthSessionInfo = {
  provider: string;
  state: string;
  status: "pending" | "prepared" | "success" | "error";
  accountId?: number;
  siteId?: number;
  identityRevision?: number;
  error?: string;
};

export type OAuthQuotaWindowInfo = {
  supported: boolean;
  limit?: number | null;
  used?: number | null;
  remaining?: number | null;
  resetAt?: string | null;
  message?: string | null;
};

export type OAuthQuotaInfo = {
  status: "supported" | "unsupported" | "error";
  source: "official" | "reverse_engineered";
  lastSyncAt?: string | null;
  lastError?: string | null;
  providerMessage?: string | null;
  subscription?: {
    planType?: string | null;
    activeStart?: string | null;
    activeUntil?: string | null;
  } | null;
  windows: {
    fiveHour: OAuthQuotaWindowInfo;
    sevenDay: OAuthQuotaWindowInfo;
  };
  lastLimitResetAt?: string | null;
};

export type OAuthConnectionInfo = {
  accountId: number;
  siteId: number;
  provider: string;
  username?: string | null;
  email?: string | null;
  accountKey?: string | null;
  planType?: string | null;
  projectId?: string | null;
  modelCount: number;
  modelsPreview: string[];
  status: "healthy" | "abnormal";
  quota?: OAuthQuotaInfo | null;
  routeChannelCount?: number;
  lastModelSyncAt?: string | null;
  lastModelSyncError?: string | null;
  proxyUrl?: string | null;
  useSystemProxy?: boolean;
  routeUnit?: OAuthRouteUnitSummary | null;
  routeParticipation?: OAuthRouteParticipation | null;
  site?: { id: number; name: string; url: string; platform: string } | null;
};

export type OAuthConnectionsResponse = {
  items: OAuthConnectionInfo[];
  total: number;
  limit: number;
  offset: number;
};

export type OAuthQuotaBatchRefreshResponse = {
  success: boolean;
  refreshed: number;
  failed: number;
  items: Array<{
    accountId: number;
    success: boolean;
    quota?: OAuthQuotaInfo;
    error?: string;
  }>;
};

export type OAuthImportResponse = {
  success: boolean;
  imported: number;
  skipped: number;
  failed: number;
  items: Array<{
    name: string;
    status: "imported" | "skipped" | "failed";
    accountId?: number;
    provider?: string;
    message?: string;
  }>;
};

export type OAuthRouteUnitMutationResponse = {
  success: boolean;
  routeUnit?: OAuthRouteUnitSummary;
};

export type DownstreamApiKeyTrendBucket = {
  startUtc: string | null;
  totalRequests: number;
  successRequests: number;
  failedRequests: number;
  successRate: number | null;
  totalTokens: number;
  totalCost: number;
};

export type DownstreamApiKeyTrendResponse = {
  success: boolean;
  range: "24h" | "7d" | "all";
  item: {
    id: number;
    name: string;
  };
  bucketSeconds: number;
  timeZone?: string | null;
  buckets: DownstreamApiKeyTrendBucket[];
};

export type Sub2ApiPoolConfig = {
  baseUrl: string;
  adminApiKeyConfigured: boolean;
  adminApiKeyMasked: string;
  groupIds: number[];
  maxParallel: number;
};

export type Sub2ApiPoolGroup = {
  id: number;
  name: string;
  platform?: string;
  status?: string;
};

export type Sub2ApiPoolPushResult = {
  total: number;
  created: number;
  skipped: number;
  failed: number;
  items: Array<{
    index: number;
    name: string;
    status: "created" | "skipped" | "failed";
    accountId?: number | string;
    message: string;
  }>;
};

export type SiteCheckinPreset = {
  id: string;
  label: string;
  platform: string;
  automationMode: string;
  rewardKind: string;
};

type ManagementTokenReceipt = Pick<ManagementToken, 'id' | 'accountId' | 'revision'> & {
  success: true;
  coverageRefresh?: unknown;
};

export type AccountTokenPageQuery = {
  tokenId?: number;
  page?: number;
  pageSize?: number;
  q?: string;
  /** 模型关键词：只看该令牌分组里有这些模型的行。 */
  model?: string;
  accountId?: number;
  tokenGroup?: string;
  enabled?: boolean;
  sort?: string;
  order?: 'asc' | 'desc';
};

export type AccountTokenPageRow = ManagementToken & {
  groupRatio: number | null;
  stale: boolean;
  modelCount: number;
  /**
   * ready=已落库可直接用；stale=本次刷新失败但保留了上次成功的清单；
   * pending=后台还没抓到（modelCount 只是暂时为 0，前端显示 …）；
   * unavailable=抓过但失败/上游不给目录。
   */
  modelStatus?: AccountTokenModelStatus;
  /** 本次刷新失败的原因；stale/unavailable 时用来解释模型数从哪来。 */
  modelErrorMessage?: string | null;
  modelFetchedAt?: string | null;
  modelsPreview: string[];
  allowlistInvalid: boolean;
  /** 绑定的账号分组目录行 ID；null 表示没绑定到目录（orphan/unbound）。 */
  groupRefId?: number | null;
  /** 与目录的绑定状态：bound 已绑定；retired 分组已下线；orphan 目录里没有；unbound 未设分组。 */
  groupBindingStatus?: AccountTokenGroupBindingStatus;
  /** 目录里的分组显示名；绑定不到目录时为空。 */
  groupDisplayName?: string | null;
  /** 最近一次令牌同步结果：never 表示后台还没同步过这个账号。 */
  lastSyncStatus?: AccountTokenSyncStatus;
  lastSyncReason?: string | null;
  lastSyncMessage?: string | null;
  lastSyncAt?: string | null;
  lastSyncTokenTotal?: number;
  lastSyncMaskedPending?: number;
};

/** 令牌同步最近一次结果（account_token_sync_states.status）。 */
export type AccountTokenSyncStatus = 'synced' | 'skipped' | 'failed' | 'never';

/** 上游可用分组覆盖汇总：把「未覆盖」拆成可自动补建与账号/站点不可用。 */
export type AccountTokenCoverageSummary = {
  activeGroups: number;
  covered: number;
  gaps: number;
  /** 账号与站点都可用、只缺令牌：后台会自动补建。 */
  eligibleGaps: number;
  accountExpired: number;
  accountDisabled: number;
  siteDisabled: number;
  /** 账号站点可用但缺少访问令牌，补建也无从下手。 */
  missingCredential: number;
  byPlatform: Array<{ platform: string; activeGroups: number; covered: number; eligibleGaps: number }>;
};

/** 模型清单的落库状态：ready 有清单，stale 是上次成功结果，pending 还没抓，unavailable 抓不到。 */
export type AccountTokenModelStatus = 'ready' | 'stale' | 'pending' | 'unavailable';

/** 令牌分组与账号分组目录的绑定状态（与 account_tokens.binding_status 一一对应）。 */
export type AccountTokenGroupBindingStatus = 'bound' | 'retired' | 'orphan' | 'unbound';

/** POST /api/account-tokens/:id/rebind：按账号目录重算绑定，counts 是该账号下令牌的分布。 */
export type AccountTokenRebindResult = {
  tokenId: number;
  accountId: number;
  groupRefId: number | null;
  bindingStatus: AccountTokenGroupBindingStatus;
  scanned: number;
  updated: number;
  counts: { bound: number; retired: number; orphan: number; unbound: number };
};

export type AccountTokenPageResult = {
  items: AccountTokenPageRow[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

function buildAccountTokenPageSearch(query: AccountTokenPageQuery): string {
  const params = new URLSearchParams();
  if (Number.isFinite(query.page) && Number(query.page) > 0) params.set('page', String(query.page));
  if (Number.isFinite(query.pageSize) && Number(query.pageSize) > 0) params.set('pageSize', String(query.pageSize));
  const keyword = (query.q || '').trim();
  if (keyword) params.set('q', keyword);
  const modelKeyword = (query.model || '').trim();
  if (modelKeyword) params.set('model', modelKeyword);
  if (Number.isSafeInteger(query.tokenId) && Number(query.tokenId) > 0) params.set('tokenId', String(query.tokenId));
  if (Number.isFinite(query.accountId) && Number(query.accountId) > 0) params.set('accountId', String(query.accountId));
  const tokenGroup = (query.tokenGroup || '').trim();
  if (tokenGroup) params.set('tokenGroup', tokenGroup);
  if (typeof query.enabled === 'boolean') params.set('enabled', query.enabled ? 'true' : 'false');
  const sort = (query.sort || '').trim();
  if (sort) params.set('sort', sort);
  if (query.order) params.set('order', query.order);
  const search = params.toString();
  return search ? `?${search}` : '';
}

export type AccountTokenModelPageQuery = {
  q?: string;
  page?: number;
  pageSize?: number;
};

export type AccountTokenModelPageResult = {
  tokenId: number;
  tokenName: string;
  tokenGroup: string;
  groupRatio: number | null;
  stale: boolean;
  allowlistInvalid: boolean;
  modelStatus: AccountTokenModelStatus;
  modelFetchedAt: string | null;
  modelErrorMessage: string | null;
  items: string[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

/** 分组模型清单落库状态（与 account_group_models.status 一一对应）。stale=本次刷新失败但保留上次成功清单。 */
export type AccountGroupModelRecordStatus = 'ready' | 'stale' | 'failed' | 'unsupported' | 'pending';

export type AccountGroupModelsPageResult = {
  accountId: number;
  groupValue: string;
  status: AccountGroupModelRecordStatus;
  source: 'pricing' | 'probe' | null;
  fetchedAt: string | null;
  errorMessage: string | null;
  models: string[];
  /** 当前关键词命中的条数。 */
  total: number;
  /** 该分组落库的模型总数（不受关键词影响）。 */
  modelTotal: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

function buildAccountTokenModelPageSearch(query: AccountTokenModelPageQuery): string {
  const params = new URLSearchParams();
  if (Number.isFinite(query.page) && Number(query.page) > 0) params.set('page', String(query.page));
  if (Number.isFinite(query.pageSize) && Number(query.pageSize) > 0) params.set('pageSize', String(query.pageSize));
  const keyword = (query.q || '').trim();
  if (keyword) params.set('q', keyword);
  const search = params.toString();
  return search ? `?${search}` : '';
}

export type AuthInfo = { masked: string };

function parseAuthInfo(value: unknown): AuthInfo {
  if (typeof value !== 'object' || value === null || !('masked' in value) || typeof value.masked !== 'string') {
    throw new Error('服务器返回了无效的认证信息');
  }
  return { masked: value.masked };
}

/** 创建前查重命中项（GET /api/accounts/lookup?view=management）。 */
export type AccountLookupMatch = {
  id: number;
  username?: string | null;
  status?: string | null;
  credentialMode?: string | null;
  identityRevision?: number | null;
  siteId?: number | null;
  balance?: number | null;
  platformUserId?: number | string | null;
  authRecoveryState?: string | null;
};

export const api = {
  // Sites
  addManagementSite: (data: Record<string, unknown>, options: ApiRequestOptions = {}) => request('/api/sites?view=management', { ...options, method: 'POST', body: JSON.stringify(data) }),
  updateManagementSite: (id: number, data: Record<string, unknown>, options: ApiRequestOptions = {}) => request(`/api/sites/${id}?view=management`, { ...options, method: 'PUT', body: JSON.stringify(data) }),
  addManagementAccount: (data: Record<string, unknown>, options: ApiRequestOptions = {}) => request('/api/accounts?view=management', { ...options, method: 'POST', body: JSON.stringify(data) }),
  loginManagementAccount: (data: Record<string, unknown>, options: ApiRequestOptions = {}) => request('/api/accounts/login?view=management', { ...options, method: 'POST', body: JSON.stringify(data) }),
  updateManagementAccount: (id: number, data: Record<string, unknown>, options: ApiRequestOptions = {}) => request<{ success: true; id: number; identityRevision: number }>(`/api/accounts/${id}?view=management`, { ...options, method: 'PUT', body: JSON.stringify(data) }),
  createManagementDownstreamKey: (data: Record<string, unknown>, options: ApiRequestOptions = {}) => request('/api/downstream-keys?view=management', { ...options, method: 'POST', body: JSON.stringify(data) }),
  updateManagementDownstreamKey: (id: number, data: Record<string, unknown>, options: ApiRequestOptions = {}) => request(`/api/downstream-keys/${id}?view=management`, { ...options, method: 'PUT', body: JSON.stringify(data) }),
  getManagementSites: (options: ApiRequestOptions = {}) => request<ManagementSite[]>("/api/sites?view=management", options),
  getManagementAccounts: (refresh = false, options: ApiRequestOptions = {}) => request<ManagementAccountsResponse>(`/api/accounts?view=management${refresh ? "&refresh=1" : ""}`, options),
  getSites: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/sites", requestOptions),
  detectSiteCheckin: (siteId: number, requestOptions: ApiRequestOptions = {}) =>
    request<CheckinDetection>(`/api/sites/${siteId}/checkin-detect`, {
      ...requestOptions,
      method: "POST",
    }),
  getSiteCheckinPresets: (signal?: AbortSignal) =>
    request<SiteCheckinPreset[]>("/api/sites/checkin-presets", { signal }),
  addSite: (data: any, requestOptions: ApiRequestOptions = {}) =>
    request("/api/sites", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateSite: (id: number, data: any, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/sites/${id}`, {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteSite: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/sites/${id}`, { ...requestOptions, method: "DELETE" }),
  batchUpdateSites: (data: any, requestOptions: ApiRequestOptions = {}) =>
    request<{ success: true; successIds: number[]; failedItems: Array<{ id: number; message: string }> }>("/api/sites/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  detectSite: (url: string, options: ApiRequestOptions & SiteDetectOptions = {}) => {
    const { proxyUrl, useSystemProxy, ...requestOptions } = options;
    return request("/api/sites/detect", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({
        url,
        ...(proxyUrl !== undefined ? { proxyUrl } : {}),
        ...(useSystemProxy !== undefined ? { useSystemProxy } : {}),
      }),
    });
  },
  getSiteDisabledModels: (
    siteId: number,
    requestOptions: ApiRequestOptions = {},
  ) => request(`/api/sites/${siteId}/disabled-models`, requestOptions),
  updateSiteDisabledModels: (
    siteId: number,
    models: string[],
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/sites/${siteId}/disabled-models`, {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify({ models }),
    }),
  getSiteAvailableModels: (
    siteId: number,
    requestOptions: ApiRequestOptions = {},
  ) => request(`/api/sites/${siteId}/available-models`, requestOptions),
  probeSiteNow: (
    siteId: number,
    options?: {
      scope?: "single" | "all";
      modelName?: string;
      accountId?: number;
      latencyThresholdMs?: number;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/sites/${siteId}/probe-now`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(options || {}),
      timeoutMs:
        requestOptions.timeoutMs ??
        (options?.scope === "all" ? 120_000 : 30_000),
    }),

  // Accounts
  refreshAccountCoverage: (id: number, expectedRevision: number, options: ApiRequestOptions = {}) => request(`/api/accounts/${id}/coverage`, { ...options, method: "POST", body: JSON.stringify({ expectedRevision }), timeoutMs: options.timeoutMs ?? 120_000 }),
  changeAccountIdentity: (id: number, data: { siteId: number; credentialMode: "session" | "apikey"; accessToken: string; platformUserId?: number; proxyUrl?: string | null; expectedRevision: number; operationKey: string }, options: ApiRequestOptions = {}) => request<{ committed: true; resourceId: number; revision: number }>(`/api/accounts/${id}/identity-change`, { ...options, method: "POST", body: JSON.stringify(data) }),
  reassignAccountToken: (id: number, data: { accountId: number; token: string; expectedRevision: number; targetIdentityRevision: number; operationKey: string }, options: ApiRequestOptions = {}) => request<{ committed: true; resourceId: number; revision: number }>(`/api/account-tokens/${id}/reassign`, { ...options, method: "POST", body: JSON.stringify(data) }),
  getAccounts: async (
    params?: { includeOauth?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) => {
    const result = await request<any>(
      `/api/accounts${buildQueryString(params)}`,
      requestOptions,
    );
    return Array.isArray(result?.accounts) ? result.accounts : result;
  },
  getAccountsSnapshot: async (
    options?: { refresh?: boolean; view?: "list" },
    requestOptions: ApiRequestOptions = {},
  ) => {
    const snapshot = await request<{
      generatedAt: string;
      accounts?: unknown;
      sites?: unknown;
    }>(
      `/api/accounts${buildQueryString({ view: options?.view, refresh: options?.refresh ? 1 : undefined })}`,
      requestOptions,
    );
    return {
      ...snapshot,
      accounts: Array.isArray(snapshot?.accounts) ? snapshot.accounts : [],
      sites: Array.isArray(snapshot?.sites) ? snapshot.sites : [],
    };
  },
  /**
   * 连接列表服务端分页（账号管理切片3）：
   * page 从 1，pageSize 白名单 10/20/50/100，越界 page 由服务端收敛到末页并回写实际 page。
   */
  getAccountsPage: async (
    params: {
      page?: number;
      pageSize?: number;
      q?: string;
      sort?: string;
      order?: "asc" | "desc";
      siteId?: number;
      credentialMode?: "session" | "apikey" | "all";
      hideDisabled?: boolean;
      /** RuntimeHealthState（连通性徽标）；'all'/非法值服务端忽略。 */
      health?: string;
      authState?: string;
      /** AccountBalanceStatus（余额徽标）；'all'/非法值服务端忽略。 */
      balanceStatus?: string;
      /** 签到开关；'all'/非法值服务端忽略。 */
      checkin?: "enabled" | "disabled" | "all";
    } = {},
    requestOptions: ApiRequestOptions = {},
  ) => {
    const result = await request<{
      items?: unknown;
      total?: unknown;
      page?: unknown;
      pageSize?: unknown;
      hasMore?: unknown;
    }>(`/api/accounts/page${buildQueryString(params)}`, requestOptions);
    const total = Number(result?.total);
    const page = Number(result?.page);
    const pageSize = Number(result?.pageSize);
    return {
      items: Array.isArray(result?.items) ? result.items : [],
      total: Number.isFinite(total) ? total : 0,
      page: Number.isFinite(page) && page > 0 ? page : 1,
      pageSize:
        Number.isFinite(pageSize) && pageSize > 0
          ? pageSize
          : (params.pageSize ?? 20),
      hasMore: Boolean(result?.hasMore),
    };
  },
  addAccount: (data: any, requestOptions: ApiRequestOptions = {}) =>
    request("/api/accounts", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  loginAccount: (
    data: {
      accountId?: number;
      siteId: number;
      username: string;
      password: string;
      status?: "active" | "disabled";
      displayName?: string;
      note?: string;
      remark?: string | null;
      proxyUrl?: string | null;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/accounts/login", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  /**
   * 按「站点 + 上游身份」查询已存在的连接，用于创建前查重。
   * 与列表接口同源（view=management），只返回定位与展示需要的字段。
   */
  lookupAccounts: (
    params: { siteId: number; platformUserId: number },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<{
      success: boolean;
      matches: AccountLookupMatch[];
    }>(
      `/api/accounts/lookup?siteId=${encodeURIComponent(String(params.siteId))}&platformUserId=${encodeURIComponent(String(params.platformUserId))}&view=management`,
      requestOptions,
    ),
  verifyToken: (
    data: {
      siteId: number;
      accessToken: string;
      platformUserId?: number;
      credentialMode?: "auto" | "session" | "apikey";
      proxyUrl?: string | null;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/accounts/verify-token", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  rebindAccountSession: (
    id: number,
    data: {
      accessToken: string;
      platformUserId?: number;
      refreshToken?: string;
      tokenExpiresAt?: number;
      expectedIdentityRevision?: number;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/accounts/${id}/rebind-session`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  rebindAccountPassword: (
    id: number,
    data: {
      username?: string;
      password?: string;
      expectedIdentityRevision?: number;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/accounts/${id}/rebind-password`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateAccount: (
    id: number,
    data: any,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/accounts/${id}`, {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteAccount: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/accounts/${id}`, { ...requestOptions, method: "DELETE" }),
  batchUpdateAccounts: (data: any, requestOptions: ApiRequestOptions = {}) =>
    request("/api/accounts/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  refreshBalance: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/accounts/${id}/balance`, {
      ...requestOptions,
      method: "POST",
    }),
  getManagementAccountModels: (id: number, options: ApiRequestOptions = {}) => request<{ siteId: number; siteName: string; models: Array<{ name: string; latencyMs: number | null; disabled: boolean; isManual: boolean }>; totalCount: number; disabledCount: number }>(`/api/accounts/${id}/models`, options),
  getAccountModels: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/accounts/${id}/models`, requestOptions),
  addAccountAvailableModels: (
    accountId: number,
    models: string[],
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/accounts/${accountId}/models/manual`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({ models }),
    }),
  removeAccountManualModels: (
    accountId: number,
    models: string[],
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/accounts/${accountId}/models/manual`, {
      ...requestOptions,
      method: "DELETE",
      body: JSON.stringify({ models }),
    }),
  refreshAccountHealth: (
    data?: { accountId?: number; wait?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/accounts/health/refresh", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data || {}),
      timeoutMs: requestOptions.timeoutMs ?? (data?.wait ? 150_000 : 30_000),
    }),

  // Account tokens
  getManagementAccountTokens: (accountId?: number, options: ApiRequestOptions = {}) => request<ManagementToken[]>(`/api/account-tokens${accountId ? `?accountId=${accountId}` : ""}`, options),
  getAccountTokens: (
    accountId?: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/account-tokens${accountId ? `?accountId=${accountId}` : ""}`,
      requestOptions,
    ),
  getAccountTokensPage: (
    query: AccountTokenPageQuery = {},
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<AccountTokenPageResult>(
      `/api/account-tokens/page${buildAccountTokenPageSearch(query)}`,
      requestOptions,
    ),
  getAccountTokenModelsPage: (
    tokenId: number,
    query: AccountTokenModelPageQuery = {},
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<AccountTokenModelPageResult>(
      `/api/account-tokens/${tokenId}/models${buildAccountTokenModelPageSearch(query)}`,
      requestOptions,
    ),
  /** 按账号分组目录重算该令牌的绑定（orphan/retired 修复用），成功后返回新绑定状态。 */
  rebindAccountToken: (tokenId: number, requestOptions: ApiRequestOptions = {}) =>
    request<AccountTokenRebindResult>(`/api/account-tokens/${tokenId}/rebind`, {
      ...requestOptions,
      method: "POST",
    }),
  addAccountToken: (data: any, requestOptions: ApiRequestOptions = {}) =>
    request("/api/account-tokens", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  addManagementAccountToken: (data: Record<string, unknown>, options: ApiRequestOptions = {}) =>
    request<ManagementTokenReceipt>('/api/account-tokens?view=management', {
      ...options,
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateManagementAccountToken: (id: number, data: Record<string, unknown> & { expectedRevision: number }, options: ApiRequestOptions = {}) =>
    request<ManagementTokenReceipt>(`/api/account-tokens/${id}?view=management`, {
      ...options,
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  updateAccountToken: (
    id: number,
    data: any,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/account-tokens/${id}`, {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteAccountToken: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/account-tokens/${id}`, {
      ...requestOptions,
      method: "DELETE",
    }),
  batchUpdateAccountTokens: (
    data: any,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/account-tokens/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  getAccountTokenGroups: (
    accountId: number,
    requestOptions: ApiRequestOptions = {},
  ) => request(`/api/account-tokens/groups/${accountId}`, requestOptions),
  getAccountTokenGroupSnapshots: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/account-tokens/groups", requestOptions),
  /** 上游可用分组的覆盖汇总（只读本地库，不发上游请求）。 */
  getAccountTokenCoverage: async (requestOptions: ApiRequestOptions = {}): Promise<AccountTokenCoverageSummary> => {
    const result = await request<Partial<AccountTokenCoverageSummary> & { success?: boolean }>(
      "/api/account-token-groups/coverage",
      requestOptions,
    );
    const toCount = (value: unknown) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
    };
    return {
      activeGroups: toCount(result?.activeGroups),
      covered: toCount(result?.covered),
      gaps: toCount(result?.gaps),
      eligibleGaps: toCount(result?.eligibleGaps),
      accountExpired: toCount(result?.accountExpired),
      accountDisabled: toCount(result?.accountDisabled),
      siteDisabled: toCount(result?.siteDisabled),
      missingCredential: toCount(result?.missingCredential),
      byPlatform: Array.isArray(result?.byPlatform)
        ? result.byPlatform.map((row) => ({
          platform: String(row?.platform ?? ''),
          activeGroups: toCount(row?.activeGroups),
          covered: toCount(row?.covered),
          eligibleGaps: toCount(row?.eligibleGaps),
        }))
        : [],
    };
  },
  /**
   * 分组查询服务端分页：一行 = 账号 × 分组，stats 来自全量快照。
   */
  getAccountTokenGroupPage: async (
    params: {
      page?: number;
      pageSize?: number;
      q?: string;
      /** 模型关键词：只看该「账号 × 分组」里有这些模型的行。 */
      model?: string;
      sort?: string;
      order?: "asc" | "desc";
      siteId?: number;
      groupId?: number;
      accountId?: number;
      /** ready|stale|failed|missing；'all' 服务端忽略。 */
      status?: string;
    } = {},
    requestOptions: ApiRequestOptions = {},
  ) => {
    const result = await request<{
      items?: AccountTokenGroupPagePayload["items"];
      total?: unknown;
      page?: unknown;
      pageSize?: unknown;
      hasMore?: unknown;
      stats?: AccountTokenGroupPagePayload["stats"];
    }>(`/api/account-token-groups/page${buildQueryString(params)}`, requestOptions);
    const total = Number(result?.total);
    const page = Number(result?.page);
    const pageSize = Number(result?.pageSize);
    return {
      items: Array.isArray(result?.items) ? result.items : [],
      total: Number.isFinite(total) ? total : 0,
      page: Number.isFinite(page) && page > 0 ? page : 1,
      pageSize: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 20,
      hasMore: result?.hasMore === true,
      stats: result?.stats && typeof result.stats === "object" ? result.stats : null,
    };
  },
  /**
   * 某个「账号 × 分组」下已落库的模型清单（分页 + 关键词），不发上游请求。
   */
  getAccountGroupModelsPage: async (
    accountId: number,
    groupValue: string,
    params: { page?: number; pageSize?: number; q?: string } = {},
    requestOptions: ApiRequestOptions = {},
  ): Promise<AccountGroupModelsPageResult> => {
    const result = await request<{
      status?: unknown;
      source?: unknown;
      fetchedAt?: unknown;
      errorMessage?: unknown;
      models?: unknown;
      total?: unknown;
      modelTotal?: unknown;
      page?: unknown;
      pageSize?: unknown;
      hasMore?: unknown;
    }>(
      `/api/account-token-groups/${accountId}/${encodeURIComponent(groupValue)}/models${buildQueryString(params)}`,
      requestOptions,
    );
    const numeric = (value: unknown, fallback: number): number => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
    };
    return {
      accountId,
      groupValue,
      status: result?.status === 'ready' || result?.status === 'stale'
        || result?.status === 'failed' || result?.status === 'unsupported'
        ? result.status
        : 'pending',
      source: result?.source === 'pricing' || result?.source === 'probe' ? result.source : null,
      fetchedAt: typeof result?.fetchedAt === 'string' ? result.fetchedAt : null,
      errorMessage: typeof result?.errorMessage === 'string' ? result.errorMessage : null,
      models: Array.isArray(result?.models) ? result.models as string[] : [],
      total: numeric(result?.total, 0),
      modelTotal: numeric(result?.modelTotal, 0),
      page: Math.max(1, numeric(result?.page, 1)),
      pageSize: Math.max(1, numeric(result?.pageSize, 50)),
      hasMore: result?.hasMore === true,
    };
  },
  refreshAccountTokenGroupSnapshots: (
    data: { accountIds?: number[]; wait?: boolean } = {},
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/account-tokens/groups/refresh", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
      timeoutMs: requestOptions.timeoutMs ?? (data.wait ? 150_000 : 30_000),
    }),
  setDefaultAccountToken: (
    id: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/account-tokens/${id}/default`, {
      ...requestOptions,
      method: "POST",
    }),
  getAccountTokenValue: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/account-tokens/${id}/value`, requestOptions),
  syncAccountTokens: (
    accountId: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/account-tokens/sync/${accountId}`, {
      ...requestOptions,
      method: "POST",
      timeoutMs: requestOptions.timeoutMs ?? 45_000,
    }),
  syncAllAccountTokens: (
    wait = false,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/account-tokens/sync-all", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(wait ? { wait: true } : {}),
      timeoutMs: requestOptions.timeoutMs ?? (wait ? 150_000 : 30_000),
    }),

  // Check-in
  triggerCheckinAll: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/checkin/trigger", { ...requestOptions, method: "POST" }),
  triggerCheckin: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/checkin/trigger/${id}`, {
      ...requestOptions,
      method: "POST",
    }),
  getCheckinLogs: (params?: string, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/checkin/logs${params ? "?" + params : ""}`, requestOptions),
  updateCheckinSchedule: (
    cron: string,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/checkin/schedule", {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify({ cron }),
    }),

  // Routes
  getManagementRoutes: (options: ApiRequestOptions = {}) =>
    request<ManagedRoute[]>('/api/routes?view=management', options),
  getManagementRouteChannels: (routeId: number, options: ApiRequestOptions = {}) =>
    request<ManagedRouteChannel[]>(`/api/routes/${routeId}/channels?view=management`, options),
  getRoutes: (requestOptions: ApiRequestOptions = {}) =>
    request<ManagedRoute[]>("/api/routes", requestOptions),
  getRoutesLite: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/routes/lite", requestOptions),
  getRoutesSummary: (requestOptions: ApiRequestOptions = {}) =>
    request<RouteSummary[]>("/api/routes/summary", requestOptions),
  getRouteChannels: (routeId: number, requestOptions: ApiRequestOptions = {}) =>
    request<ManagedRouteChannel[]>(`/api/routes/${routeId}/channels`, requestOptions),
  batchAddChannels: (
    routeId: number,
    channels: Array<{
      accountId: number;
      tokenId?: number;
      sourceModel?: string;
    }>,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/routes/${routeId}/channels/batch`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({ channels }),
    }),
  addRoute: (data: RouteWritePayload, requestOptions: ApiRequestOptions = {}) =>
    request<ManagedRoute>("/api/routes", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateRoute: (
    id: number,
    data: RouteWritePayload,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/routes/${id}`, {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  getRouteDefaults: (requestOptions: ApiRequestOptions = {}) => request<{ preset: 'balanced' | 'stable' | 'cost' }>('/api/routes/defaults', requestOptions),
  matchRouteModels: (pattern: string, requestOptions: ApiRequestOptions = {}) => request<{ matches: string[]; error?: string }>(`/api/routes/match-models?pattern=${encodeURIComponent(pattern)}`, requestOptions),
  copyRoute: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request<{ success: boolean; id: number }>(`/api/routes/${id}/copy`, { ...requestOptions, method: 'POST' }),
  previewRoute: (data: RouteDraftPreview, requestOptions: ApiRequestOptions = {}) =>
    request<{ success: boolean; snapshotAt: string; iterations: number; counts: Record<string, number>; decision: RouteDecision; channelIds: Record<number, number | string> }>('/api/routes/preview', { ...requestOptions, method: 'POST', body: JSON.stringify(data) }),
  deleteRoute: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/routes/${id}`, { ...requestOptions, method: "DELETE" }),
  clearRouteCooldown: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/routes/${id}/cooldown/clear`, {
      ...requestOptions,
      method: "POST",
    }),
  batchUpdateRoutes: (
    data: { ids: number[]; action: "enable" | "disable" },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/routes/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  addChannel: (
    routeId: number,
    data: any,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/routes/${routeId}/channels`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateChannel: (
    id: number,
    data: any,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/channels/${id}`, {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  batchUpdateChannels: (
    updates: Array<{ id: number; priority: number; sortOrder?: number }>,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/channels/batch", {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify({ updates }),
    }),
  deleteChannel: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/channels/${id}`, { ...requestOptions, method: "DELETE" }),
  rebuildRoutes: (
    refreshModels = true,
    wait = false,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/routes/rebuild", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({ refreshModels, ...(wait ? { wait: true } : {}) }),
      timeoutMs: requestOptions.timeoutMs ?? (wait ? 150_000 : 30_000),
    }),
  refreshRouteDecisionSnapshots: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/routes/decision/refresh", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({}),
    }),
  getRouteDecision: (model: string, requestOptions: ApiRequestOptions = {}) =>
    request(
      `/api/routes/decision?model=${encodeURIComponent(model)}`,
      requestOptions,
    ),
  getRouteDecisionsBatch: (
    models: string[],
    options?: { refreshPricingCatalog?: boolean; persistSnapshots?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/routes/decision/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({
        models,
        ...(options?.refreshPricingCatalog
          ? { refreshPricingCatalog: true }
          : {}),
        ...(options?.persistSnapshots ? { persistSnapshots: true } : {}),
      }),
    }),
  getRouteDecisionsByRouteBatch: (
    items: Array<{ routeId: number; model: string }>,
    options?: { refreshPricingCatalog?: boolean; persistSnapshots?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/routes/decision/by-route/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({
        items,
        ...(options?.refreshPricingCatalog
          ? { refreshPricingCatalog: true }
          : {}),
        ...(options?.persistSnapshots ? { persistSnapshots: true } : {}),
      }),
    }),
  getRouteWideDecisionsBatch: (
    routeIds: number[],
    options?: { refreshPricingCatalog?: boolean; persistSnapshots?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<{ success: boolean; decisions: Record<string, RouteDecision> }>("/api/routes/decision/route-wide/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({
        routeIds,
        ...(options?.refreshPricingCatalog
          ? { refreshPricingCatalog: true }
          : {}),
        ...(options?.persistSnapshots ? { persistSnapshots: true } : {}),
      }),
    }),

  // Stats
  getDashboard: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/stats/dashboard", requestOptions),
  getDashboardSnapshot: (
    options?: { refresh?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<DashboardSummary>(
      `/api/stats/dashboard${buildQueryString({
        view: "summary",
        ...(options?.refresh ? { refresh: 1 } : {}),
      })}`,
      requestOptions,
    ),
  getDashboardInsights: (
    options?: { refresh?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/stats/dashboard${buildQueryString({
        view: "insights",
        ...(options?.refresh ? { refresh: 1 } : {}),
      })}`,
      requestOptions,
    ),
  getDashboardResourceSummary: (scope: 'all' | 'account' | 'oauth', requestOptions: ApiRequestOptions = {}) => request<import('../shared/routingInsights').DashboardResourceSummary>(`/api/stats/dashboard-resources?scope=${scope}`, requestOptions),
  getResourceCounts: (requestOptions: ApiRequestOptions = {}) => request<import('../shared/routingInsights').ResourceCounts>('/api/stats/resource-counts', requestOptions),
  getRoutingInsights: (scope: 'all' | 'account' | 'oauth', requestOptions: ApiRequestOptions = {}) => request<DashboardInsightResponse>(`/api/stats/routing-insights?scope=${scope}`, requestOptions),
  getInsightLogs: (query: InsightLogQuery, requestOptions: ApiRequestOptions = {}) => {
    const params = new URLSearchParams({ summaryScope: 'filtered' });
    for (const [key, value] of Object.entries(query)) { if (value !== undefined) params.set(key, typeof value === 'boolean' ? value ? '1' : '0' : String(value)); }
    return request<InsightLogsResponse>(`/api/stats/proxy-logs?${params}`, requestOptions);
  },
  getInsightLogDetail: (id: number, requestOptions: ApiRequestOptions = {}) => request<InsightLog>(`/api/stats/proxy-logs/${id}?view=insights`, requestOptions),
  exportInsightLogs: (query: InsightLogQuery, requestOptions: ApiRequestOptions = {}) => {
    const params = buildQueryString(query);
    return withApiResponse(`/api/stats/proxy-logs/export${params}`, requestOptions, async (response) => {
      if (!response.ok) throw await responseError(response);
      return { blob: await response.blob(), count: Number(response.headers.get('x-export-count')), from: response.headers.get('x-export-from'), to: response.headers.get('x-export-to'), timezone: response.headers.get('x-export-timezone') };
    });
  },
  getProxyLogs: (
    params?: ProxyLogsQuery,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/stats/proxy-logs${buildQueryString(params)}`,
      requestOptions,
    ) as Promise<ProxyLogsResponse>,
  getProxyLogsQuery: (
    params?: ProxyLogsQuery,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/stats/proxy-logs${buildQueryString({
        ...params,
        view: "query",
      })}`,
      requestOptions,
    ) as Promise<{
      items: ProxyLogsResponse["items"];
      total: number;
      page: number;
      pageSize: number;
    }>,
  getProxyLogsMeta: (
    params?: Omit<ProxyLogsQuery, "limit" | "offset"> & {
      refresh?: number | boolean;
    },
    requestOptions: ApiRequestOptions = {},
  ) => {
    const refresh =
      params?.refresh === true
        ? 1
        : typeof params?.refresh === "number"
          ? params.refresh
          : undefined;
    const queryParams = {
      ...params,
      view: "meta",
      ...(refresh !== undefined ? { refresh } : {}),
    } as Record<string, string | number | boolean | null | undefined>;
    if (refresh === undefined) delete queryParams.refresh;
    return request(
      `/api/stats/proxy-logs${buildQueryString(queryParams)}`,
      requestOptions,
    ) as Promise<{
      clientOptions: ProxyLogsResponse["clientOptions"];
      summary: ProxyLogsResponse["summary"];
      sites: Array<{ id: number; name: string; status?: string | null }>;
    }>;
  },
  getProxyLogDetail: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(
      `/api/stats/proxy-logs/${id}`,
      requestOptions,
    ) as Promise<ProxyLogDetail>,
  getProxyDebugTraces: (
    params?: { limit?: number },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/stats/proxy-debug/traces${buildQueryString(params)}`,
      requestOptions,
    ) as Promise<ProxyDebugTracesResponse>,
  getProxyDebugTraceDetail: (
    id: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/stats/proxy-debug/traces/${id}`,
      requestOptions,
    ) as Promise<ProxyDebugTraceDetail>,
  checkModels: (accountId: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/models/check/${accountId}`, {
      ...requestOptions,
      method: "POST",
    }),
  getSiteDistribution: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/stats/site-distribution", requestOptions),
  getSiteTrend: (days = 7, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/stats/site-trend?days=${days}`, requestOptions),
  getSiteSnapshot: async (
    days = 7,
    options?: { refresh?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) => {
    const query = buildQueryString({
      days,
      ...(options?.refresh ? { refresh: 1 } : {}),
    });
    const [distribution, trend, sites] = await Promise.all([
      request<{ distribution: any[] }>(
        `/api/stats/site-distribution${query}`,
        requestOptions,
      ),
      request<{ trend: any[] }>(
        `/api/stats/site-trend${query}`,
        requestOptions,
      ),
      request<any[]>("/api/sites", requestOptions),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      distribution: Array.isArray(distribution?.distribution)
        ? distribution.distribution
        : [],
      trend: Array.isArray(trend?.trend) ? trend.trend : [],
      sites: Array.isArray(sites) ? sites : [],
    };
  },
  getModelBySite: (
    siteId?: number,
    days = 7,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/stats/model-by-site?${siteId ? `siteId=${siteId}&` : ""}days=${days}`,
      requestOptions,
    ),

  // Search
  search: (query: string, requestOptions: ApiRequestOptions = {}) =>
    request("/api/search", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({ query, limit: 20 }),
    }),

  // OAuth
  getOAuthProviders: (requestOptions: ApiRequestOptions = {}) =>
    request(
      "/api/oauth/providers",
      requestOptions,
    ) as Promise<OAuthProvidersResponse>,
  startOAuthProvider: (
    provider: string,
    data?: {
      accountId?: number;
      initialStatus?: "active" | "disabled";
      identityChange?: { accountId: number; siteId: number; expectedRevision: number };
      projectId?: string;
      proxyUrl?: string | null;
      useSystemProxy?: boolean;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/oauth/providers/${encodeURIComponent(provider)}/start`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data || {}),
    }) as Promise<OAuthStartResponse>,
  commitOAuthIdentity: (state: string, options: ApiRequestOptions = {}) => request<{ committed: true; resourceId: number; revision: number }>(`/api/oauth/sessions/${encodeURIComponent(state)}/commit-identity`, { ...options, method: "POST" }),
  getOAuthSession: (state: string, requestOptions: ApiRequestOptions = {}) =>
    request(
      `/api/oauth/sessions/${encodeURIComponent(state)}`,
      requestOptions,
    ) as Promise<OAuthSessionInfo>,
  submitOAuthManualCallback: (
    state: string,
    callbackUrl: string,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/oauth/sessions/${encodeURIComponent(state)}/manual-callback`,
      {
        ...requestOptions,
        method: "POST",
        body: JSON.stringify({ callbackUrl }),
      },
    ) as Promise<{ success: true }>,
  getManagementOAuthConnections: (params: { limit: number; offset: number }, options: ApiRequestOptions = {}) => request<OAuthConnectionsResponse>(`/api/oauth/connections${buildQueryString({ ...params, view: "management" })}`, options),
  getOAuthConnections: (
    params?: { limit?: number; offset?: number },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/oauth/connections${buildQueryString(params)}`,
      requestOptions,
    ) as Promise<OAuthConnectionsResponse>,
  refreshOAuthConnectionQuota: (
    accountId: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/oauth/connections/${accountId}/quota/refresh`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({}),
    }) as Promise<{ success: true; quota: OAuthQuotaInfo }>,
  refreshOAuthConnectionQuotaBatch: (
    accountIds: number[],
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/oauth/connections/quota/refresh-batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({ accountIds }),
    }) as Promise<OAuthQuotaBatchRefreshResponse>,
  updateOAuthConnectionProxy: (
    accountId: number,
    data: { proxyUrl?: string | null; useSystemProxy?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/oauth/connections/${accountId}/proxy`, {
      ...requestOptions,
      method: "PATCH",
      body: JSON.stringify(data),
    }) as Promise<{ success: true }>,
  rebindOAuthConnection: (
    accountId: number,
    data?: { proxyUrl?: string | null; useSystemProxy?: boolean },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/oauth/connections/${accountId}/rebind`, {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data || {}),
    }) as Promise<OAuthStartResponse>,
  deleteOAuthConnection: (
    accountId: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/oauth/connections/${accountId}`, {
      ...requestOptions,
      method: "DELETE",
    }) as Promise<{ success: true }>,
  importOAuthConnections: (
    data: Record<string, unknown>,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/oauth/import", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(Array.isArray(data.items) ? data : { data }),
    }) as Promise<OAuthImportResponse>,
  createOAuthRouteUnit: (
    data: {
      accountIds: number[];
      name: string;
      strategy: OAuthRouteUnitStrategy;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/oauth/route-units", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }) as Promise<OAuthRouteUnitMutationResponse>,
  updateOAuthRouteUnit: (
    routeUnitId: number,
    data: { name: string; strategy: OAuthRouteUnitStrategy },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/oauth/route-units/${routeUnitId}`, {
      ...requestOptions,
      method: "PATCH",
      body: JSON.stringify(data),
    }) as Promise<OAuthRouteUnitMutationResponse>,
  deleteOAuthRouteUnit: (
    routeUnitId: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/oauth/route-units/${routeUnitId}`, {
      ...requestOptions,
      method: "DELETE",
    }) as Promise<{ success: true }>,

  getCheckinQuery: async (query: RecordQuery, options: ApiRequestOptions = {}) => checkinQuerySchema.parse(await request<unknown>(`/api/checkin/logs${buildQueryString({ ...query, view: 'query' })}`, options)),
  triggerCheckinBatch: (accountIds: number[], options: ApiRequestOptions = {}) => request<unknown>('/api/checkin/trigger', { ...options, method: 'POST', body: JSON.stringify({ accountIds }) }),
  getEventsQuery: async (query: RecordQuery, options: ApiRequestOptions = {}) => eventsQuerySchema.parse(await request<unknown>(`/api/events${buildQueryString({ ...query, view: 'query' })}`, options)),
  getAnnouncementDetail: async (id: number, options: ApiRequestOptions = {}) => announcementItemSchema.parse(await request<unknown>(`/api/site-announcements/${id}`, options)),
  getAnnouncementsQuery: async (query: RecordQuery, options: ApiRequestOptions = {}) => announcementsQuerySchema.parse(await request<unknown>(`/api/site-announcements${buildQueryString({ ...query, view: 'query' })}`, options)),
  markEventsRead: (ids: number[], options: ApiRequestOptions = {}) => request<unknown>('/api/events/read-batch', { ...options, method: 'POST', body: JSON.stringify({ ids }) }),
  markAnnouncementsRead: (ids: number[], options: ApiRequestOptions = {}) => request<unknown>('/api/site-announcements/read-batch', { ...options, method: 'POST', body: JSON.stringify({ ids }) }),
  getWorkspaceInfo: (options: ApiRequestOptions = {}) => request<{ workspaceName: string }>('/api/settings/workspace', options),
  getOperationsSettings: async (options: ApiRequestOptions = {}) => runtimeSettingsSchema.parse(await request<unknown>('/api/settings/runtime', options)),
  updateOperationsSettings: (data: RuntimeSettingsPayload, options: ApiRequestOptions = {}) =>
    request('/api/settings/runtime?view=management', {
      ...options,
      method: 'PUT',
      timeoutMs: options.timeoutMs ?? 0,
      body: JSON.stringify(data),
    }),
  applyRuntimeSettings: (options: ApiRequestOptions = {}) => request<unknown>('/api/settings/runtime/apply', { ...options, method: 'POST' }),
  getOperationsWebdav: async (options: ApiRequestOptions = {}) => webdavSchema.parse(await request<unknown>('/api/settings/backup/webdav', options)),

  // Events
  getEvents: (params?: string, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/events${params ? "?" + params : ""}`, requestOptions),
  getEventCount: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/events/count", requestOptions),
  markEventRead: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/events/${id}/read`, { ...requestOptions, method: "POST" }),
  markAllEventsRead: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/events/read-all", { ...requestOptions, method: "POST" }),
  clearEvents: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/events", { ...requestOptions, method: "DELETE" }),
  getSiteAnnouncements: (
    params?: string,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/site-announcements${params ? "?" + params : ""}`,
      requestOptions,
    ),
  markSiteAnnouncementRead: (
    id: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/site-announcements/${id}/read`, {
      ...requestOptions,
      method: "POST",
    }),
  markAllSiteAnnouncementsRead: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/site-announcements/read-all", {
      ...requestOptions,
      method: "POST",
    }),
  clearSiteAnnouncements: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/site-announcements", { ...requestOptions, method: "DELETE" }),
  syncSiteAnnouncements: (
    payload?: { siteId?: number },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/site-announcements/sync", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),

  // Customer balances
  getCustomerBalanceSites: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/customer-balances/sites", requestOptions),
  syncCustomerBalanceSite: (siteId: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/customer-balances/sites/${siteId}/sync`, {
      ...requestOptions,
      method: "POST",
      timeoutMs: requestOptions.timeoutMs ?? 180_000,
    }),
  getCustomerBalanceSnapshots: (
    siteId?: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/customer-balances/snapshots${buildQueryString(
        siteId ? { siteId } : undefined,
      )}`,
      requestOptions,
    ),
  getCustomerBalanceSnapshot: (
    id: number,
    params?: { search?: string; status?: string; balance?: string },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/customer-balances/snapshots/${id}${buildQueryString(params)}`,
      requestOptions,
    ),
  clearCustomerBalanceSnapshots: (siteId: number, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/customer-balances/sites/${siteId}/snapshots`, {
      ...requestOptions,
      method: "DELETE",
    }),

  getTasks: (limit = 50, requestOptions: ApiRequestOptions = {}) =>
    request(
      `/api/tasks?limit=${Math.max(1, Math.min(200, Math.trunc(limit)))}`,
      requestOptions,
    ),
  getTask: (id: string, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/tasks/${encodeURIComponent(id)}`, requestOptions),

  // Auth management
  validateAuthToken: (token: string, options: ApiRequestOptions = {}) =>
    withApiResponse(
      "/api/settings/auth/info",
      options,
      async (response) => {
        if (!response.ok) throw await responseError(response);
        return parseAuthInfo(await response.json());
      },
      token.trim(),
    ),
  getAuthInfo: async (options: ApiRequestOptions = {}) =>
    parseAuthInfo(await request<unknown>("/api/settings/auth/info", options)),
  changeAuthToken: async (
    oldToken: string,
    newToken: string,
    options: ApiRequestOptions = {},
  ) => {
    const session = getAuthSession();
    const result = await request<{ success: boolean; message?: string }>(
      "/api/settings/auth/change",
      {
        ...options,
        method: "POST",
        body: JSON.stringify({ oldToken, newToken }),
      },
    );
    if (result.success === true && isCurrentAuthSession(session))
      persistAuthSession(undefined, newToken);
    return result;
  },

  // Sub2API pool
  getSub2ApiPoolConfig: (
    requestOptions: ApiRequestOptions = {},
  ): Promise<Sub2ApiPoolConfig> =>
    request("/api/sub2api-pool/config", requestOptions),
  updateSub2ApiPoolConfig: (
    data: {
      baseUrl?: string;
      adminApiKey?: string;
      clearAdminApiKey?: boolean;
      groupIds?: number[];
      maxParallel?: number;
    },
    requestOptions: ApiRequestOptions = {},
  ): Promise<Sub2ApiPoolConfig> =>
    request("/api/sub2api-pool/config", {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  testSub2ApiPoolConnection: (
    requestOptions: ApiRequestOptions = {},
  ): Promise<{
    success: true;
    message: string;
    groupCount: number;
  }> => request("/api/sub2api-pool/test", { ...requestOptions, method: "POST" }),
  getSub2ApiPoolGroups: (
    requestOptions: ApiRequestOptions = {},
  ): Promise<{ groups: Sub2ApiPoolGroup[] }> =>
    request("/api/sub2api-pool/groups", requestOptions),
  pushSub2ApiPoolAccounts: (
    accounts: Record<string, unknown>[],
    requestOptions: ApiRequestOptions = {},
  ): Promise<Sub2ApiPoolPushResult> =>
    request("/api/sub2api-pool/push", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({ accounts }),
      timeoutMs: requestOptions.timeoutMs ?? 180_000,
    }),
  getRuntimeSettings: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/runtime", requestOptions),
  getBrandList: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/brand-list", requestOptions),
  updateRuntimeSettings: (
    data: RuntimeSettingsPayload,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/settings/runtime", {
      ...requestOptions,
      method: "PUT",
      // 保存模型过滤条件会等待服务端的模型刷新和路由重建。
      timeoutMs: requestOptions.timeoutMs ?? (
        data.globalBlockedBrands !== undefined || data.globalAllowedModels !== undefined ? 0 : undefined
      ),
      body: JSON.stringify(data),
    }),
  getRuntimeHealth: (options: ApiRequestOptions = {}) => request<{ status: string; ready: boolean; version: string }>('/healthz', options),
  getUpdateCenterStatus: (requestOptions: ApiRequestOptions = {}) =>
    request<UpdateCenterStatus>("/api/update-center/status", requestOptions),
  saveUpdateCenterConfig: (
    data: Partial<UpdateCenterConfig>,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/update-center/config", {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  checkUpdateCenter: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/update-center/check", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({}),
    }),
  deployUpdateCenter: (
    data: { targetVersion?: string; targetTag?: string },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/update-center/deploy", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  rollbackUpdateCenter: (
    data: { targetVersion?: string; targetRevision?: string },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/update-center/rollback", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  streamUpdateCenterTaskLogs: (
    taskId: string,
    handlers: {
      onLog?: (entry: {
        message?: string;
        seq?: number;
        createdAt?: string;
      }) => void;
      onDone?: (payload: { status?: string }) => void;
      signal?: AbortSignal;
    },
  ) =>
    streamSse(
      `/api/update-center/tasks/${encodeURIComponent(taskId)}/stream`,
      handlers,
    ),
  testSystemProxy: (
    data: SystemProxyTestRequest,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/settings/system-proxy/test", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
      timeoutMs: requestOptions.timeoutMs ?? 20_000,
    }),
  getRuntimeDatabaseConfig: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/database/runtime", requestOptions),
  updateRuntimeDatabaseConfig: (
    data: {
      dialect: "sqlite" | "mysql" | "postgres";
      connectionString: string;
      ssl?: boolean;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/settings/database/runtime", {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  testExternalDatabaseConnection: (
    data: {
      dialect: "sqlite" | "mysql" | "postgres";
      connectionString: string;
      ssl?: boolean;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/settings/database/test-connection", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  migrateExternalDatabase: (
    data: {
      dialect: "sqlite" | "mysql" | "postgres";
      connectionString: string;
      overwrite?: boolean;
      ssl?: boolean;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/settings/database/migrate", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
      timeoutMs: requestOptions.timeoutMs ?? 120_000,
    }),
  getManagementDownstreamKeys: (options: ApiRequestOptions = {}) => request<{ success: true; items: ManagementDownstreamKey[] }>("/api/downstream-keys?view=management", options),
  resetManagementDownstreamKeyUsage: (id: number, options: ApiRequestOptions = {}) => request(`/api/downstream-keys/${id}/reset-usage?view=management`, { ...options, method: "POST" }),
  getDownstreamKeyValue: (id: number, options: ApiRequestOptions = {}) => request<{ success: true; key: string }>(`/api/downstream-keys/${id}/value`, options),
  getDownstreamApiKeys: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/downstream-keys", requestOptions),
  createDownstreamApiKey: (data: any, requestOptions: ApiRequestOptions = {}) =>
    request("/api/downstream-keys", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateDownstreamApiKey: (
    id: number,
    data: any,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/downstream-keys/${id}`, {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteDownstreamApiKey: (
    id: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/downstream-keys/${id}`, {
      ...requestOptions,
      method: "DELETE",
    }),
  batchDownstreamApiKeys: (
    data: {
      ids: number[];
      action: "enable" | "disable" | "delete" | "resetUsage" | "updateMetadata";
      groupOperation?: "keep" | "set" | "clear";
      groupName?: string;
      tagOperation?: "keep" | "append";
      tags?: string[];
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/downstream-keys/batch", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  resetDownstreamApiKeyUsage: (
    id: number,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(`/api/downstream-keys/${id}/reset-usage`, {
      ...requestOptions,
      method: "POST",
    }),
  getDownstreamApiKeysSummary: (
    params?: {
      range?: "24h" | "7d" | "all";
      status?: "all" | "enabled" | "disabled";
      search?: string;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/downstream-keys/summary${buildQueryString(params)}`,
      requestOptions,
    ),
  getDownstreamApiKeyOverview: (
    id: number,
    requestOptions: ApiRequestOptions = {},
  ) => request(`/api/downstream-keys/${id}/overview`, requestOptions),
  getDownstreamApiKeyTrend: (
    id: number,
    params?: { range?: "24h" | "7d" | "all"; timeZone?: string },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<DownstreamApiKeyTrendResponse>(
      `/api/downstream-keys/${id}/trend${buildQueryString(params)}`,
      requestOptions,
    ),
  exportBackup: (
    type: "all" | "accounts" | "preferences" = "all",
    requestOptions: ApiRequestOptions = {},
  ) =>
    request(
      `/api/settings/backup/export?type=${encodeURIComponent(type)}`,
      requestOptions,
    ),
  importBackup: (data: unknown, requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/backup/import", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({ data }),
    }),
  getBackupWebdavConfig: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/backup/webdav", requestOptions),
  saveBackupWebdavConfig: (
    data: {
      enabled: boolean;
      fileUrl: string;
      username: string;
      password?: string;
      clearPassword?: boolean;
      exportType: "all" | "accounts" | "preferences";
      autoSyncEnabled: boolean;
      autoSyncCron: string;
    },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/settings/backup/webdav", {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  exportBackupToWebdav: (
    type?: "all" | "accounts" | "preferences",
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/settings/backup/webdav/export", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(type ? { type } : {}),
      timeoutMs: requestOptions.timeoutMs ?? 60_000,
    }),
  importBackupFromWebdav: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/backup/webdav/import", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify({}),
      timeoutMs: requestOptions.timeoutMs ?? 60_000,
    }),
  clearRuntimeCache: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/maintenance/clear-cache", {
      ...requestOptions,
      method: "POST",
    }),
  clearUsageData: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/maintenance/clear-usage", {
      ...requestOptions,
      method: "POST",
    }),
  factoryReset: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/maintenance/factory-reset", {
      ...requestOptions,
      method: "POST",
    }),
  testNotification: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/settings/notify/test", { ...requestOptions, method: "POST" }),

  // Monitor embed
  getMonitorConfig: (requestOptions: ApiRequestOptions = {}) =>
    request<{ ldohCookieConfigured: boolean; ldohCookieMasked: string }>("/api/monitor/config", requestOptions),
  updateMonitorConfig: (
    data: { ldohCookie?: string | null },
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<{ success: boolean; message: string; ldohCookieConfigured: boolean; ldohCookieMasked?: string }>("/api/monitor/config", {
      ...requestOptions,
      method: "PUT",
      body: JSON.stringify(data),
    }),
  initMonitorSession: (requestOptions: ApiRequestOptions = {}) =>
    request<{ success: boolean; expiresAt: string }>("/api/monitor/session", { ...requestOptions, method: "POST" }),

  // Models marketplace
  getModelsMarketplace: (
    options?: {
      refresh?: boolean;
      includePricing?: boolean;
      scope?: 'connected' | 'known';
    },
    requestOptions: ApiRequestOptions = {},
  ) => {
    const params = new URLSearchParams();
    if (options?.refresh) params.set("refresh", "1");
    if (options?.includePricing) params.set("includePricing", "1");
    if (options?.scope) params.set("scope", options.scope);
    const query = params.toString();
    return request<ModelsMarketplaceResponse>(`/api/models/marketplace${query ? `?${query}` : ""}`, {
      ...requestOptions,
      timeoutMs:
        requestOptions.timeoutMs ?? (options?.refresh ? 45_000 : 15_000),
    });
  },
  getModelTokenCandidates: (requestOptions: ApiRequestOptions = {}) =>
    request("/api/models/token-candidates", requestOptions),

  // Simple chat test from admin panel
  startTestChatJob: (
    data: TestChatRequestPayload,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/test/chat/jobs", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  getTestChatJob: (jobId: string, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/test/chat/jobs/${encodeURIComponent(jobId)}`, requestOptions),
  deleteTestChatJob: (jobId: string, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/test/chat/jobs/${encodeURIComponent(jobId)}`, {
      ...requestOptions,
      method: "DELETE",
    }),
  startProxyTestJob: (
    data: ProxyTestRequestEnvelope,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<ProxyTestJobResponse>("/api/test/proxy/jobs", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
      timeoutMs: requestOptions.timeoutMs ?? resolveProxyTestTimeoutMs(data),
    }),
  getProxyTestJob: (jobId: string, requestOptions: ApiRequestOptions = {}) =>
    request<ProxyTestJobResponse>(
      `/api/test/proxy/jobs/${encodeURIComponent(jobId)}`,
      requestOptions,
    ),
  deleteProxyTestJob: (jobId: string, requestOptions: ApiRequestOptions = {}) =>
    request(`/api/test/proxy/jobs/${encodeURIComponent(jobId)}`, {
      ...requestOptions,
      method: "DELETE",
    }),
  getProxyFileContentDataUrl: async (
    fileId: string,
    options: Pick<RequestOptions, "signal" | "timeoutMs"> = {},
  ) => {
    return withApiResponse(
      `/v1/files/${encodeURIComponent(fileId)}/content`,
      { method: "GET", ...options },
      async (response) => {
        if (!response.ok) throw await responseError(response);
        const mimeType =
          (response.headers.get("content-type") || "application/octet-stream")
            .split(";")[0]
            .trim() || "application/octet-stream";
        const filename = parseContentDispositionFilename(
          response.headers.get("content-disposition"),
        );
        const base64 = arrayBufferToBase64(await response.arrayBuffer());
        return {
          filename,
          mimeType,
          data: `data:${mimeType};base64,${base64}`,
        };
      },
    );
  },
  getProxyTestFileContentDataUrl: (
    fileId: string,
    identity: Pick<ProxyTestRequestEnvelope, 'downstreamKeyId' | 'forcedChannelId'> = {},
    requestOptions: ApiRequestOptions = {},
  ) => request<{ filename: string | null; mimeType: string; data: string }>('/api/test/proxy', {
    ...requestOptions, method: 'POST', body: JSON.stringify({ method: 'GET', path: `/v1/files/${encodeURIComponent(fileId)}/content`, requestKind: 'empty', ...identity }),
  }),
  testProxy: proxyTestRequest,
  proxyTest: proxyTestRequest,
  testChat: (
    data: TestChatRequestPayload,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request("/api/test/chat", {
      ...requestOptions,
      method: "POST",
      body: JSON.stringify(data),
    }),
  testProxyStream: proxyTestStreamRequest,
  consumeProxyTestEvents,
  proxyTestStream: proxyTestStreamRequest,
  testChatStream: async (
    data: TestChatRequestPayload,
    signal?: AbortSignal,
  ) => {
    return fetchApiResponse("/api/test/chat/stream", {
      method: "POST",
      timeoutMs: 0,
      signal,
      body: JSON.stringify(data),
    });
  },
  // ---- 自营站点 / 本站渠道（/api/site-channels） ----
  getSiteChannelSites: (requestOptions: ApiRequestOptions = {}) =>
    request<SiteChannelSite[]>('/api/site-channels/sites', requestOptions),
  putSiteChannelCredential: (
    siteId: number,
    data: SiteChannelCredentialInput,
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<SiteChannelCredential>(`/api/site-channels/sites/${siteId}/credential`, {
      ...requestOptions,
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteSiteChannelCredential: (siteId: number, requestOptions: ApiRequestOptions = {}) =>
    request<{ success?: boolean }>(`/api/site-channels/sites/${siteId}/credential`, {
      ...requestOptions,
      method: 'DELETE',
    }),
  verifySiteChannelCredential: (siteId: number, requestOptions: ApiRequestOptions = {}) =>
    request<SiteChannelCredential>(`/api/site-channels/sites/${siteId}/credential/verify`, {
      ...requestOptions,
      method: 'POST',
    }),
  syncSiteChannelSite: (siteId: number, requestOptions: ApiRequestOptions = {}) =>
    request<SiteChannelSyncResult>(`/api/site-channels/sites/${siteId}/sync`, {
      ...requestOptions,
      method: 'POST',
    }),
  listSiteChannels: (
    siteId: number,
    params: SiteChannelListParams = {},
    requestOptions: ApiRequestOptions = {},
  ) =>
    request<SiteChannelPage>(
      `/api/site-channels/sites/${siteId}/channels${buildQueryString(params)}`,
      requestOptions,
    ),
  getSiteChannel: (id: number, requestOptions: ApiRequestOptions = {}) =>
    request<SiteChannelDetail>(`/api/site-channels/channels/${id}`, requestOptions),
  getSiteChannelGroupChannels: (tokenGroupId: number, requestOptions: ApiRequestOptions = {}) =>
    request<SiteChannelGroupChannels>(
      `/api/site-channels/groups/${tokenGroupId}/channels`,
      requestOptions,
    ),
  getListingInventory: (query: ListingInventoryQuery, options: ApiRequestOptions = {}) =>
    request<ListingInventory>(`/api/site-listings/inventory${buildQueryString(query)}${query.groupValue === '' ? '&groupValue=' : ''}`, options),
  getListingSummaries: (scopes: ListingScope[], options: ApiRequestOptions = {}) =>
    request<ListingSummary[]>('/api/site-listings/summaries', { ...options, method: 'POST', body: JSON.stringify({ scopes }) }),
  registerListing: (input: ListingRegistration) =>
    request<{ success: true }>('/api/site-listings/registrations', { method: 'POST', body: JSON.stringify(input) }),
  releaseListing: (id: number) =>
    request<{ success: true }>(`/api/site-listings/registrations/${id}`, { method: 'DELETE' }),
  previewListing: (action: ListingAction) =>
    request<ListingPreview>('/api/site-listings/preview', { method: 'POST', body: JSON.stringify(action), timeoutMs: 30000 }),
  executeListing: (planId: string) =>
    request<ListingResult>('/api/site-listings/execute', { method: 'POST', body: JSON.stringify({ planId }), timeoutMs: 90000 }),
};

export type SiteChannelAuthKind = 'new-api-pat' | 'sub2api-admin-key';

export type SiteCredentialCapabilities = {
  accountsRead: boolean | null;
  usersRead: boolean | null;
  channelsRead: boolean | null;
};

export type SiteChannelCredential = {
  authKind: SiteChannelAuthKind | string;
  secretMasked: string;
  capabilities?: SiteCredentialCapabilities;
  capabilityCheckedAt?: string | null;
  status: 'verified' | 'unverified' | 'invalid' | string;
  lastVerifiedAt?: string | null;
  lastError?: string | null;
};

export type SiteChannelCredentialInput = {
  authKind: SiteChannelAuthKind;
  secret: string;
};

export type SiteChannelSite = {
  siteId: number;
  name: string;
  url: string;
  platform: string;
  credential: SiteChannelCredential | null;
  channelCount: number;
  linkCount: number;
  missingCount: number;
  lastSyncedAt?: string | null;
};

export type SiteChannelEntityKind = 'channel' | 'account';

export type SiteChannelRow = {
  id: number;
  externalId: string;
  entityKind: SiteChannelEntityKind | string;
  name: string;
  status: string;
  groups: string[];
  models: string[];
  modelCount: number;
  keyMasked?: string | null;
  billingMode?: string | null;
  platform?: string | null;
  accountType?: string | null;
  schedulable?: boolean | null;
  concurrency?: number | null;
  priority?: number | null;
  rateMultiplier?: number | null;
  cooldownUntil?: string | null;
  lastUsedAt?: string | null;
  modelsError?: string | null;
  modelsFetchedAt?: string | null;
  modelsFailedRounds?: number;
  syncState: 'present' | 'missing' | string;
  missingRounds: number;
  lastSeenAt?: string | null;
  siteId: number;
  upstreamUrl: string | null;
  protocolUrls?: Record<string, string>;
  sources: ListingLink[];
  comparisons: ListingComparison[];
  isMultiKey: boolean;
};

export type SiteChannelPage = {
  items: SiteChannelRow[];
  total: number;
  page: number;
  pageSize: number;
};

export type SiteChannelDetail = SiteChannelRow & {
  firstSeenAt?: string | null;
  upstreamUpdatedAt?: string | null;
};

export type SiteChannelGroupChannels = SiteChannelRow[] | { items: SiteChannelRow[] };

export type SiteChannelSyncResult = {
  created: number;
  updated: number;
  missing: number;
  modelsFetched: number;
  modelsFailed: number;
};

export type SiteChannelListParams = {
  source?: 'manual' | 'receipt' | 'none';
  status?: string;
  q?: string;
  page?: number;
  pageSize?: number;
};
