import { sqliteTable, text, integer, real, uniqueIndex, index, check } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const sites = sqliteTable('sites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  externalCheckinUrl: text('external_checkin_url'),
  remark: text('remark'),
  checkinPreset: text('checkin_preset').notNull().default('auto'),
  checkinDetection: text('checkin_detection'), // Canonical detection result JSON; never upstream replies.
  platform: text('platform').notNull(), // 'new-api' | 'one-api' | 'veloera' | 'one-hub' | 'done-hub' | 'sub2api' | 'orcarouter' | 'cheaperinference' | 'openai' | 'claude' | 'gemini' | 'codex' | 'gemini-cli' | 'antigravity'
  proxyUrl: text('proxy_url'),
  useSystemProxy: integer('use_system_proxy', { mode: 'boolean' }).default(false),
  customHeaders: text('custom_headers'),
  customHeadersOverrideRequestHeaders: integer('custom_headers_override_request_headers', { mode: 'boolean' }).default(false),
  status: text('status').notNull().default('active'), // 'active' | 'disabled'
  isPinned: integer('is_pinned', { mode: 'boolean' }).default(false),
  sortOrder: integer('sort_order').default(0),
  globalWeight: real('global_weight').default(1),
  // 站点级请求并发上限，0 表示不限制。
  maxConcurrency: integer('max_concurrency').notNull().default(0),
  apiKey: text('api_key'),
  postRefreshProbeEnabled: integer('post_refresh_probe_enabled', { mode: 'boolean' }).default(false),
  postRefreshProbeModel: text('post_refresh_probe_model').default(''),
  postRefreshProbeScope: text('post_refresh_probe_scope').default('single'),
  postRefreshProbeLatencyThresholdMs: integer('post_refresh_probe_latency_threshold_ms').default(0),
  // 站点作用域：'upstream' = metapi 接入的上游站点（抽令牌/签到/巡检/路由）；'own' = 自营站点（本站渠道/客户余额）。
  role: text('role').notNull().default('upstream'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  statusIdx: index('sites_status_idx').on(table.status),
  platformUrlUnique: uniqueIndex('sites_role_platform_url_unique').on(table.role, table.platform, table.url),
}));

export const siteApiEndpoints = sqliteTable('site_api_endpoints', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  sortOrder: integer('sort_order').default(0),
  cooldownUntil: text('cooldown_until'),
  lastSelectedAt: text('last_selected_at'),
  lastFailedAt: text('last_failed_at'),
  lastFailureReason: text('last_failure_reason'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteUrlUnique: uniqueIndex('site_api_endpoints_site_url_unique').on(table.siteId, table.url),
  siteEnabledSortIdx: index('site_api_endpoints_site_enabled_sort_idx').on(table.siteId, table.enabled, table.sortOrder),
  siteCooldownIdx: index('site_api_endpoints_site_cooldown_idx').on(table.siteId, table.cooldownUntil),
}));

export const siteDisabledModels = sqliteTable('site_disabled_models', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  modelName: text('model_name').notNull(),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteModelUnique: uniqueIndex('site_disabled_models_site_model_unique').on(table.siteId, table.modelName),
  siteIdIdx: index('site_disabled_models_site_id_idx').on(table.siteId),
}));

export const accounts = sqliteTable('accounts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  identityRevision: integer('identity_revision').notNull().default(1),
  username: text('username'),
  remark: text('remark'),
  accessToken: text('access_token').notNull(),
  apiToken: text('api_token'),
  // 'auto' | 'session' | 'apikey'；auto = 按 accessToken 是否为空推断（旧行为）
  credentialMode: text('credential_mode').notNull().default('auto'),
  balance: real('balance').default(0),
  balanceUsed: real('balance_used').default(0),
  quota: real('quota').default(0),
  unitCost: real('unit_cost'),
  valueScore: real('value_score').default(0),
  status: text('status').default('active'), // 'active' | 'disabled' | 'expired'
  isPinned: integer('is_pinned', { mode: 'boolean' }).default(false),
  sortOrder: integer('sort_order').default(0),
  checkinEnabled: integer('checkin_enabled', { mode: 'boolean' }).default(true),
  lastCheckinAt: text('last_checkin_at'),
  lastBalanceRefresh: text('last_balance_refresh'),
  oauthProvider: text('oauth_provider'),
  oauthAccountKey: text('oauth_account_key'),
  oauthProjectId: text('oauth_project_id'),
  extraConfig: text('extra_config'), // JSON string
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteIdIdx: index('accounts_site_id_idx').on(table.siteId),
  statusIdx: index('accounts_status_idx').on(table.status),
  credentialModeIdx: index('accounts_credential_mode_idx').on(table.credentialMode),
  siteStatusIdx: index('accounts_site_status_idx').on(table.siteId, table.status),
  oauthProviderIdx: index('accounts_oauth_provider_idx').on(table.oauthProvider),
  oauthIdentityIdx: index('accounts_oauth_identity_idx').on(table.oauthProvider, table.oauthAccountKey, table.oauthProjectId),
}));

