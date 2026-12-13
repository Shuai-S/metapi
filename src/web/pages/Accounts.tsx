import { formInputStyle } from '../components/formStyles.js';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../api.js";
import CenteredModal from "../components/CenteredModal.js";
import ListToolbar, {
  type ToolbarFilter,
  type ToolbarMoreItem,
} from "./accounts/ListToolbar.js";
import SortableHeader, { resolveSortClick } from "../components/SortableHeader.js";
import GroupModelsModal, { type GroupModelsTarget } from "./accounts/GroupModelsModal.js";
import { useStoredBoolean } from "../components/useStoredBoolean.js";
import { ACCOUNTS_ENABLED_ONLY_STORAGE_KEY } from "../appLocalState.js";
import ResponsiveFormGrid from "../components/ResponsiveFormGrid.js";
import ResponsiveBatchActionBar from "../components/ResponsiveBatchActionBar.js";
import { useToast } from "../components/Toast.js";
import ModernSelect from "../components/ModernSelect.js";
import { MobileCard, MobileField } from "../components/MobileCard.js";
import { useIsMobile } from "../components/useIsMobile.js";
import DeleteConfirmModal from "../components/DeleteConfirmModal.js";
import SiteBadgeLink from "../components/SiteBadgeLink.js";
import { PaginationBar } from "../components/PaginationBar.js";
import { usePagination } from "../components/usePagination.js";
import AccountModelsModal from "./accounts/AccountModelsModal.js";
import AuthRecoveryNotice, {
  authorizationSiteOrigin,
  authRecoveryBadges,
  resolveAuthRecovery,
} from "./accounts/AuthRecoveryNotice.js";
import AccountProxyField from "./accounts/AccountProxyField.js";
import { isLowBalanceAmount, useLowBalanceThreshold } from "./accounts/balanceThreshold.js";
import {
  buildAddAccountPrereqHint,
  buildVerifyFailureHint,
  normalizeVerifyFailureMessage,
} from "./helpers/accountVerifyFeedback.js";
import {
  isTruthyFlag,
  parseAccountExtraConfig,
  parsePositiveInt,
  resolveAccountConnectionDisplay,
  resolveAccountCredentialMode,
} from "./helpers/accountConnection.js";
import {
  clearFocusParams,
  readFocusAccountIntent,
} from "./helpers/navigationFocus.js";
import {
  TokensPanel,
  type TokensEmbeddedToolbar,
} from "./Tokens.js";
import { tr } from "../i18n.js";
import {
  buildCustomReorderUpdates,
} from "./helpers/listSorting.js";
import { shouldIgnoreRowSelectionClick, toggleSelectAllVisible } from "./helpers/rowSelection.js";
import {
  buildAccountsPageRequest,
  CONNECTION_AUTH_STATES,
  connectionListQueryKey,
  readConnectionListQuery,
  readConnectionPagination,
  readConnectionTab,
  writeConnectionListQuery,
  type ConnectionAuthState,
  type ConnectionBalanceStatusFilter,
  type ConnectionCheckinFilter,
  type ConnectionCredentialModeFilter,
  type ConnectionHealthFilter,
  type ConnectionListQuery,
  type ConnectionPageSort,
  type ConnectionTab,
} from "./helpers/connectionListQuery.js";
import { SITE_DOCS_URL } from "../docsLink.js";
import { getSiteInitializationPreset } from "../../shared/siteInitializationPresets.js";
import { parseBatchApiKeys } from "../../shared/apiKeyBatch.js";
import { formatMonthDayTimeLocal } from "./helpers/checkinLogTime.js";

type ConnectionsSegment = ConnectionTab;
type EditableConnectionType = "session" | "apikey" | "password";
type RebindMode = "session" | "password";

/** 分组表可排序字段：全部由服务端/快照排序。 */
type GroupSortField =
  | "account"
  | "site"
  | "group"
  | "rateMultiplier"
  | "status"
  | "modelCount";

type AccountGroupRow = {
  key: string;
  accountId: number;
  accountName: string;
  accountStatus: string;
  siteId?: number;
  siteName: string;
  siteUrl?: string;
  sitePlatform?: string;
  groupValue: string;
  groupName: string;
  groupId?: string;
  groupDescription?: string;
  rateMultiplier: number | null;
  loadStatus: "loaded" | "failed" | "pending";
  errorMessage?: string;
  /** 后台落库的模型数（account_group_models）。 */
  modelCount: number;
  /** 模型目录状态：ready 已就绪 / pending 待拉取 / unavailable 上游没有目录。 */
  modelStatus: "ready" | "pending" | "unavailable";
  modelFetchedAt?: string | null;
};

type AccountTokenGroupPageRow = {
  accountId: number;
  accountName: string;
  accountStatus?: string | null;
  siteId: number;
  siteName: string;
  platform: string;
  group: string;
  groupName: string;
  description: string | null;
  rateMultiplier: number | null;
  status: "ready" | "stale" | "failed" | "missing";
  statusMessage: string | null;
  updatedAt: string | null;
  modelCount: number;
  modelStatus: "ready" | "pending" | "unavailable";
  modelFetchedAt: string | null;
};

type AccountTokenGroupPageStats = {
  eligibleAccountCount?: number;
  groupRowCount?: number;
  pendingAccountCount?: number;
  failedAccountCount?: number;
  lastRefreshAt?: string | null;
};

const ACCOUNT_SEGMENTS: Array<{
  value: ConnectionsSegment;
  label: string;
  tooltip: string;
  tooltipSide: "top" | "bottom";
  tooltipAlign: "start" | "center" | "end";
}> = [
  {
    value: "connections",
    label: "连接",
    tooltip: "全部连接，含仅 API Key 的连接",
    tooltipSide: "bottom",
    tooltipAlign: "start",
  },
  {
    value: "tokens",
    label: "账号令牌管理",
    tooltip: "从账号同步或手动维护，供路由实际调用",
    tooltipSide: "bottom",
    tooltipAlign: "center",
  },
  {
    value: "groups",
    label: "分组查询",
    tooltip: "查看所有账号可用的令牌分组",
    tooltipSide: "bottom",
    tooltipAlign: "end",
  },
];

const SITE_SELECT_SEARCH_PLACEHOLDER = "筛选站点（名称 / 平台 / URL）";
const ACCOUNT_SEARCH_PLACEHOLDER = "搜索账号 / 站点 / 状态 / ID";

function createLoginForm() {
  return { siteId: 0, username: "", password: "", remark: "", proxyUrl: "" };
}

function createTokenForm(credentialMode: "session" | "apikey" = "session") {
  return {
    siteId: 0,
    username: "",
    remark: "",
    accessToken: "",
    platformUserId: "",
    refreshToken: "",
    tokenExpiresAt: "",
    proxyUrl: "",
    credentialMode,
    skipModelFetch: false,
  };
}

function createRebindForm(
  platformUserId = "",
  mode: RebindMode = "session",
  username = "",
) {
  return {
    mode,
    username,
    password: "",
    accessToken: "",
    platformUserId,
    refreshToken: "",
    tokenExpiresAt: "",
  };
}

function resolveConnectionsSegment(search: string): ConnectionsSegment {
  return readConnectionTab(search);
}

function formatGroupRateMultiplier(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "-";
  return `${value.toFixed(2).replace(/\.?0+$/, "")}x`;
}

