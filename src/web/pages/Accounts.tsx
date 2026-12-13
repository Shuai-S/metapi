import { formInputStyle } from '../components/formStyles.js';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../api.js";
import ListToolbar, {
  type ToolbarFilter,
  type ToolbarMoreItem,
} from "./accounts/ListToolbar.js";
import SortableHeader, { resolveSortClick } from "../components/SortableHeader.js";
import GroupModelsModal, { type GroupModelsTarget } from "./accounts/GroupModelsModal.js";
import { useStoredBoolean } from "../components/useStoredBoolean.js";
import { ACCOUNTS_ENABLED_ONLY_STORAGE_KEY } from "../appLocalState.js";
import ResponsiveBatchActionBar from "../components/ResponsiveBatchActionBar.js";
import { useToast } from "../components/Toast.js";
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
import RowActionMenu from "./accounts/RowActionMenu.js";
import ConnectionEditorPanel, {
  type ConnectionEditorIntent,
} from "./accounts/ConnectionEditorPanel.js";
import CredentialReplacePanel from "./accounts/CredentialReplacePanel.js";
import {
  connectionActionLoadingKey,
  resolveConnectionActions,
  type ConnectionActionKey,
} from "./accounts/connectionActions.js";
import { isLowBalanceAmount, useLowBalanceThreshold } from "./accounts/balanceThreshold.js";
import {
  isTruthyFlag,
  parseAccountExtraConfig,
  parsePositiveInt,
  resolveAccountConnectionDisplay,
  resolveAccountCredentialMode,
  resolveAccountDisplayName,
} from "./helpers/accountConnection.js";
import {
  buildAccountFocusPath,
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
import { getSiteInitializationPreset } from "../../shared/siteInitializationPresets.js";
import { formatMonthDayTimeLocal } from "./helpers/checkinLogTime.js";

type ConnectionsSegment = ConnectionTab;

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

const ACCOUNT_SEARCH_PLACEHOLDER = "搜索账号 / 站点 / 状态 / ID";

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
  const [editor, setEditor] = useState<{
    mode: "create" | "edit";
    account?: any;
  } | null>(null);
  const [credentialTarget, setCredentialTarget] = useState<any>(null);
  const [createIntent, setCreateIntent] =
    useState<ConnectionEditorIntent | null>(null);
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
  /** 深链定位未命中时的提示去重（同一账号只提示一次）。 */
  const focusMissAccountRef = useRef<number | null>(null);
  const modelModalRequestSeqRef = useRef(0);
  const groupLoadSeqRef = useRef(0);
  const loadConnectionPageRef = useRef<() => void>(() => {});
  const toast = useToast();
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
    setEditor(null);
    setCredentialTarget(null);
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
    setCredentialTarget(null);
    setEditor({ mode: "create" });
    setCreateIntent({
      requestId: Date.now(),
      siteId: requestedSiteId,
      credentialMode,
      presetId: initializationPreset?.id || null,
      applyPresetModels: Boolean(initializationPreset?.recommendedModels?.length),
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

  /** 深链定位前先复位筛选：?focusAccountId 的目标可能正被搜索、筛选或「仅启用」藏起来。 */
  const resetConnectionFiltersForFocus = () => {
    if (storedEnabledOnly) setStoredEnabledOnly(false);
    updateConnectionQuery({
      q: "",
      siteId: null,
      hideDisabled: false,
      health: null,
      authState: null,
      balanceStatus: null,
      credentialMode: null,
      checkin: null,
    });
  };

  useEffect(() => {
    const { accountId, openRebind, openEdit, clearFilters } =
      readFocusAccountIntent(location.search);
    if (!accountId || !loaded || !isConnectionListSegment) return;

    // clearFilters=1：先把搜索/筛选写回干净状态，下一轮 effect 再落点，避免「跳到了但被筛掉」。
    if (
      clearFilters &&
      (accountSearch.trim() !== "" ||
        connectionsQuery.siteId !== null ||
        connectionsQuery.hideDisabled ||
        storedEnabledOnly ||
        connectionsQuery.health !== null ||
        connectionsQuery.authState !== null ||
        connectionsQuery.balanceStatus !== null ||
        connectionsQuery.credentialMode !== null ||
        connectionsQuery.checkin !== null)
    ) {
      resetConnectionFiltersForFocus();
      return;
    }

    const target = visibleAccounts.find((account) => account.id === accountId);
    const row = rowRefs.current.get(accountId);
    // 行 ref 只在桌面表格存在；移动端卡片布局仅做高亮与清参数，不因缺少 ref 判为未命中。
    if (!target) {
      // 行可能落在别的分页或被筛掉：不清参数，给一个可点的「查看」入口重新进入定位流程。
      if (focusMissAccountRef.current !== accountId) {
        focusMissAccountRef.current = accountId;
        toast.info("该连接不在当前列表范围内", {
          label: "查看",
          onClick: () => {
            focusMissAccountRef.current = null;
            resetConnectionFiltersForFocus();
            navigate(buildAccountFocusPath(accountId, { clearFilters: true }));
          },
        });
      }
      return;
    }
    focusMissAccountRef.current = null;

    row?.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightAccountId(accountId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightAccountId((current) =>
        current === accountId ? null : current,
      );
    }, 2200);

    if (openEdit) {
      setCredentialTarget(null);
      setEditor({ mode: "edit", account: target });
    } else if (
      openRebind &&
      (target.status === "expired" || resolveAuthRecovery(target)?.state === "action_required") &&
      !resolveAccountCapabilities(target).proxyOnly
    ) {
      setEditor(null);
      if (!credentialTarget || credentialTarget.id !== target.id) {
        setCredentialTarget(target);
      }
    }

    // 定位成功即清掉一次性深链参数，避免刷新后又弹面板。
    navigate(
      { pathname: location.pathname, search: clearFocusParams(location.search) },
      { replace: true },
    );
  }, [
    activeSegment,
    isConnectionListSegment,
    loaded,
    location.pathname,
    location.search,
    navigate,
    credentialTarget,
    visibleAccounts,
    connectionsQuery,
    accountSearch,
    storedEnabledOnly,
  ]);

  /** 写操作成功后就地高亮目标行，避免整页刷新后没有落点反馈。 */
  const focusConnectionRow = (accountId: number) => {
    if (!accountId) return;
    setHighlightAccountId(accountId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightAccountId((current) =>
        current === accountId ? null : current,
      );
    }, 2200);
  };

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
          if (editor?.mode === "create") {
            setEditor(null);
            return;
          }
          setCredentialTarget(null);
          setCreateIntent(null);
          setEditor({ mode: "create" });
        }}
        className="btn btn-primary"
      >
        {editor?.mode === "create" ? tr("取消") : tr("+ 添加连接")}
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

  /** 行操作唯一执行入口：按钮只声明 key，具体副作用在这里分派。 */
  const runConnectionAction = (account: any, key: ConnectionActionKey) => {
    switch (key) {
      case "edit":
        setCredentialTarget(null);
        setEditor({ mode: "edit", account });
        return;
      case "repair":
        setEditor(null);
        setCredentialTarget(account);
        return;
      case "models":
        openModelModal(account);
        return;
      case "refreshBalance":
        void withLoading(
          connectionActionLoadingKey(account.id, "refreshBalance")!,
          () => api.refreshBalance(account.id),
          "余额已刷新",
        );
        return;
      case "checkin":
        void withLoading(
          connectionActionLoadingKey(account.id, "checkin")!,
          () => api.triggerCheckin(account.id),
          "签到完成",
        );
        return;
      case "pin":
        handleTogglePin(account);
        return;
      case "moveUp":
        handleMoveCustomOrder(account, "up");
        return;
      case "moveDown":
        handleMoveCustomOrder(account, "down");
        return;
      case "delete":
        setDeleteConfirm({
          mode: "single",
          accountId: account.id,
          accountName: resolveAccountDisplayName(account),
        });
        return;
      default:
        return;
    }
  };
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

      <ConnectionEditorPanel
        mode={editor?.mode ?? "create"}
        open={Boolean(editor)}
        account={editor?.account}
        initialIntent={createIntent}
        sites={sites}
        onClose={() => setEditor(null)}
        onRequestCredentialReplace={(account) => {
          setEditor(null);
          setCredentialTarget(account);
        }}
        onSaved={(createdAccountId) => {
          const accountId =
            Number(createdAccountId) || Number(editor?.account?.id) || 0;
          setEditor(null);
          void load(true);
          if (Number(createdAccountId) > 0) {
            // 新建落点交给统一的 ?focusAccountId 深链：被筛掉或不在当前页时还有「查看」兜底。
            navigate(buildAccountFocusPath(Number(createdAccountId)));
            return;
          }
          focusConnectionRow(accountId);
        }}
        onConflictRefresh={() => {
          void load(true);
        }}
        onOpenAccount={(accountId) => {
          navigate(buildAccountFocusPath(accountId, { openEdit: true, clearFilters: true }));
        }}
      />

      <CredentialReplacePanel
        open={Boolean(credentialTarget)}
        account={credentialTarget ?? undefined}
        onClose={() => setCredentialTarget(null)}
        onSaved={() => {
          const accountId = Number(credentialTarget?.id);
          setCredentialTarget(null);
          void load(true);
          focusConnectionRow(accountId);
        }}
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
                    const actionPlan = resolveConnectionActions({
                      status: a.status,
                      authRecoveryState: authRecovery?.state ?? null,
                      proxyOnly: capabilities.proxyOnly,
                      canRefreshBalance: capabilities.canRefreshBalance,
                      canCheckin: capabilities.canCheckin,
                      isPinned: !!a.isPinned,
                      customSort: connectionsQuery.sort === "custom",
                    });
                    const hintMessage =
                      a.status === "expired" && !capabilities.proxyOnly
                        ? "账号已过期，请修复连接"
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
                            <button
                              type="button"
                              onClick={() => runConnectionAction(a, actionPlan.primary.key)}
                              className={`btn btn-link btn-link-${actionPlan.primary.tone}`}
                            >
                              {actionPlan.primary.label}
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
                              {actionPlan.overflow.map((action) => (
                                <button
                                  key={action.key}
                                  type="button"
                                  data-action={action.key}
                                  onClick={() => runConnectionAction(a, action.key)}
                                  disabled={
                                    !!actionLoading[
                                      connectionActionLoadingKey(
                                        a.id,
                                        action.key,
                                      ) ?? ""
                                    ]
                                  }
                                  className={`btn btn-link btn-link-${action.tone}`}
                                >
                                  {actionLoading[
                                    connectionActionLoadingKey(
                                      a.id,
                                      action.key,
                                    ) ?? ""
                                  ] ? (
                                    <span className="spinner spinner-sm" />
                                  ) : (
                                    <>
                                      {action.label}
                                      {action.key === "models"
                                        ? renderModelProbeDot(a)
                                        : null}
                                    </>
                                  )}
                                </button>
                              ))}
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
                      const actionPlan = resolveConnectionActions({
                        status: a.status,
                        authRecoveryState: authRecovery?.state ?? null,
                        proxyOnly: capabilities.proxyOnly,
                        canRefreshBalance: capabilities.canRefreshBalance,
                        canCheckin: capabilities.canCheckin,
                        isPinned: !!a.isPinned,
                        customSort: connectionsQuery.sort === "custom",
                      });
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
                                type="button"
                                onClick={() =>
                                  runConnectionAction(a, actionPlan.primary.key)
                                }
                                className={`btn btn-link btn-link-${actionPlan.primary.tone}`}
                              >
                                {actionPlan.primary.label}
                              </button>
                              <RowActionMenu
                                data-testid={`account-row-menu-${a.id}`}
                                actions={actionPlan.overflow.map((action) => ({
                                  key: action.key,
                                  label: action.label,
                                  tone: action.tone,
                                  loading:
                                    !!actionLoading[
                                      connectionActionLoadingKey(
                                        a.id,
                                        action.key,
                                      ) ?? ""
                                    ],
                                  trailing:
                                    action.key === "models"
                                      ? renderModelProbeDot(a)
                                      : null,
                                  onSelect: () =>
                                    runConnectionAction(a, action.key),
                                }))}
                              />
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