export const accountTokenGroups = sqliteTable('account_token_groups', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  siteId: integer('site_id').notNull(),
  groupValue: text('group_value').notNull(),
  upstreamGroupId: text('upstream_group_id'),
  name: text('name').notNull(),
  description: text('description'),
  rateMultiplier: real('rate_multiplier'),
  status: text('status').notNull().default('active'), // 'active' | 'missing' | 'retired'
  origin: text('origin').notNull().default('upstream'), // 'upstream' | 'declared'
  missingRounds: integer('missing_rounds').notNull().default(0),
  firstSeenAt: text('first_seen_at').notNull().default(sql`(datetime('now'))`),
  lastSeenAt: text('last_seen_at').notNull().default(sql`(datetime('now'))`),
  lastRefreshAt: text('last_refresh_at'),
  provisionState: text('provision_state').notNull().default('none'), // 'none' | 'created' | 'covered' | 'failed' | 'skipped'
  provisionTokenId: integer('provision_token_id'),
  provisionedAt: text('provisioned_at'),
  provisionAttempts: integer('provision_attempts').notNull().default(0),
  provisionNextRetryAt: text('provision_next_retry_at'),
  provisionError: text('provision_error'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountGroupUnique: uniqueIndex('account_token_groups_account_group_unique').on(table.accountId, table.groupValue),
  accountStatusIdx: index('account_token_groups_account_status_idx').on(table.accountId, table.status),
  provisionStateIdx: index('account_token_groups_provision_state_idx').on(table.accountId, table.provisionState),
}));

export const accountTokens = sqliteTable('account_tokens', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  token: text('token').notNull(),
  // 上游原文（排障/改名比对用），绑定以外键 group_ref_id 为准。
  tokenGroup: text('token_group'),
  groupRefId: integer('group_ref_id').references(() => accountTokenGroups.id, { onDelete: 'set null' }),
  // 'bound' | 'retired' | 'orphan' | 'unbound'（派生列，便于索引筛选）
  bindingStatus: text('binding_status').notNull().default('unbound'),
  modelAllowlist: text('model_allowlist'),
  revision: integer('revision').notNull().default(1),
  accountIdentityRevision: integer('account_identity_revision').notNull().default(1),
  identityStatus: text('identity_status').notNull().default('active'),
  valueStatus: text('value_status').notNull().default('ready'),
  source: text('source').default('manual'), // 'manual' | 'sync' | 'legacy'
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  isDefault: integer('is_default', { mode: 'boolean' }).default(false),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountIdIdx: index('account_tokens_account_id_idx').on(table.accountId),
  accountEnabledIdx: index('account_tokens_account_enabled_idx').on(table.accountId, table.enabled),
  accountGroupRefIdx: index('account_tokens_account_group_ref_idx').on(table.accountId, table.groupRefId),
  // MySQL 要求外键列上有以该列打头的索引，否则会隐式建一个同名索引，导致 schema parity 只在此方言漂移。
  groupRefIdx: index('account_tokens_group_ref_idx').on(table.groupRefId),
  bindingStatusIdx: index('account_tokens_binding_status_idx').on(table.bindingStatus),
  enabledIdx: index('account_tokens_enabled_idx').on(table.enabled),
}));

/**
 * 每个「账号 × 分组」的模型清单快照，由后台刷新任务写入（定价目录或逐令牌探测），
 * 令牌列表、分组页与模型详情只读这张表，请求链路不再等上游目录。
 */
export const accountGroupModels = sqliteTable('account_group_models', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  siteId: integer('site_id').notNull(),
  groupValue: text('group_value').notNull(),
  models: text('models').notNull().default('[]'), // JSON string[]，按名称排序
  modelCount: integer('model_count').notNull().default(0),
  source: text('source').notNull().default('pricing'), // 'pricing' | 'probe'
  status: text('status').notNull().default('ready'), // 'ready' | 'stale' | 'failed' | 'unsupported'
  errorMessage: text('error_message'),
  fetchedAt: text('fetched_at'),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountGroupUnique: uniqueIndex('account_group_models_account_group_unique').on(table.accountId, table.groupValue),
  accountIdx: index('account_group_models_account_id_idx').on(table.accountId),
  fetchedAtIdx: index('account_group_models_fetched_at_idx').on(table.fetchedAt),
}));

/**
 * 每个账号最近一次令牌同步的结果。同步失败原因过去只落在事件流里，
 * 页面无法按账号呈现；令牌列表改为只读这张表。
 */
export const accountTokenSyncStates = sqliteTable('account_token_sync_states', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('never'), // 'synced' | 'skipped' | 'failed' | 'never'
  reason: text('reason'),
  message: text('message'),
  tokenTotal: integer('token_total').notNull().default(0),
  maskedPending: integer('masked_pending').notNull().default(0),
  syncedAt: text('synced_at'),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountUnique: uniqueIndex('account_token_sync_states_account_unique').on(table.accountId),
}));

export const resourceIdentityOperations = sqliteTable('resource_identity_operations', {
  operationKey: text('operation_key').primaryKey(),
  resourceType: text('resource_type').notNull(),
  resourceId: integer('resource_id').notNull(),
  expectedRevision: integer('expected_revision').notNull(),
  beforeIdentity: text('before_identity').notNull(),
  afterIdentity: text('after_identity').notNull(),
  result: text('result').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  resourceIdx: index('resource_identity_operations_resource_idx').on(table.resourceType, table.resourceId),
}));

export const checkinLogs = sqliteTable('checkin_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  status: text('status').notNull(), // 'success' | 'failed' | 'skipped'
  identitySnapshot: text('identity_snapshot'),
  message: text('message'),
  reward: text('reward'),
  presetId: text('preset_id'),
  rewardKind: text('reward_kind', { enum: ['balance', 'points', 'welfare', 'expiring'] }),
  verificationState: text('verification_state', { enum: ['verified', 'unverified', 'not_applicable'] }),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountCreatedIdx: index('checkin_logs_account_created_at_idx').on(table.accountId, table.createdAt),
  createdAtIdx: index('checkin_logs_created_at_idx').on(table.createdAt),
  statusIdx: index('checkin_logs_status_idx').on(table.status),
}));