export default function Accounts() {
  const location = useLocation();
  const navigate = useNavigate();
  const lowBalanceThreshold = useLowBalanceThreshold();
  const activeSegment = useMemo(
    () => resolveConnectionsSegment(location.search),
    [location.search],
  );
  const [accounts, setAccounts] = useState<any[]>([]);
  const [sites, setSites] = useState<any[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** 连接列表筛选/排序全部来自 URL：tab/q/sort/order/siteId/hideDisabled/page/pageSize。 */
  const connectionsQuery = useMemo(
    () => readConnectionListQuery(location.search),
    [location.search],
  );
  const accountSearch = connectionsQuery.q;
  const initialPageRef = useRef(readConnectionPagination(location.search));
  const [pageItems, setPageItems] = useState<any[]>([]);
  const [pageTotal, setPageTotal] = useState(0);
  const [pageLoading, setPageLoading] = useState(false);
 const pageRequestSeqRef = useRef(0);
  const skipInitialPageFetchRef = useRef(true);
  // total 未到时先用 URL 里的页码占位，避免 usePagination 把深链 page 收敛成 1。
  const paginationTotal =
    pageTotal > 0
      ? pageTotal
      : initialPageRef.current.page * initialPageRef.current.pageSize;
  const pagination = usePagination({
    total: paginationTotal,
    defaultPageSize: initialPageRef.current.pageSize,
    // 只在连接页签读写 page/pageSize：同页还挂着分组分页（total=0 时会把 page 抹掉），
    // 两个分页器同时 urlSync 会互相回写造成无限循环。
    urlSync: activeSegment === "connections",
    resetKey: connectionListQueryKey(connectionsQuery),
  });
  const [groupSearch, setGroupSearch] = useState("");
  const [groupModelSearch, setGroupModelSearch] = useState("");
  const [groupStatusFilter, setGroupStatusFilter] = useState("all");
  const [groupSiteFilter, setGroupSiteFilter] = useState("all");
  const [groupSort, setGroupSort] = useState<{
    field: GroupSortField;
    order: "asc" | "desc";
  }>({ field: "account", order: "asc" });
  const [groupModelsTarget, setGroupModelsTarget] = useState<GroupModelsTarget | null>(null);
  const [groupPageItems, setGroupPageItems] = useState<AccountTokenGroupPageRow[]>([]);
  const [groupPageTotal, setGroupPageTotal] = useState(0);
  const [groupStats, setGroupStats] = useState<AccountTokenGroupPageStats | null>(null);
  const groupPagination = usePagination({
    total: groupPageTotal,
    defaultPageSize: 20,
    urlSync: activeSegment === "groups",
    resetKey: `${groupSearch}|${groupModelSearch}|${groupStatusFilter}|${groupSiteFilter}|${groupSort.field}|${groupSort.order}`,
  });
  const [accountGroupsLoading, setAccountGroupsLoading] = useState(false);
  const [accountGroupsRefreshing, setAccountGroupsRefreshing] = useState(false);
  const [storedEnabledOnly, setStoredEnabledOnly] = useStoredBoolean(
    ACCOUNTS_ENABLED_ONLY_STORAGE_KEY,
  );
  const hideDisabledParam = useMemo(
    () => new URLSearchParams(location.search).get("hideDisabled"),
    [location.search],
  );
  // URL 显式给出 hideDisabled 时以 URL 为准；否则沿用本地记住的偏好并在首屏回写 URL。
  const enabledOnly =
    hideDisabledParam === null ? storedEnabledOnly : connectionsQuery.hideDisabled;
  const effectiveQuery = useMemo<ConnectionListQuery>(
    () =>
      connectionsQuery.hideDisabled === enabledOnly
        ? connectionsQuery
        : { ...connectionsQuery, hideDisabled: enabledOnly },
    [connectionsQuery, enabledOnly],
  );
  const [highlightAccountId, setHighlightAccountId] = useState<number | null>(
    null,
  );
  const [expandedAccountIds, setExpandedAccountIds] = useState<number[]>([]);
  const isMobile = useIsMobile();
  const [showAdd, setShowAdd] = useState(false);
  const [addMode, setAddMode] = useState<"token" | "login">("token");
  const [loginForm, setLoginForm] = useState(createLoginForm);
  const [tokenForm, setTokenForm] = useState(() => createTokenForm("session"));
  const [createIntentPresetId, setCreateIntentPresetId] = useState<
    string | null
  >(null);
  const [applyCreatePresetModels, setApplyCreatePresetModels] = useState(false);
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [verifying, setVerifying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionLoading, setActionLoading] = useState<Record<string, boolean>>(
    {},
  );
  const [embeddedTokenToolbar, setEmbeddedTokenToolbar] =
    useState<TokensEmbeddedToolbar | null>(null);
  const [selectedAccountIds, setSelectedAccountIds] = useState<number[]>([]);
  const [batchActionLoading, setBatchActionLoading] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<null | {
    mode: "single" | "batch";
    accountId?: number;
    accountName?: string;
    count?: number;
  }>(null);
  const [editingAccount, setEditingAccount] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({
    connectionType: "session" as EditableConnectionType,
    username: "",
    password: "",
    status: "active",
    checkinEnabled: true,
    unitCost: "",
    remark: "",
    accessToken: "",
    apiToken: "",
    isPinned: false,
    platformUserId: "",
    refreshToken: "",
    tokenExpiresAt: "",
    proxyUrl: "",
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [rebindTarget, setRebindTarget] = useState<any | null>(null);
  const [rebindForm, setRebindForm] = useState(() => createRebindForm());
  const [rebindVerifyResult, setRebindVerifyResult] = useState<any>(null);
  const [rebindVerifying, setRebindVerifying] = useState(false);
  const [rebindSaving, setRebindSaving] = useState(false);
  // Sub2API sites can be rebound with the site email + password, which also
  // captures a refresh token; every other platform still pastes a session.
  const [rebindMode, setRebindMode] = useState<"password" | "token">("token");
  const [rebindLoginForm, setRebindLoginForm] = useState({
    email: "",
    password: "",
  });
  const [modelModal, setModelModal] = useState<{
    open: boolean;
    account: any | null;
    models: Array<{
      name: string;
      latencyMs: number | null;
      disabled: boolean;
      isManual?: boolean;
    }>;
    pendingDisabled: Set<string>;
    loading: boolean;
    saving: boolean;
    siteName: string;
    manualModelsInput: string;
    addingManualModels: boolean;
  }>({
    open: false,
    account: null,
    models: [],
    pendingDisabled: new Set(),
    loading: false,
    saving: false,
    siteName: "",
    manualModelsInput: "",
    addingManualModels: false,
  });
  const rowRefs = useRef<Map<number, HTMLTableRowElement>>(new Map());
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRebindTargetRef = useRef<any | null>(null);
  const modelModalRequestSeqRef = useRef(0);
  const groupLoadSeqRef = useRef(0);
  const rebindOperationRef = useRef(0);
  const tokenVerificationRequestRef = useRef(0);
  const loadConnectionPageRef = useRef<() => void>(() => {});
  const toast = useToast();
  if (rebindTarget) lastRebindTargetRef.current = rebindTarget;
  const activeRebindTarget = rebindTarget || lastRebindTargetRef.current;
  const isRebindSub2Api =
    (activeRebindTarget?.site?.platform || "").toLowerCase() === "sub2api";
  const isConnectionListSegment = activeSegment === "connections";

  const updateConnectionQuery = (
    patch: Partial<ConnectionListQuery>,
    options: { replace?: boolean } = {},
  ) => {
    // 页码交给 usePagination：连接筛选指纹变化时它会重置到第 1 页并从 URL 移除 page。
    // 这里保留 page 参数，避免和它的 URL 回写互相覆盖（否则会把本次筛选写回丢掉）。
    const nextSearch = writeConnectionListQuery(location.search, patch, {
      resetPage: false,
    });
    navigate(
      { pathname: location.pathname, search: nextSearch ? `?${nextSearch}` : "" },
      { replace: options.replace ?? true },
    );
  };
  const handleAccountSearchChange = (next: string) => {
    updateConnectionQuery({ q: next });
  };
  // 表头点击排序：换列用该列首点方向（文本列升序、数值列降序），同列翻转。
  const handleConnectionHeaderSort = (field: string, firstOrder: "asc" | "desc") => {
    const current = connectionsQuery.sort as string;
    if (current === field) {
      updateConnectionQuery({ order: connectionsQuery.order === "asc" ? "desc" : "asc" });
      return;
    }
    updateConnectionQuery({ sort: field as ConnectionPageSort, order: firstOrder });
  };
  const handleGroupHeaderSort = (field: string, firstOrder: "asc" | "desc") => {
    setGroupSort((prev) => {
      const next = resolveSortClick(
        { field: prev.field, direction: prev.order },
        field,
        firstOrder,
      );
      return { field: next.field as GroupSortField, order: next.direction };
    });
  };
  const handleCredentialModeFilterChange = (nextValue: string) => {
    updateConnectionQuery({
      credentialMode:
        nextValue === "all"
          ? null
          : (nextValue as ConnectionCredentialModeFilter),
    });
  };
  const handleCheckinFilterChange = (nextValue: string) => {
    updateConnectionQuery({
      checkin:
        nextValue === "all" ? null : (nextValue as ConnectionCheckinFilter),
    });
  };
  const handleEnabledOnlyChange = (next: boolean) => {
    setStoredEnabledOnly(next);
    updateConnectionQuery({ hideDisabled: next });
  };
  const handleHealthFilterChange = (nextValue: string) => {
    updateConnectionQuery({
      health:
        nextValue === "all" ? null : (nextValue as ConnectionHealthFilter),
    });
  };
  const handleBalanceStatusFilterChange = (nextValue: string) => {
    updateConnectionQuery({
      balanceStatus:
        nextValue === "all"
          ? null
          : (nextValue as ConnectionBalanceStatusFilter),
    });
  };
  const clearAccountSearch = () => updateConnectionQuery({ q: "" });

  /** 连接列表只请求当前页；筛选/排序全部由服务端处理。 */
  const loadConnectionPage = async () => {
    if (!isConnectionListSegment) return;
    const requestId = ++pageRequestSeqRef.current;
    setPageLoading(true);
    try {
      const result = await api.getAccountsPage(
        buildAccountsPageRequest(effectiveQuery, {
          page: pagination.page,
          pageSize: pagination.pageSize,
        }),
      );
      if (pageRequestSeqRef.current !== requestId) return;
      setPageItems(result.items);
      setPageTotal(result.total);
      // 服务端会把越界页码收敛到末页（例如末页被删空），以服务端回写的 page 为准。
      if (result.page !== pagination.page) pagination.setPage(result.page);
    } catch (error: any) {
      if (pageRequestSeqRef.current === requestId) {
        toast.error(error?.message || "加载连接列表失败");
      }
    } finally {
      if (pageRequestSeqRef.current === requestId) setPageLoading(false);
    }
  };
  loadConnectionPageRef.current = () => {
    void loadConnectionPage();
  };

  const load = async (forceRefresh = false) => {
    try {
      const snapshot = await api.getAccountsSnapshot(
        forceRefresh ? { refresh: true } : undefined,
      );
      const nextAccounts = snapshot.accounts;
      const nextSites = snapshot.sites;
      setAccounts(nextAccounts);
      setSites(nextSites);
      setSelectedAccountIds((current) =>
        current.filter((id) =>
          nextAccounts.some((account: any) => account.id === id),
        ),
      );
    } catch (error: any) {
      toast.error(error?.message || "加载账号列表失败");
    } finally {
      setLoaded(true);
      void loadConnectionPageRef.current();
    }
  };
  useEffect(() => {
    void load();
  }, []);

  // 页码/页宽/筛选/排序变化后重新请求当前页；末页被删空时由服务端回写 page 再触发一次。
 useEffect(() => {
   if (!isConnectionListSegment) return;
    // 首屏由 load() 的 finally 触发一次，避免挂载时重复请求同一页。
    if (skipInitialPageFetchRef.current) {
      skipInitialPageFetchRef.current = false;
      return;
    }
   void loadConnectionPageRef.current();
 }, [
    isConnectionListSegment,
    effectiveQuery,
    pagination.page,
    pagination.pageSize,
  ]);

  // 本地记住的「隐藏已禁用」在首屏回写 URL，保证刷新/分享后回到同一筛选。
  useEffect(() => {
    if (hideDisabledParam !== null || !storedEnabledOnly) return;
    updateConnectionQuery({ hideDisabled: true });
    // 只在挂载时对齐一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    tokenVerificationRequestRef.current += 1;
    setVerifyResult(null);
    setVerifying(false);
    return () => { tokenVerificationRequestRef.current += 1; };
  }, [tokenForm.siteId, tokenForm.accessToken, tokenForm.platformUserId, tokenForm.proxyUrl, activeSegment, addMode, showAdd]);

  const selectedTokenSite = useMemo(
    () => sites.find((item) => item.id === tokenForm.siteId) || null,
    [sites, tokenForm.siteId],
  );
  const parsedApiKeys = useMemo(
    () =>
      tokenForm.credentialMode === "apikey"
        ? parseBatchApiKeys(tokenForm.accessToken)
        : [],
    [tokenForm.credentialMode, tokenForm.accessToken],
  );
  const isBatchApiKeyInput =
    tokenForm.credentialMode === "apikey" && parsedApiKeys.length > 1;
  const siteSelectOptions = useMemo(
    () => [
      { value: "0", label: "选择站点" },
      ...sites.map((site: any) => ({
        value: String(site.id),
        label: `${site.name} (${site.platform})`,
        description: site.url || undefined,
      })),
    ],
    [sites],
  );
  const isSub2ApiLoginSelected = sites.find((site: any) => site.id === loginForm.siteId)?.platform?.toLowerCase() === "sub2api";
  const isSub2ApiSelected =
    (selectedTokenSite?.platform || "").toLowerCase() === "sub2api";
  const createIntentPreset = useMemo(
    () => getSiteInitializationPreset(createIntentPresetId),
    [createIntentPresetId],
  );

  const resetAddForms = (
    credentialMode: "session" | "apikey" = "session",
  ) => {
    setAddMode("token");
    setLoginForm(createLoginForm());
    setTokenForm(createTokenForm(credentialMode));
    setCreateIntentPresetId(null);
    setApplyCreatePresetModels(false);
    setVerifyResult(null);
  };

  const closeAddPanel = () => {
    setShowAdd(false);
    setVerifying(false);
    setSaving(false);
    resetAddForms();
  };

  const resolveAccountDisplayName = (account: any) => {
    const username =
      typeof account?.username === "string" ? account.username.trim() : "";
    if (username) return username;
    return resolveAccountCredentialMode(account) === "apikey"
      ? "API Token 连接"
      : "未命名";
  };

  const visibleAccounts = useMemo(() => {
    if (!isConnectionListSegment) return [];
    return pageItems;
  }, [isConnectionListSegment, pageItems]);

  const loadAccountGroupPage = async () => {
    if (activeSegment !== "groups") return;
    const requestId = ++groupLoadSeqRef.current;
    setAccountGroupsLoading(true);
    try {
      const result = await api.getAccountTokenGroupPage({
        page: groupPagination.page,
        pageSize: groupPagination.pageSize,
        q: groupSearch.trim() || undefined,
        model: groupModelSearch.trim() || undefined,
        siteId: groupSiteFilter === "all" ? undefined : Number(groupSiteFilter),
        status: groupStatusFilter === "all" ? undefined : groupStatusFilter,
        sort: groupSort.field,
        order: groupSort.order,
      });
      if (groupLoadSeqRef.current !== requestId) return;
      setGroupPageItems(result.items as AccountTokenGroupPageRow[]);
      setGroupPageTotal(result.total);
      setGroupStats(result.stats);
      if (result.page !== groupPagination.page) {
        groupPagination.setPage(result.page);
      }
    } catch (error: any) {
      if (groupLoadSeqRef.current === requestId) {
        toast.error(error?.message || "加载上游分组失败");
      }
    } finally {
      if (groupLoadSeqRef.current === requestId) {
        setAccountGroupsLoading(false);
        setAccountGroupsRefreshing(false);
      }
    }
  };

  // 手动刷新：等这一轮上游刷新跑完再重新读取当前页，保证按钮状态与结果一致。
  const refreshAccountGroups = async () => {
    setAccountGroupsRefreshing(true);
    try {
      await api.refreshAccountTokenGroupSnapshots({ wait: true });
      await loadAccountGroupPage();
    } catch (error: any) {
      toast.error(error?.message || "刷新上游分组失败");
      setAccountGroupsRefreshing(false);
    }
  };

  /** 服务端分组行（账号 × 分组）映射为表格行模型，渲染层不变。 */
  const groupPageRows = useMemo<AccountGroupRow[]>(
    () =>
      groupPageItems.map((row) => ({
        key: `${row.accountId}:${row.group || "__status"}`,
        accountId: row.accountId,
        accountName: row.accountName,
        accountStatus: row.accountStatus ?? "",
        siteId: row.siteId,
        siteName: row.siteName,
        sitePlatform: row.platform,
        groupValue: row.group || "-",
        groupName: row.group
          ? row.groupName
          : row.status === "failed"
            ? "拉取失败"
            : "未查询",
        groupDescription: row.description ?? undefined,
        rateMultiplier: row.rateMultiplier ?? null,
        loadStatus:
          row.status === "ready" || row.status === "stale"
            ? "loaded"
            : row.status === "failed"
              ? "failed"
              : "pending",
        errorMessage: row.statusMessage ?? undefined,
        modelCount: Number(row.modelCount) || 0,
        modelStatus: row.modelStatus ?? "pending",
        modelFetchedAt: row.modelFetchedAt ?? null,
      })),
    [groupPageItems],
  );
  const visibleGroupRows = groupPageRows;
  const hasGroupSearch = groupSearch.trim().length > 0 || groupModelSearch.trim().length > 0;
  const groupSummary = groupStats
    ? [
        `${groupStats.eligibleAccountCount ?? 0} 账号`,
        `${groupStats.groupRowCount ?? 0} 分组`,
        (groupStats.pendingAccountCount ?? 0) > 0
          ? `${groupStats.pendingAccountCount} 待查询`
          : null,
        (groupStats.failedAccountCount ?? 0) > 0
          ? `${groupStats.failedAccountCount} 失败`
          : null,
        groupStats.lastRefreshAt
          ? `上次刷新 ${formatMonthDayTimeLocal(
              new Date(groupStats.lastRefreshAt).toISOString(),
            )}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  // 分组行由服务端分页返回；关键词/站点/状态/排序全部下推服务端。
  useEffect(() => {
    if (activeSegment !== "groups" || !loaded) return;
    void loadAccountGroupPage();
  }, [
    activeSegment,
    loaded,
    groupPagination.page,
    groupPagination.pageSize,
    groupSearch,
    groupModelSearch,
    groupStatusFilter,
    groupSiteFilter,
    groupSort.field,
    groupSort.order,
  ]);

  const hasAccountSearch = accountSearch.trim().length > 0;
  const allVisibleAccountsSelected =
    visibleAccounts.length > 0 &&
    visibleAccounts.every((account) => selectedAccountIds.includes(account.id));
  const verifyFailureHint = buildVerifyFailureHint(verifyResult);
  const addAccountPrereqHint = buildAddAccountPrereqHint(verifyResult);
  const editingOriginalConnectionType = editingAccount
    ? resolveAccountConnectionDisplay(editingAccount).type
    : "session";
  const editPasswordPlaceholder =
    editingOriginalConnectionType === "password"
      ? "账号密码（留空则保留已保存密码）"
      : "账号密码（转换为 Password 必填）";

  const setSegment = (nextSegment: ConnectionsSegment) => {
    const params = new URLSearchParams(location.search);
    if (nextSegment === "connections") params.delete("tab");
    else params.set("tab", nextSegment);
    params.delete("page");
    const nextSearch = params.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : "",
      },
      { replace: false },
    );
  };

  useEffect(() => {
    if (isConnectionListSegment) return;
    closeAddPanel();
    if (rebindTarget) closeRebindPanel();
    setEditingAccount(null);
  }, [activeSegment, isConnectionListSegment]);

  useEffect(() => {
    if (activeSegment === "tokens") return;
    setEmbeddedTokenToolbar(null);
  }, [activeSegment]);

  useEffect(() => {
    if (!isConnectionListSegment || !loaded) return;
    const params = new URLSearchParams(location.search);
    const shouldOpenCreate = isTruthyFlag(params.get("create"));
    const requestedSiteId = parsePositiveInt(params.get("siteId"));
    if (!shouldOpenCreate || !requestedSiteId) return;

    const credentialMode =
      params.get("credentialMode") === "apikey" ? "apikey" : "session";
    const initializationPreset = getSiteInitializationPreset(
      params.get("initPreset"),
    );
    setShowAdd(true);
    setAddMode("token");
    setVerifyResult(null);
    setCreateIntentPresetId(initializationPreset?.id || null);
    setApplyCreatePresetModels(
      Boolean(initializationPreset?.recommendedModels?.length),
    );
    setLoginForm(createLoginForm());
    setTokenForm({
      ...createTokenForm(credentialMode),
      siteId: requestedSiteId,
      skipModelFetch:
        credentialMode === "apikey" &&
        initializationPreset?.recommendedSkipModelFetch === true,
    });

    params.delete("create");
    params.delete("siteId");
    params.delete("from");
    params.delete("initPreset");
    params.delete("credentialMode");
    const nextSearch = params.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : "",
      },
      { replace: true },
    );
  }, [isConnectionListSegment, loaded, location.pathname, location.search, navigate]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const handleLoginAdd = async () => {
    if (!loginForm.siteId || !loginForm.username || !loginForm.password) return;
    setSaving(true);
    try {
      const result = await api.loginAccount({ ...loginForm, proxyUrl: loginForm.proxyUrl.trim() || undefined });
      if (result.success) {
        closeAddPanel();
        const msg = result.apiTokenFound
          ? `账号 "${loginForm.username}" 已添加，API Token 已自动获取`
          : `账号 "${loginForm.username}" 已添加（未找到 API Token，请手动设置）`;
        toast.success(msg);
        load(true);
      } else {
        toast.error(result.message || "登录失败");
      }
    } catch (e: any) {
      toast.error(e.message || "登录请求失败");
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyToken = async () => {
    if (!tokenForm.siteId || !tokenForm.accessToken) return;
    if (isBatchApiKeyInput) {
      toast.info(
        `检测到 ${parsedApiKeys.length} 个 API Token，批量模式会在添加时逐条校验`,
      );
      return;
    }
    const credentialMode =
      tokenForm.credentialMode === "apikey" ? "apikey" : "session";
    const requestId = ++tokenVerificationRequestRef.current;
    setVerifying(true);
    setVerifyResult(null);
    try {
      const result = await api.verifyToken({
        siteId: tokenForm.siteId,
        accessToken: tokenForm.accessToken,
        platformUserId: tokenForm.platformUserId
          ? parseInt(tokenForm.platformUserId)
          : undefined,
        credentialMode,
        proxyUrl: tokenForm.proxyUrl.trim() || undefined,
      });
      if (tokenVerificationRequestRef.current !== requestId) return;
      setVerifyResult(result);
      if (result.success) {
        if (result.tokenType === "apikey") {
          toast.success(
            `API Token 验证成功（可用模型 ${result.modelCount || 0} 个）`,
          );
        } else {
          toast.success(
            `Session 验证成功: ${result.userInfo?.username || "未知用户"}`,
          );
        }
      } else {
        toast.error(
          normalizeVerifyFailureMessage(result.message || "Token 无效"),
        );
      }
    } catch (e: any) {
      if (tokenVerificationRequestRef.current !== requestId) return;
      toast.error(normalizeVerifyFailureMessage(e?.message));
      setVerifyResult({ success: false, message: e?.message });
    } finally {
      if (tokenVerificationRequestRef.current === requestId) setVerifying(false);
    }
  };

  const handleTokenAdd = async () => {
    if (!tokenForm.siteId || !tokenForm.accessToken) return;
    if (
      !isBatchApiKeyInput &&
      !verifyResult?.success &&
      !tokenForm.skipModelFetch
    ) {
      toast.error("请先验证 Token 成功后再添加账号");
      return;
    }
    const credentialMode =
      tokenForm.credentialMode === "apikey" ? "apikey" : "session";
    const initializationPreset = createIntentPreset;
    setSaving(true);
    try {
      const result = await api.addAccount({
        siteId: tokenForm.siteId,
        username: tokenForm.username.trim() || undefined,
        remark: tokenForm.remark.trim() || undefined,
        accessToken: tokenForm.accessToken,
        accessTokens: isBatchApiKeyInput ? parsedApiKeys : undefined,
        platformUserId: tokenForm.platformUserId
          ? parseInt(tokenForm.platformUserId)
          : undefined,
        refreshToken:
          isSub2ApiSelected && tokenForm.refreshToken.trim()
            ? tokenForm.refreshToken.trim()
            : undefined,
        tokenExpiresAt:
          isSub2ApiSelected && tokenForm.tokenExpiresAt.trim()
            ? Number.parseInt(tokenForm.tokenExpiresAt.trim(), 10)
            : undefined,
        credentialMode,
        skipModelFetch: tokenForm.skipModelFetch,
        proxyUrl: tokenForm.proxyUrl.trim() || undefined,
      });
      if (result?.batch) {
        closeAddPanel();
        const createdCount = Number(result.createdCount) || 0;
        const failedCount = Number(result.failedCount) || 0;
        if (createdCount > 0) {
          toast.success(
            `批量添加完成：成功 ${createdCount}，失败 ${failedCount}`,
          );
        }
        const failedItems = Array.isArray(result.items)
          ? result.items.filter((item: any) => item?.status === "failed")
          : [];
        if (failedItems.length > 0) {
          const firstMessage = failedItems[0]?.message || "创建失败";
          toast.error(`失败 ${failedItems.length} 条：${firstMessage}`);
        }
        load(true);
        return;
      }
      let seededRecommendedModels = false;
      const recommendedModels = initializationPreset?.recommendedModels || [];
      const createdAccountId = Number(result?.id) || 0;
      const shouldSeedRecommendedModels =
        credentialMode === "apikey" &&
        tokenForm.skipModelFetch &&
        applyCreatePresetModels &&
        recommendedModels.length > 0 &&
        createdAccountId > 0;
      if (shouldSeedRecommendedModels) {
        try {
          await api.addAccountAvailableModels(
            createdAccountId,
            recommendedModels,
          );
          seededRecommendedModels = true;
        } catch (seedErr: any) {
          toast.error(seedErr?.message || "连接已添加，但推荐模型补录失败");
        }
      }
      closeAddPanel();
      if (result.queued) {
        toast.info(result.message || "账号已添加，后台正在同步初始化信息。");
      } else if (result.tokenType === "apikey") {
        toast.success("已添加为 API Token 账号（可用于代理转发）");
      } else {
        const parts: string[] = [];
        if (result.usernameDetected) parts.push("用户名已自动识别");
        if (result.apiTokenFound) parts.push("API Token 已自动获取");
        const extra = parts.length ? `（${parts.join("，")}）` : "";
        toast.success(`账号已添加${extra}`);
      }
      if (seededRecommendedModels) {
        toast.success(
          `已补入 ${recommendedModels.length} 个推荐模型并重建路由`,
        );
      }
      load(true);
    } catch (e: any) {
      toast.error(e.message || "添加失败");
    } finally {
      setSaving(false);
    }
  };

  const withLoading = async (
    key: string,
    fn: () => Promise<any>,
    successMsg?: string,
  ) => {
    setActionLoading((s) => ({ ...s, [key]: true }));
    try {
      await fn();
      if (successMsg) toast.success(successMsg);
    } catch (e: any) {
      toast.error(e.message || "操作失败");
    } finally {
      setActionLoading((s) => ({ ...s, [key]: false }));
      void load(true);
    }
  };


  const applyLoadedModelModal = (account: any, result: any) => {
    const models = Array.isArray(result?.models) ? result.models : [];
    const disabledSet = new Set<string>(
      models.filter((m: any) => m.disabled).map((m: any) => m.name as string),
    );
    setModelModal((s) => ({
      ...s,
      loading: false,
      models,
      pendingDisabled: disabledSet,
      siteName: result?.siteName || account.site?.name || s.siteName,
    }));
  };

  const loadModelModalModels = async (
    account: any,
    options: {
      refreshUpstream?: boolean;
      resetBeforeLoad?: boolean;
      closeOnError?: boolean;
      successMessage?: string | null;
      errorMessage?: string;
    } = {},
  ) => {
    const requestId = ++modelModalRequestSeqRef.current;
    setModelModal((s) => ({
      ...s,
      open: true,
      account,
      loading: true,
      ...(options.resetBeforeLoad
        ? {
            models: [],
            pendingDisabled: new Set<string>(),
            siteName: "",
            manualModelsInput: "",
          }
        : {}),
    }));
    try {
      if (options.refreshUpstream) {
        await api.checkModels(account.id);
      }
      const result = await api.getAccountModels(account.id);
      if (modelModalRequestSeqRef.current !== requestId) return;
      applyLoadedModelModal(account, result);
      if (options.successMessage) {
        toast.success(options.successMessage);
      }
    } catch (e: any) {
      if (modelModalRequestSeqRef.current !== requestId) return;
      toast.error(e.message || options.errorMessage || "加载模型列表失败");
      setModelModal((s) =>
        options.closeOnError
          ? { ...s, open: false, account: null, loading: false }
          : { ...s, loading: false },
      );
    }
  };

  const openModelModal = async (account: any) => {
    await loadModelModalModels(account, {
      resetBeforeLoad: true,
      closeOnError: true,
      errorMessage: "加载模型列表失败",
    });
  };

  const closeModelModal = () => {
    modelModalRequestSeqRef.current += 1;
    setModelModal((s) => ({
      ...s,
      open: false,
      account: null,
      manualModelsInput: "",
      addingManualModels: false,
    }));
  };

  const toggleModelDisabled = (modelName: string) => {
    setModelModal((s) => {
      const next = new Set(s.pendingDisabled);
      if (next.has(modelName)) next.delete(modelName);
      else next.add(modelName);
      return { ...s, pendingDisabled: next };
    });
  };

  const saveModelDisabled = async () => {
    if (!modelModal.account) return;
    const siteId = modelModal.account.siteId;
    setModelModal((s) => ({ ...s, saving: true }));
    try {
      await api.updateSiteDisabledModels(
        siteId,
        Array.from(modelModal.pendingDisabled),
      );
      try {
        await api.rebuildRoutes(false, false);
        toast.success("模型禁用设置已保存，路由已重建");
      } catch {
        toast.error("模型禁用设置已保存，但路由重建失败，请手动刷新路由");
      }
      closeModelModal();
    } catch (e: any) {
      toast.error(e.message || "保存失败");
    } finally {
      setModelModal((s) => ({ ...s, saving: false }));
    }
  };

  const handleAddManualModels = async () => {
    if (!modelModal.account || !modelModal.manualModelsInput.trim()) return;
    const account = modelModal.account;
    const requestId = modelModalRequestSeqRef.current;
    const modelsToAdd = modelModal.manualModelsInput
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean);
    if (modelsToAdd.length === 0) return;

    setModelModal((s) => ({ ...s, addingManualModels: true }));
    try {
      const res = await api.addAccountAvailableModels(
        modelModal.account.id,
        modelsToAdd,
      );
      if (res.success) {
        toast.success("模型已手动添加");
        if (modelModalRequestSeqRef.current !== requestId) return;
        setModelModal((s) => ({ ...s, manualModelsInput: "" }));
        await loadModelModalModels(account, {
          refreshUpstream: false,
        });
      } else {
        toast.error(res.message || "手动添加模型失败");
      }
    } catch (e: any) {
      toast.error(e.message || "手动添加模型失败");
    } finally {
      setModelModal((s) => ({ ...s, addingManualModels: false }));
    }
  };

  const inputStyle = formInputStyle;

  const runtimeHealthMap: Record<
    string,
    {
      label: string;
      cls: string;
      dotClass: string;
      pulse: boolean;
    }
  > = {
    healthy: {
      label: "健康",
      cls: "badge-success",
      dotClass: "status-dot-success",
      pulse: true,
    },
    unhealthy: {
      label: "异常",
      cls: "badge-error",
      dotClass: "status-dot-error",
      pulse: true,
    },
    degraded: {
      label: "降级",
      cls: "badge-warning",
      dotClass: "status-dot-pending",
      pulse: true,
    },
    disabled: {
      label: "已禁用",
      cls: "badge-muted",
      dotClass: "status-dot-muted",
      pulse: false,
    },
    unknown: {
      label: "未知",
      cls: "badge-muted",
      dotClass: "status-dot-pending",
      pulse: false,
    },
  };

  const resolveRuntimeHealth = (account: any) => {
    if (account.status === "expired") {
      const reason =
        account.runtimeHealth?.reason || "连接凭证已过期，请更新凭证";
      return {
        ...runtimeHealthMap.unhealthy,
        label: "已过期",
        reason,
      };
    }
    const capabilities = resolveAccountCapabilities(account);
    const fallbackState =
      account.status === "disabled" || account.site?.status === "disabled"
        ? "disabled"
        : !capabilities.proxyOnly && account.status === "expired"
          ? "unhealthy"
          : "unknown";
    const state = account.runtimeHealth?.state || fallbackState;
    const cfg = runtimeHealthMap[state] || runtimeHealthMap.unknown;
    const reason =
      account.runtimeHealth?.reason ||
      (state === "disabled"
        ? "账号或站点已禁用"
        : state === "unhealthy"
          ? "最近健康检查失败"
          : "尚未获取运行健康信息");
    const badgeLabel = account.runtimeHealth?.source === 'checkin'
      ? reason.startsWith('签到检测') ? '待检测签到'
        : reason.startsWith('人工签到') || reason === '站点开启了 Turnstile 校验，需要人工签到' ? '人工签到'
          : reason === '奖励未验证' || reason === '签到正常' ? reason : undefined
      : undefined;
    return {
      state,
      // 余额信息已经独立成第二枚徽标，这里只留连通性自己的原因。
      reason,
      ...cfg,
      label: badgeLabel ?? cfg.label,
    };
  };

  const resolveAccountCapabilities = (account: any) => {
    const fromServer = account?.capabilities;
    if (fromServer && typeof fromServer === "object") {
      return {
        canCheckin: !!fromServer.canCheckin,
        canRefreshBalance: !!fromServer.canRefreshBalance,
        proxyOnly: !!fromServer.proxyOnly,
      };
    }
    const hasSession =
      typeof account?.accessToken === "string" &&
      account.accessToken.trim().length > 0;
    return {
      canCheckin: hasSession,
      canRefreshBalance: hasSession,
      proxyOnly: !hasSession,
    };
  };

  /** 余额状态徽标：与后端 AccountBalanceStatus 一一对应，颜色沿用模块级 badge 类。 */
  const balanceStatusMap: Record<
    string,
    { label: string; cls: string; title: string }
  > = {
    ok: { label: "正常", cls: "badge-success", title: "最近一次余额刷新正常" },
    low: { label: "余额偏低", cls: "badge-warning", title: "余额低于提醒阈值" },
    insufficient: {
      label: "余额不足",
      cls: "badge-error",
      title: "最近一次刷新时余额已耗尽",
    },
    unknown: {
      label: "余额未刷新",
      cls: "badge-muted",
      title: "最近一次余额刷新没有覆盖这个连接",
    },
    unsupported: {
      label: "不支持",
      cls: "badge-muted",
      title: "这个连接或平台不支持余额查询",
    },
  };

  const resolveBalanceBadge = (account: any) => {
    const status =
      typeof account?.balanceStatus === "string" ? account.balanceStatus : "";
    const cfg = balanceStatusMap[status];
    if (cfg) return { status, ...cfg };
    // 服务端分页投影一定带 balanceStatus，只有尚未回填的乐观行才会走到回退。
    const fallback =
      resolveAccountCredentialMode(account) === "apikey" ? "unsupported" : "unknown";
    return { status: fallback, ...balanceStatusMap[fallback] };
  };

  /** 余额列第二行：最近一次余额刷新时间（本地时区）；签到奖励已移到签到列。 */
  const formatBalanceRefresh = (account: any): { text: string; title: string } => {
    const raw =
      typeof account?.lastBalanceRefresh === "string"
        ? account.lastBalanceRefresh
        : "";
    const parsed = raw ? new Date(raw) : null;
    const pad = (value: number) => String(value).padStart(2, "0");
    if (!parsed || Number.isNaN(parsed.getTime())) {
      return { text: "未刷新", title: "还没有成功刷新过余额" };
    }
    return {
      text: `刷新 ${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`,
      title: `最后刷新：${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:${pad(parsed.getSeconds())}`,
    };
  };

  /** 模型探测失败只在「模型」按钮上打红点，不占列、也不改连通性。 */
  const renderModelProbeDot = (account: any) => {
    if (account?.modelProbe?.state !== "failed") return null;
    const reason =
      typeof account.modelProbe.reason === "string" &&
      account.modelProbe.reason.trim()
        ? account.modelProbe.reason
        : "模型获取失败";
    return (
      <span
        data-testid={`model-probe-dot-${account.id}`}
        title={reason}
        aria-label={reason}
        style={{
          position: "absolute",
          right: 0,
          bottom: 0,
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: "var(--color-danger)",
        }}
      />
    );
  };

  const handleRefreshRuntimeHealth = async () => {
    setActionLoading((s) => ({ ...s, "health-refresh": true }));
    try {
      const res = await api.refreshAccountHealth();
      if (res?.queued) {
        toast.info(res.message || "账号状态刷新任务已提交，完成后会自动更新。");
      } else {
        toast.success(res?.message || "账号状态已刷新");
      }
      load(true);
    } catch (e: any) {
      toast.error(e.message || "刷新账号状态失败");
    } finally {
      setActionLoading((s) => ({ ...s, "health-refresh": false }));
    }
  };

  const handleToggleCheckin = async (account: any) => {
    const key = `checkin-toggle-${account.id}`;
    const nextEnabled = !account.checkinEnabled;
    setActionLoading((s) => ({ ...s, [key]: true }));
    try {
      await api.updateAccount(account.id, { checkinEnabled: nextEnabled });
      toast.success(
        nextEnabled ? "已开启签到" : "已关闭签到（全部签到会忽略此账号）",
      );
      load(true);
    } catch (e: any) {
      toast.error(e.message || "切换签到状态失败");
    } finally {
      setActionLoading((s) => ({ ...s, [key]: false }));
    }
  };

  const handleTogglePin = async (account: any) => {
    const key = `pin-toggle-${account.id}`;
    const nextPinned = !account.isPinned;
    setActionLoading((s) => ({ ...s, [key]: true }));
    try {
      await api.updateAccount(account.id, { isPinned: nextPinned });
      toast.success(nextPinned ? "账号已置顶" : "账号已取消置顶");
      load(true);
    } catch (e: any) {
      toast.error(e.message || "切换账号置顶失败");
    } finally {
      setActionLoading((s) => ({ ...s, [key]: false }));
    }
  };

  const handleMoveCustomOrder = async (
    account: any,
    direction: "up" | "down",
  ) => {
    const key = `reorder-${account.id}`;
    const updates = buildCustomReorderUpdates(accounts, account.id, direction, visibleAccounts.map((item) => item.id));
    if (updates.length === 0) return;

    setActionLoading((s) => ({ ...s, [key]: true }));
    try {
      await Promise.all(
        updates.map((update) =>
          api.updateAccount(update.id, { sortOrder: update.sortOrder }),
        ),
      );
      load(true);
    } catch (e: any) {
      toast.error(e.message || "更新账号排序失败");
    } finally {
      setActionLoading((s) => ({ ...s, [key]: false }));
    }
  };

  const extractManagedSub2ApiAuth = (account: any) => {
    const parsed = parseAccountExtraConfig(account);
    const auth = parsed.sub2apiAuth || {};
    return {
      refreshToken:
        typeof auth.refreshToken === "string" ? auth.refreshToken : "",
      tokenExpiresAt: auth.tokenExpiresAt ? String(auth.tokenExpiresAt) : "",
    };
  };

  const openEditPanel = (account: any) => {
    const managedAuth = extractManagedSub2ApiAuth(account);
    const proxyUrl = parseAccountExtraConfig(account)?.proxyUrl || "";
    const connectionDisplay = resolveAccountConnectionDisplay(account);
    closeAddPanel();
    setRebindTarget(null);
    setEditingAccount(account);
    setEditForm({
      connectionType: connectionDisplay.type,
      username: account?.username || "",
      password: "",
      status: account?.status || "active",
      checkinEnabled: account?.checkinEnabled !== false,
      unitCost:
        account?.unitCost === null || account?.unitCost === undefined
          ? ""
          : String(account.unitCost),
      remark: account?.remark || "",
      accessToken:
        connectionDisplay.type === "apikey"
          ? account?.apiToken || account?.accessToken || ""
          : account?.accessToken || "",
      apiToken: account?.apiToken || "",
      isPinned: !!account?.isPinned,
      platformUserId: extractPlatformUserId(account),
      refreshToken: managedAuth.refreshToken,
      tokenExpiresAt: managedAuth.tokenExpiresAt,
      proxyUrl,
    });
  };

  const closeEditPanel = () => {
    setEditingAccount(null);
    setSavingEdit(false);
  };

  const saveEditPanel = async () => {
    if (!editingAccount) return;
    const connectionType = editForm.connectionType;
    const username = editForm.username.trim();
    const password = editForm.password.trim();
    const accessToken = editForm.accessToken.trim();
    const apiToken = editForm.apiToken.trim();
    const existingExtraConfig = parseAccountExtraConfig(editingAccount);
    const autoRelogin = existingExtraConfig.autoRelogin;
    const storedReloginUsername =
      autoRelogin &&
      typeof autoRelogin === "object" &&
      !Array.isArray(autoRelogin)
        ? String(autoRelogin.username || "").trim()
        : "";
    const hasStoredPassword = editingOriginalConnectionType === "password";
    const passwordUsernameChanged =
      hasStoredPassword &&
      !!storedReloginUsername &&
      username !== storedReloginUsername;

    if (connectionType === "apikey" && !accessToken) {
      toast.error("转换为 API Token 类型需要填写上游 API Token");
      return;
    }
    if (connectionType === "session" && !accessToken) {
      toast.error("转换为 Session 类型需要填写 Access Token");
      return;
    }
    if (connectionType === "password") {
      if (!username) {
        toast.error("Password 类型需要填写账号名称");
        return;
      }
      if (!password && (!hasStoredPassword || passwordUsernameChanged)) {
        toast.error("转换为 Password 类型需要填写账号密码");
        return;
      }
    }

    const nextExtraConfig: Record<string, any> = {
      ...existingExtraConfig,
    };
    const platformUserId = editForm.platformUserId.trim()
      ? Number.parseInt(editForm.platformUserId.trim(), 10)
      : null;
    if (platformUserId && Number.isFinite(platformUserId)) {
      nextExtraConfig.platformUserId = platformUserId;
    } else {
      delete nextExtraConfig.platformUserId;
    }
    if (connectionType !== "password") {
      delete nextExtraConfig.autoRelogin;
    }

    setSavingEdit(true);
    try {
      const payload: Record<string, any> = {
        username: username || undefined,
        ...(connectionType === "password" && password ? { password } : {}),
        status: editForm.status,
        checkinEnabled:
          connectionType === "apikey" ? false : editForm.checkinEnabled,
        unitCost: editForm.unitCost.trim()
          ? Number(editForm.unitCost.trim())
          : null,
        remark: editForm.remark.trim() || null,
        credentialMode: connectionType === "apikey" ? "apikey" : "session",
        extraConfig: JSON.stringify(nextExtraConfig),
        isPinned: editForm.isPinned,
        proxyUrl: editForm.proxyUrl.trim() || null,
      };
      if (connectionType === "apikey") {
        payload.accessToken = "";
        payload.apiToken = accessToken;
      } else if (connectionType === "session") {
        payload.accessToken = accessToken;
        payload.apiToken = apiToken || null;
      }
      if (
        (editingAccount?.site?.platform || "").toLowerCase() === "sub2api" &&
        connectionType !== "apikey"
      ) {
        payload.refreshToken = editForm.refreshToken.trim() || null;
        payload.tokenExpiresAt = editForm.tokenExpiresAt.trim()
          ? Number.parseInt(editForm.tokenExpiresAt.trim(), 10)
          : null;
      }

      await api.updateAccount(editingAccount.id, payload);
      toast.success("账号已更新");
      closeEditPanel();
      load(true);
    } catch (e: any) {
      toast.error(e.message || "更新账号失败");
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleAccountSelection = (accountId: number, checked: boolean) => {
    setSelectedAccountIds((current) =>
      checked
        ? Array.from(new Set([...current, accountId]))
        : current.filter((id) => id !== accountId),
    );
  };

  const selectVisibleAccounts = (checked: boolean) => {
    const visibleIds = visibleAccounts.map((account) => account.id);
    setSelectedAccountIds((current) => toggleSelectAllVisible(current, visibleIds, checked));
  };

  const toggleAccountDetails = (accountId: number) => {
    setExpandedAccountIds((current) =>
      current.includes(accountId)
        ? current.filter((id) => id !== accountId)
        : [...current, accountId],
    );
  };

  const runBatchAccountAction = async (
    action: "enable" | "disable" | "delete" | "refreshBalance",
    skipDeleteConfirm = false,
  ) => {
    if (selectedAccountIds.length === 0) return;
    // 仅代理（API Key）连接没有会话能力；余额不可用的连接也刷不出余额，两类都跳过并在提示里回报数量。
    const selectedAccounts = selectedAccountIds
      .map((id) => accounts.find((account) => account.id === id))
      .filter((account): account is (typeof accounts)[number] => !!account);
    const proxySkippedIds = selectedAccounts
      .filter((account) => resolveAccountCredentialMode(account) === "apikey")
      .map((account) => account.id);
    const balanceSkippedIds =
      action === "refreshBalance"
        ? selectedAccounts
            .filter(
              (account) => resolveAccountCredentialMode(account) !== "apikey",
            )
            .filter(
              (account) => !resolveAccountCapabilities(account).canRefreshBalance,
            )
            .map((account) => account.id)
        : [];
    const skippedIds = [...proxySkippedIds, ...balanceSkippedIds];
    const actionableIds = selectedAccountIds.filter(
      (id) => !skippedIds.includes(id),
    );
    if (proxySkippedIds.length > 0) {
      toast.info(`已跳过 ${proxySkippedIds.length} 个仅代理账号`);
    }
    if (balanceSkippedIds.length > 0) {
      toast.info(`已跳过 ${balanceSkippedIds.length} 个无余额不可刷新的账号`);
    }
    if (actionableIds.length === 0) return;
    if (action === "delete" && !skipDeleteConfirm) {
      setDeleteConfirm({ mode: "batch", count: actionableIds.length });
      return;
    }

    setBatchActionLoading(true);
    try {
      const result = await api.batchUpdateAccounts({
        ids: actionableIds,
        action,
      });
      const successIds = Array.isArray(result?.successIds)
        ? result.successIds.map((id: unknown) => Number(id))
        : [];
      const failedItems = Array.isArray(result?.failedItems)
        ? result.failedItems
        : [];
      if (failedItems.length > 0) {
        toast.info(
          `批量操作完成：成功 ${successIds.length}，失败 ${failedItems.length}`,
        );
      } else {
        toast.success(`批量操作完成：成功 ${successIds.length}`);
      }
      setSelectedAccountIds(
        failedItems
          .map((item: any) => Number(item.id))
          .filter((id: number) => Number.isFinite(id) && id > 0),
      );
      load(true);
    } catch (e: any) {
      toast.error(e.message || "批量操作失败");
    } finally {
      setBatchActionLoading(false);
    }
  };

  const confirmDelete = async () => {
    const target = deleteConfirm;
    if (!target) return;

    setDeleteConfirm(null);
    if (target.mode === "single" && target.accountId) {
      await withLoading(
        `delete-${target.accountId}`,
        () => api.deleteAccount(target.accountId!),
        "已删除",
      );
      return;
    }

    await runBatchAccountAction("delete", true);
  };

  const handleAccountRowClick = (
    accountId: number,
    event: React.MouseEvent<HTMLTableRowElement>,
  ) => {
    if (shouldIgnoreRowSelectionClick(event.target)) return;
    const isSelected = selectedAccountIds.includes(accountId);
    toggleAccountSelection(accountId, !isSelected);
  };

  const extractPlatformUserId = (account: any): string => {
    const parsed = parseAccountExtraConfig(account);
    const raw = parsed.platformUserId;
    const value = Number.parseInt(String(raw ?? ""), 10);
    if (Number.isFinite(value) && value > 0) return String(value);
    const guessed = Number.parseInt(
      String(account?.username || "").match(/(\d{3,8})$/)?.[1] || "",
      10,
    );
    return Number.isFinite(guessed) && guessed > 0 ? String(guessed) : "";
  };

  const openRebindPanel = (account: any) => {
    rebindOperationRef.current += 1;
    setRebindSaving(false);
    closeAddPanel();
    setEditingAccount(null);
    setRebindTarget(account);
    const connectionDisplay = resolveAccountConnectionDisplay(account);
    setRebindForm(
      createRebindForm(
        extractPlatformUserId(account),
        connectionDisplay.type === "password" ? "password" : "session",
        account?.username || "",
      ),
    );
    setRebindVerifyResult(null);
    const isSub2ApiSite =
      (account?.site?.platform || "").toLowerCase() === "sub2api";
    setRebindMode(isSub2ApiSite ? "password" : "token");
    const displayName = resolveAccountDisplayName(account) || "";
    setRebindLoginForm({
      email: displayName.includes("@") ? displayName : "",
      password: "",
    });
  };

  const closeRebindPanel = () => {
    rebindOperationRef.current += 1;
    setRebindTarget(null);
    setRebindForm(createRebindForm());
    setRebindVerifyResult(null);
    setRebindVerifying(false);
    setRebindSaving(false);
    setRebindLoginForm({ email: "", password: "" });
  };

  // Rebind through the site's own login form: the password login also returns
  // a fresh refresh token, so the account keeps renewing itself later.
  const handlePasswordRebind = async () => {
    if (!rebindTarget) return;
    const email = rebindLoginForm.email.trim();
    const password = rebindLoginForm.password;
    if (!email || !password) {
      toast.error("请输入站点邮箱和密码");
      return;
    }
    const operation = ++rebindOperationRef.current;
    setRebindSaving(true);
    try {
      const result = await api.loginAccount({
        accountId: rebindTarget.id,
        siteId: rebindTarget.siteId,
        username: email,
        password,
      });
      if (operation !== rebindOperationRef.current) { void load(true); return; }
      if (!result?.success) {
        toast.error(result?.message || "登录失败");
        return;
      }
      if (result.account?.id && result.account.id !== rebindTarget.id) {
        toast.info(
          `登录成功，但站点返回的账号对应新建记录（ID ${result.account.id}），当前记录未复用，请在列表中确认`,
        );
      } else {
        toast.success("已用邮箱密码重新绑定，会话与 refresh_token 均已更新");
      }
      closeRebindPanel();
      load(true);
    } catch (e: any) {
      if (operation === rebindOperationRef.current) toast.error(e?.message || "登录失败");
    } finally {
      if (operation === rebindOperationRef.current) setRebindSaving(false);
    }
  };

  const handleVerifyRebindToken = async () => {
    if (!rebindTarget || !rebindForm.accessToken.trim()) return;
    setRebindVerifying(true);
    setRebindVerifyResult(null);
    try {
      const result = await api.verifyToken({
        siteId: rebindTarget.siteId,
        accessToken: rebindForm.accessToken.trim(),
        platformUserId: rebindForm.platformUserId
          ? Number.parseInt(rebindForm.platformUserId, 10)
          : undefined,
        credentialMode: "session",
      });
      setRebindVerifyResult(result);
      if (result.success && result.tokenType === "session") {
        toast.success("Session Token 验证成功，可以重新绑定");
      } else if (result.success && result.tokenType !== "session") {
        toast.error("当前是 API Token，不是 Session Token");
      } else {
        toast.error(
          normalizeVerifyFailureMessage(result.message || "Token 无效"),
        );
      }
    } catch (e: any) {
      toast.error(normalizeVerifyFailureMessage(e?.message));
      setRebindVerifyResult({ success: false, message: e?.message });
    } finally {
      setRebindVerifying(false);
    }
  };

  const handleSubmitPasswordRebind = async () => {
    if (!rebindTarget) return;
    const username = rebindForm.username.trim();
    const password = rebindForm.password;
    const hasStoredPassword =
      resolveAccountConnectionDisplay(rebindTarget).type === "password";
    if (!username) {
      toast.error("请输入登录账号");
      return;
    }
    if (password.length === 0 && !hasStoredPassword) {
      toast.error("请输入账号密码");
      return;
    }

    setRebindSaving(true);
    try {
      await api.rebindAccountPassword(rebindTarget.id, {
        username,
        ...(password.length > 0 ? { password } : {}),
      });
      toast.success("账号密码重新授权成功，状态已恢复");
      closeRebindPanel();
      load(true);
    } catch (e: any) {
      toast.error(e.message || "账号密码重新授权失败");
    } finally {
      setRebindSaving(false);
    }
  };

  const handleSubmitRebind = async () => {
    if (!rebindTarget || !rebindForm.accessToken.trim()) return;
    if (
      !(
        rebindVerifyResult?.success &&
        rebindVerifyResult?.tokenType === "session"
      )
    ) {
      toast.error("请先验证新的 Session Token 成功");
      return;
    }
    const isSub2ApiRebindTarget =
      (rebindTarget?.site?.platform || "").toLowerCase() === "sub2api";
    setRebindSaving(true);
    try {
      await api.rebindAccountSession(rebindTarget.id, {
        accessToken: rebindForm.accessToken.trim(),
        platformUserId: rebindForm.platformUserId
          ? Number.parseInt(rebindForm.platformUserId, 10)
          : undefined,
        refreshToken:
          isSub2ApiRebindTarget && rebindForm.refreshToken.trim()
            ? rebindForm.refreshToken.trim()
            : undefined,
        tokenExpiresAt:
          isSub2ApiRebindTarget && rebindForm.tokenExpiresAt.trim()
            ? Number.parseInt(rebindForm.tokenExpiresAt, 10)
            : undefined,
      });
      toast.success("账号重新绑定成功，状态已恢复");
      closeRebindPanel();
      load(true);
    } catch (e: any) {
      toast.error(e.message || "重新绑定失败");
    } finally {
      setRebindSaving(false);
    }
  };

  useEffect(() => {
    const { accountId, openRebind } = readFocusAccountIntent(location.search);
    if (!accountId || !loaded || !isConnectionListSegment) return;

    const target = visibleAccounts.find((account) => account.id === accountId);
    const row = rowRefs.current.get(accountId);
    const cleanedSearch = clearFocusParams(location.search);
    if (!target || !row) {
      navigate(
        { pathname: location.pathname, search: cleanedSearch },
        { replace: true },
      );
      return;
    }

    row.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightAccountId(accountId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightAccountId((current) =>
        current === accountId ? null : current,
      );
    }, 2200);

    if (
      openRebind &&
      (target.status === "expired" || resolveAuthRecovery(target)?.state === "action_required") &&
      !resolveAccountCapabilities(target).proxyOnly
    ) {
      setShowAdd(false);
      if (!rebindTarget || rebindTarget.id !== target.id) {
        openRebindPanel(target);
      }
    }

    navigate(
      { pathname: location.pathname, search: cleanedSearch },
      { replace: true },
    );
  }, [
    activeSegment,
    isConnectionListSegment,
    loaded,
    location.pathname,
    location.search,
    navigate,
    openRebindPanel,
    rebindTarget,
    visibleAccounts,
  ]);

  const canAddVerifiedConnection = Boolean(
    verifyResult?.success &&
    ((tokenForm.credentialMode === "apikey" &&
      verifyResult.tokenType === "apikey") ||
      (tokenForm.credentialMode !== "apikey" &&
        verifyResult.tokenType === "session")),
  );
  const canSubmitApiKeyConnection =
    tokenForm.credentialMode === "apikey"
      ? isBatchApiKeyInput ||
        canAddVerifiedConnection ||
        !!tokenForm.skipModelFetch
      : canAddVerifiedConnection;

  const connectionSummary = useMemo(() => {
    const total = accounts.length;
    if (total === 0) return tr("暂无连接");
    const abnormal = accounts.filter((account) => account.status !== "active").length;
    const lowBalance = accounts.filter((account) =>
      isLowBalanceAmount(account.balance, lowBalanceThreshold),
    ).length;
    return [
      `${total} 个连接`,
      abnormal > 0 ? `${abnormal} 异常` : null,
      lowBalance > 0 ? `${lowBalance} 余额偏低` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }, [accounts]);

  const groupSiteOptions = useMemo(() => {
    const seen = new Map<number, string>();
    for (const account of accounts) {
      const site = account?.site;
      if (!site?.id) continue;
      if (!seen.has(site.id)) seen.set(site.id, site.name || `#${site.id}`);
    }
    return [
      { value: "all", label: "全部站点" },
      ...[...seen.entries()].map(([id, name]) => ({
        value: String(id),
        label: name,
      })),
    ];
  }, [accounts]);

  const segmentTabs = (
    <div className="accounts-segments" role="tablist" data-testid="accounts-tabs">
      {ACCOUNT_SEGMENTS.map((segment) => (
        <button
          key={segment.value}
          type="button"
          role="tab"
          aria-selected={activeSegment === segment.value}
          onClick={() => setSegment(segment.value)}
          data-tooltip={segment.tooltip}
          data-tooltip-side={segment.tooltipSide}
          data-tooltip-align={segment.tooltipAlign}
          className={`list-toolbar-tab${activeSegment === segment.value ? " is-active" : ""}`}
        >
          {segment.label}
        </button>
      ))}
    </div>
  );

const connectionFilters: ToolbarFilter[] = [
    {
      key: "health",
      label: "全部连通性",
      width: 150,
      value: connectionsQuery.health ?? "all",
      options: [
        { value: "all", label: "全部连通性" },
        { value: "healthy", label: "健康" },
        { value: "unhealthy", label: "异常" },
        { value: "degraded", label: "降级" },
        { value: "unknown", label: "未知" },
        { value: "disabled", label: "已禁用" },
      ],
      onChange: handleHealthFilterChange,
    },
    {
      key: "authState",
      label: "全部认证状态",
      width: 150,
      value: connectionsQuery.authState ?? "all",
      options: [
        { value: "all", label: "全部认证状态" },
        ...CONNECTION_AUTH_STATES.map((value) => ({ value, label: authRecoveryBadges[value].label })),
      ],
      onChange: (next) => updateConnectionQuery({
        authState: next === "all" ? null : next as ConnectionAuthState,
      }),
    },
    {
      key: "balanceStatus",
      label: "全部余额状态",
      width: 150,
      value: connectionsQuery.balanceStatus ?? "all",
      options: [
        { value: "all", label: "全部余额状态" },
        { value: "ok", label: "正常" },
        { value: "low", label: "偏低" },
        { value: "insufficient", label: "不足" },
        { value: "unknown", label: "未刷新" },
        { value: "unsupported", label: "不支持" },
      ],
      onChange: handleBalanceStatusFilterChange,
    },
    {
      key: "credentialMode",
      label: "全部连接方式",
      width: 150,
      value: connectionsQuery.credentialMode ?? "all",
      options: [
        { value: "all", label: "全部连接方式" },
        { value: "session", label: "账号登录" },
        { value: "apikey", label: "仅 API Key" },
      ],
      onChange: handleCredentialModeFilterChange,
    },
    {
      key: "checkin",
      label: "全部签到",
      width: 150,
      value: connectionsQuery.checkin ?? "all",
      options: [
        { value: "all", label: "全部签到" },
        { value: "enabled", label: "已开启签到" },
        { value: "disabled", label: "未开启签到" },
      ],
      onChange: handleCheckinFilterChange,
    },
    {
      key: "hideDisabled",
      label: "含已禁用",
      width: 132,
      value: connectionsQuery.hideDisabled ? "enabled" : "all",
      options: [
        { value: "all", label: "含已禁用" },
        { value: "enabled", label: "仅启用" },
      ],
      onChange: (next: string) => handleEnabledOnlyChange(next === "enabled"),
    },
  ];

  const connectionMoreItems: ToolbarMoreItem[] = [
    ...(connectionsQuery.sort === "custom"
      ? []
      : [
          {
            key: "restore-custom-sort",
            label: "恢复自定义排序",
            onClick: () => updateConnectionQuery({ sort: "custom", order: "asc" }),
          } satisfies ToolbarMoreItem,
        ]),
    {
      key: "checkin-all",
      label: actionLoading["checkin-all"] ? "签到中..." : "全部签到",
      disabled: Boolean(actionLoading["checkin-all"]),
      onClick: () => {
        void withLoading(
          "checkin-all",
          () => api.triggerCheckinAll(),
          "已触发全部签到",
        );
      },
    },
    {
      key: "health-refresh",
      label: actionLoading["health-refresh"] ? "刷新状态中..." : "刷新账户状态",
      disabled: Boolean(actionLoading["health-refresh"]),
      onClick: () => {
        void handleRefreshRuntimeHealth();
      },
    },
  ];
  const toolbarSearch =
    activeSegment === "tokens"
      ? (embeddedTokenToolbar?.search ?? {
          value: "",
          onChange: () => {},
          placeholder: "搜索令牌",
          testId: "tokens-search-input",
        })
      : activeSegment === "groups"
        ? {
            value: groupSearch,
            onChange: setGroupSearch,
            placeholder: "搜索账号 / 站点 / 分组",
            testId: "account-groups-search-input",
          }
        : {
            value: accountSearch,
            onChange: handleAccountSearchChange,
            placeholder: ACCOUNT_SEARCH_PLACEHOLDER,
            testId: "accounts-search-input",
            mobileTestId: "accounts-mobile-search-input",
          };

  // 模型关键词单独一个输入框：令牌页与分组页都能按模型名过滤，连接页没有模型维度。
  const toolbarSecondarySearch =
    activeSegment === "tokens"
      ? embeddedTokenToolbar?.modelSearch
      : activeSegment === "groups"
        ? {
            value: groupModelSearch,
            onChange: setGroupModelSearch,
            placeholder: "搜索模型名称",
            testId: "account-groups-model-search-input",
            mobileTestId: "account-groups-mobile-model-search-input",
          }
        : undefined;

  const toolbarFilters: ToolbarFilter[] =
    activeSegment === "tokens"
      ? (embeddedTokenToolbar?.filters ?? [])
      : activeSegment === "groups"
        ? [
            {
              key: "site",
              label: "全部站点",
              width: 150,
              value: groupSiteFilter,
              options: groupSiteOptions,
              onChange: setGroupSiteFilter,
            },
            {
              key: "status",
              label: "全部状态",
              width: 150,
              value: groupStatusFilter,
              options: [
                { value: "all", label: "全部状态" },
                { value: "ready", label: "正常" },
                { value: "stale", label: "待刷新" },
                { value: "failed", label: "失败" },
                { value: "missing", label: "未查询" },
              ],
              onChange: setGroupStatusFilter,
            },
          ]
        : connectionFilters;

  const toolbarMore =
    activeSegment === "tokens"
      ? embeddedTokenToolbar?.more
      : activeSegment === "groups"
        ? undefined
        : { items: connectionMoreItems };

  const toolbarSummary =
    activeSegment === "tokens"
      ? embeddedTokenToolbar?.summary
      : activeSegment === "groups"
        ? groupSummary
        : connectionSummary;

  const toolbarDirty =
    activeSegment === "connections"
      ? accountSearch.trim() !== "" ||
        connectionsQuery.health !== null ||
        connectionsQuery.authState !== null ||
        connectionsQuery.balanceStatus !== null ||
        connectionsQuery.credentialMode !== null ||
        connectionsQuery.checkin !== null ||
        connectionsQuery.sort !== "custom" ||
        connectionsQuery.order !== "asc"
      : activeSegment === "groups"
        ? groupSearch.trim() !== "" ||
          groupModelSearch.trim() !== "" ||
          groupSiteFilter !== "all" ||
          groupStatusFilter !== "all"
        : false;

  const handleToolbarReset = () => {
    if (activeSegment === "groups") {
      setGroupSearch("");
      setGroupModelSearch("");
      setGroupSiteFilter("all");
      setGroupStatusFilter("all");
      return;
    }
    if (activeSegment !== "connections") return;
    updateConnectionQuery({
      q: "",
      health: null,
      authState: null,
      balanceStatus: null,
      credentialMode: null,
      checkin: null,
      sort: "custom",
      order: "asc",
    });
  };

  const toolbarPrimary =
    activeSegment === "connections" ? (
      <button
        type="button"
        data-testid="accounts-add-connection"
        onClick={() => {
          const nextOpen = !showAdd;
          if (!nextOpen) {
            closeAddPanel();
            return;
          }
          setEditingAccount(null);
          closeRebindPanel();
          setShowAdd(true);
          resetAddForms();
        }}
        className="btn btn-primary"
      >
        {showAdd ? tr("取消") : tr("+ 添加连接")}
      </button>
    ) : activeSegment === "groups" ? (
      <button
        type="button"
        data-testid="account-groups-refresh"
        onClick={() => void refreshAccountGroups()}
        disabled={accountGroupsLoading || accountGroupsRefreshing}
        className="btn btn-soft-primary"
      >
        {accountGroupsRefreshing ? "刷新中..." : "刷新上游分组"}
      </button>
    ) : embeddedTokenToolbar?.primary ? (
      <button
        type="button"
        data-testid={embeddedTokenToolbar.primary.testId || "tokens-primary"}
        onClick={embeddedTokenToolbar.primary.onClick}
        className="btn btn-primary"
      >
        {embeddedTokenToolbar.primary.label}
      </button>
    ) : null;

  return (
    <div className="animate-fade-in">
      <ListToolbar
        title={tr("连接管理")}
        summary={toolbarSummary}
        primary={toolbarPrimary}
        tabs={segmentTabs}
        search={toolbarSearch}
        secondarySearch={toolbarSecondarySearch}
        filters={toolbarFilters}
        more={toolbarMore}
        onReset={handleToolbarReset}
        isDirty={toolbarDirty}
        isMobile={isMobile}
        mobilePanelTitle={
          activeSegment === "groups"
            ? "分组查询与刷新"
            : activeSegment === "tokens"
              ? "令牌查询"
              : "连接查询与操作"
        }
        testIdPrefix="accounts"
      />

      <DeleteConfirmModal
        open={Boolean(deleteConfirm)}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={confirmDelete}
        title="确认删除连接"
        confirmText="确认删除"
        loading={
          batchActionLoading ||
          (deleteConfirm?.mode === "single" &&
            !!actionLoading[`delete-${deleteConfirm.accountId}`])
        }
        description={
          deleteConfirm?.mode === "single" ? (
            <>
              确定要删除连接{" "}
              <strong>
                {deleteConfirm.accountName || `#${deleteConfirm.accountId}`}
              </strong>{" "}
              吗？
            </>
          ) : (
            <>
              确定要删除选中的 <strong>{deleteConfirm?.count || 0}</strong>{" "}
              个连接吗？
            </>
          )
        }
      />

      {isConnectionListSegment && selectedAccountIds.length > 0 && (
        <ResponsiveBatchActionBar
          isMobile={isMobile}
          info={`已选 ${selectedAccountIds.length} 项`}
          desktopStyle={{ marginBottom: 12 }}
        >
          <button
            data-testid="accounts-batch-refresh-balance"
            onClick={() => runBatchAccountAction("refreshBalance")}
            disabled={batchActionLoading}
            className="btn btn-ghost"
            style={{ border: "1px solid var(--color-border)" }}
          >
            批量刷新余额
          </button>
          <button
            onClick={() => runBatchAccountAction("enable")}
            disabled={batchActionLoading}
            className="btn btn-ghost"
            style={{ border: "1px solid var(--color-border)" }}
          >
            批量启用
          </button>
          <button
            onClick={() => runBatchAccountAction("disable")}
            disabled={batchActionLoading}
            className="btn btn-ghost"
            style={{ border: "1px solid var(--color-border)" }}
          >
            批量禁用
          </button>
          <button
            onClick={() => runBatchAccountAction("delete")}
            disabled={batchActionLoading}
            className="btn btn-link btn-link-danger"
          >
            批量删除
          </button>
          <button
            onClick={() => setSelectedAccountIds([])}
            disabled={batchActionLoading}
            className="btn btn-link"
          >
            清空选择
          </button>
        </ResponsiveBatchActionBar>
      )}

      {activeSegment === "tokens" ? (
        <TokensPanel
          embedded
          onEmbeddedToolbarChange={setEmbeddedTokenToolbar}
        />
      ) : activeSegment === "groups" ? (
        <div className="card">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              marginBottom: 14,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="badge badge-info" style={{ fontSize: 11 }}>
                服务端定时刷新
              </span>
              <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                账号 {groupStats?.eligibleAccountCount ?? 0} 个 · 分组{" "}
                {groupStats?.groupRowCount ?? 0} 条
                {(groupStats?.pendingAccountCount ?? 0) > 0
                  ? ` · 待查询 ${groupStats?.pendingAccountCount} 个账号`
                  : ""}
                {(groupStats?.failedAccountCount ?? 0) > 0
                  ? ` · 失败 ${groupStats?.failedAccountCount} 个账号`
                  : ""}
                {groupStats?.lastRefreshAt
                  ? ` · 上次刷新 ${formatMonthDayTimeLocal(
                      new Date(groupStats.lastRefreshAt).toISOString(),
                    )}`
                  : " · 等待首次刷新"}
              </span>
            </div>
            {(accountGroupsLoading || accountGroupsRefreshing) && (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  color: "var(--color-text-muted)",
                }}
              >
                <span className="spinner spinner-sm" />
                {accountGroupsLoading ? "加载分组快照..." : "服务端刷新上游分组中..."}
              </span>
            )}
          </div>

          {visibleGroupRows.length > 0 ? (
            isMobile ? (
              <div className="mobile-card-list">
                {visibleGroupRows.map((row) => (
                  <MobileCard
                    key={row.key}
                    title={row.groupName}
                    headerActions={
                      <span
                        className={`badge ${row.loadStatus === "failed" ? "badge-error" : row.loadStatus === "pending" ? "badge-muted" : "badge-success"}`}
                        style={{ fontSize: 10 }}
                      >
                        {row.loadStatus === "failed"
                          ? "失败"
                          : row.loadStatus === "pending"
                            ? "待查询"
                            : "可用"}
                      </span>
                    }
                  >
                    <MobileField label="分组值" value={row.groupValue} />
                    {row.groupId ? (
                      <MobileField label="分组 ID" value={row.groupId} />
                    ) : null}
                    {row.groupDescription ? (
                      <MobileField
                        label="分组描述"
                        stacked
                        value={row.groupDescription}
                      />
                    ) : null}
                    <MobileField label="倍率" value={formatGroupRateMultiplier(row.rateMultiplier)} />
                    <MobileField
                      label="模型数"
                      value={(
                        <button
                          type="button"
                          className="btn btn-link btn-link-info"
                          data-testid={`account-group-models-mobile-${row.accountId}-${row.groupValue}`}
                          disabled={row.modelStatus === "pending"}
                          onClick={(event) => {
                            event.stopPropagation();
                            setGroupModelsTarget({
                              accountId: row.accountId,
                              accountName: row.accountName,
                              groupValue: row.groupValue,
                              groupName: row.groupName,
                              rateMultiplier: row.rateMultiplier,
                            });
                          }}
                        >
                          {row.modelStatus === "pending" ? "…" : `${row.modelCount} 个`}
                        </button>
                      )}
                    />
                    <MobileField label="账号" value={`${row.accountName} (#${row.accountId})`} />
                    <MobileField
                      label="站点"
                      value={
                        <SiteBadgeLink
                          siteId={row.siteId}
                          siteName={row.siteName}
                          siteUrl={row.siteUrl}
                          badgeStyle={{ fontSize: 11 }}
                        />
                      }
                    />
                    {row.errorMessage ? (
                      <MobileField label="错误" stacked value={row.errorMessage} />
                    ) : null}
                  </MobileCard>
                ))}
              </div>
            ) : (
              <table className="data-table accounts-table">
                <thead>
                  <tr>
                    <SortableHeader
                      label="账号"
                      field="account"
                      activeField={groupSort.field}
                      direction={groupSort.order}
                      onSort={(field) => handleGroupHeaderSort(field, "asc")}
                      testId="account-groups-sort-account"
                    />
                    <SortableHeader
                      label="站点"
                      field="site"
                      activeField={groupSort.field}
                      direction={groupSort.order}
                      onSort={(field) => handleGroupHeaderSort(field, "asc")}
                      testId="account-groups-sort-site"
                    />
                    <th>分组名称</th>
                    <SortableHeader
                      label="分组值"
                      field="group"
                      activeField={groupSort.field}
                      direction={groupSort.order}
                      onSort={(field) => handleGroupHeaderSort(field, "asc")}
                      testId="account-groups-sort-group"
                    />
                    <th>分组描述</th>
                    <SortableHeader
                      label="倍率"
                      field="rateMultiplier"
                      activeField={groupSort.field}
                      direction={groupSort.order}
                      onSort={(field) => handleGroupHeaderSort(field, "desc")}
                      testId="account-groups-sort-rateMultiplier"
                    />
                    <SortableHeader
                      label="模型数"
                      field="modelCount"
                      activeField={groupSort.field}
                      direction={groupSort.order}
                      onSort={(field) => handleGroupHeaderSort(field, "desc")}
                      testId="account-groups-sort-modelCount"
                    />
                    <SortableHeader
                      label="状态"
                      field="status"
                      activeField={groupSort.field}
                      direction={groupSort.order}
                      onSort={(field) => handleGroupHeaderSort(field, "asc")}
                      testId="account-groups-sort-status"
                    />
                  </tr>
                </thead>
                <tbody>
                  {visibleGroupRows.map((row, index) => (
                    <tr
                      key={row.key}
                      className={`animate-slide-up stagger-${Math.min(index + 1, 5)}`}
                    >
                      <td>
                        <div style={{ fontWeight: 600 }}>
                          {row.accountName}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: "var(--color-text-muted)",
                          }}
                        >
                          #{row.accountId}
                          {row.accountStatus ? ` · ${row.accountStatus}` : ""}
                        </div>
                      </td>
                      <td>
                        <SiteBadgeLink
                          siteId={row.siteId}
                          siteName={row.siteName}
                          siteUrl={row.siteUrl}
                          badgeStyle={{ fontSize: 11 }}
                        />
                      </td>
                      <td style={{ color: "var(--color-text-primary)" }}>
                        <div style={{ fontWeight: 600 }}>{row.groupName}</div>
                        {row.groupId ? (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--color-text-muted)",
                              fontFamily: "var(--font-mono)",
                            }}
                          >
                            ID: {row.groupId}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                        {row.groupValue}
                      </td>
                      <td
                        style={{
                          maxWidth: 240,
                          fontSize: 12,
                          color: row.groupDescription
                            ? "var(--color-text-secondary)"
                            : "var(--color-text-muted)",
                        }}
                      >
                        {row.groupDescription ? (
                          <span
                            style={{
                              display: "block",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            data-tooltip={row.groupDescription}
                          >
                            {row.groupDescription}
                          </span>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td style={{ fontVariantNumeric: "tabular-nums" }}>
                        {formatGroupRateMultiplier(row.rateMultiplier)}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-link btn-link-info"
                          data-testid={`account-group-models-${row.accountId}-${row.groupValue}`}
                          disabled={row.modelStatus === "pending"}
                          title={
                            row.modelStatus === "pending"
                              ? "后台正在拉取该分组的模型"
                              : row.modelStatus === "unavailable"
                                ? "上游没有提供该分组的模型目录"
                                : "查看该分组的模型清单"
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            setGroupModelsTarget({
                              accountId: row.accountId,
                              accountName: row.accountName,
                              groupValue: row.groupValue,
                              groupName: row.groupName,
                              rateMultiplier: row.rateMultiplier,
                            });
                          }}
                        >
                          {row.modelStatus === "pending"
                            ? "…"
                            : `${row.modelCount} 个`}
                        </button>
                      </td>
                      <td>
                        <span
                          className={`badge ${row.loadStatus === "failed" ? "badge-error" : row.loadStatus === "pending" ? "badge-muted" : "badge-success"}`}
                          style={{ fontSize: 11 }}
                          data-tooltip={row.errorMessage || undefined}
                        >
                          {row.loadStatus === "failed"
                            ? "拉取失败"
                            : row.loadStatus === "pending"
                              ? "待查询"
                              : "可用"}
                        </span>
                        {row.errorMessage ? (
                          <div
                            style={{
                              marginTop: 4,
                              maxWidth: 260,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              fontSize: 11,
                              color: "var(--color-text-muted)",
                            }}
                            data-tooltip={row.errorMessage}
                          >
                            {row.errorMessage}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : (
            <div className="empty-state">
              <svg
                className="empty-state-icon"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1}
                  d="M4 6h16M4 12h16M4 18h7"
                />
              </svg>
              <div className="empty-state-title">
                {accountGroupsLoading
                  ? "正在加载分组快照"
                  : hasGroupSearch
                    ? "未找到匹配分组"
                    : groupPageTotal > 0
                      ? "暂无可用分组"
                      : "等待加载分组快照"}
              </div>
              <div className="empty-state-desc">
                {hasGroupSearch
                  ? "请调整关键词，支持账号、站点、分组名称和值查询"
                  : (groupStats?.eligibleAccountCount ?? 0) > 0
                    ? "分组结果由服务端定时从上游刷新并持久化，进入页面直接读取缓存；也可点「刷新上游分组」立即更新。"
                    : "当前没有可查询分组的 Session 连接。"}
              </div>
              {hasGroupSearch && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{
                    marginTop: 12,
                    border: "1px solid var(--color-border)",
                  }}
                  onClick={() => setGroupSearch("")}
                >
                  清空关键词
                </button>
              )}
            </div>
          )}
          {groupPageTotal > 0 && (
            <PaginationBar
              page={groupPagination.page}
              pageSize={groupPagination.pageSize}
              total={groupPageTotal}
              onPageChange={groupPagination.setPage}
              onPageSizeChange={groupPagination.setPageSize}
              disabled={accountGroupsLoading}
            />
          )}
        </div>
      ) : (
        <>
          <CenteredModal
            open={showAdd}
            onClose={closeAddPanel}
            title={
              tokenForm.credentialMode === "apikey"
                ? "添加 API Token 连接"
                : addMode === "login"
                  ? "账号密码登录"
                  : "添加 Session 连接"
            }
            maxWidth={860}
            bodyStyle={{ display: "flex", flexDirection: "column", gap: 12 }}
            footer={
              <button onClick={closeAddPanel} className="btn btn-ghost">
                取消
              </button>
            }
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                连接方式
              </span>
              <div style={{ minWidth: 190 }}>
                <ModernSelect
                  size="sm"
                  data-testid="add-connection-mode-select"
                  value={tokenForm.credentialMode}
                  onChange={(nextValue) =>
                    setTokenForm((current) => ({
                      ...current,
                      credentialMode:
                        nextValue === "apikey" ? "apikey" : "session",
                    }))
                  }
                  options={[
                    { value: "session", label: "账号密码" },
                    { value: "apikey", label: "API Key" },
                  ]}
                />
              </div>
            </div>
            {tokenForm.credentialMode !== "apikey" ? (
              <>
                <div
                  style={{
                    display: "flex",
                    gap: 0,
                    background: "var(--color-bg)",
                    borderRadius: "var(--radius-sm)",
                    padding: 3,
                    marginBottom: 16,
                  }}
                >
                  <button
                    onClick={() => {
                      setAddMode("token");
                      setVerifyResult(null);
                    }}
                    style={{
                      flex: 1,
                      padding: "8px 0",
                      borderRadius: 6,
                      fontSize: 13,
                      fontWeight: 500,
                      border: "none",
                      cursor: "pointer",
                      transition: "all 0.2s",
                      background:
                        addMode === "token"
                          ? "var(--color-bg-card)"
                          : "transparent",
                      color:
                        addMode === "token"
                          ? "var(--color-primary)"
                          : "var(--color-text-muted)",
                      boxShadow:
                        addMode === "token" ? "var(--shadow-sm)" : "none",
                    }}
                  >
                    Session Token / Cookie
                  </button>
                  <button
                    onClick={() => {
                      setAddMode("login");
                      setVerifyResult(null);
                    }}
                    style={{
                      flex: 1,
                      padding: "8px 0",
                      borderRadius: 6,
                      fontSize: 13,
                      fontWeight: 500,
                      border: "none",
                      cursor: "pointer",
                      transition: "all 0.2s",
                      background:
                        addMode === "login"
                          ? "var(--color-bg-card)"
                          : "transparent",
                      color:
                        addMode === "login"
                          ? "var(--color-primary)"
                          : "var(--color-text-muted)",
                      boxShadow:
                        addMode === "login" ? "var(--shadow-sm)" : "none",
                    }}
                  >
                    账号密码登录
                  </button>
                </div>

                {addMode === "token" ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 12,
                    }}
                  >
                    <div className="info-tip">
                      <div>
                        <div style={{ fontWeight: 600, marginBottom: 4 }}>
                          当前分段仅创建 Session 连接
                        </div>
                        <div>
                          <strong>推荐</strong> 使用系统访问令牌（Access
                          Token）；浏览器 Cookie 仅用于兼容场景。
                        </div>
                        <div style={{ marginTop: 2 }}>
                          以 NewAPI 为例：控制台 → 个人设置 → 安全设置 →
                          生成「系统访问令牌」
                        </div>
                        <div
                          style={{
                            opacity: 0.7,
                            borderTop: "1px solid rgba(0,0,0,0.1)",
                            paddingTop: 6,
                            marginTop: 6,
                          }}
                        >
                          获取 Cookie:{" "}
                          <kbd
                            style={{
                              padding: "1px 5px",
                              background: "var(--color-bg-card)",
                              border: "1px solid var(--color-border)",
                              borderRadius: 3,
                              fontSize: 11,
                            }}
                          >
                            F12
                          </kbd>{" "}
                          → Application → Cookie
                        </div>
                        <div style={{ marginTop: 6 }}>
                          <a
                            href={SITE_DOCS_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              fontSize: 12,
                              color: "var(--color-primary)",
                              textDecoration: "underline",
                            }}
                          >
                            查看认证方式与特殊站点说明文档
                          </a>
                        </div>
                      </div>
                    </div>
                    <ModernSelect
                      value={String(tokenForm.siteId)}
                      onChange={(nextValue) => {
                        const nextSiteId = Number.parseInt(nextValue, 10) || 0;
                        setTokenForm((f) => ({ ...f, siteId: nextSiteId }));
                        setVerifyResult(null);
                      }}
                      options={siteSelectOptions}
                      placeholder="选择站点"
                      searchable
                      searchPlaceholder={SITE_SELECT_SEARCH_PLACEHOLDER}
                    />
                    <AccountProxyField
                      value={tokenForm.proxyUrl}
                      onChange={(proxyUrl) => setTokenForm((current) => ({ ...current, proxyUrl }))}
                    />
                    <input
                      placeholder="连接名称（可选）"
                      value={tokenForm.username}
                      onChange={(e) =>
                        setTokenForm((f) => ({
                          ...f,
                          username: e.target.value,
                        }))
                      }
                      style={inputStyle}
                    />
                    <textarea
                      placeholder="备注（可选）"
                      value={tokenForm.remark}
                      onChange={(e) =>
                        setTokenForm((f) => ({
                          ...f,
                          remark: e.target.value,
                        }))
                      }
                      style={{
                        ...inputStyle,
                        minHeight: 64,
                        resize: "vertical" as const,
                      }}
                    />
                    <textarea
                      placeholder="粘贴 Session Access Token 或浏览器 Cookie"
                      value={tokenForm.accessToken}
                      onChange={(e) => {
                        setTokenForm((f) => ({
                          ...f,
                          accessToken: e.target.value.trim(),
                        }));
                        setVerifyResult(null);
                      }}
                      style={{
                        ...inputStyle,
                        fontFamily: "var(--font-mono)",
                        height: 72,
                        resize: "none" as const,
                      }}
                    />
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                    >
                      <input
                        placeholder="用户 ID（可选）"
                        value={tokenForm.platformUserId}
                        onChange={(e) => {
                          setTokenForm((f) => ({
                            ...f,
                            platformUserId: e.target.value.replace(/\D/g, ""),
                          }));
                          setVerifyResult(null);
                        }}
                        style={inputStyle}
                      />
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                        }}
                      >
                        若站点要求 New-Api-User / User-ID，请在这里提前填写。
                      </div>
                    </div>
                    {isSub2ApiSelected && (
                      <>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <input
                            placeholder="Sub2API refresh_token（可选，用于托管自动续期）"
                            value={tokenForm.refreshToken}
                            onChange={(e) =>
                              setTokenForm((f) => ({
                                ...f,
                                refreshToken: e.target.value.trim(),
                              }))
                            }
                            style={{
                              ...inputStyle,
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                            }}
                          >
                            可在浏览器控制台执行{" "}
                            <code style={{ fontFamily: "var(--font-mono)" }}>
                              localStorage.getItem('refresh_token')
                            </code>{" "}
                            获取。
                          </div>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <input
                            placeholder="token_expires_at（可选，毫秒时间戳）"
                            value={tokenForm.tokenExpiresAt}
                            onChange={(e) =>
                              setTokenForm((f) => ({
                                ...f,
                                tokenExpiresAt: e.target.value.replace(
                                  /\D/g,
                                  "",
                                ),
                              }))
                            }
                            style={inputStyle}
                          />
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                            }}
                          >
                            配置 refresh_token 后，metapi 会在 JWT 临近过期或
                            401 时自动续期并回写新 token。
                          </div>
                        </div>
                      </>
                    )}
                    {verifyResult &&
                      verifyResult.success &&
                      verifyResult.tokenType === "session" && (
                        <div className="alert alert-success animate-scale-in">
                          <div
                            className="alert-title"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <svg
                              width="14"
                              height="14"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                              />
                            </svg>
                            Session 凭证有效（Access Token / Cookie）
                          </div>
                          <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                            <div>
                              用户名:{" "}
                              <strong>
                                {verifyResult.userInfo?.username || "未知"}
                              </strong>
                            </div>
                            {verifyResult.balance && (
                              <div>
                                余额:{" "}
                                <strong>
                                  $
                                  {(verifyResult.balance.balance || 0).toFixed(
                                    2,
                                  )}
                                </strong>
                              </div>
                            )}
                            <div>
                              API Token:{" "}
                              <span
                                style={{
                                  fontWeight: 500,
                                  color: verifyResult.apiToken
                                    ? "var(--color-success)"
                                    : "var(--color-text-muted)",
                                }}
                              >
                                {verifyResult.apiToken ? "已找到" : "未找到"}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    {verifyResult &&
                      verifyResult.success &&
                      verifyResult.tokenType === "apikey" && (
                        <div className="alert alert-warning animate-scale-in">
                          <div className="alert-title">
                            当前分段仅接受 Session 凭证，请切到「API Token
                            连接」分段创建。
                          </div>
                        </div>
                      )}
                    {verifyResult &&
                      !verifyResult.success &&
                      verifyResult.needsUserId && (
                        <div className="alert alert-warning animate-scale-in">
                          <div className="alert-title">
                            此站点要求用户 ID，请补充后重新验证
                          </div>
                        </div>
                      )}
                    {verifyResult &&
                      !verifyResult.success &&
                      !verifyResult.needsUserId && (
                        <div className="alert alert-error animate-scale-in">
                          <div className="alert-title">
                            {normalizeVerifyFailureMessage(
                              verifyResult.message,
                            ) || "Token 无效或已过期"}
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                              marginTop: 4,
                            }}
                          >
                            {verifyFailureHint || "请检查 Token 是否正确"}
                          </div>
                        </div>
                      )}
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        onClick={handleVerifyToken}
                        disabled={
                          verifying ||
                          !tokenForm.siteId ||
                          !tokenForm.accessToken
                        }
                        className="btn btn-ghost"
                        style={{
                          border: "1px solid var(--color-border)",
                          padding: "8px 14px",
                        }}
                      >
                        {verifying ? (
                          <>
                            <span className="spinner spinner-sm" />
                            验证中...
                          </>
                        ) : (
                          "验证 Token"
                        )}
                      </button>
                      <button
                        onClick={handleTokenAdd}
                        disabled={
                          saving ||
                          !tokenForm.siteId ||
                          !tokenForm.accessToken ||
                          !canAddVerifiedConnection
                        }
                        className="btn btn-success"
                      >
                        {saving ? (
                          <>
                            <span
                              className="spinner spinner-sm"
                              style={{
                                borderTopColor: "white",
                                borderColor: "rgba(255,255,255,0.3)",
                              }}
                            />
                            添加中...
                          </>
                        ) : (
                          "添加连接"
                        )}
                      </button>
                    </div>
                    {!verifyResult?.success && (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                        }}
                      >
                        {addAccountPrereqHint}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 12,
                    }}
                  >
                    <div className="info-tip">
                      {isSub2ApiLoginSelected
                        ? "输入该 Sub2API 站点的登录邮箱和密码，将自动获取会话与 refresh_token"
                        : "输入目标站点的账号密码，将自动登录并获取访问令牌和 API Key"}
                    </div>
                    <ModernSelect
                      value={String(loginForm.siteId)}
                      onChange={(nextValue) => {
                        const nextSiteId = Number.parseInt(nextValue, 10) || 0;
                        setLoginForm((f) => ({ ...f, siteId: nextSiteId }));
                      }}
                      options={siteSelectOptions}
                      placeholder="选择站点"
                      searchable
                      searchPlaceholder={SITE_SELECT_SEARCH_PLACEHOLDER}
                    />
                    <AccountProxyField
                      value={loginForm.proxyUrl}
                      onChange={(proxyUrl) => setLoginForm((current) => ({ ...current, proxyUrl }))}
                    />
                    <input
                      placeholder={isSub2ApiLoginSelected ? "邮箱" : "用户名"}
                      value={loginForm.username}
                      onChange={(e) =>
                        setLoginForm((f) => ({
                          ...f,
                          username: e.target.value,
                        }))
                      }
                      style={inputStyle}
                    />
                    <input
                      type="password"
                      autoComplete="current-password"
                      placeholder="密码"
                      value={loginForm.password}
                      onChange={(e) =>
                        setLoginForm((f) => ({
                          ...f,
                          password: e.target.value,
                        }))
                      }
                      onKeyDown={(e) => e.key === "Enter" && handleLoginAdd()}
                      spellCheck={false}
                      style={{
                        ...inputStyle,
                        fontFamily: "var(--font-mono)",
                      }}
                    />
                    <textarea
                      placeholder="备注（可选）"
                      value={loginForm.remark}
                      onChange={(e) =>
                        setLoginForm((f) => ({
                          ...f,
                          remark: e.target.value,
                        }))
                      }
                      style={{
                        ...inputStyle,
                        minHeight: 64,
                        resize: "vertical" as const,
                      }}
                    />
                    {isSub2ApiLoginSelected && (
                      <div className="info-tip">
                        站点开启验证码或两步验证时，账号密码登录会被拦截，请改用
                        Session Token 添加。
                      </div>
                    )}
                    <button
                      onClick={handleLoginAdd}
                      disabled={
                        saving ||
                        !loginForm.siteId ||
                        !loginForm.username ||
                        !loginForm.password
                      }
                      className="btn btn-success"
                      style={{ alignSelf: "flex-start" }}
                    >
                      {saving ? (
                        <>
                          <span
                            className="spinner spinner-sm"
                            style={{
                              borderTopColor: "white",
                              borderColor: "rgba(255,255,255,0.3)",
                            }}
                          />
                          登录并添加...
                        </>
                      ) : (
                        "登录并添加"
                      )}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                <div className="info-tip">
                  API Token
                  连接只用于代理转发，不会自动派生账号令牌。系统会按站点平台能力自动引导到
                  Session 或 API Token 创建流程。
                </div>
                {createIntentPreset && (
                  <div className="alert alert-info animate-scale-in">
                    <div className="alert-title">
                      {createIntentPreset.label}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--color-text-muted)",
                        marginTop: 4,
                        lineHeight: 1.8,
                      }}
                    >
                      <div>{createIntentPreset.description}</div>
                      <div>
                        推荐模型：
                        {createIntentPreset.recommendedModels.join(" / ")}
                      </div>
                      {createIntentPreset.recommendedSkipModelFetch && (
                        <div>
                          建议直接跳过模型验证，先保存 Base URL +
                          Key，再补入推荐模型完成初始化。
                        </div>
                      )}
                    </div>
                    {createIntentPreset.recommendedModels.length > 0 && (
                      <label
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          fontSize: 12,
                          cursor: "pointer",
                          marginTop: 8,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={applyCreatePresetModels}
                          onChange={(e) =>
                            setApplyCreatePresetModels(e.target.checked)
                          }
                          style={{ width: 14, height: 14 }}
                        />
                        <span>添加后自动补入推荐模型并重建路由</span>
                      </label>
                    )}
                  </div>
                )}
                <ModernSelect
                  value={String(tokenForm.siteId)}
                  onChange={(nextValue) => {
                    const nextSiteId = Number.parseInt(nextValue, 10) || 0;
                    setTokenForm((f) => ({
                      ...f,
                      siteId: nextSiteId,
                      credentialMode: "apikey",
                    }));
                    setVerifyResult(null);
                    if (
                      createIntentPresetId &&
                      nextSiteId !== tokenForm.siteId
                    ) {
                      setCreateIntentPresetId(null);
                      setApplyCreatePresetModels(false);
                    }
                  }}
                  options={siteSelectOptions}
                  placeholder="选择站点"
                  searchable
                  searchPlaceholder={SITE_SELECT_SEARCH_PLACEHOLDER}
                />
                <AccountProxyField
                  value={tokenForm.proxyUrl}
                  onChange={(proxyUrl) => setTokenForm((current) => ({ ...current, proxyUrl }))}
                />
                <input
                  placeholder="连接名称（可选）"
                  value={tokenForm.username}
                  onChange={(e) =>
                    setTokenForm((f) => ({
                      ...f,
                      username: e.target.value,
                      credentialMode: "apikey",
                    }))
                  }
                  style={inputStyle}
                />
                <textarea
                  placeholder="备注（可选）"
                  value={tokenForm.remark}
                  onChange={(e) =>
                    setTokenForm((f) => ({
                      ...f,
                      remark: e.target.value,
                      credentialMode: "apikey",
                    }))
                  }
                  style={{
                    ...inputStyle,
                    minHeight: 64,
                    resize: "vertical" as const,
                  }}
                />
                <textarea
                  placeholder="粘贴 API Token"
                  value={tokenForm.accessToken}
                  onChange={(e) => {
                    setTokenForm((f) => ({
                      ...f,
                      accessToken: e.target.value,
                      credentialMode: "apikey",
                    }));
                    setVerifyResult(null);
                  }}
                  style={{
                    ...inputStyle,
                    fontFamily: "var(--font-mono)",
                    height: 72,
                    resize: "none" as const,
                  }}
                />
                {parsedApiKeys.length > 0 && (
                  <div
                    style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                  >
                    已识别 {parsedApiKeys.length} 个 API Token
                    {isBatchApiKeyInput
                      ? "，添加时会逐条创建同站点连接并参与轮询"
                      : ""}
                  </div>
                )}
                <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                  支持换行、空格、逗号批量粘贴多个 API Token。
                </div>
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 4 }}
                >
                  <input
                    placeholder="用户 ID（可选）"
                    value={tokenForm.platformUserId}
                    onChange={(e) => {
                      setTokenForm((f) => ({
                        ...f,
                        platformUserId: e.target.value.replace(/\D/g, ""),
                        credentialMode: "apikey",
                      }));
                      setVerifyResult(null);
                    }}
                    style={inputStyle}
                  />
                  <div
                    style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                  >
                    若站点要求 New-Api-User / User-ID，请在这里提前填写。
                  </div>
                </div>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 13,
                    cursor: "pointer",
                    alignSelf: "flex-start",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={!!tokenForm.skipModelFetch}
                    onChange={(e) =>
                      setTokenForm((f) => ({
                        ...f,
                        skipModelFetch: e.target.checked,
                      }))
                    }
                    style={{ width: 14, height: 14 }}
                  />
                  <span>跳过模型验证（直接添加 API Token）</span>
                </label>
                {verifyResult &&
                  verifyResult.success &&
                  verifyResult.tokenType === "apikey" && (
                    <div className="alert alert-info animate-scale-in">
                      <div
                        className="alert-title"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <svg
                          width="14"
                          height="14"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"
                          />
                        </svg>
                        API Token 验证成功
                      </div>
                      <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                        <div>
                          可用模型:{" "}
                          <strong>{verifyResult.modelCount} 个</strong>
                        </div>
                        {verifyResult.models && (
                          <div style={{ color: "var(--color-text-muted)" }}>
                            包含: {verifyResult.models.join(", ")}
                            {verifyResult.modelCount > 10 ? " ..." : ""}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                {verifyResult &&
                  verifyResult.success &&
                  verifyResult.tokenType === "session" && (
                    <div className="alert alert-warning animate-scale-in">
                      <div className="alert-title">
                        当前分段仅接受 API Token，请切到「Session 连接」分段创建。
                      </div>
                    </div>
                  )}
                {verifyResult &&
                  !verifyResult.success &&
                  verifyResult.needsUserId && (
                    <div className="alert alert-warning animate-scale-in">
                      <div className="alert-title">
                        此站点要求用户 ID，请补充后重新验证
                      </div>
                    </div>
                  )}
                {verifyResult &&
                  !verifyResult.success &&
                  !verifyResult.needsUserId && (
                    <div className="alert alert-error animate-scale-in">
                      <div className="alert-title">
                        {normalizeVerifyFailureMessage(verifyResult.message) ||
                          "Token 无效或已过期"}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                          marginTop: 4,
                        }}
                      >
                        {verifyFailureHint || "请检查 Token 是否正确"}
                      </div>
                    </div>
                  )}
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    onClick={handleVerifyToken}
                    disabled={
                      verifying ||
                      !tokenForm.siteId ||
                      !tokenForm.accessToken ||
                      isBatchApiKeyInput
                    }
                    className="btn btn-ghost"
                    style={{
                      border: "1px solid var(--color-border)",
                      padding: "8px 14px",
                    }}
                  >
                    {verifying ? (
                      <>
                        <span className="spinner spinner-sm" />
                        验证中...
                      </>
                    ) : isBatchApiKeyInput ? (
                      "批量添加时校验"
                    ) : (
                      "验证 API Token"
                    )}
                  </button>
                  <button
                    onClick={handleTokenAdd}
                    disabled={
                      saving ||
                      !tokenForm.siteId ||
                      !tokenForm.accessToken ||
                      !canSubmitApiKeyConnection
                    }
                    className="btn btn-success"
                  >
                    {saving ? (
                      <>
                        <span
                          className="spinner spinner-sm"
                          style={{
                            borderTopColor: "white",
                            borderColor: "rgba(255,255,255,0.3)",
                          }}
                        />
                        添加中...
                      </>
                    ) : isBatchApiKeyInput ? (
                      "批量添加连接"
                    ) : (
                      "添加连接"
                    )}
                  </button>
                </div>
                {!verifyResult?.success && (
                  <div
                    style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                  >
                    {isBatchApiKeyInput
                      ? "批量模式下无需先点验证，提交后会逐条校验并创建。"
                      : addAccountPrereqHint}
                  </div>
                )}
              </div>
            )}
          </CenteredModal>

    {isConnectionListSegment && (
            <CenteredModal
              open={Boolean(rebindTarget)}
              onClose={closeRebindPanel}
              title={
                isRebindSub2Api && rebindMode === "password"
                  ? "用邮箱密码重新绑定"
                  : rebindForm.mode === "password"
                    ? "使用账号密码重新授权"
                    : "重新绑定 Session Token"
              }
              maxWidth={820}
              bodyStyle={{ display: "flex", flexDirection: "column", gap: 12 }}
              footer={
                <button onClick={closeRebindPanel} className="btn btn-ghost">
                  取消
                </button>
              }
            >
              {activeRebindTarget ? (
                <>
                  {(!isRebindSub2Api || rebindMode === "token") && (
                  <div
                    role="tablist"
                    aria-label="重新授权方式"
                    style={{
                      display: "inline-flex",
                      alignSelf: "flex-start",
                      padding: 3,
                      gap: 3,
                      background: "var(--color-bg)",
                      border: "1px solid var(--color-border-light)",
                      borderRadius: "var(--radius-sm)",
                    }}
                  >
                    {(
                      [
                        { value: "password", label: "账号密码" },
                        { value: "session", label: "Session Token" },
                      ] as Array<{ value: RebindMode; label: string }>
                    ).map((option) => {
                      const active = rebindForm.mode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setRebindForm((prev) => ({
                              ...prev,
                              mode: option.value,
                            }));
                            setRebindVerifyResult(null);
                          }}
                          style={{
                            minHeight: 32,
                            padding: "6px 12px",
                            border: "none",
                            borderRadius: 6,
                            cursor: "pointer",
                            fontSize: 12,
                            fontWeight: 600,
                            background: active
                              ? "var(--color-bg-card)"
                              : "transparent",
                            color: active
                              ? "var(--color-primary)"
                              : "var(--color-text-muted)",
                            boxShadow: active ? "var(--shadow-sm)" : "none",
                          }}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                  )}
                  <div
                    style={{
                      fontSize: 12,
                      color: "var(--color-text-muted)",
                    }}
                  >
                    连接: {resolveAccountDisplayName(activeRebindTarget)} @{" "}
                    {activeRebindTarget.site?.name || "-"}。
                    {isRebindSub2Api && rebindMode === "password"
                      ? "输入该站点的登录邮箱和密码，登录成功后会自动更新会话与 refresh_token。"
                      : "请粘贴新的 Session Token，验证成功后再绑定。"}
                  </div>

                  {isRebindSub2Api && (
                    <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                      <button
                        disabled={rebindSaving}
                        onClick={() => setRebindMode("password")}
                        className={
                          rebindMode === "password"
                            ? "btn btn-primary"
                            : "btn btn-ghost"
                        }
                        style={
                          rebindMode === "password"
                            ? undefined
                            : { border: "1px solid var(--color-border)" }
                        }
                      >
                        邮箱密码
                      </button>
                      <button
                        disabled={rebindSaving}
                        onClick={() => setRebindMode("token")}
                        className={
                          rebindMode === "token"
                            ? "btn btn-primary"
                            : "btn btn-ghost"
                        }
                        style={
                          rebindMode === "token"
                            ? undefined
                            : { border: "1px solid var(--color-border)" }
                        }
                      >
                        Session Token
                      </button>
                    </div>
                  )}

                  {isRebindSub2Api && rebindMode === "password" && (
                    <>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                          gap: 10,
                          marginBottom: 4,
                        }}
                      >
                        <input
                          placeholder="站点登录邮箱"
                          value={rebindLoginForm.email}
                          onChange={(e) =>
                            setRebindLoginForm((prev) => ({
                              ...prev,
                              email: e.target.value,
                            }))
                          }
                          spellCheck={false}
                          style={inputStyle}
                        />
                        <input
                          type="password"
                          autoComplete="current-password"
                          placeholder="登录密码"
                          value={rebindLoginForm.password}
                          onChange={(e) =>
                            setRebindLoginForm((prev) => ({
                              ...prev,
                              password: e.target.value,
                            }))
                          }
                          spellCheck={false}
                          style={{
                            ...inputStyle,
                            fontFamily: "var(--font-mono)",
                          }}
                        />
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                          marginBottom: 10,
                        }}
                      >
                        密码会加密保存在账号配置里，用于会话过期时自动重登；站点开启验证码或两步验证时请改用
                        Session Token。
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          onClick={handlePasswordRebind}
                          disabled={
                            rebindSaving ||
                            !rebindLoginForm.email.trim() ||
                            !rebindLoginForm.password
                          }
                          className="btn btn-success"
                        >
                          {rebindSaving ? (
                            <>
                              <span
                                className="spinner spinner-sm"
                                style={{
                                  borderTopColor: "white",
                                  borderColor: "rgba(255,255,255,0.3)",
                                }}
                              />
                              登录中...
                            </>
                          ) : (
                            "登录并重新绑定"
                          )}
                        </button>
                      </div>
                    </>
                  )}

                  {(!isRebindSub2Api || rebindMode === "token") && (
                    <>
                      {rebindForm.mode === "password" ? (

                    <>
                      <ResponsiveFormGrid>
                        <input
                          placeholder="登录账号"
                          value={rebindForm.username}
                          onChange={(e) =>
                            setRebindForm((prev) => ({
                              ...prev,
                              username: e.target.value,
                            }))
                          }
                          style={inputStyle}
                        />
                        <input
                          type="password"
                          placeholder="账号密码（留空则使用已保存密码）"
                          value={rebindForm.password}
                          onChange={(e) =>
                            setRebindForm((prev) => ({
                              ...prev,
                              password: e.target.value,
                            }))
                          }
                          style={inputStyle}
                        />
                      </ResponsiveFormGrid>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted)",
                        }}
                      >
                        登录成功后会更新 Session Token、刷新令牌和 API
                        Token，并继续保存加密密码用于自动重登录。
                      </div>
                      <div>
                        <button
                          type="button"
                          onClick={handleSubmitPasswordRebind}
                          disabled={
                            rebindSaving || !rebindForm.username.trim()
                          }
                          className="btn btn-success"
                        >
                          {rebindSaving ? (
                            <>
                              <span
                                className="spinner spinner-sm"
                                style={{
                                  borderTopColor: "white",
                                  borderColor: "rgba(255,255,255,0.3)",
                                }}
                              />
                              重新登录中...
                            </>
                          ) : (
                            "使用账号密码重新授权"
                          )}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <ResponsiveFormGrid>
                        <textarea
                          placeholder="粘贴新的 Session Token"
                          value={rebindForm.accessToken}
                          onChange={(e) => {
                            setRebindForm((prev) => ({
                              ...prev,
                              accessToken: e.target.value.trim(),
                            }));
                            setRebindVerifyResult(null);
                          }}
                          style={{
                            ...inputStyle,
                            fontFamily: "var(--font-mono)",
                            height: 74,
                            resize: "none" as const,
                          }}
                        />
                        <input
                          placeholder="用户 ID（可选）"
                          value={rebindForm.platformUserId}
                          onChange={(e) => {
                            setRebindForm((prev) => ({
                              ...prev,
                              platformUserId: e.target.value.replace(/\D/g, ""),
                            }));
                            setRebindVerifyResult(null);
                          }}
                          style={inputStyle}
                        />
                      </ResponsiveFormGrid>
                      {isRebindSub2Api && (
                        <>
                          <ResponsiveFormGrid>
                            <input
                              placeholder="Sub2API refresh_token（可选）"
                              value={rebindForm.refreshToken}
                              onChange={(e) =>
                                setRebindForm((prev) => ({
                                  ...prev,
                                  refreshToken: e.target.value.trim(),
                                }))
                              }
                              style={{
                                ...inputStyle,
                                fontFamily: "var(--font-mono)",
                              }}
                            />
                            <input
                              placeholder="token_expires_at（可选）"
                              value={rebindForm.tokenExpiresAt}
                              onChange={(e) =>
                                setRebindForm((prev) => ({
                                  ...prev,
                                  tokenExpiresAt: e.target.value.replace(/\D/g, ""),
                                }))
                              }
                              style={inputStyle}
                            />
                          </ResponsiveFormGrid>
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--color-text-muted)",
                            }}
                          >
                            留空将保持原有 refresh_token
                            不变。配置后可用于托管自动续期。
                          </div>
                        </>
                      )}

                      {rebindVerifyResult &&
                        rebindVerifyResult.success &&
                        rebindVerifyResult.tokenType === "session" && (
                          <div className="alert alert-success animate-scale-in">
                            <div className="alert-title">Session Token 有效</div>
                            <div style={{ fontSize: 12, marginTop: 4 }}>
                              用户:{" "}
                              {rebindVerifyResult.userInfo?.username || "未知"}
                              {rebindVerifyResult.apiToken ? "，已识别 API Token" : ""}
                            </div>
                          </div>
                        )}
                      {rebindVerifyResult &&
                        (!rebindVerifyResult.success ||
                          rebindVerifyResult.tokenType !== "session") && (
                          <div className="alert alert-error animate-scale-in">
                            <div className="alert-title">
                              {rebindVerifyResult.message ||
                                "Token 无效或类型不正确"}
                            </div>
                          </div>
                        )}

                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          onClick={handleVerifyRebindToken}
                          disabled={
                            rebindVerifying || !rebindForm.accessToken.trim()
                          }
                          className="btn btn-ghost"
                          style={{ border: "1px solid var(--color-border)" }}
                        >
                          {rebindVerifying ? (
                            <>
                              <span className="spinner spinner-sm" />
                              验证中...
                            </>
                          ) : (
                            "验证 Token"
                          )}
                        </button>
                        <button
                          onClick={handleSubmitRebind}
                          disabled={
                            rebindSaving ||
                            !(
                              rebindVerifyResult?.success &&
                              rebindVerifyResult?.tokenType === "session"
                            )
                          }
                          className="btn btn-success"
                        >
                          {rebindSaving ? (
                            <>
                              <span
                                className="spinner spinner-sm"
                                style={{
                                  borderTopColor: "white",
                                  borderColor: "rgba(255,255,255,0.3)",
                                }}
                              />
                              绑定中...
                            </>
                          ) : (
                            "确认重新绑定"
                          )}
                        </button>
                      </div>
                    </>
                  )}
                    </>
                  )}
                </>
              ) : null}
            </CenteredModal>
          )}

          <CenteredModal
            open={Boolean(editingAccount)}
            onClose={closeEditPanel}
            title="编辑账号"
            maxWidth={860}
            bodyStyle={{ display: "flex", flexDirection: "column", gap: 12 }}
            footer={
              <>
                <button onClick={closeEditPanel} className="btn btn-ghost">
                  取消
                </button>
                <button
                  onClick={saveEditPanel}
                  disabled={savingEdit}
                  className="btn btn-primary"
                >
                  {savingEdit ? (
                    <>
                      <span
                        className="spinner spinner-sm"
                        style={{
                          borderTopColor: "white",
                          borderColor: "rgba(255,255,255,0.3)",
                        }}
                      />{" "}
                      保存中...
                    </>
                  ) : (
                    "保存修改"
                  )}
                </button>
              </>
            }
          >
            {editingAccount ? (
              <ResponsiveFormGrid>
                <input
                  placeholder={
                    editForm.connectionType === "password"
                      ? "登录账号"
                      : "连接名称"
                  }
                  value={editForm.username}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      username: e.target.value,
                    }))
                  }
                  style={inputStyle}
                />
                <ModernSelect
                  data-testid="edit-connection-type-select"
                  value={editForm.connectionType}
                  onChange={(value) => {
                    const nextType: EditableConnectionType =
                      value === "apikey" || value === "password"
                        ? value
                        : "session";
                    setEditForm((prev) => ({
                      ...prev,
                      connectionType: nextType,
                      accessToken:
                        nextType === "apikey"
                          ? editingAccount?.apiToken || ""
                          : nextType === "session"
                            ? editingAccount?.accessToken || ""
                            : "",
                      checkinEnabled:
                        nextType === "apikey" ? false : prev.checkinEnabled,
                    }));
                  }}
                  options={[
                    {
                      value: "session",
                      label: "Session",
                      description: "系统访问令牌 / Cookie",
                    },
                    {
                      value: "apikey",
                      label: "API Token",
                      description: "上游模型调用凭证，仅用于代理",
                    },
                    {
                      value: "password",
                      label: "Password",
                      description: "账号密码登录并自动获取令牌",
                    },
                  ]}
                  placeholder="连接类型"
                />
                <ModernSelect
                  value={editForm.status}
                  onChange={(value) =>
                    setEditForm((prev) => ({ ...prev, status: value }))
                  }
                  options={[
                    { value: "active", label: "active" },
                    { value: "disabled", label: "disabled" },
                    { value: "expired", label: "expired" },
                  ]}
                  placeholder="状态"
                />
                <input
                  placeholder="单位成本（可选）"
                  value={editForm.unitCost}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      unitCost: e.target.value,
                    }))
                  }
                  style={inputStyle}
                />
                <textarea
                  placeholder="备注（可选）"
                  value={editForm.remark}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      remark: e.target.value,
                    }))
                  }
                  style={{
                    ...inputStyle,
                    minHeight: 72,
                    resize: "vertical" as const,
                  }}
                />
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    ...inputStyle,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={
                      editForm.connectionType === "apikey"
                        ? false
                        : editForm.checkinEnabled
                    }
                    disabled={editForm.connectionType === "apikey"}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        checkinEnabled: e.target.checked,
                      }))
                    }
                  />
                  {editForm.connectionType === "apikey"
                    ? "API Token 连接不支持签到"
                    : "启用签到"}
                </label>
                {editForm.connectionType === "session" && (
                  <textarea
                    placeholder="粘贴 Session Access Token 或浏览器 Cookie"
                    value={editForm.accessToken}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        accessToken: e.target.value,
                      }))
                    }
                    style={{
                      ...inputStyle,
                      fontFamily: "var(--font-mono)",
                      minHeight: 86,
                      resize: "vertical" as const,
                    }}
                  />
                )}
                {editForm.connectionType === "apikey" && (
                  <textarea
                    placeholder="粘贴用于模型 / API 调用的上游 API Token"
                    value={editForm.accessToken}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        accessToken: e.target.value,
                      }))
                    }
                    style={{
                      ...inputStyle,
                      fontFamily: "var(--font-mono)",
                      minHeight: 86,
                      resize: "vertical" as const,
                    }}
                  />
                )}
                {(editForm.connectionType === "session" ||
                  editForm.connectionType === "apikey") && (
                  <input
                    placeholder="管理 API 用户 ID（New-Api-User / User-ID，可选）"
                    value={editForm.platformUserId}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        platformUserId: e.target.value.replace(/\D/g, ""),
                      }))
                    }
                    style={inputStyle}
                  />
                )}
                {editForm.connectionType === "session" && (
                  <input
                    placeholder="默认上游 API Token（可选）"
                    value={editForm.apiToken}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        apiToken: e.target.value,
                      }))
                    }
                    style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
                  />
                )}
                {editForm.connectionType === "password" && (
                  <input
                    type="password"
                    placeholder={editPasswordPlaceholder}
                    value={editForm.password}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        password: e.target.value,
                      }))
                    }
                    style={inputStyle}
                  />
                )}
                <input
                  placeholder="代理地址（可选，如 http://127.0.0.1:7890）"
                  value={editForm.proxyUrl}
                  onChange={(e) =>
                    setEditForm((prev) => ({
                      ...prev,
                      proxyUrl: e.target.value,
                    }))
                  }
                  style={inputStyle}
                />
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--color-text-muted)",
                    marginTop: -4,
                  }}
                >
                  覆盖站点和系统代理，留空则使用站点设置。支持 http/https/socks5
                  协议。
                </div>
                {(editingAccount?.site?.platform || "").toLowerCase() ===
                  "sub2api" &&
                  editForm.connectionType !== "apikey" && (
                  <>
                    <input
                      placeholder="Sub2API refresh_token（可选）"
                      value={editForm.refreshToken}
                      onChange={(e) =>
                        setEditForm((prev) => ({
                          ...prev,
                          refreshToken: e.target.value,
                        }))
                      }
                      style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
                    />
                    <input
                      placeholder="token_expires_at（可选）"
                      value={editForm.tokenExpiresAt}
                      onChange={(e) =>
                        setEditForm((prev) => ({
                          ...prev,
                          tokenExpiresAt: e.target.value.replace(/\D/g, ""),
                        }))
                      }
                      style={inputStyle}
                    />
                  </>
                )}
              </ResponsiveFormGrid>
            ) : null}
          </CenteredModal>

          <div className="card">
            {isMobile && visibleAccounts.length > 0 ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "8px 12px",
                  borderBottom: "1px solid var(--color-border)",
                }}
              >
                <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                  本页 {visibleAccounts.length} 条
                </span>
                <button
                  type="button"
                  data-testid="accounts-mobile-select-all"
                  className="btn btn-ghost"
                  style={{ border: "1px solid var(--color-border)" }}
                  onClick={() => selectVisibleAccounts(!allVisibleAccountsSelected)}
                >
                  {allVisibleAccountsSelected ? "取消全选" : "全选本页"}
                </button>
              </div>
            ) : null}
            {visibleAccounts.length > 0 ? (
              isMobile ? (
                <div className="mobile-card-list">
                  {visibleAccounts.map((a: any) => {
                    const capabilities = resolveAccountCapabilities(a);
                    const connectionDisplay = resolveAccountConnectionDisplay(a);
                    const authRecovery = capabilities.proxyOnly ? null : resolveAuthRecovery(a);
                    const siteOrigin = authorizationSiteOrigin(a.site?.url);
                    const health = resolveRuntimeHealth(a);
                    const balanceBadge = resolveBalanceBadge(a);
                    const balanceRefresh = formatBalanceRefresh(a);
                    const isExpanded = expandedAccountIds.includes(a.id);
                    const hintMessage =
                      a.status === "expired" && !capabilities.proxyOnly
                        ? "账号已过期，请重新绑定"
                        : health.reason || "-";
                    return (
                      <MobileCard
                        key={a.id}
                        title={resolveAccountDisplayName(a)}
                        headerActions={
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <input
                              type="checkbox"
                              aria-label={`选择账号 ${resolveAccountDisplayName(a)}`}
                              checked={selectedAccountIds.includes(a.id)}
                              onChange={(event) =>
                                toggleAccountSelection(
                                  a.id,
                                  event.target.checked,
                                )
                              }
                            />
                            <span
                              className={`badge ${connectionDisplay.badgeClass}`}
                              style={{ fontSize: 10 }}
                            >
                              {connectionDisplay.label}
                            </span>
                            {parseAccountExtraConfig(a).proxyUrl && (
                              <span
                                className="badge badge-info"
                                style={{ fontSize: 10 }}
                              >
                                代理
                              </span>
                            )}
                          </div>
                        }
                        footerActions={
                          <>
                            <button
                              type="button"
                              onClick={() => toggleAccountDetails(a.id)}
                              className="btn btn-link"
                            >
                              {isExpanded ? "收起" : "详情"}
                            </button>
                            {authRecovery?.state === "action_required" && (
                              <button onClick={() => openRebindPanel(a)} className="btn btn-link btn-link-warning">
                                重新绑定
                              </button>
                            )}
                            <button
                              onClick={() => openEditPanel(a)}
                              className="btn btn-link btn-link-info"
                            >
                              编辑
                            </button>
                            <button
                              onClick={() => openModelModal(a)}
                              disabled={actionLoading[`models-${a.id}`]}
                              className="btn btn-link btn-link-info"
                              style={{ position: "relative" }}
                            >
                              模型
                              {renderModelProbeDot(a)}
                            </button>
                          </>
                        }
                      >
                        {authRecovery && (
                          <MobileField
                            label="认证续期"
                            value={<AuthRecoveryNotice recovery={authRecovery} siteOrigin={siteOrigin} />}
                          />
                        )}
                        <MobileField
                          label="连通性"
                          value={
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 4,
                              }}
                            >
                              <span
                                className={`badge ${health.cls}`}
                                style={{
                                  fontSize: 11,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                  width: "fit-content",
                                }}
                              >
                                <span
                                  className={`status-dot ${health.dotClass} ${health.pulse ? "animate-pulse-dot" : ""}`}
                                  style={{ marginRight: 0 }}
                                />
                                {health.label}
                              </span>
                              <span
                                style={{
                                  fontSize: 11,
                                  color: "var(--color-text-muted)",
                                  maxWidth: 240,
                                  lineHeight: 1.4,
                                  whiteSpace: "normal",
                                }}
                                data-tooltip={health.reason}
                              >
                                {health.reason}
                              </span>
                            </div>
                          }
                        />
                        <MobileField
                          label="余额"
                          value={
                            <div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  flexWrap: "wrap",
                                }}
                              >
                                <span
                                  style={{
                                    fontWeight: 600,
                                    color:
                                      resolveAccountCredentialMode(a) === "apikey"
                                        ? "var(--color-text-muted)"
                                        : isLowBalanceAmount(a.balance, lowBalanceThreshold)
                                          ? "var(--color-danger)"
                                          : "var(--color-text-primary)",
                                  }}
                                >
                                  {resolveAccountCredentialMode(a) === "apikey"
                                    ? "不支持"
                                    : `$${(a.balance || 0).toFixed(2)}`}
                                </span>
                                <span
                                  className={`badge ${balanceBadge.cls}`}
                                  data-testid={`mobile-balance-badge-${a.id}`}
                                  title={balanceBadge.title}
                                  style={{ fontSize: 10 }}
                                >
                                  {balanceBadge.label}
                                </span>
                              </div>
                              <div
                                style={{
                                  fontSize: 11,
                                  color: "var(--color-text-muted)",
                                  fontWeight: 500,
                                }}
                                data-testid={`balance-refreshed-at-${a.id}`}
                                title={balanceRefresh.title}
                              >
                                {balanceRefresh.text}
                              </div>
                            </div>
                          }
                        />
                        <MobileField
                          label="已用"
                          value={
                            <div>
                              <div>${(a.balanceUsed || 0).toFixed(2)}</div>
                              <div
                                style={{
                                  fontSize: 11,
                                  color:
                                    (a.todaySpend || 0) > 0
                                      ? "var(--color-danger)"
                                      : "var(--color-text-muted)",
                                  fontWeight: 500,
                                }}
                              >
                                -{(a.todaySpend || 0).toFixed(2)}
                              </div>
                            </div>
                          }
                        />
                        {isExpanded ? (
                          <div className="mobile-card-extra">
                            <MobileField
                              label="站点"
                              value={
                                <SiteBadgeLink
                                  siteId={a.site?.id}
                                  siteName={a.site?.name}
                                  siteUrl={authRecovery ? siteOrigin : a.site?.url}
                                  badgeStyle={{ fontSize: 11 }}
                                />
                              }
                            />
                            <MobileField
                              label="签到"
                              value={
                                <div
                                  style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 4,
                                    alignItems: "flex-start",
                                  }}
                                >
                                  {capabilities.canCheckin ? (
                                    <button
                                      type="button"
                                      className={`checkin-toggle-badge ${a.checkinEnabled ? "is-on" : "is-off"}`}
                                      onClick={() => handleToggleCheckin(a)}
                                      disabled={
                                        !!actionLoading[`checkin-toggle-${a.id}`]
                                      }
                                      data-tooltip={
                                        a.checkinEnabled
                                          ? "点击关闭签到，全部签到会忽略此账号"
                                          : "点击开启签到"
                                      }
                                      aria-label={
                                        a.checkinEnabled
                                          ? "点击关闭签到，全部签到会忽略此账号"
                                          : "点击开启签到"
                                      }
                                    >
                                      {actionLoading[`checkin-toggle-${a.id}`] ? (
                                        <span className="spinner spinner-sm" />
                                      ) : a.checkinEnabled ? (
                                        "开启"
                                      ) : (
                                        "关闭"
                                      )}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="badge badge-muted"
                                      disabled
                                      data-tooltip="API Token 连接不支持签到"
                                      aria-label="API Token 连接不支持签到"
                                      style={{ fontSize: 11, cursor: "not-allowed" }}
                                    >
                                      不支持
                                    </button>
                                  )}
                                  {capabilities.canCheckin && (
                                    <span
                                      data-testid={`checkin-reward-${a.id}`}
                                      title="今日签到增加的余额"
                                      style={{
                                        fontSize: 11,
                                        fontWeight: 500,
                                        color:
                                          (a.todayReward || 0) > 0
                                            ? "var(--color-success)"
                                            : "var(--color-text-muted)",
                                      }}
                                    >
                                      +{(a.todayReward || 0).toFixed(2)}
                                    </span>
                                  )}
                                </div>
                              }
                            />
                            <MobileField
                              label="账号状态"
                              value={
                                a.status === "expired"
                                  ? "已过期"
                                  : a.status || "-"
                              }
                            />
                            <MobileField
                              label="备注"
                              stacked
                              value={a.remark?.trim() || "-"}
                            />
                            <MobileField
                              label="提示"
                              stacked
                              value={hintMessage}
                            />
                            <div className="mobile-card-actions">
                              <button
                                onClick={() => handleTogglePin(a)}
                                disabled={!!actionLoading[`pin-toggle-${a.id}`]}
                                className={`btn btn-link ${a.isPinned ? "btn-link-warning" : "btn-link-primary"}`}
                              >
                                {actionLoading[`pin-toggle-${a.id}`] ? (
                                  <span className="spinner spinner-sm" />
                                ) : a.isPinned ? (
                                  "取消置顶"
                                ) : (
                                  "置顶"
                                )}
                              </button>
                              {connectionsQuery.sort === "custom" && (
                                <>
                                  <button
                                    onClick={() =>
                                      handleMoveCustomOrder(a, "up")
                                    }
                                    disabled={
                                      !!actionLoading[`reorder-${a.id}`]
                                    }
                                    className="btn btn-link"
                                  >
                                    ↑ 上移
                                  </button>
                                  <button
                                    onClick={() =>
                                      handleMoveCustomOrder(a, "down")
                                    }
                                    disabled={
                                      !!actionLoading[`reorder-${a.id}`]
                                    }
                                    className="btn btn-link"
                                  >
                                    ↓ 下移
                                  </button>
                                </>
                              )}
                              {capabilities.canRefreshBalance && (
                                <button
                                  onClick={() =>
                                    withLoading(
                                      `refresh-${a.id}`,
                                      () => api.refreshBalance(a.id),
                                      "余额已刷新",
                                    )
                                  }
                                  disabled={actionLoading[`refresh-${a.id}`]}
                                  className="btn btn-link btn-link-primary"
                                >
                                  {actionLoading[`refresh-${a.id}`] ? (
                                    <span className="spinner spinner-sm" />
                                  ) : (
                                    "刷新"
                                  )}
                                </button>
                              )}
                              {capabilities.canCheckin && (
                                <button
                                  onClick={() =>
                                    withLoading(
                                      `checkin-${a.id}`,
                                      () => api.triggerCheckin(a.id),
                                      "签到完成",
                                    )
                                  }
                                  disabled={actionLoading[`checkin-${a.id}`]}
                                  className="btn btn-link btn-link-warning"
                                >
                                  {actionLoading[`checkin-${a.id}`] ? (
                                    <span className="spinner spinner-sm" />
                                  ) : (
                                    "签到"
                                  )}
                                </button>
                              )}
                              {a.status === "expired" &&
                                authRecovery?.state !== "action_required" &&
                                !capabilities.proxyOnly && (
                                  <button
                                    onClick={() => openRebindPanel(a)}
                                    className="btn btn-link btn-link-warning"
                                  >
                                    重新绑定
                                  </button>
                                )}
                              <button
                                onClick={() =>
                                  setDeleteConfirm({
                                    mode: "single",
                                    accountId: a.id,
                                    accountName: resolveAccountDisplayName(a),
                                  })
                                }
                                disabled={actionLoading[`delete-${a.id}`]}
                                className="btn btn-link btn-link-danger"
                              >
                                {actionLoading[`delete-${a.id}`] ? (
                                  <span className="spinner spinner-sm" />
                                ) : (
                                  "删除"
                                )}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </MobileCard>
                    );
                  })}
                </div>
              ) : (
                <table className="data-table accounts-table">
                  <thead>
                    <tr>
                      <th style={{ width: 44 }}>
                        <input
                          aria-label="选择全部可见账号"
                          data-testid="accounts-select-all-visible"
                          type="checkbox"
                          checked={allVisibleAccountsSelected}
                          onChange={(e) =>
                            selectVisibleAccounts(e.target.checked)
                          }
                        />
                      </th>
                      <SortableHeader
                        label="连接名称"
                        field="name"
                        activeField={connectionsQuery.sort}
                        direction={connectionsQuery.order}
                        onSort={(field) =>
                          handleConnectionHeaderSort(field, "asc")
                        }
                        testId="accounts-sort-name"
                      />
                      <th>站点</th>
                      <SortableHeader
                        label="连通性"
                        field="connectivity"
                        activeField={connectionsQuery.sort}
                        direction={connectionsQuery.order}
                        onSort={(field) =>
                          handleConnectionHeaderSort(field, "asc")
                        }
                        testId="accounts-sort-connectivity"
                      />
                      <SortableHeader
                        label="余额"
                        field="balance"
                        activeField={connectionsQuery.sort}
                        direction={connectionsQuery.order}
                        onSort={(field) =>
                          handleConnectionHeaderSort(field, "desc")
                        }
                        testId="accounts-sort-balance"
                      />
                      <SortableHeader
                        label="已用"
                        field="balanceUsed"
                        activeField={connectionsQuery.sort}
                        direction={connectionsQuery.order}
                        onSort={(field) =>
                          handleConnectionHeaderSort(field, "desc")
                        }
                        testId="accounts-sort-balanceUsed"
                      />
                      <th>签到</th>
                      <th
                        className="accounts-actions-col"
                        style={{ textAlign: "right" }}
                      >
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleAccounts.map((a: any, i: number) => {
                      const capabilities = resolveAccountCapabilities(a);
                      const connectionDisplay = resolveAccountConnectionDisplay(a);
                      const authRecovery = capabilities.proxyOnly ? null : resolveAuthRecovery(a);
                      const siteOrigin = authorizationSiteOrigin(a.site?.url);
                      const balanceBadge = resolveBalanceBadge(a);
                      const balanceRefresh = formatBalanceRefresh(a);
                      return (
                        <tr
                          key={a.id}
                          data-testid={`account-row-${a.id}`}
                          ref={(node) => {
                            if (node) rowRefs.current.set(a.id, node);
                            else rowRefs.current.delete(a.id);
                          }}
                          onClick={(event) =>
                            handleAccountRowClick(a.id, event)
                          }
                          className={`animate-slide-up stagger-${Math.min(i + 1, 5)} row-selectable ${selectedAccountIds.includes(a.id) ? "row-selected" : ""} ${highlightAccountId === a.id ? "row-focus-highlight" : ""}`.trim()}
                        >
                          <td>
                            <input
                              data-testid={`account-select-${a.id}`}
                              type="checkbox"
                              checked={selectedAccountIds.includes(a.id)}
                              onChange={(e) =>
                                toggleAccountSelection(a.id, e.target.checked)
                              }
                            />
                          </td>
                          <td style={{ color: "var(--color-text-primary)" }}>
                            <div style={{ fontWeight: 600 }}>
                              {resolveAccountDisplayName(a)}
                            </div>
                            {a.remark?.trim() ? (
                              <div
                                style={{
                                  marginTop: 4,
                                  fontSize: 12,
                                  color: "var(--color-text-muted)",
                                  maxWidth: 220,
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-word",
                                }}
                              >
                                {a.remark.trim()}
                              </div>
                            ) : null}
                            <div
                              style={{ display: "flex", gap: 4, marginTop: 4 }}
                            >
                              <span
                                className={`badge ${connectionDisplay.badgeClass}`}
                                style={{ fontSize: 10 }}
                              >
                                {connectionDisplay.label}
                              </span>
                              {parseAccountExtraConfig(a).proxyUrl && (
                                <span
                                  className="badge badge-info"
                                  style={{ fontSize: 10 }}
                                >
                                  代理
                                </span>
                              )}
                            </div>
                            {authRecovery && (
                              <AuthRecoveryNotice recovery={authRecovery} siteOrigin={siteOrigin} />
                            )}
                          </td>
                          <td>
                            <SiteBadgeLink
                              siteId={a.site?.id}
                              siteName={a.site?.name}
                              siteUrl={authRecovery ? siteOrigin : a.site?.url}
                              badgeStyle={{ fontSize: 11 }}
                            />
                          </td>
                          <td>
                            {(() => {
                              const health = resolveRuntimeHealth(a);
                              return (
                                <div
                                  style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 4,
                                  }}
                                >
                                  <span
                                    className={`badge ${health.cls}`}
                                    style={{
                                      fontSize: 11,
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: 4,
                                      width: "fit-content",
                                    }}
                                  >
                                    <span
                                      className={`status-dot ${health.dotClass} ${health.pulse ? "animate-pulse-dot" : ""}`}
                                      style={{ marginRight: 0 }}
                                    />
                                    {health.label}
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 11,
                                      color: "var(--color-text-muted)",
                                      maxWidth: 200,
                                      lineHeight: 1.4,
                                      whiteSpace: "normal",
                                    }}
                                    data-tooltip={health.reason}
                                  >
                                    {health.reason}
                                  </span>
                                </div>
                              );
                            })()}
                          </td>
                          <td style={{ fontVariantNumeric: "tabular-nums" }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                flexWrap: "wrap",
                              }}
                            >
                              <span
                                style={{
                                  fontWeight: 600,
                                  color:
                                    resolveAccountCredentialMode(a) === "apikey"
                                      ? "var(--color-text-muted)"
                                      : isLowBalanceAmount(a.balance, lowBalanceThreshold)
                                        ? "var(--color-danger)"
                                        : "var(--color-text-primary)",
                                }}
                              >
                                {resolveAccountCredentialMode(a) === "apikey"
                                  ? "不支持"
                                  : `$${(a.balance || 0).toFixed(2)}`}
                              </span>
                              <span
                                className={`badge ${balanceBadge.cls}`}
                                data-testid={`desktop-balance-badge-${a.id}`}
                                title={balanceBadge.title}
                                style={{ fontSize: 10 }}
                              >
                                {balanceBadge.label}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: "var(--color-text-muted)",
                                fontWeight: 500,
                              }}
                              data-testid={`balance-refreshed-at-${a.id}`}
                              title={balanceRefresh.title}
                            >
                              {balanceRefresh.text}
                            </div>
                          </td>
                          <td
                            style={{
                              fontVariantNumeric: "tabular-nums",
                              fontSize: 12,
                            }}
                          >
                            <div>${(a.balanceUsed || 0).toFixed(2)}</div>
                            <div
                              style={{
                                fontSize: 11,
                                color:
                                  (a.todaySpend || 0) > 0
                                    ? "var(--color-danger)"
                                    : "var(--color-text-muted)",
                                fontWeight: 500,
                              }}
                            >
                              -{(a.todaySpend || 0).toFixed(2)}
                            </div>
                          </td>
                          <td>
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 4,
                                alignItems: "flex-start",
                              }}
                            >
                              {capabilities.canCheckin ? (
                                <button
                                  type="button"
                                  className={`checkin-toggle-badge ${a.checkinEnabled ? "is-on" : "is-off"}`}
                                  onClick={() => handleToggleCheckin(a)}
                                  disabled={
                                    !!actionLoading[`checkin-toggle-${a.id}`]
                                  }
                                  data-tooltip={
                                    a.checkinEnabled
                                      ? "点击关闭签到，全部签到会忽略此账号"
                                      : "点击开启签到"
                                  }
                                  aria-label={
                                    a.checkinEnabled
                                      ? "点击关闭签到，全部签到会忽略此账号"
                                      : "点击开启签到"
                                  }
                                >
                                  {actionLoading[`checkin-toggle-${a.id}`] ? (
                                    <span className="spinner spinner-sm" />
                                  ) : a.checkinEnabled ? (
                                    "开启"
                                  ) : (
                                    "关闭"
                                  )}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="badge badge-muted"
                                  disabled
                                  data-tooltip="API Token 连接不支持签到"
                                  aria-label="API Token 连接不支持签到"
                                  style={{ fontSize: 11, cursor: "not-allowed" }}
                                >
                                  不支持
                                </button>
                              )}
                              {capabilities.canCheckin && (
                                <span
                                  data-testid={`checkin-reward-${a.id}`}
                                  title="今日签到增加的余额"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    color:
                                      (a.todayReward || 0) > 0
                                        ? "var(--color-success)"
                                        : "var(--color-text-muted)",
                                  }}
                                >
                                  +{(a.todayReward || 0).toFixed(2)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            className="accounts-actions-cell"
                            style={{ textAlign: "right" }}
                          >
                            <div className="accounts-row-actions">
                              <button
                                onClick={() => handleTogglePin(a)}
                                disabled={!!actionLoading[`pin-toggle-${a.id}`]}
                                className={`btn btn-link ${a.isPinned ? "btn-link-warning" : "btn-link-primary"}`}
                              >
                                {actionLoading[`pin-toggle-${a.id}`] ? (
                                  <span className="spinner spinner-sm" />
                                ) : a.isPinned ? (
                                  "取消置顶"
                                ) : (
                                  "置顶"
                                )}
                              </button>
                              {connectionsQuery.sort === "custom" && (
                                <>
                                  <button
                                    onClick={() =>
                                      handleMoveCustomOrder(a, "up")
                                    }
                                    disabled={
                                      !!actionLoading[`reorder-${a.id}`]
                                    }
                                    className="btn btn-link"
                                  >
                                    ↑
                                  </button>
                                  <button
                                    onClick={() =>
                                      handleMoveCustomOrder(a, "down")
                                    }
                                    disabled={
                                      !!actionLoading[`reorder-${a.id}`]
                                    }
                                    className="btn btn-link"
                                  >
                                    ↓
                                  </button>
                                </>
                              )}
                              {capabilities.canRefreshBalance && (
                                <button
                                  onClick={() =>
                                    withLoading(
                                      `refresh-${a.id}`,
                                      () => api.refreshBalance(a.id),
                                      "余额已刷新",
                                    )
                                  }
                                  disabled={actionLoading[`refresh-${a.id}`]}
                                  className="btn btn-link btn-link-primary"
                                >
                                  {actionLoading[`refresh-${a.id}`] ? (
                                    <span className="spinner spinner-sm" />
                                  ) : (
                                    "刷新"
                                  )}
                                </button>
                              )}
                              <button
                                onClick={() => openModelModal(a)}
                                disabled={actionLoading[`models-${a.id}`]}
                                className="btn btn-link btn-link-info"
                                style={{ position: "relative" }}
                              >
                                模型
                                {renderModelProbeDot(a)}
                              </button>
                              {capabilities.canCheckin && (
                                <button
                                  onClick={() =>
                                    withLoading(
                                      `checkin-${a.id}`,
                                      () => api.triggerCheckin(a.id),
                                      "签到完成",
                                    )
                                  }
                                  disabled={actionLoading[`checkin-${a.id}`]}
                                  className="btn btn-link btn-link-warning"
                                >
                                  {actionLoading[`checkin-${a.id}`] ? (
                                    <span className="spinner spinner-sm" />
                                  ) : (
                                    "签到"
                                  )}
                                </button>
                              )}
                              {(a.status === "expired" || authRecovery?.state === "action_required") &&
                                !capabilities.proxyOnly && (
                                  <button
                                    onClick={() => openRebindPanel(a)}
                                    className="btn btn-link btn-link-warning"
                                  >
                                    重新绑定
                                  </button>
                                )}
                              <button
                                onClick={() => openEditPanel(a)}
                                className="btn btn-link btn-link-info"
                              >
                                编辑
                              </button>
                              <button
                                onClick={() =>
                                  setDeleteConfirm({
                                    mode: "single",
                                    accountId: a.id,
                                    accountName: resolveAccountDisplayName(a),
                                  })
                                }
                                disabled={actionLoading[`delete-${a.id}`]}
                                className="btn btn-link btn-link-danger"
                              >
                                {actionLoading[`delete-${a.id}`] ? (
                                  <span className="spinner spinner-sm" />
                                ) : (
                                  "删除"
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            ) : (
              <div className="empty-state">
                <svg
                  className="empty-state-icon"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={1}
                    d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"
                  />
                </svg>
                <div className="empty-state-title">
                  {hasAccountSearch || connectionsQuery.authState
                    ? "未找到匹配连接"
                    : enabledOnly
                      ? tr("暂无启用的连接")
                      : "暂无连接"}
                </div>
                <div className="empty-state-desc">
                  {connectionsQuery.authState
                    ? "请调整认证状态或其他筛选条件"
                    : hasAccountSearch
                      ? "请调整关键词，支持账号名、站点、状态和 ID 查询"
                      : enabledOnly
                        ? tr('关闭“隐藏已禁用”可查看已禁用项。')
                        : sites.length > 0
                          ? "请为现有站点添加连接（会话登录或仅 API Key）"
                          : "请先添加站点，然后添加连接"}
                </div>
                {hasAccountSearch && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{
                      marginTop: 12,
                      border: "1px solid var(--color-border)",
                    }}
                    onClick={clearAccountSearch}
                  >
                    清空关键词
                  </button>
                )}
              </div>
            )}
            {isConnectionListSegment && pageTotal > 0 && (
              <PaginationBar
                page={pagination.page}
                pageSize={pagination.pageSize}
                total={pageTotal}
                onPageChange={pagination.setPage}
                onPageSizeChange={pagination.setPageSize}
                disabled={pageLoading}
              />
            )}
          </div>
        </>
      )}

      <AccountModelsModal
        modelModal={modelModal}
        inputStyle={inputStyle}
        onClose={closeModelModal}
        onSave={saveModelDisabled}
        onRefresh={async () => {
          if (!modelModal.account) return;
          await loadModelModalModels(modelModal.account, {
            refreshUpstream: true,
            successMessage: "模型列表已刷新",
            errorMessage: "刷新失败",
          });
        }}
        onToggleModelDisabled={toggleModelDisabled}
        onSetPendingDisabled={(pendingDisabled) =>
          setModelModal((state) => ({ ...state, pendingDisabled }))
        }
        onManualInputChange={(value) =>
          setModelModal((state) => ({ ...state, manualModelsInput: value }))
        }
        onAddManualModels={handleAddManualModels}
        onRemoveManualModel={async (modelName) => {
          if (!modelModal.account) return;
          const account = modelModal.account;
          const requestId = modelModalRequestSeqRef.current;
          try {
            await api.removeAccountManualModels(account.id, [modelName]);
            toast.success(`已删除模型 ${modelName}`);
            if (modelModalRequestSeqRef.current !== requestId) return;
            await loadModelModalModels(account, {});
          } catch (err: any) {
            toast.error(err?.message || "删除失败");
          }
        }}
      />

      <GroupModelsModal
        target={groupModelsTarget}
        onClose={() => setGroupModelsTarget(null)}
      />
    </div>
  );
}