export const modelAvailability = sqliteTable('model_availability', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  modelName: text('model_name').notNull(),
  available: integer('available', { mode: 'boolean' }),
  isManual: integer('is_manual', { mode: 'boolean' }).default(false),
  latencyMs: integer('latency_ms'),
  checkedAt: text('checked_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountModelUnique: uniqueIndex('model_availability_account_model_unique').on(table.accountId, table.modelName),
  accountAvailableIdx: index('model_availability_account_available_idx').on(table.accountId, table.available),
  modelNameIdx: index('model_availability_model_name_idx').on(table.modelName),
}));

export const tokenModelAvailability = sqliteTable('token_model_availability', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tokenId: integer('token_id').notNull().references(() => accountTokens.id, { onDelete: 'cascade' }),
  modelName: text('model_name').notNull(),
  available: integer('available', { mode: 'boolean' }),
  latencyMs: integer('latency_ms'),
  checkedAt: text('checked_at').default(sql`(datetime('now'))`),
}, (table) => ({
  tokenModelUnique: uniqueIndex('token_model_availability_token_model_unique').on(table.tokenId, table.modelName),
  tokenAvailableIdx: index('token_model_availability_token_available_idx').on(table.tokenId, table.available),
  modelNameIdx: index('token_model_availability_model_name_idx').on(table.modelName),
  availableIdx: index('token_model_availability_available_idx').on(table.available),
}));

export const tokenRoutes = sqliteTable('token_routes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  modelPattern: text('model_pattern').notNull(),
  displayName: text('display_name'),
  displayIcon: text('display_icon'),
  routeMode: text('route_mode').default('pattern'),
  modelMapping: text('model_mapping'), // JSON
  decisionSnapshot: text('decision_snapshot'), // JSON
  decisionRefreshedAt: text('decision_refreshed_at'),
  routingStrategy: text('routing_strategy').default('weighted'),
  routingConfig: text('routing_config'),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  modelPatternIdx: index('token_routes_model_pattern_idx').on(table.modelPattern),
  enabledIdx: index('token_routes_enabled_idx').on(table.enabled),
}));

export const routeGroupSources = sqliteTable('route_group_sources', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  groupRouteId: integer('group_route_id').notNull().references(() => tokenRoutes.id, { onDelete: 'cascade' }),
  sourceRouteId: integer('source_route_id').notNull().references(() => tokenRoutes.id, { onDelete: 'cascade' }),
}, (table) => ({
  groupSourceUnique: uniqueIndex('route_group_sources_group_source_unique').on(table.groupRouteId, table.sourceRouteId),
  sourceRouteIdx: index('route_group_sources_source_route_id_idx').on(table.sourceRouteId),
}));

export const oauthRouteUnits = sqliteTable('oauth_route_units', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  name: text('name').notNull(),
  strategy: text('strategy').notNull().default('round_robin'),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteProviderIdx: index('oauth_route_units_site_provider_idx').on(table.siteId, table.provider),
  enabledIdx: index('oauth_route_units_enabled_idx').on(table.enabled),
}));

export const oauthRouteUnitMembers = sqliteTable('oauth_route_unit_members', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  unitId: integer('unit_id').notNull().references(() => oauthRouteUnits.id, { onDelete: 'cascade' }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  sortOrder: integer('sort_order').default(0),
  successCount: integer('success_count').default(0),
  failCount: integer('fail_count').default(0),
  totalLatencyMs: integer('total_latency_ms').default(0),
  totalCost: real('total_cost').default(0),
  lastUsedAt: text('last_used_at'),
  lastSelectedAt: text('last_selected_at'),
  lastFailAt: text('last_fail_at'),
  consecutiveFailCount: integer('consecutive_fail_count').notNull().default(0),
  cooldownLevel: integer('cooldown_level').notNull().default(0),
  cooldownUntil: text('cooldown_until'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  unitAccountUnique: uniqueIndex('oauth_route_unit_members_unit_account_unique').on(table.unitId, table.accountId),
  accountUnique: uniqueIndex('oauth_route_unit_members_account_unique').on(table.accountId),
  unitSortIdx: index('oauth_route_unit_members_unit_sort_idx').on(table.unitId, table.sortOrder),
  unitCooldownIdx: index('oauth_route_unit_members_unit_cooldown_idx').on(table.unitId, table.cooldownUntil),
}));

export const routeChannels = sqliteTable('route_channels', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  routeId: integer('route_id').notNull().references(() => tokenRoutes.id, { onDelete: 'cascade' }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  tokenId: integer('token_id').references(() => accountTokens.id, { onDelete: 'set null' }),
  oauthRouteUnitId: integer('oauth_route_unit_id'),
  sourceModel: text('source_model'),
  sortOrder: integer('sort_order').notNull().default(0),
  priority: integer('priority').default(0),
  weight: integer('weight').default(10),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  manualOverride: integer('manual_override', { mode: 'boolean' }).default(false),
  successCount: integer('success_count').default(0),
  failCount: integer('fail_count').default(0),
  totalLatencyMs: integer('total_latency_ms').default(0),
  totalCost: real('total_cost').default(0),
  lastUsedAt: text('last_used_at'),
  lastSelectedAt: text('last_selected_at'),
  lastFailAt: text('last_fail_at'),
  consecutiveFailCount: integer('consecutive_fail_count').notNull().default(0),
  cooldownLevel: integer('cooldown_level').notNull().default(0),
  cooldownUntil: text('cooldown_until'),
}, (table) => ({
  routeIdIdx: index('route_channels_route_id_idx').on(table.routeId),
  accountIdIdx: index('route_channels_account_id_idx').on(table.accountId),
  tokenIdIdx: index('route_channels_token_id_idx').on(table.tokenId),
  oauthRouteUnitIdx: index('route_channels_oauth_route_unit_id_idx').on(table.oauthRouteUnitId),
  routeEnabledIdx: index('route_channels_route_enabled_idx').on(table.routeId, table.enabled),
  routeTokenIdx: index('route_channels_route_token_idx').on(table.routeId, table.tokenId),
}));

export const proxyLogs = sqliteTable('proxy_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  routeId: integer('route_id'),
  channelId: integer('channel_id'),
  accountId: integer('account_id'),
  downstreamApiKeyId: integer('downstream_api_key_id'),
  modelRequested: text('model_requested'),
  modelActual: text('model_actual'),
  accessTypeSnapshot: text('access_type_snapshot', { enum: ['account', 'oauth'] }),
  terminationReason: text('termination_reason', { enum: ['completed', 'upstream_error', 'client_abort', 'timeout'] }),
  sourceSnapshot: text('source_snapshot'),
  status: text('status'), // 'success' | 'failed' | 'retried'
  httpStatus: integer('http_status'),
  isStream: integer('is_stream', { mode: 'boolean' }),
  firstByteLatencyMs: integer('first_byte_latency_ms'),
  latencyMs: integer('latency_ms'),
  promptTokens: integer('prompt_tokens'),
  completionTokens: integer('completion_tokens'),
  totalTokens: integer('total_tokens'),
  estimatedCost: real('estimated_cost'),
  billingDetails: text('billing_details'),
  clientFamily: text('client_family'),
  clientAppId: text('client_app_id'),
  clientAppName: text('client_app_name'),
  clientConfidence: text('client_confidence'),
  errorMessage: text('error_message'),
  retryCount: integer('retry_count').default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  createdAtIdx: index('proxy_logs_created_at_idx').on(table.createdAt),
  accountCreatedIdx: index('proxy_logs_account_created_at_idx').on(table.accountId, table.createdAt),
  statusCreatedIdx: index('proxy_logs_status_created_at_idx').on(table.status, table.createdAt),
  modelActualCreatedIdx: index('proxy_logs_model_actual_created_at_idx').on(table.modelActual, table.createdAt),
  downstreamKeyCreatedIdx: index('proxy_logs_downstream_api_key_created_at_idx').on(table.downstreamApiKeyId, table.createdAt),
  accessCreatedIdx: index('proxy_logs_access_created_at_idx').on(table.accessTypeSnapshot, table.createdAt),
  clientAppCreatedIdx: index('proxy_logs_client_app_id_created_at_idx').on(table.clientAppId, table.createdAt),
  clientFamilyCreatedIdx: index('proxy_logs_client_family_created_at_idx').on(table.clientFamily, table.createdAt),
}));

export const proxyDebugTraces = sqliteTable('proxy_debug_traces', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  downstreamPath: text('downstream_path').notNull(),
  clientKind: text('client_kind'),
  sessionId: text('session_id'),
  traceHint: text('trace_hint'),
  requestedModel: text('requested_model'),
  downstreamApiKeyId: integer('downstream_api_key_id'),
  requestHeadersJson: text('request_headers_json'),
  requestBodyJson: text('request_body_json'),
  stickySessionKey: text('sticky_session_key'),
  stickyHitChannelId: integer('sticky_hit_channel_id'),
  selectedChannelId: integer('selected_channel_id'),
  selectedRouteId: integer('selected_route_id'),
  selectedAccountId: integer('selected_account_id'),
  selectedSiteId: integer('selected_site_id'),
  selectedSitePlatform: text('selected_site_platform'),
  endpointCandidatesJson: text('endpoint_candidates_json'),
  endpointRuntimeStateJson: text('endpoint_runtime_state_json'),
  decisionSummaryJson: text('decision_summary_json'),
  finalStatus: text('final_status'),
  finalHttpStatus: integer('final_http_status'),
  finalUpstreamPath: text('final_upstream_path'),
  finalResponseHeadersJson: text('final_response_headers_json'),
  finalResponseBodyJson: text('final_response_body_json'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  createdAtIdx: index('proxy_debug_traces_created_at_idx').on(table.createdAt),
  sessionCreatedIdx: index('proxy_debug_traces_session_created_at_idx').on(table.sessionId, table.createdAt),
  modelCreatedIdx: index('proxy_debug_traces_model_created_at_idx').on(table.requestedModel, table.createdAt),
  finalStatusCreatedIdx: index('proxy_debug_traces_final_status_created_at_idx').on(table.finalStatus, table.createdAt),
}));

export const proxyDebugAttempts = sqliteTable('proxy_debug_attempts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  traceId: integer('trace_id').notNull().references(() => proxyDebugTraces.id, { onDelete: 'cascade' }),
  attemptIndex: integer('attempt_index').notNull(),
  endpoint: text('endpoint').notNull(),
  requestPath: text('request_path').notNull(),
  targetUrl: text('target_url').notNull(),
  runtimeExecutor: text('runtime_executor'),
  requestHeadersJson: text('request_headers_json'),
  requestBodyJson: text('request_body_json'),
  responseStatus: integer('response_status'),
  responseHeadersJson: text('response_headers_json'),
  responseBodyJson: text('response_body_json'),
  rawErrorText: text('raw_error_text'),
  recoverApplied: integer('recover_applied', { mode: 'boolean' }).default(false),
  downgradeDecision: integer('downgrade_decision', { mode: 'boolean' }).default(false),
  downgradeReason: text('downgrade_reason'),
  memoryWriteJson: text('memory_write_json'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  traceAttemptUnique: uniqueIndex('proxy_debug_attempts_trace_attempt_unique').on(table.traceId, table.attemptIndex),
  traceCreatedIdx: index('proxy_debug_attempts_trace_created_at_idx').on(table.traceId, table.createdAt),
}));

export const proxyVideoTasks = sqliteTable('proxy_video_tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  publicId: text('public_id').notNull(),
  upstreamVideoId: text('upstream_video_id').notNull(),
  siteUrl: text('site_url').notNull(),
  tokenValue: text('token_value').notNull(),
  requestedModel: text('requested_model'),
  actualModel: text('actual_model'),
  channelId: integer('channel_id'),
  accountId: integer('account_id'),
  statusSnapshot: text('status_snapshot'),
  upstreamResponseMeta: text('upstream_response_meta'),
  lastUpstreamStatus: integer('last_upstream_status'),
  lastPolledAt: text('last_polled_at'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  publicIdUnique: uniqueIndex('proxy_video_tasks_public_id_unique').on(table.publicId),
  upstreamVideoIdIdx: index('proxy_video_tasks_upstream_video_id_idx').on(table.upstreamVideoId),
  createdAtIdx: index('proxy_video_tasks_created_at_idx').on(table.createdAt),
}));

export const proxyFiles = sqliteTable('proxy_files', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  publicId: text('public_id').notNull(),
  ownerType: text('owner_type').notNull(),
  ownerId: text('owner_id').notNull(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  purpose: text('purpose'),
  byteSize: integer('byte_size').notNull(),
  sha256: text('sha256').notNull(),
  contentBase64: text('content_base64').notNull(),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
  deletedAt: text('deleted_at'),
}, (table) => ({
  publicIdUnique: uniqueIndex('proxy_files_public_id_unique').on(table.publicId),
  ownerLookupIdx: index('proxy_files_owner_lookup_idx').on(table.ownerType, table.ownerId, table.deletedAt),
}));

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value'), // JSON
});

export const adminSnapshots = sqliteTable('admin_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  namespace: text('namespace').notNull(),
  snapshotKey: text('snapshot_key').notNull(),
  payload: text('payload').notNull(),
  generatedAt: text('generated_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  staleUntil: text('stale_until').notNull(),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  namespaceKeyUnique: uniqueIndex('admin_snapshots_namespace_key_unique').on(table.namespace, table.snapshotKey),
  expiresAtIdx: index('admin_snapshots_expires_at_idx').on(table.expiresAt),
  staleUntilIdx: index('admin_snapshots_stale_until_idx').on(table.staleUntil),
}));

export const analyticsProjectionCheckpoints = sqliteTable('analytics_projection_checkpoints', {
  projectorKey: text('projector_key').primaryKey(),
  timeZone: text('time_zone').notNull().default('Local'),
  lastProxyLogId: integer('last_proxy_log_id').notNull().default(0),
  watermarkCreatedAt: text('watermark_created_at'),
  leaseOwner: text('lease_owner'),
  leaseToken: text('lease_token'),
  leaseExpiresAt: text('lease_expires_at'),
  recomputeFromId: integer('recompute_from_id'),
  recomputeRequestedAt: text('recompute_requested_at'),
  recomputeReason: text('recompute_reason'),
  recomputeStartedAt: text('recompute_started_at'),
  recomputeCompletedAt: text('recompute_completed_at'),
  lastProjectedAt: text('last_projected_at'),
  lastSuccessfulAt: text('last_successful_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  recomputeFromIdIdx: index('analytics_projection_checkpoints_recompute_from_id_idx').on(table.recomputeFromId),
  leaseExpiresAtIdx: index('analytics_projection_checkpoints_lease_expires_at_idx').on(table.leaseExpiresAt),
}));

export const insightDayUsage = sqliteTable('insight_day_usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  localDay: text('local_day').notNull(),
  siteIdSnapshot: integer('site_id_snapshot').notNull().default(0),
  platformSnapshot: text('platform_snapshot').notNull().default('unknown'),
  accessType: text('access_type', { enum: ['account', 'oauth', 'unknown'] }).notNull().default('unknown'),
  model: text('model').notNull(),
  successCount: integer('success_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  retriedCount: integer('retried_count').notNull().default(0),
  clientAbortCount: integer('client_abort_count').notNull().default(0),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  promptTokenSamples: integer('prompt_token_samples').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  completionTokenSamples: integer('completion_token_samples').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  totalTokenSamples: integer('total_token_samples').notNull().default(0),
  estimatedCost: real('estimated_cost').notNull().default(0),
  costSamples: integer('cost_samples').notNull().default(0),
  latencySum: integer('latency_sum').notNull().default(0),
  latencySamples: integer('latency_samples').notNull().default(0),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  dimensionsUnique: uniqueIndex('insight_day_usage_dimensions_unique').on(table.localDay, table.siteIdSnapshot, table.platformSnapshot, table.accessType, table.model),
  dayAccessIdx: index('insight_day_usage_day_access_idx').on(table.localDay, table.accessType),
}));

export const siteDayUsage = sqliteTable('site_day_usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  localDay: text('local_day').notNull(),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  totalCalls: integer('total_calls').notNull().default(0),
  successCalls: integer('success_calls').notNull().default(0),
  failedCalls: integer('failed_calls').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  totalSummarySpend: real('total_summary_spend').notNull().default(0),
  totalSiteSpend: real('total_site_spend').notNull().default(0),
  totalLatencyMs: integer('total_latency_ms').notNull().default(0),
  latencyCount: integer('latency_count').notNull().default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  daySiteUnique: uniqueIndex('site_day_usage_day_site_unique').on(table.localDay, table.siteId),
  dayIdx: index('site_day_usage_day_idx').on(table.localDay),
  siteIdx: index('site_day_usage_site_id_idx').on(table.siteId),
  nonNegative: check(
    'site_day_usage_non_negative',
    sql`${table.totalCalls} >= 0 and ${table.successCalls} >= 0 and ${table.failedCalls} >= 0 and ${table.totalTokens} >= 0 and ${table.totalSummarySpend} >= 0 and ${table.totalSiteSpend} >= 0 and ${table.totalLatencyMs} >= 0 and ${table.latencyCount} >= 0`,
  ),
}));

export const siteHourUsage = sqliteTable('site_hour_usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  bucketStartUtc: text('bucket_start_utc').notNull(),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  totalCalls: integer('total_calls').notNull().default(0),
  successCalls: integer('success_calls').notNull().default(0),
  failedCalls: integer('failed_calls').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  totalSummarySpend: real('total_summary_spend').notNull().default(0),
  totalSiteSpend: real('total_site_spend').notNull().default(0),
  totalLatencyMs: integer('total_latency_ms').notNull().default(0),
  latencyCount: integer('latency_count').notNull().default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  hourSiteUnique: uniqueIndex('site_hour_usage_hour_site_unique').on(table.bucketStartUtc, table.siteId),
  hourIdx: index('site_hour_usage_hour_idx').on(table.bucketStartUtc),
  siteIdx: index('site_hour_usage_site_id_idx').on(table.siteId),
  nonNegative: check(
    'site_hour_usage_non_negative',
    sql`${table.totalCalls} >= 0 and ${table.successCalls} >= 0 and ${table.failedCalls} >= 0 and ${table.totalTokens} >= 0 and ${table.totalSummarySpend} >= 0 and ${table.totalSiteSpend} >= 0 and ${table.totalLatencyMs} >= 0 and ${table.latencyCount} >= 0`,
  ),
}));

export const modelDayUsage = sqliteTable('model_day_usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  localDay: text('local_day').notNull(),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  model: text('model').notNull(),
  totalCalls: integer('total_calls').notNull().default(0),
  successCalls: integer('success_calls').notNull().default(0),
  failedCalls: integer('failed_calls').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  totalSpend: real('total_spend').notNull().default(0),
  totalLatencyMs: integer('total_latency_ms').notNull().default(0),
  latencyCount: integer('latency_count').notNull().default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  daySiteModelUnique: uniqueIndex('model_day_usage_day_site_model_unique').on(table.localDay, table.siteId, table.model),
  dayIdx: index('model_day_usage_day_idx').on(table.localDay),
  siteIdx: index('model_day_usage_site_id_idx').on(table.siteId),
  modelIdx: index('model_day_usage_model_idx').on(table.model),
  nonNegative: check(
    'model_day_usage_non_negative',
    sql`${table.totalCalls} >= 0 and ${table.successCalls} >= 0 and ${table.failedCalls} >= 0 and ${table.totalTokens} >= 0 and ${table.totalSpend} >= 0 and ${table.totalLatencyMs} >= 0 and ${table.latencyCount} >= 0`,
  ),
}));

export const downstreamApiKeys = sqliteTable('downstream_api_keys', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  key: text('key').notNull(),
  description: text('description'),
  groupName: text('group_name'),
  tags: text('tags'), // JSON array<string>
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  expiresAt: text('expires_at'),
  maxCost: real('max_cost'),
  usedCost: real('used_cost').default(0),
  maxRequests: integer('max_requests'),
  usedRequests: integer('used_requests').default(0),
  supportedModels: text('supported_models'), // JSON array<string>
  allowedRouteIds: text('allowed_route_ids'), // JSON array<number>
  siteWeightMultipliers: text('site_weight_multipliers'), // JSON object { [siteId]: multiplier }
  excludedSiteIds: text('excluded_site_ids'), // JSON array<number>
  excludedCredentialRefs: text('excluded_credential_refs'), // JSON array<DownstreamExcludedCredentialRef>
  lastUsedAt: text('last_used_at'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  keyUnique: uniqueIndex('downstream_api_keys_key_unique').on(table.key),
  nameIdx: index('downstream_api_keys_name_idx').on(table.name),
  enabledIdx: index('downstream_api_keys_enabled_idx').on(table.enabled),
  expiresAtIdx: index('downstream_api_keys_expires_at_idx').on(table.expiresAt),
}));

export const siteAnnouncements = sqliteTable('site_announcements', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(),
  sourceKey: text('source_key').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  level: text('level').notNull().default('info'),
  sourceUrl: text('source_url'),
  startsAt: text('starts_at'),
  endsAt: text('ends_at'),
  upstreamCreatedAt: text('upstream_created_at'),
  upstreamUpdatedAt: text('upstream_updated_at'),
  firstSeenAt: text('first_seen_at').default(sql`(datetime('now'))`),
  lastSeenAt: text('last_seen_at').default(sql`(datetime('now'))`),
  readAt: text('read_at'),
  dismissedAt: text('dismissed_at'),
  rawPayload: text('raw_payload'),
}, (table) => ({
  siteSourceKeyUnique: uniqueIndex('site_announcements_site_source_key_unique').on(table.siteId, table.sourceKey),
  siteIdFirstSeenAtIdx: index('site_announcements_site_id_first_seen_at_idx').on(table.siteId, table.firstSeenAt),
  readAtIdx: index('site_announcements_read_at_idx').on(table.readAt),
}));

// 历史站点账密表：P3 起只作存量快照的归属映射保留，不再有写入口、不再存新凭据。
export const customerBalanceSiteAccounts = sqliteTable('customer_balance_site_accounts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  username: text('username').notNull(),
  passwordCipher: text('password_cipher').notNull(),
  accessToken: text('access_token'),
  platformUserId: text('platform_user_id'),
  tokenExpiresAt: integer('token_expires_at'),
  lastSyncedAt: text('last_synced_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteUnique: uniqueIndex('customer_balance_site_accounts_site_unique').on(table.siteId),
  siteIdIdx: index('customer_balance_site_accounts_site_id_idx').on(table.siteId),
  lastSyncedAtIdx: index('customer_balance_site_accounts_last_synced_at_idx').on(table.lastSyncedAt),
}));

export const customerBalanceSnapshots = sqliteTable('customer_balance_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // 历史归属：新快照只写 siteId，siteAccountId 留空。外键级联语义保持不变（旧账密表已无写入口）。
  siteAccountId: integer('site_account_id').references(() => customerBalanceSiteAccounts.id, { onDelete: 'cascade' }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(),
  totalUsers: integer('total_users').notNull().default(0),
  activeUsers: integer('active_users').notNull().default(0),
  totalBalance: real('total_balance').notNull().default(0),
  lowBalanceUsers: integer('low_balance_users').notNull().default(0),
  negativeBalanceUsers: integer('negative_balance_users').notNull().default(0),
  zeroBalanceUsers: integer('zero_balance_users').notNull().default(0),
  rawPayload: text('raw_payload'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteCreatedIdx: index('customer_balance_snapshots_site_created_at_idx').on(table.siteId, table.createdAt),
  accountCreatedIdx: index('customer_balance_snapshots_account_created_at_idx').on(table.siteAccountId, table.createdAt),
}));

// 客户余额同步状态：按站点记录最近同步与失败次数（凭据状态仍在 site_admin_credentials）。
export const customerBalanceSiteStates = sqliteTable('customer_balance_site_states', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  lastSyncedAt: text('last_synced_at'),
  lastError: text('last_error'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteUnique: uniqueIndex('customer_balance_site_states_site_unique').on(table.siteId),
  lastSyncedAtIdx: index('customer_balance_site_states_last_synced_at_idx').on(table.lastSyncedAt),
}));

export const customerBalanceSnapshotUsers = sqliteTable('customer_balance_snapshot_users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  snapshotId: integer('snapshot_id').notNull().references(() => customerBalanceSnapshots.id, { onDelete: 'cascade' }),
  upstreamUserId: text('upstream_user_id').notNull(),
  username: text('username'),
  email: text('email'),
  displayName: text('display_name'),
  role: text('role'),
  status: text('status'),
  balance: real('balance').notNull().default(0),
  used: real('used').notNull().default(0),
  quota: real('quota').notNull().default(0),
  groupName: text('group_name'),
  createdAt: text('created_at'),
  lastActiveAt: text('last_active_at'),
  rawPayload: text('raw_payload'),
}, (table) => ({
  snapshotUserUnique: uniqueIndex('customer_balance_snapshot_users_snapshot_user_unique').on(table.snapshotId, table.upstreamUserId),
  snapshotBalanceIdx: index('customer_balance_snapshot_users_snapshot_balance_idx').on(table.snapshotId, table.balance),
  snapshotStatusIdx: index('customer_balance_snapshot_users_snapshot_status_idx').on(table.snapshotId, table.status),
}));

export const events = sqliteTable('events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type').notNull(), // 'checkin' | 'balance' | 'token' | 'proxy' | 'status'
  title: text('title').notNull(),
  message: text('message'),
  level: text('level').notNull().default('info'), // 'info' | 'warning' | 'error'
  read: integer('read', { mode: 'boolean' }).default(false),
  relatedId: integer('related_id'),
  relatedType: text('related_type'), // 'account' | 'site' | 'route'
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  readCreatedIdx: index('events_read_created_at_idx').on(table.read, table.createdAt),
  typeCreatedIdx: index('events_type_created_at_idx').on(table.type, table.createdAt),
  createdAtIdx: index('events_created_at_idx').on(table.createdAt),
}));

// 自营站点管理凭据：一个自营站点一套，用于访问站点侧管理接口（渠道管理）。
export const siteAdminCredentials = sqliteTable('site_admin_credentials', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  authKind: text('auth_kind').notNull(), // 'new-api-pat' | 'sub2api-admin-key' | 'sub2api-jwt'
  secretCipher: text('secret_cipher').notNull(), // encryptSecret() 输出，绝不明文落库
  secretMasked: text('secret_masked').notNull(), // adm_***a1b2
  scopes: text('scopes'), // new-api PAT 权限域；sub2api 记 'full-access'
  // 实测能力（JSON）：accountsRead / usersRead / channelsRead；不再按平台写死 full-access。
  capabilities: text('capabilities'),
  capabilityCheckedAt: text('capability_checked_at'),
  status: text('status').notNull().default('unverified'), // 'verified' | 'unverified' | 'invalid'
  lastVerifiedAt: text('last_verified_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  siteUnique: uniqueIndex('site_admin_credentials_site_unique').on(table.siteId),
  statusIdx: index('site_admin_credentials_status_idx').on(table.status),
}));

// 本站资源快照：上游真值的本地副本，同步只 upsert + 软删（missing），不做物理删除。
// 同一站点可能同时存在渠道与账号（entityKind 区分），所以唯一键必须带 entityKind。
export const siteChannels = sqliteTable('site_channels', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  externalId: text('external_id').notNull(), // 上游渠道/账号 id（统一转字符串）
  entityKind: text('entity_kind').notNull(), // 'channel' | 'account'
  name: text('name').notNull(),
  status: text('status').notNull(), // 'enabled' | 'disabled' | 'auto-disabled' | 'error' | 'expired'
  groups: text('groups').notNull().default('[]'), // JSON string[]；账号优先存分组名
  models: text('models').notNull().default('[]'), // JSON string[]，按名排序
  modelCount: integer('model_count').notNull().default(0),
  keyMasked: text('key_masked'), // 仅 new-api；上游列表不含明文 key
  billingMode: text('billing_mode'), // 仅 new-api 渠道口径；账号为 null
  pricing: text('pricing'), // JSON；仅渠道，账号不保留定价（D19）
  // 账号维度（new-api 渠道恒 null）
  platform: text('platform'), // 账号平台：openai / claude / gemini …
  accountType: text('account_type'), // oauth / apikey / setup-token …
  schedulable: integer('schedulable', { mode: 'boolean' }),
  concurrency: integer('concurrency'),
  priority: integer('priority'),
  rateMultiplier: real('rate_multiplier'),
  cooldownUntil: text('cooldown_until'), // 临时不可调度到期时间
  lastUsedAt: text('last_used_at'),
  // 逐账号模型清单拉取状态（new-api 渠道恒 null）
  modelsFetchedAt: text('models_fetched_at'),
  modelsAttemptedAt: text('models_attempted_at'), // 轮转游标：最小的优先拉
  modelsError: text('models_error'),
  modelsFailedRounds: integer('models_failed_rounds').notNull().default(0),
  raw: text('raw'), // 仅保留适配器白名单内的非敏感配置，禁止保存原始响应。
  upstreamUpdatedAt: text('upstream_updated_at'),
  syncState: text('sync_state').notNull().default('present'), // 'present' | 'missing'
  missingRounds: integer('missing_rounds').notNull().default(0),
  firstSeenAt: text('first_seen_at').notNull().default(sql`(datetime('now'))`),
  lastSeenAt: text('last_seen_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteEntityExternalUnique: uniqueIndex('site_channels_site_entity_external_unique').on(
    table.siteId,
    table.entityKind,
    table.externalId,
  ),
  siteStateIdx: index('site_channels_site_state_idx').on(table.siteId, table.syncState),
  nameIdx: index('site_channels_name_idx').on(table.name),
}));

// 历史兼容：旧渠道与分组关联仅保留原表，不作为令牌投放依据。
export const siteChannelGroupLinks = sqliteTable('site_channel_group_links', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteChannelId: integer('site_channel_id').notNull().references(() => siteChannels.id, { onDelete: 'cascade' }),
  tokenGroupId: integer('token_group_id').notNull().references(() => accountTokenGroups.id, { onDelete: 'cascade' }),
  matchSource: text('match_source').notNull().default('manual'), // 'manual' | 'auto'
  status: text('status').notNull().default('active'), // 'active' | 'suggested' | 'orphan' | 'rejected'
  confidence: integer('confidence').notNull().default(0), // 0-100；manual 记 100
  matchedBy: text('matched_by'), // 'name' | 'models' | 'pricing' | 'mapping' | 'manual'
  evidence: text('evidence'), // JSON：命中模型、价格对比、站点线索
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  note: text('note'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  pairUnique: uniqueIndex('site_channel_group_links_pair_unique').on(table.siteChannelId, table.tokenGroupId),
  groupIdx: index('site_channel_group_links_group_idx').on(table.tokenGroupId),
  stateIdx: index('site_channel_group_links_state_idx').on(table.status, table.matchSource),
}));

// 令牌与版本是历史快照，删除上游令牌不能抹掉投放记录或操作记录。
export const siteTokenListings = sqliteTable('site_token_listings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  siteUrl: text('site_url').notNull(),
  entityKind: text('entity_kind').notNull(), // 'channel' | 'account'
  externalId: text('external_id'),
  tokenId: integer('token_id').notNull(),
  tokenRevision: integer('token_revision').notNull(),
  accountIdentityRevision: integer('account_identity_revision').notNull(),
  source: text('source', { enum: ['manual', 'receipt'] }).notNull(),
  state: text('state', { enum: ['pending', 'bound', 'failed', 'released'] }).notNull(),
  reservationKey: text('reservation_key'), // 未决操作保留占位；确认释放后置空，历史记录可共存。
  operationId: text('operation_id').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  operationUnique: uniqueIndex('site_token_listings_operation_unique').on(table.operationId),
  reservationUnique: uniqueIndex('site_token_listings_reservation_unique').on(table.reservationKey),
  resourceIdx: index('site_token_listings_resource_idx').on(table.siteId, table.entityKind, table.externalId),
  tokenSiteIdx: index('site_token_listings_token_site_idx').on(table.tokenId, table.siteId),
}));

// 审计记录独立于站点和资源的生命周期，只存内部标识与脱敏结果。
export const siteListingOperations = sqliteTable('site_listing_operations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  operationId: text('operation_id').notNull(),
  siteId: integer('site_id').notNull(),
  entityKind: text('entity_kind').notNull(), // 'channel' | 'account'
  externalId: text('external_id'),
  tokenId: integer('token_id'),
  action: text('action').notNull(),
  status: text('status', { enum: ['pending', 'succeeded', 'failed'] }).notNull(),
  message: text('message'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  operationUnique: uniqueIndex('site_listing_operations_operation_unique').on(table.operationId),
  resourceIdx: index('site_listing_operations_resource_idx').on(table.siteId, table.entityKind, table.externalId),
  tokenIdx: index('site_listing_operations_token_idx').on(table.tokenId),
}));
