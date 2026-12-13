import { useRowLoading } from '../components/useRowLoading.js';
import { copyToClipboard } from '../browser.js';
import { formInputStyle } from '../components/formStyles.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import CenteredModal from '../components/CenteredModal.js';
import ResponsiveFilterPanel from '../components/ResponsiveFilterPanel.js';
import ResponsiveFormGrid from '../components/ResponsiveFormGrid.js';
import ResponsiveBatchActionBar from '../components/ResponsiveBatchActionBar.js';
import { PaginationBar } from '../components/PaginationBar.js';
import { usePagination } from '../components/usePagination.js';
import { useToast } from '../components/Toast.js';
import { formatDateTimeLocal } from './helpers/checkinLogTime.js';
import {
  isTruthyFlag,
  parsePositiveInt,
  resolveAccountCredentialMode,
} from './helpers/accountConnection.js';
import ModernSelect from '../components/ModernSelect.js';
import { MobileCard, MobileField } from '../components/MobileCard.js';
import { useIsMobile } from '../components/useIsMobile.js';
import DeleteConfirmModal from '../components/DeleteConfirmModal.js';
import { clearFocusParams, readFocusTokenId } from './helpers/navigationFocus.js';
import { shouldIgnoreRowSelectionClick, toggleSelectAllVisible } from './helpers/rowSelection.js';
import { tr } from '../i18n.js';
import type {
  ToolbarFilter,
  ToolbarMoreItem,
  ToolbarSearch,
} from './accounts/ListToolbar.js';
import SortableHeader, { resolveSortClick } from '../components/SortableHeader.js';
import {
  buildTokenPageQuery,
  readTokenListQuery,
  readTokenPagination,
  tokenListQueryKey,
  writeTokenListQuery,
  type TokenEnabledFilter,
  type TokenListQuery,
  type TokenPageSort,
} from './helpers/tokenListQuery.js';

type SyncStatus = 'success' | 'skipped' | 'failed';
/** 嵌入父页（Accounts「账号令牌」页签）时上报的工具栏描述，由 ListToolbar 统一渲染。 */
export type TokensEmbeddedToolbar = {
  search: ToolbarSearch;
  /** 模型关键词单独一个输入框：主搜索不再兼搜模型名。 */
  modelSearch?: ToolbarSearch;
  filters: ToolbarFilter[];
  /** 排序已改为表头点击，工具栏不再有排序下拉。 */
  more?: { items: ToolbarMoreItem[] };
  summary?: React.ReactNode;
  primary?: { label: string; onClick: () => void; testId?: string };
};

export type TokensPanelProps = {
  embedded?: boolean;
  onEmbeddedToolbarChange?: (toolbar: TokensEmbeddedToolbar | null) => void;
};

type AccountTokenSyncResult = {
  status?: string;
  success?: boolean;
  synced?: boolean;
  message?: string;
  reason?: string;
  created?: number;
  updated?: number;
  maskedPending?: number;
  pendingTokenIds?: number[];
  accountId?: number;
  accountName?: string;
  account?: {
    id?: number;
    username?: string;
  };
};

type SyncableAccount = {
  id: number;
  username?: string | null;
  accessToken?: string | null;
  status?: string | null;
  credentialMode?: string | null;
  capabilities?: {
    proxyOnly?: boolean;
  } | null;
  site?: {
    status?: string | null;
    name?: string | null;
  } | null;
};

type TokenGroupOption = {
  value: string;
  label: string;
  rateMultiplier?: number | null;
};

const ACCOUNT_SELECT_SEARCH_PLACEHOLDER = '筛选账号（名称 / 站点）';
const DEFAULT_GROUP_OPTION: TokenGroupOption = { value: 'default', label: 'default' };

const isAccountSyncable = (account: any) =>
  resolveAccountCredentialMode(account) === 'session'
  && account?.status === 'active'
  && account?.site?.status !== 'disabled';

const resolveSyncStatus = (result: AccountTokenSyncResult | null | undefined): SyncStatus => {
  const raw = String(result?.status || '').toLowerCase();
  if (raw === 'failed' || raw === 'error') return 'failed';
  if (raw === 'skipped' || raw === 'skip') return 'skipped';
  if (raw === 'success' || raw === 'ok' || raw === 'succeeded') return 'success';
  if (result?.success === false) return 'failed';
  if (result?.synced === false) return 'skipped';
  return 'success';
};

const resolveSyncMessage = (result: AccountTokenSyncResult | null | undefined, fallback: string) => {
  const message = typeof result?.message === 'string' ? result.message.trim() : '';
  return message || fallback;
};

const isMaskedPendingToken = (token: any): boolean => token?.valueStatus === 'masked_pending';

const isMaskedPendingSyncResult = (result: AccountTokenSyncResult | null | undefined) =>
  String(result?.reason || '').trim().toLowerCase() === 'upstream_masked_tokens'
  && Number(result?.maskedPending || 0) > 0;

const resolveAccountLabel = (result: AccountTokenSyncResult | null | undefined) => {
  const name = typeof result?.accountName === 'string' ? result.accountName.trim() : '';
  if (name) return name;
  const username = typeof result?.account?.username === 'string' ? result.account.username.trim() : '';
  if (username) return username;
  const accountId = result?.accountId ?? result?.account?.id;
  if (accountId) return `#${accountId}`;
  return '未知账号';
};

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatGroupRateMultiplier(value: unknown): string {
  const parsed = parseFiniteNumber(value);
  if (parsed === null) return '-';
  return `${Number(parsed.toFixed(6)).toString()}x`;
}

function normalizeGroupOptionsResponse(response: any, currentValue?: string): TokenGroupOption[] {
  const fromDetails = Array.isArray(response?.groupOptions)
    ? response.groupOptions.map((item: any) => {
        const value = String(item?.value ?? item?.id ?? item?.name ?? '').trim();
        if (!value) return null;
        const label = String(item?.label ?? item?.name ?? value).trim() || value;
        return {
          value,
          label,
          rateMultiplier: parseFiniteNumber(item?.rateMultiplier ?? item?.rate_multiplier),
        } satisfies TokenGroupOption;
      }).filter((item: TokenGroupOption | null): item is TokenGroupOption => !!item)
    : [];
  const fromGroups = fromDetails.length > 0
    ? []
    : (Array.isArray(response?.groups)
        ? response.groups.map((item: any) => {
            const value = String(item || '').trim();
            return value ? { value, label: value } : null;
          }).filter((item: TokenGroupOption | null): item is TokenGroupOption => !!item)
        : []);

  const byValue = new Map<string, TokenGroupOption>();
  for (const option of [...fromDetails, ...fromGroups]) {
    if (!option.value) continue;
    byValue.set(option.value, option);
  }

  const normalizedCurrent = String(currentValue || '').trim();
  if (normalizedCurrent && !byValue.has(normalizedCurrent)) {
    byValue.set(normalizedCurrent, { value: normalizedCurrent, label: normalizedCurrent });
  }

  const options = Array.from(byValue.values());
  return options.length > 0 ? options : [DEFAULT_GROUP_OPTION];
}

function buildGroupSelectOption(option: TokenGroupOption) {
  const rateText = formatGroupRateMultiplier(option.rateMultiplier);
  const valueText = option.value && option.value !== option.label ? `ID ${option.value}` : '';
  return {
    value: option.value,
    label: option.label,
    description: [valueText, rateText !== '-' ? `倍率 ${rateText}` : '']
      .filter(Boolean)
      .join(' · ') || undefined,
  };
}

function resolveTokenGroupLabel(token: any): string {
  return String(token?.tokenGroupDisplayName || token?.tokenGroupName || token?.tokenGroup || 'default').trim() || 'default';
}

function resolveTokenGroupValue(token: any): string {
  return String(token?.tokenGroup || '').trim();
}

/** 首屏后补齐模型数的静默重试间隔（毫秒），与后台目录/探测的等待时间对齐。 */
const MODEL_COUNT_RETRY_DELAYS = [2500, 5000, 8000] as const;

export function TokensPanel({ embedded = false, onEmbeddedToolbarChange }: TokensPanelProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const initialCreateForm = {
    accountId: 0,
    name: '',
    group: 'default',
    unlimitedQuota: true,
    remainQuota: '',
    expiredTime: '',
    allowIps: '',
  };

  const [tokens, setTokens] = useState<any[]>([]);
  const [tokenTotal, setTokenTotal] = useState(0);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [syncingAccountId, setSyncingAccountId] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editingToken, setEditingToken] = useState<any | null>(null);
  const [editingTokenValueLoading, setEditingTokenValueLoading] = useState(false);
  const [editingTokenPendingMessage, setEditingTokenPendingMessage] = useState('');
  const [createHintModelName, setCreateHintModelName] = useState('');
  const [highlightTokenId, setHighlightTokenId] = useState<number | null>(null);
  const [pendingAutoOpenTokenId, setPendingAutoOpenTokenId] = useState<number | null>(null);
  const { rowLoading, withRowLoading } = useRowLoading();
  const [selectedTokenIds, setSelectedTokenIds] = useState<number[]>([]);
  const [expandedTokenIds, setExpandedTokenIds] = useState<number[]>([]);
  const [showMobileTools, setShowMobileTools] = useState(false);
  const [batchActionLoading, setBatchActionLoading] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<null | {
    mode: 'single' | 'batch';
    tokenId?: number;
    tokenName?: string;
    count?: number;
  }>(null);
  const [modelDetailTarget, setModelDetailTarget] = useState<{ id: number; name: string } | null>(null);
  const [modelDetailQuery, setModelDetailQuery] = useState('');
  const [modelDetailPage, setModelDetailPage] = useState(1);
  const [modelDetailPageSize, setModelDetailPageSize] = useState(20);
  const [modelDetailLoading, setModelDetailLoading] = useState(false);
  const [modelDetail, setModelDetail] = useState<any | null>(null);
  // 目录/探测还没回来的令牌会在首屏先显示 0；这里记下数量，稍后静默补一次真实值。
  const [pendingModelCount, setPendingModelCount] = useState(0);
  const modelRetryRef = useRef(0);
  const [form, setForm] = useState(initialCreateForm);
  const [editForm, setEditForm] = useState({
    name: '',
    token: '',
    group: 'default',
    enabled: true,
    isDefault: false,
  });
  const [groupOptions, setGroupOptions] = useState<TokenGroupOption[]>([DEFAULT_GROUP_OPTION]);
  const [groupLoading, setGroupLoading] = useState(false);
  const [editGroupOptions, setEditGroupOptions] = useState<TokenGroupOption[]>([DEFAULT_GROUP_OPTION]);
  const [editGroupLoading, setEditGroupLoading] = useState(false);
  const rowRefs = useRef<Map<number, HTMLTableRowElement>>(new Map());
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editingTokenIdRef = useRef<number | null>(null);
  const toast = useToast();
  // 深链（?page=2）首次渲染时 total 尚未回来，usePagination 会把页码收敛到 1；
  // 先用 URL 里的初始页码算出一个临时 total 下限，等真实 total 到位后自然接管。
  const initialPaginationRef = useRef<{ page: number; pageSize: number } | null>(null);
  if (initialPaginationRef.current === null) {
    initialPaginationRef.current = readTokenPagination(location.search);
  }
  const initialPageFloor = initialPaginationRef.current.page > 1
    ? initialPaginationRef.current.page * initialPaginationRef.current.pageSize
    : 0;
  // 第一次响应落地后就改用真实 total，否则深链的越界页码（例如 ?page=99）永远收敛不到末页；
  // 首响应之前仍用 page*pageSize 作下限，避免 ?page=2 在 total 未返回时被压回第 1 页。
  const [initialTotalSettled, setInitialTotalSettled] = useState(false);
  // URL 是查询条件的唯一来源：父页用它保存 tab，页内用它保存 q / 筛选 / 排序 / 分页。
  const tokenQuery = useMemo(() => readTokenListQuery(location.search), [location.search]);
  const pagination = usePagination({
    total: initialTotalSettled ? tokenTotal : Math.max(tokenTotal, initialPageFloor),
    urlSync: true,
    // 查询条件指纹变化时由 usePagination 把页码重置到 1 并从 URL 移除 page。
    resetKey: tokenListQueryKey(tokenQuery),
  });
  const tokenPage = pagination.page;
  const tokenPageSize = pagination.pageSize;
  // 查询指纹刚变化的那一帧 resetKey 还没把页码压回 1，本次请求先按第 1 页发，
  // 避免多打一次旧页码的请求（否则会先请求 page=2 再请求 page=1）。
  const tokenQueryKeyValue = tokenListQueryKey(tokenQuery);
  const lastQueryKeyRef = useRef(tokenQueryKeyValue);
  const requestPage = lastQueryKeyRef.current === tokenQueryKeyValue ? tokenPage : 1;

  // 条件变化一律回到第 1 页：保留 page 参数、把页码交给 usePagination 的 resetKey，
  // 与父页 updateConnectionQuery 用同一套写法（两边各删一次参数会互相覆盖）。
  const updateTokenQuery = useCallback((patch: Partial<TokenListQuery>) => {
    const nextSearch = writeTokenListQuery(location.search, patch, { resetPage: false });
    navigate({ search: nextSearch }, { replace: true });
  }, [location.search, navigate]);

  // 表头点击排序：换列用该列首点方向，同列翻转方向。
  const handleTokenSort = useCallback((field: string, firstDirection: 'asc' | 'desc') => {
    const next = resolveSortClick(
      { field: tokenQuery.sort, direction: tokenQuery.order },
      field,
      firstDirection,
    );
    updateTokenQuery({ sort: next.field as TokenPageSort, order: next.direction });
  }, [tokenQuery.order, tokenQuery.sort, updateTokenQuery]);

  const load = useCallback(async (options: { silent?: boolean } = {}) => {
    const silent = options.silent === true;
    if (!silent) setLoading(true);
    try {
      const pageRequest = api.getAccountTokensPage(buildTokenPageQuery(tokenQuery, { page: requestPage, pageSize: tokenPageSize }));
      const [tokenPageResult, accountSnapshot] = silent
        ? [await pageRequest, null]
        : await Promise.all([pageRequest, api.getAccountsSnapshot()]);
      const nextTokens = Array.isArray(tokenPageResult?.items) ? tokenPageResult.items : [];
      setTokens(nextTokens);
      setTokenTotal(Number(tokenPageResult?.total) || 0);
      setPendingModelCount(nextTokens.filter((token: any) => token?.modelStatus === 'pending').length);
      modelRetryRef.current = silent ? modelRetryRef.current + 1 : 0;
      setSelectedTokenIds((current) => current.filter((id) => nextTokens.some((token: any) => token.id === id)));
      if (!accountSnapshot) {
        return { tokens: nextTokens, accounts };
      }
      const latestAccounts: SyncableAccount[] = accountSnapshot.accounts;
      setAccounts(latestAccounts);

      const syncableAccounts = latestAccounts.filter(isAccountSyncable);
      const hasCurrentSelected = syncableAccounts.some((account: SyncableAccount) => account.id === syncingAccountId);
      if (!hasCurrentSelected) {
        setSyncingAccountId(syncableAccounts[0]?.id || 0);
      }
      return {
        tokens: nextTokens,
        accounts: latestAccounts,
      };
    } catch (e: any) {
      toast.error(e.message || '加载令牌失败');
      return {
        tokens: [] as any[],
        accounts: [] as any[],
      };
    } finally {
      if (!silent) setLoading(false);
      setInitialTotalSettled(true);
    }
  }, [accounts, requestPage, syncingAccountId, toast, tokenPageSize, tokenQuery]);

  // 同一「查询指纹 + 页码 + 页宽」只请求一次：resetKey 把页码收敛到 1 后不会重复打请求。
  const lastRequestRef = useRef<string | null>(null);
  useEffect(() => {
    const signature = `${tokenQueryKeyValue}|${requestPage}|${tokenPageSize}`;
    if (lastRequestRef.current === signature) return;
    lastRequestRef.current = signature;
    lastQueryKeyRef.current = tokenQueryKeyValue;
    void load();
  }, [load, requestPage, tokenPageSize, tokenQueryKeyValue]);

  // 上游慢时首屏先渲染 0 个模型，等后台目录/探测写进缓存后再静默补一次（最多 3 次）。
  useEffect(() => {
    if (pendingModelCount === 0 || modelRetryRef.current >= 3) return;
    // 目录/探测在后台最多各等 20 秒，重试间隔逐次拉长，别在慢上游上打空枪。
    const delay = MODEL_COUNT_RETRY_DELAYS[modelRetryRef.current] ?? 8000;
    const timer = setTimeout(() => { void load({ silent: true }); }, delay);
    return () => clearTimeout(timer);
  }, [load, pendingModelCount]);

  // 模型详情按令牌 id 拉取，搜索做 250ms 防抖；关闭弹窗即丢弃在途结果。
  useEffect(() => {
    if (!modelDetailTarget) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setModelDetailLoading(true);
      void api.getAccountTokenModelsPage(modelDetailTarget.id, {
        q: modelDetailQuery.trim() || undefined,
        page: modelDetailPage,
        pageSize: modelDetailPageSize,
      }).then((result) => {
        if (!cancelled) setModelDetail(result);
      }).catch((error: any) => {
        if (cancelled) return;
        setModelDetail(null);
        toast.error(error?.message || '加载令牌模型失败');
      }).finally(() => {
        if (!cancelled) setModelDetailLoading(false);
      });
    }, modelDetailQuery.trim() ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [modelDetailTarget, modelDetailQuery, modelDetailPage, modelDetailPageSize, toast]);

  const openModelDetail = useCallback((token: any) => {
    setModelDetailTarget({ id: Number(token.id), name: String(token.name || '') });
    setModelDetailQuery('');
    setModelDetailPage(1);
    setModelDetail(null);
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const loadGroupOptionsForAccount = useCallback(
    async (accountId: number) => {
      try {
        const snapshotView: any = await api.getAccountTokenGroupSnapshots();
        const snapshot = (Array.isArray(snapshotView?.snapshots) ? snapshotView.snapshots : []).find(
          (item: any) => Number(item?.accountId) === Number(accountId),
        );
        const cachedGroups = Array.isArray(snapshot?.groups) ? snapshot.groups : [];
        if (cachedGroups.length > 0) {
          return { groupOptions: cachedGroups };
        }
      } catch {
        // 快照不可用时回退到单账号实时拉取
      }
      return api.getAccountTokenGroups(accountId);
    },
    [],
  );

  useEffect(() => {
    if (!showAdd || !form.accountId) {
      setGroupLoading(false);
      setGroupOptions([DEFAULT_GROUP_OPTION]);
      return;
    }

    let cancelled = false;
    setGroupLoading(true);
    loadGroupOptionsForAccount(form.accountId)
      .then((res: any) => {
        if (cancelled) return;
        const nextOptions = normalizeGroupOptionsResponse(res);
        setGroupOptions(nextOptions);
        setForm((prev) => {
          if (nextOptions.some((option) => option.value === prev.group)) return prev;
          return { ...prev, group: nextOptions[0]?.value || 'default' };
        });
      })
      .catch((error: any) => {
        if (cancelled) return;
        setGroupOptions([DEFAULT_GROUP_OPTION]);
        setForm((prev) => ({ ...prev, group: 'default' }));
        toast.error(error?.message || '拉取分组失败，已回退 default');
      })
      .finally(() => {
        if (cancelled) return;
        setGroupLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [showAdd, form.accountId, loadGroupOptionsForAccount]);

  useEffect(() => {
    if (!editingToken?.id || !editingToken?.accountId) {
      setEditGroupLoading(false);
      setEditGroupOptions([DEFAULT_GROUP_OPTION]);
      return;
    }

    const currentGroup = (editingToken?.tokenGroup || '').trim() || 'default';
    let cancelled = false;
    setEditGroupLoading(true);
    loadGroupOptionsForAccount(editingToken.accountId)
      .then((res: any) => {
        if (cancelled) return;
        setEditGroupOptions(normalizeGroupOptionsResponse(res, currentGroup));
      })
      .catch((error: any) => {
        if (cancelled) return;
        setEditGroupOptions((current) => {
          if (current.some((option) => option.value === currentGroup)) return current;
          return [...current, { value: currentGroup, label: currentGroup }];
        });
        toast.error(error?.message || '拉取分组失败，已保留当前分组');
      })
      .finally(() => {
        if (cancelled) return;
        setEditGroupLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [editingToken?.id, editingToken?.accountId, loadGroupOptionsForAccount]);

  // 服务端已按排序规则分页返回当前页数据，这里保持服务端顺序，只对当前页做全选。
  const visibleTokens = tokens;
  const allVisibleTokensSelected = visibleTokens.length > 0
    && visibleTokens.every((token) => selectedTokenIds.includes(token.id));

  const activeAccounts = useMemo(() => accounts.filter(isAccountSyncable), [accounts]);
  const activeAccountSelectOptions = useMemo(() => (
    activeAccounts.map((account) => {
      const accountName = account.username || `account-${account.id}`;
      const siteName = account.site?.name || '-';
      return {
        value: String(account.id),
        label: `${accountName} @ ${siteName}`,
        description: siteName,
      };
    })
  ), [activeAccounts]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const shouldOpenCreate = isTruthyFlag(params.get('create'));
    const requestedAccountId = parsePositiveInt(params.get('accountId'));
    const requestedModel = (params.get('model') || '').trim();
    if (!shouldOpenCreate || !requestedAccountId) return;

    const preferredAccount = activeAccounts.find((account) => account.id === requestedAccountId);
    const fallbackAccount = preferredAccount || activeAccounts[0] || null;
    if (!fallbackAccount) return;

    setShowAdd(true);
    setCreateHintModelName(requestedModel);
    setSyncingAccountId(fallbackAccount.id);
    setForm((prev) => ({
      ...prev,
      accountId: fallbackAccount.id,
      group: 'default',
    }));

    if (!preferredAccount) {
      toast.info('指定账号不可用，已自动切换到首个可用账号');
    }

    params.delete('create');
    params.delete('accountId');
    params.delete('model');
    params.delete('from');
    const nextSearch = params.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : '',
      },
      { replace: true },
    );
  }, [activeAccounts, location.pathname, location.search, navigate, toast]);

  useEffect(() => {
    const focusTokenId = readFocusTokenId(location.search);
    if (!focusTokenId || loading) return;

    const row = rowRefs.current.get(focusTokenId);
    const cleanedSearch = clearFocusParams(location.search);
    if (!row) {
      navigate({ pathname: location.pathname, search: cleanedSearch }, { replace: true });
      return;
    }

    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightTokenId(focusTokenId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightTokenId((current) => (current === focusTokenId ? null : current));
    }, 2200);

    navigate({ pathname: location.pathname, search: cleanedSearch }, { replace: true });
  }, [loading, location.pathname, location.search, navigate, tokens]);

  const focusTokenRow = useCallback((tokenId: number) => {
    const row = rowRefs.current.get(tokenId);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setHighlightTokenId(tokenId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightTokenId((current) => (current === tokenId ? null : current));
    }, 2200);
  }, []);

  const toggleTokenSelection = (tokenId: number, checked: boolean) => {
    setSelectedTokenIds((current) => (
      checked
        ? Array.from(new Set([...current, tokenId]))
        : current.filter((id) => id !== tokenId)
    ));
  };

  const selectVisibleTokens = (checked: boolean) => {
    const visibleIds = visibleTokens.map((token) => token.id);
    setSelectedTokenIds((current) => toggleSelectAllVisible(current, visibleIds, checked));
  };

  const toggleTokenDetails = (tokenId: number) => {
    setExpandedTokenIds((current) => (
      current.includes(tokenId)
        ? current.filter((id) => id !== tokenId)
        : [...current, tokenId]
    ));
  };

  const runBatchTokenAction = async (action: 'enable' | 'disable' | 'delete', skipDeleteConfirm = false) => {
    if (selectedTokenIds.length === 0) return;
    if (action === 'delete' && !skipDeleteConfirm) {
      setDeleteConfirm({ mode: 'batch', count: selectedTokenIds.length });
      return;
    }

    setBatchActionLoading(true);
    try {
      const result = await api.batchUpdateAccountTokens({
        ids: selectedTokenIds,
        action,
      });
      const successIds = Array.isArray(result?.successIds) ? result.successIds.map((id: unknown) => Number(id)) : [];
      const failedItems = Array.isArray(result?.failedItems) ? result.failedItems : [];
      if (failedItems.length > 0) {
        toast.info(`批量操作完成：成功 ${successIds.length}，失败 ${failedItems.length}`);
      } else {
        toast.success(`批量操作完成：成功 ${successIds.length}`);
      }
      setSelectedTokenIds(failedItems.map((item: any) => Number(item.id)).filter((id: number) => Number.isFinite(id) && id > 0));
      await load();
    } catch (e: any) {
      toast.error(e.message || '批量操作失败');
    } finally {
      setBatchActionLoading(false);
    }
  };

  const confirmDelete = async () => {
    const target = deleteConfirm;
    if (!target) return;

    setDeleteConfirm(null);
    if (target.mode === 'single' && target.tokenId) {
      await withRowLoading(`token-${target.tokenId}-delete`, async () => {
        await api.deleteAccountToken(target.tokenId!);
        toast.success('令牌已删除');
        await load();
      });
      return;
    }

    await runBatchTokenAction('delete', true);
  };

  const openEditPanel = useCallback((token: any) => {
    setShowAdd(false);
    setCreateHintModelName('');
    setEditingToken(token);
    editingTokenIdRef.current = token.id;
    setEditingTokenPendingMessage(
      isMaskedPendingToken(token)
        ? '请粘贴完整明文 token；当前本地仅保存了上游返回的脱敏占位值。'
        : '',
    );
    setEditForm({
      name: token?.name || '',
      token: '',
      group: (token?.tokenGroup || '').trim() || 'default',
      enabled: isMaskedPendingToken(token) ? true : token?.enabled !== false,
      isDefault: !!token?.isDefault,
    });

    if (isMaskedPendingToken(token)) {
      setEditingTokenValueLoading(false);
      return;
    }

    setEditingTokenValueLoading(true);

    void api.getAccountTokenValue(token.id)
      .then((res: any) => {
        if (editingTokenIdRef.current !== token.id) return;
        setEditForm((prev) => ({
          ...prev,
          token: typeof res?.token === 'string' ? res.token : prev.token,
        }));
      })
      .catch((error: any) => {
        if (editingTokenIdRef.current !== token.id) return;
        toast.error(error?.message || '加载令牌详情失败');
      })
      .finally(() => {
        if (editingTokenIdRef.current !== token.id) return;
        setEditingTokenValueLoading(false);
      });
  }, [toast]);

  const closeEditPanel = useCallback(() => {
    editingTokenIdRef.current = null;
    setEditingToken(null);
    setSavingEdit(false);
    setEditingTokenValueLoading(false);
    setEditingTokenPendingMessage('');
    setEditForm({
      name: '',
      token: '',
      group: 'default',
      enabled: true,
      isDefault: false,
    });
  }, []);

  const saveEditPanel = async () => {
    if (!editingToken) return;
    if (isMaskedPendingToken(editingToken) && !editForm.token.trim()) {
      toast.error('请粘贴完整明文 token 后再保存');
      return;
    }
    setSavingEdit(true);
    try {
      await api.updateAccountToken(editingToken.id, {
        accountId: editingToken.accountId,
        expectedRevision: editingToken.revision,
        name: editForm.name.trim() || editingToken.name,
        token: editForm.token.trim() || undefined,
        group: editForm.group || 'default',
        enabled: editForm.enabled,
        isDefault: editForm.enabled && editForm.isDefault,
      });
      toast.success('令牌已更新');
      closeEditPanel();
      await load();
    } catch (e: any) {
      toast.error(e.message || '更新令牌失败');
    } finally {
      setSavingEdit(false);
    }
  };

  useEffect(() => {
    if (!pendingAutoOpenTokenId || loading) return;
    const token = tokens.find((item: any) => item.id === pendingAutoOpenTokenId);
    if (!token) return;
    focusTokenRow(token.id);
    openEditPanel(token);
    setPendingAutoOpenTokenId(null);
  }, [focusTokenRow, loading, openEditPanel, pendingAutoOpenTokenId, tokens]);

  const handleTokenRowClick = (tokenId: number, event: React.MouseEvent<HTMLTableRowElement>) => {
    if (shouldIgnoreRowSelectionClick(event.target)) return;
    const isSelected = selectedTokenIds.includes(tokenId);
    toggleTokenSelection(tokenId, !isSelected);
  };

  const handleCopyToken = async (tokenId: number, tokenName: string) => {
    try {
      await withRowLoading(`token-${tokenId}-copy`, async () => {
        const res = await api.getAccountTokenValue(tokenId);
        const tokenValue = (res?.token || '').trim();
        if (!tokenValue) {
          toast.error('令牌为空，无法复制');
          return;
        }

        await copyToClipboard(tokenValue);
        toast.success(`已复制令牌：${tokenName || `token-${tokenId}`}`);
      });
    } catch (error: any) {
      toast.error(error?.message || '复制令牌失败');
    }
  };

  const handleAddToken = async () => {
    if (!form.accountId) return;
    if (!form.unlimitedQuota) {
      const remainQuota = Number.parseInt(form.remainQuota, 10);
      if (!Number.isFinite(remainQuota) || remainQuota <= 0) {
        toast.error('有限额度令牌请填写正整数额度');
        return;
      }
    }
    setSaving(true);
    try {
      const remainQuota = form.unlimitedQuota
        ? undefined
        : Number.parseInt(form.remainQuota, 10);
      await api.addAccountToken({
        accountId: form.accountId,
        name: form.name,
        group: form.group || 'default',
        unlimitedQuota: form.unlimitedQuota,
        remainQuota,
        expiredTime: form.expiredTime || undefined,
        allowIps: form.allowIps,
      });
      toast.success('已在站点创建并同步令牌');
      setForm(initialCreateForm);
      setShowAdd(false);
      setCreateHintModelName('');
      await load();
    } catch (e: any) {
      toast.error(e.message || '创建令牌失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSync = useCallback(async () => {
    if (!syncingAccountId) return;
    setSyncing(true);
    try {
      const res = await api.syncAccountTokens(syncingAccountId) as AccountTokenSyncResult;
      const status = resolveSyncStatus(res);
      if (status === 'failed') {
        toast.error(`同步失败：${resolveSyncMessage(res, '请检查账号令牌或站点状态')}`);
      } else if (isMaskedPendingSyncResult(res)) {
        toast.info(resolveSyncMessage(res, '上游返回了脱敏令牌，请补全明文 token'));
        const loaded = await load();
        const pendingIds = Array.isArray(res.pendingTokenIds)
          ? res.pendingTokenIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)
          : [];
        const nextTokens = Array.isArray(loaded.tokens) ? loaded.tokens : [];
        if (pendingIds.length === 1) {
          const pendingToken = nextTokens.find((token: any) => token.id === pendingIds[0]);
          if (pendingToken) {
            focusTokenRow(pendingToken.id);
            openEditPanel(pendingToken);
          } else {
            setPendingAutoOpenTokenId(pendingIds[0] || null);
          }
        } else if (pendingIds.length > 1) {
          focusTokenRow(pendingIds[0]!);
        }
        return;
      } else if (status === 'skipped') {
        toast.info(`同步已跳过：${resolveSyncMessage(res, '账号缺少可用 Session Cookie')}`);
      } else {
        toast.success(`同步完成：新增 ${res.created || 0}，更新 ${res.updated || 0}`);
      }
      await load();
    } catch (e: any) {
      toast.error(e.message || '同步令牌失败');
    } finally {
      setSyncing(false);
    }
  }, [focusTokenRow, load, openEditPanel, syncingAccountId, toast]);

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true);
    try {
      const res = await api.syncAllAccountTokens();
      if (res?.queued) {
        toast.info(res.message || '已开始同步令牌，请稍后查看日志');
        await load();
        return;
      }

      const syncResults = (
        Array.isArray(res?.results) ? res.results
          : Array.isArray(res?.items) ? res.items
            : Array.isArray(res?.accounts) ? res.accounts
              : []
      ) as AccountTokenSyncResult[];

      if (syncResults.length === 0) {
        const status = resolveSyncStatus(res as AccountTokenSyncResult);
        if (status === 'failed') {
          toast.error(`全部同步失败：${resolveSyncMessage(res, '请稍后重试')}`);
        } else if (status === 'skipped') {
          toast.info(`全部同步已跳过：${resolveSyncMessage(res, '没有可同步的账号')}`);
        } else {
          toast.success('全部账号同步完成');
        }
      } else {
        const failedRows = syncResults.filter((item) => resolveSyncStatus(item) === 'failed');
        const skippedRows = syncResults.filter((item) => resolveSyncStatus(item) === 'skipped');
        const successRows = syncResults.filter((item) => resolveSyncStatus(item) === 'success');
        const maskedRows = syncResults.filter((item) => isMaskedPendingSyncResult(item));

        toast.success(`全部同步完成：成功 ${successRows.length}，跳过 ${skippedRows.length}，失败 ${failedRows.length}`);

        failedRows.slice(0, 3).forEach((item) => {
          toast.error(`${resolveAccountLabel(item)} 同步失败：${resolveSyncMessage(item, '请检查账号配置')}`);
        });
        maskedRows.slice(0, 3).forEach((item) => {
          toast.info(`${resolveAccountLabel(item)} 需要补全明文 token：${resolveSyncMessage(item, '上游返回脱敏令牌')}`);
        });
        skippedRows.slice(0, 3).forEach((item) => {
          toast.info(`${resolveAccountLabel(item)} 已跳过：${resolveSyncMessage(item, '不满足同步条件')}`);
        });

        if (failedRows.length > 3) {
          toast.error(`另有 ${failedRows.length - 3} 个失败账号，请查看日志`);
        }
        if (skippedRows.length > 3) {
          toast.info(`另有 ${skippedRows.length - 3} 个跳过账号，请查看日志`);
        }
      }

      await load();
    } catch (e: any) {
      toast.error(e.message || '全部同步失败');
    } finally {
      setSyncingAll(false);
    }
  }, [load, toast]);

  const handleToggleAdd = useCallback(() => {
    setShowAdd((prev) => {
      const nextOpen = !prev;
      if (!nextOpen) setCreateHintModelName('');
      return nextOpen;
    });
  }, []);

  const inputStyle = formInputStyle;

  const sectionCardStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    padding: 14,
    border: '1px solid var(--color-border-light)',
    borderRadius: 'var(--radius-md)',
    background: 'var(--color-bg-card)',
  };

  const sectionLabelStyle: React.CSSProperties = {
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--color-text-secondary)',
    letterSpacing: '0.02em',
  };

  const toggleCardStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 10,
    padding: '12px 14px',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-bg)',
    color: 'var(--color-text-primary)',
  };

  const headerActions = useMemo(() => (
    <div className="page-actions">
      {isMobile ? (
        <>
          <button
            type="button"
            onClick={() => setShowMobileTools(true)}
            className="btn btn-ghost"
            style={{ border: '1px solid var(--color-border)' }}
          >
            同步与筛选
          </button>
          <button
            type="button"
            data-testid="tokens-mobile-select-all"
            onClick={() => selectVisibleTokens(!allVisibleTokensSelected)}
            className="btn btn-ghost"
            style={{ border: '1px solid var(--color-border)' }}
          >
            {allVisibleTokensSelected ? '取消全选' : '全选可见项'}
          </button>

        </>
      ) : (
        <>
          <div style={{ minWidth: 220, position: 'relative', zIndex: 20 }}>
            <ModernSelect
              size="sm"
              value={String(syncingAccountId)}
              onChange={(nextValue) => setSyncingAccountId(Number.parseInt(nextValue, 10) || 0)}
              options={[
                { value: '0', label: '选择账号后同步站点令牌' },
                ...activeAccountSelectOptions,
              ]}
              placeholder="选择账号后同步站点令牌"
              searchable
              searchPlaceholder={ACCOUNT_SELECT_SEARCH_PLACEHOLDER}
            />
          </div>
          <button
            onClick={handleSync}
            disabled={syncing || syncingAll || !syncingAccountId}
            className="btn btn-ghost"
            style={{ border: '1px solid var(--color-border)', padding: '8px 14px' }}
          >
            {syncing ? <><span className="spinner spinner-sm" /> 同步中...</> : '同步站点令牌'}
          </button>
          <button
            onClick={handleSyncAll}
            disabled={syncing || syncingAll || activeAccounts.length === 0}
            className="btn btn-ghost"
            style={{ border: '1px solid var(--color-border)', padding: '8px 14px' }}
          >
            {syncingAll ? <><span className="spinner spinner-sm" /> 同步中...</> : '同步全部账号'}
          </button>

        </>
      )}
      <button
        onClick={handleToggleAdd}
        className="btn btn-primary"
      >
        {showAdd ? '取消' : '+ 新增令牌'}
      </button>
    </div>
  ), [activeAccountSelectOptions, activeAccounts.length, allVisibleTokensSelected, handleSync, handleSyncAll, handleToggleAdd, isMobile, showAdd, syncing, syncingAccountId, syncingAll]);

  // 分组筛选项只用当前页数据去重（服务端已支持 tokenGroup 过滤），不额外发请求。
  const groupFilterOptions = useMemo(() => {
    const values: string[] = [];
    const pushValue = (raw: string) => {
      const value = raw.trim();
      if (value && !values.includes(value)) values.push(value);
    };
    for (const token of tokens) pushValue(resolveTokenGroupValue(token));
    if (tokenQuery.group) pushValue(tokenQuery.group);
    if (values.length === 0) pushValue(DEFAULT_GROUP_OPTION.value);
    return [{ value: 'all', label: '全部分组' }, ...values.map((value) => ({ value, label: value }))];
  }, [tokenQuery.group, tokens]);

  const accountFilterOptions = useMemo(() => [
    { value: 'all', label: '全部账号' },
    ...activeAccountSelectOptions.map((option) => ({ value: option.value, label: option.label })),
  ], [activeAccountSelectOptions]);

  // 嵌入父页时把这一份描述交给 ListToolbar；standalone 仍然用下面的自渲染页头。
  const embeddedToolbar = useMemo<TokensEmbeddedToolbar>(() => ({
    search: {
      value: tokenQuery.q,
      onChange: (next) => updateTokenQuery({ q: next }),
      placeholder: '搜索令牌名称 / 分组 / 账号 / 站点',
      testId: 'tokens-search-input',
      mobileTestId: 'tokens-mobile-search-input',
    },
    modelSearch: {
      value: tokenQuery.model,
      onChange: (next) => updateTokenQuery({ model: next }),
      placeholder: '搜索模型名称',
      testId: 'tokens-model-search-input',
      mobileTestId: 'tokens-mobile-model-search-input',
    },
    filters: [
      {
        key: 'account',
        label: '账号',
        value: tokenQuery.accountId ? String(tokenQuery.accountId) : 'all',
        options: accountFilterOptions,
        onChange: (next) => updateTokenQuery({ accountId: next === 'all' ? null : Number.parseInt(next, 10) || null }),
        testId: 'tokens-account-filter',
      },
      {
        key: 'group',
        label: '分组',
        value: tokenQuery.group ?? 'all',
        options: groupFilterOptions,
        onChange: (next) => updateTokenQuery({ group: next === 'all' ? null : next }),
        testId: 'tokens-group-filter',
      },
      {
        key: 'enabled',
        label: '状态',
        value: tokenQuery.enabled ?? 'all',
        options: [
          { value: 'all', label: '全部状态' },
          { value: 'enabled', label: '已启用' },
          { value: 'disabled', label: '已停用' },
        ],
        onChange: (next) => updateTokenQuery({ enabled: next === 'all' ? null : next as TokenEnabledFilter }),
        testId: 'tokens-enabled-filter',
      },
    ],
    more: {
      items: [
        {
          key: 'sync-all',
          label: '同步全部账号',
          onClick: handleSyncAll,
          disabled: syncing || syncingAll || activeAccounts.length === 0,
          testId: 'tokens-sync-all',
        },
        {
          key: 'sync-account',
          label: '同步当前所选账号',
          onClick: handleSync,
          disabled: syncing || syncingAll || !syncingAccountId,
          testId: 'tokens-sync-account',
        },
      ],
    },
      summary: loading && tokenTotal === 0 ? '令牌加载中…' : `共 ${tokenTotal} 个令牌`,
    primary: { label: showAdd ? '取消' : '+ 新增令牌', onClick: handleToggleAdd, testId: 'tokens-primary-action' },
  }), [
    accountFilterOptions,
    activeAccounts.length,
    groupFilterOptions,
    handleSync,
    handleSyncAll,
    handleToggleAdd,
    showAdd,
    syncing,
    syncingAccountId,
    syncingAll,
    tokenQuery,
    tokenTotal,
    updateTokenQuery,
  ]);

  useEffect(() => {
    if (!embedded || !onEmbeddedToolbarChange) return;
    onEmbeddedToolbarChange(embeddedToolbar);
    return () => {
      onEmbeddedToolbarChange(null);
    };
  }, [embedded, embeddedToolbar, onEmbeddedToolbarChange]);

  return (
    <div className={embedded ? '' : 'animate-fade-in'}>
      {/* 嵌入态由父页 ListToolbar 渲染标题 / 统计 / 唯一主操作，这里不再出第二份页头。 */}
      {!embedded && (
        <div className="page-header">
          <h2 className="page-title">{tr('账号令牌')}</h2>
          {headerActions}
        </div>
      )}

      {/* 嵌入态的同步入口收进 ListToolbar 的更多菜单，移动端筛选面板也由父页统一生成。 */}
      {!embedded && (
      <ResponsiveFilterPanel
        isMobile={isMobile}
        mobileOpen={showMobileTools}
        onMobileClose={() => setShowMobileTools(false)}
        mobileTitle="令牌同步与筛选"
        mobileContent={(
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>同步账号</div>
              <ModernSelect
                value={String(syncingAccountId)}
                onChange={(nextValue) => setSyncingAccountId(Number.parseInt(nextValue, 10) || 0)}
                options={[
                  { value: '0', label: '选择账号后同步站点令牌' },
                  ...activeAccountSelectOptions,
                ]}
                placeholder="选择账号后同步站点令牌"
                searchable
                searchPlaceholder={ACCOUNT_SELECT_SEARCH_PLACEHOLDER}
              />
            </div>
            <button
              onClick={handleSync}
              disabled={syncing || syncingAll || !syncingAccountId}
              className="btn btn-ghost"
              style={{ border: '1px solid var(--color-border)' }}
            >
              {syncing ? <><span className="spinner spinner-sm" /> 同步中...</> : '同步站点令牌'}
            </button>
            <button
              onClick={handleSyncAll}
              disabled={syncing || syncingAll || activeAccounts.length === 0}
              className="btn btn-ghost"
              style={{ border: '1px solid var(--color-border)' }}
            >
              {syncingAll ? <><span className="spinner spinner-sm" /> 同步中...</> : '同步全部账号'}
            </button>
          </div>
        )}
      />
      )}

      <DeleteConfirmModal
        open={Boolean(deleteConfirm)}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={confirmDelete}
        title="确认删除令牌"
        confirmText="确认删除"
        loading={batchActionLoading || (deleteConfirm?.mode === 'single' && !!rowLoading[`token-${deleteConfirm.tokenId}-delete`])}
        description={deleteConfirm?.mode === 'single'
          ? <>确定要删除令牌 <strong>{deleteConfirm.tokenName || `#${deleteConfirm.tokenId}`}</strong> 吗？</>
          : <>确定要删除选中的 <strong>{deleteConfirm?.count || 0}</strong> 个令牌吗？</>}
      />

      <CenteredModal
        open={Boolean(editingToken)}
        onClose={closeEditPanel}
        title="编辑令牌"
        maxWidth={760}
        bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        footer={(
          <>
            <button onClick={closeEditPanel} className="btn btn-ghost">取消</button>
            <button onClick={saveEditPanel} disabled={savingEdit || editingTokenValueLoading} className="btn btn-primary">
              {savingEdit ? <><span className="spinner spinner-sm" style={{ borderTopColor: 'white', borderColor: 'rgba(255,255,255,0.3)' }} /> 保存中...</> : '保存修改'}
            </button>
          </>
        )}
      >
        {editingToken ? (
          <>
            <div
              style={{
                fontSize: 12,
                color: 'var(--color-text-secondary)',
                background: 'color-mix(in srgb, var(--color-primary) 8%, var(--color-bg))',
                border: '1px solid color-mix(in srgb, var(--color-primary) 18%, transparent)',
                borderRadius: 'var(--radius-sm)',
                padding: '8px 10px',
              }}
            >
              账号: {editingToken.account?.username || `account-${editingToken.accountId}`} @ {editingToken.site?.name || '-'}
            </div>
            {editingTokenPendingMessage ? (
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--color-text-secondary)',
                  background: 'color-mix(in srgb, var(--color-warning) 12%, var(--color-bg))',
                  border: '1px solid color-mix(in srgb, var(--color-warning) 28%, transparent)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '8px 10px',
                }}
              >
                {editingTokenPendingMessage}
              </div>
            ) : null}
            <div style={sectionCardStyle}>
              <div style={sectionLabelStyle}>基本信息</div>
              <ResponsiveFormGrid>
                <div>
                  <div className="field-label">令牌名称</div>
                  <input
                    placeholder="令牌名称"
                    value={editForm.name}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
                    style={inputStyle}
                  />
                </div>
                <div>
                  <div className="field-label">分组</div>
                  <ModernSelect
                    value={editForm.group || 'default'}
                    onChange={(nextValue) => setEditForm((prev) => ({ ...prev, group: nextValue || 'default' }))}
                    options={(editGroupOptions.length > 0 ? editGroupOptions : [DEFAULT_GROUP_OPTION]).map(buildGroupSelectOption)}
                    placeholder={editGroupLoading ? '分组加载中...' : '选择分组'}
                    disabled={editGroupLoading}
                  />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <div className="field-label">令牌值</div>
                  <textarea
                    placeholder={editingTokenValueLoading ? '令牌加载中...' : '令牌值'}
                    value={editForm.token}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, token: e.target.value }))}
                    style={{
                      ...inputStyle,
                      minHeight: 96,
                      resize: 'vertical',
                      fontFamily: 'var(--font-mono)',
                      lineHeight: 1.5,
                    }}
                    disabled={editingTokenValueLoading}
                  />
                </div>
              </ResponsiveFormGrid>
            </div>
            <div style={sectionCardStyle}>
              <div style={sectionLabelStyle}>状态设置</div>
              <ResponsiveFormGrid>
                <label style={toggleCardStyle}>
                  <input
                    type="checkbox"
                    checked={editForm.enabled}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, enabled: e.target.checked }))}
                    style={{ marginTop: 2 }}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>启用令牌</span>
                    <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>关闭后令牌不会参与分发</span>
                  </div>
                </label>
                <label style={toggleCardStyle}>
                  <input
                    type="checkbox"
                    checked={editForm.enabled && editForm.isDefault}
                    disabled={!editForm.enabled}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, isDefault: e.target.checked }))}
                    style={{ marginTop: 2 }}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>设为默认令牌</span>
                    <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>优先作为该账号的默认转发令牌</span>
                  </div>
                </label>
              </ResponsiveFormGrid>
            </div>
          </>
        ) : null}
      </CenteredModal>

      {selectedTokenIds.length > 0 && (
        <ResponsiveBatchActionBar
          isMobile={isMobile}
          info={`已选 ${selectedTokenIds.length} 项`}
          desktopStyle={{ marginBottom: 12 }}
        >
          <button onClick={() => runBatchTokenAction('enable')} disabled={batchActionLoading} className="btn btn-ghost" style={{ border: '1px solid var(--color-border)' }}>
            批量启用
          </button>
          <button onClick={() => runBatchTokenAction('disable')} disabled={batchActionLoading} className="btn btn-ghost" style={{ border: '1px solid var(--color-border)' }}>
            批量禁用
          </button>
          <button data-testid="tokens-batch-delete" onClick={() => runBatchTokenAction('delete')} disabled={batchActionLoading} className="btn btn-link btn-link-danger">
            批量删除
          </button>
        </ResponsiveBatchActionBar>
      )}

      <CenteredModal
        open={showAdd}
        onClose={handleToggleAdd}
        title="新增令牌"
        maxWidth={820}
        bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div className="info-tip">
          新增令牌会调用站点 API 创建新密钥，再自动同步到本地。支持设置分组、额度、过期时间和 IP 白名单；已存在密钥可直接用“同步站点令牌”读取。
        </div>
        <ResponsiveFormGrid>
          <div style={{ gridColumn: '1 / -1' }}>
            <div className="field-label">所属账号</div>
            <ModernSelect
              value={String(form.accountId)}
              onChange={(nextValue) => {
                setForm((prev) => ({
                  ...prev,
                  accountId: Number.parseInt(nextValue, 10) || 0,
                  group: '',
                }));
              }}
              options={[
                { value: '0', label: '选择账号' },
                ...activeAccountSelectOptions,
              ]}
              placeholder="选择账号"
              searchable
              searchPlaceholder={ACCOUNT_SELECT_SEARCH_PLACEHOLDER}
            />
          </div>
          {createHintModelName ? (
            <div
              style={{
                gridColumn: '1 / -1',
                fontSize: 12,
                color: 'var(--color-text-secondary)',
                background: 'color-mix(in srgb, var(--color-info) 10%, var(--color-bg))',
                border: '1px solid color-mix(in srgb, var(--color-info) 30%, transparent)',
                borderRadius: 'var(--radius-sm)',
                padding: '6px 8px',
              }}
            >
              来自路由提醒：为模型 <code style={{ fontSize: 11 }}>{createHintModelName}</code> 补充该账号令牌后，可自动生成对应通道。
            </div>
          ) : null}
          <div>
            <div className="field-label">令牌名称（可选）</div>
            <input
              value={form.name}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="例如 metapi"
              style={inputStyle}
            />
          </div>
          <div>
            <div className="field-label">分组</div>
            <ModernSelect
              value={form.group}
              onChange={(nextValue) => setForm((prev) => ({ ...prev, group: nextValue }))}
              options={(groupOptions.length > 0 ? groupOptions : [DEFAULT_GROUP_OPTION]).map(buildGroupSelectOption)}
              placeholder={groupLoading ? '分组加载中...' : '选择分组'}
              disabled={!form.accountId || groupLoading}
            />
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--color-text-secondary)' }}>
              <input
                type="checkbox"
                checked={form.unlimitedQuota}
                onChange={(e) => setForm((prev) => ({ ...prev, unlimitedQuota: e.target.checked }))}
              />
              不限额度
            </label>
            {!form.unlimitedQuota && (
              <input
                value={form.remainQuota}
                onChange={(e) => setForm((prev) => ({ ...prev, remainQuota: e.target.value.replace(/[^\d]/g, '') }))}
                placeholder="额度（正整数）"
                style={{ ...inputStyle, maxWidth: 220 }}
              />
            )}
          </div>
          <div>
            <div className="field-label">过期时间（可选）</div>
            <input
              type="datetime-local"
              value={form.expiredTime}
              onChange={(e) => setForm((prev) => ({ ...prev, expiredTime: e.target.value }))}
              style={inputStyle}
            />
          </div>
          <div>
            <div className="field-label">IP 白名单（可选）</div>
            <input
              value={form.allowIps}
              onChange={(e) => setForm((prev) => ({ ...prev, allowIps: e.target.value }))}
              placeholder="多个用英文逗号分隔"
              style={inputStyle}
            />
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', fontSize: 12, color: 'var(--color-text-muted)' }}>
            将在选中账号所属站点直接创建新密钥
          </div>
        </ResponsiveFormGrid>

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
          <button onClick={handleToggleAdd} className="btn btn-ghost">取消</button>
          <button
            onClick={handleAddToken}
            disabled={saving || !form.accountId}
            className="btn btn-primary"
          >
            {saving ? <><span className="spinner spinner-sm" style={{ borderTopColor: 'white', borderColor: 'rgba(255,255,255,0.3)' }} /> 创建中...</> : '创建并同步令牌'}
          </button>
        </div>
      </CenteredModal>

      <div className="card" style={{ overflowX: 'auto' }}>
        {loading ? (
          <div style={{ padding: 20 }}>
            <div className="skeleton" style={{ width: '100%', height: 34, marginBottom: 8 }} />
            <div className="skeleton" style={{ width: '100%', height: 34, marginBottom: 8 }} />
            <div className="skeleton" style={{ width: '100%', height: 34 }} />
          </div>
        ) : tokens.length > 0 ? (
          isMobile ? (
            <div className="mobile-card-list">
              {visibleTokens.map((token: any) => {
                const loadingPrefix = `token-${token.id}`;
                const isPending = isMaskedPendingToken(token);
                const isExpanded = expandedTokenIds.includes(token.id);
                const groupLabel = resolveTokenGroupLabel(token);
                const groupValue = resolveTokenGroupValue(token);
                const groupRate = formatGroupRateMultiplier(token.groupRatio ?? token.tokenGroupRateMultiplier);
                return (
                  <MobileCard
                    key={token.id}
                    title={token.name || '-'}
                    headerActions={(
                      <input
                        type="checkbox"
                        aria-label={`选择令牌 ${token.name || token.id}`}
                        checked={selectedTokenIds.includes(token.id)}
                        onChange={(event) => toggleTokenSelection(token.id, event.target.checked)}
                      />
                    )}
                    footerActions={(
                      <>
                        <button
                          type="button"
                          onClick={() => toggleTokenDetails(token.id)}
                          className="btn btn-link"
                        >
                          {isExpanded ? '收起' : '详情'}
                        </button>
                        {!isPending ? (
                          <button
                            onClick={() => handleCopyToken(token.id, token.name || '')}
                            disabled={!!rowLoading[`${loadingPrefix}-copy`]}
                            className="btn btn-link btn-link-primary"
                            data-testid={`token-copy-${token.id}`}
                          >
                            {rowLoading[`${loadingPrefix}-copy`] ? <span className="spinner spinner-sm" /> : '复制'}
                          </button>
                        ) : null}
                        <button
                          onClick={() => openEditPanel(token)}
                          className="btn btn-link btn-link-info"
                        >
                          {isPending ? '编辑补全' : '编辑'}
                        </button>
                      </>
                    )}
                  >
                    <MobileField label="账号" value={token.account?.username || `account-${token.accountId}`} />
                    <MobileField
                      label="分组"
                      value={groupValue && groupValue !== groupLabel ? `${groupLabel} (ID ${groupValue})` : groupLabel}
                    />
                    <MobileField
                      label="允许清单"
                      value={token.allowlistInvalid
                        ? <span className="badge badge-warning" style={{ fontSize: 11 }}>允许清单无效</span>
                        : '-'}
                    />
                    <MobileField
                      label="倍率"
                      value={token.stale ? `${groupRate}（快照待刷新）` : groupRate}
                    />
                    <MobileField
                      label="模型数"
                      value={(
                        <button
                          type="button"
                          className="btn btn-link btn-link-info"
                          data-testid={`token-models-mobile-${token.id}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            openModelDetail(token);
                          }}
                        >
                          {token.modelStatus === 'pending' ? '…' : `${Number(token.modelCount) || 0} 个`}
                        </button>
                      )}
                    />
                    <MobileField
                      label="状态"
                      value={(
                        <span className={`badge ${isPending ? 'badge-warning' : (token.enabled ? 'badge-success' : 'badge-muted')}`} style={{ fontSize: 11 }}>
                          {isPending ? '待补全' : (token.enabled ? '启用' : '禁用')}
                        </span>
                      )}
                    />
                    {isExpanded ? (
                      <div className="mobile-card-extra">
                        <MobileField
                          label="令牌值"
                          stacked
                          value={<span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, wordBreak: 'break-all' }}>{token.tokenMasked || '***'}</span>}
                        />
                        <MobileField
                          label="来源站点"
                          value={token.site?.url ? (
                            <a
                              href={token.site.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="badge-link"
                            >
                              <span className="badge badge-muted" style={{ fontSize: 11 }}>
                                {token.site?.name || 'unknown'}
                              </span>
                            </a>
                          ) : (
                            <span className="badge badge-muted" style={{ fontSize: 11 }}>
                              {token.site?.name || 'unknown'}
                            </span>
                          )}
                        />
                        <MobileField
                          label="默认"
                          value={token.isDefault ? <span className="badge badge-warning" style={{ fontSize: 11 }}>默认</span> : '-'}
                        />
                        <MobileField label="更新时间" value={formatDateTimeLocal(token.updatedAt)} />
                        <div className="mobile-card-actions">
                          {!isPending && !token.isDefault && (
                            <button
                              onClick={() => withRowLoading(`${loadingPrefix}-default`, async () => {
                                await api.updateAccountToken(token.id, { isDefault: true, accountId: token.accountId, expectedRevision: token.revision });
                                toast.success('默认令牌已更新');
                                await load();
                              })}
                              disabled={!token.enabled || !!rowLoading[`${loadingPrefix}-default`]}
                              className="btn btn-link btn-link-info"
                            >
                              {rowLoading[`${loadingPrefix}-default`] ? <span className="spinner spinner-sm" /> : '设默认'}
                            </button>
                          )}
                          {!isPending ? (
                            <button
                              onClick={() => withRowLoading(`${loadingPrefix}-toggle`, async () => {
                                await api.updateAccountToken(token.id, { enabled: !token.enabled, expectedRevision: token.revision });
                                toast.success(token.enabled ? '令牌已禁用' : '令牌已启用');
                                await load();
                              })}
                              disabled={!!rowLoading[`${loadingPrefix}-toggle`]}
                              className={`btn btn-link ${token.enabled ? 'btn-link-warning' : 'btn-link-primary'}`}
                            >
                              {rowLoading[`${loadingPrefix}-toggle`] ? <span className="spinner spinner-sm" /> : (token.enabled ? '禁用' : '启用')}
                            </button>
                          ) : null}
                          <button
                            onClick={() => setDeleteConfirm({ mode: 'single', tokenId: token.id, tokenName: token.name || '' })}
                            disabled={!!rowLoading[`${loadingPrefix}-delete`]}
                            className="btn btn-link btn-link-danger"
                          >
                            {rowLoading[`${loadingPrefix}-delete`] ? <span className="spinner spinner-sm" /> : '删除'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </MobileCard>
                );
              })}
            </div>
          ) : (
            <table className="data-table token-table">
            <thead>
              <tr>
                <th style={{ width: 44 }}>
                  <input
                    type="checkbox"
                    checked={allVisibleTokensSelected}
                    onChange={(e) => selectVisibleTokens(e.target.checked)}
                  />
                </th>
                <SortableHeader
                  label="令牌名称"
                  field="name"
                  activeField={tokenQuery.sort}
                  direction={tokenQuery.order}
                  onSort={(field) => handleTokenSort(field, 'asc')}
                  testId="tokens-sort-name"
                />
                <th>令牌值</th>
                <th className="token-site-cell">来源站点</th>
                <th>账号</th>
                <SortableHeader
                  label="分组"
                  field="tokenGroup"
                  activeField={tokenQuery.sort}
                  direction={tokenQuery.order}
                  onSort={(field) => handleTokenSort(field, 'asc')}
                  testId="tokens-sort-tokenGroup"
                />
                <th>倍率</th>
                <th>模型数</th>
                <SortableHeader
                  label="状态"
                  field="enabled"
                  activeField={tokenQuery.sort}
                  direction={tokenQuery.order}
                  onSort={(field) => handleTokenSort(field, 'asc')}
                  testId="tokens-sort-enabled"
                />
                <th>默认</th>
                <SortableHeader
                  label="更新时间"
                  field="updatedAt"
                  activeField={tokenQuery.sort}
                  direction={tokenQuery.order}
                  onSort={(field) => handleTokenSort(field, 'desc')}
                  testId="tokens-sort-updatedAt"
                />
                <th className="token-table-actions-col" style={{ textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleTokens.map((token: any, i: number) => {
                const loadingPrefix = `token-${token.id}`;
                const isPending = isMaskedPendingToken(token);
                const groupLabel = resolveTokenGroupLabel(token);
                const groupValue = resolveTokenGroupValue(token);
                const groupRate = formatGroupRateMultiplier(token.groupRatio ?? token.tokenGroupRateMultiplier);
                return (
                  <tr
                    key={token.id}
                    data-testid={`token-row-${token.id}`}
                    ref={(node) => {
                      if (node) rowRefs.current.set(token.id, node);
                      else rowRefs.current.delete(token.id);
                    }}
                    onClick={(event) => handleTokenRowClick(token.id, event)}
                    className={`animate-slide-up stagger-${Math.min(i + 1, 5)} row-selectable ${selectedTokenIds.includes(token.id) ? 'row-selected' : ''} ${highlightTokenId === token.id ? 'row-focus-highlight' : ''}`.trim()}
                  >
                    <td>
                      <input
                        data-testid={`token-select-${token.id}`}
                        type="checkbox"
                        checked={selectedTokenIds.includes(token.id)}
                        onChange={(e) => toggleTokenSelection(token.id, e.target.checked)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </td>
                    <td style={{ fontWeight: 600 }}>{token.name || '-'}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{token.tokenMasked || '***'}</td>
                    <td className="token-site-cell">
                      {token.site?.url ? (
                        <a
                          href={token.site.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="badge-link"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="badge badge-muted token-site-badge" title={token.site?.name || 'unknown'} style={{ fontSize: 11 }}>
                            {token.site?.name || 'unknown'}
                          </span>
                        </a>
                      ) : (
                        <span className="badge badge-muted token-site-badge" title={token.site?.name || 'unknown'} style={{ fontSize: 11 }}>
                          {token.site?.name || 'unknown'}
                        </span>
                      )}
                    </td>
                    <td>{token.account?.username || `account-${token.accountId}`}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{groupLabel}</div>
                      {groupValue && groupValue !== groupLabel ? (
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          ID {groupValue}
                        </div>
                      ) : null}
                      {token.allowlistInvalid ? (
                        <div style={{ marginTop: 4 }}>
                          <span
                            className="badge badge-warning"
                            style={{ fontSize: 11 }}
                            title="模型允许清单不是合法的 JSON 字符串数组，该令牌按全部模型拒绝处理"
                          >
                            允许清单无效
                          </span>
                        </div>
                      ) : null}
                    </td>
                    <td title={token.stale ? '分组快照待刷新' : undefined}>{groupRate}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-link btn-link-info token-table-action-btn"
                        data-testid={`token-models-${token.id}`}
                        title={(token.modelsPreview?.length ? `前 ${token.modelsPreview.length} 个：${token.modelsPreview.join('、')}` : '查看该令牌可用模型')}
                        onClick={(event) => {
                          event.stopPropagation();
                          openModelDetail(token);
                        }}
                      >
                        {token.modelStatus === 'pending' ? '…' : `${Number(token.modelCount) || 0} 个`}
                      </button>
                    </td>
                    <td>
                      {isPending ? (
                        <span className="badge badge-warning" style={{ fontSize: 11 }}>待补全</span>
                      ) : (
                        <span className={`badge ${token.enabled ? 'badge-success' : 'badge-muted'}`} style={{ fontSize: 11 }}>
                          {token.enabled ? '启用' : '禁用'}
                        </span>
                      )}
                    </td>
                    <td>{token.isDefault ? <span className="badge badge-warning" style={{ fontSize: 11 }}>默认</span> : '-'}</td>
                    <td style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{formatDateTimeLocal(token.updatedAt)}</td>
                    <td className="token-actions-cell" style={{ textAlign: 'right' }}>
                      <div className="token-table-actions">
                        {!isPending && !token.isDefault && (
                          <button
                            onClick={() => withRowLoading(`${loadingPrefix}-default`, async () => {
                              await api.updateAccountToken(token.id, { isDefault: true, accountId: token.accountId, expectedRevision: token.revision });
                              toast.success('默认令牌已更新');
                              await load();
                            })}
                            disabled={!token.enabled || !!rowLoading[`${loadingPrefix}-default`]}
                            className="btn btn-link btn-link-info token-table-action-btn"
                          >
                            {rowLoading[`${loadingPrefix}-default`] ? <span className="spinner spinner-sm" /> : '设默认'}
                          </button>
                        )}
                        {!isPending ? (
                          <button
                            onClick={() => handleCopyToken(token.id, token.name || '')}
                            disabled={!!rowLoading[`${loadingPrefix}-copy`]}
                            className="btn btn-link btn-link-primary token-table-action-btn"
                            data-testid={`token-copy-${token.id}`}
                          >
                            {rowLoading[`${loadingPrefix}-copy`] ? <span className="spinner spinner-sm" /> : '复制'}
                          </button>
                        ) : null}
                        <button
                          onClick={() => openEditPanel(token)}
                          className="btn btn-link btn-link-info token-table-action-btn"
                        >
                          {isPending ? '编辑补全' : '编辑'}
                        </button>
                        {!isPending ? (
                          <button
                            onClick={() => withRowLoading(`${loadingPrefix}-toggle`, async () => {
                              await api.updateAccountToken(token.id, { enabled: !token.enabled, expectedRevision: token.revision });
                              toast.success(token.enabled ? '令牌已禁用' : '令牌已启用');
                              await load();
                            })}
                            disabled={!!rowLoading[`${loadingPrefix}-toggle`]}
                            className={`btn btn-link ${token.enabled ? 'btn-link-warning' : 'btn-link-primary'} token-table-action-btn`}
                          >
                            {rowLoading[`${loadingPrefix}-toggle`] ? <span className="spinner spinner-sm" /> : (token.enabled ? '禁用' : '启用')}
                          </button>
                        ) : null}
                        <button
                          onClick={() => setDeleteConfirm({ mode: 'single', tokenId: token.id, tokenName: token.name || '' })}
                          disabled={!!rowLoading[`${loadingPrefix}-delete`]}
                          className="btn btn-link btn-link-danger token-table-action-btn"
                        >
                          {rowLoading[`${loadingPrefix}-delete`] ? <span className="spinner spinner-sm" /> : '删除'}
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
            <svg className="empty-state-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" /></svg>
            <div className="empty-state-title">暂无令牌</div>
            <div className="empty-state-desc">可先同步站点令牌，或直接在站点创建新令牌。</div>
          </div>
        )}
      </div>

      <CenteredModal
        open={Boolean(modelDetailTarget)}
        onClose={() => setModelDetailTarget(null)}
        closeOnEscape
        title={`模型详情${modelDetailTarget?.name ? ` · ${modelDetailTarget.name}` : ''}`}
        maxWidth={640}
        bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12, overflow: 'hidden', minHeight: 0, flex: '1 1 auto' }}
      >
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="badge badge-muted" style={{ fontSize: 11 }}>
            分组 {modelDetail?.tokenGroup || '-'}
          </span>
          <span className="badge badge-muted" style={{ fontSize: 11 }}>
            倍率 {formatGroupRateMultiplier(modelDetail?.groupRatio)}
          </span>
          {modelDetail?.stale ? (
            <span className="badge badge-warning" style={{ fontSize: 11 }}>快照待刷新</span>
          ) : null}
          {modelDetail?.allowlistInvalid ? (
            <span className="badge badge-warning" style={{ fontSize: 11 }}>允许清单无效</span>
          ) : null}
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--color-text-muted)' }}>
            共 {modelDetail?.total ?? 0} 个模型
          </span>
        </div>
        <input
          className="input"
          type="search"
          placeholder="搜索模型名称"
          value={modelDetailQuery}
          data-testid="token-model-search"
          onChange={(event) => {
            setModelDetailQuery(event.target.value);
            setModelDetailPage(1);
          }}
        />
        {/* 只有模型列表自己滚动：正文不滚、标题/搜索/分页不动，列表再用 maxHeight 限制高度。 */}
        <div style={{ flex: '1 1 auto', minHeight: 0, maxHeight: 'min(50vh, 440px)', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
          {modelDetailLoading ? (
            <div style={{ padding: 24, textAlign: 'center' }}><span className="spinner spinner-sm" /></div>
          ) : (modelDetail?.items?.length ? (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {modelDetail.items.map((modelName: string) => (
                <li
                  key={modelName}
                  style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)', fontFamily: 'var(--font-mono)', fontSize: 12 }}
                >
                  {modelName}
                </li>
              ))}
            </ul>
          ) : (
            <div style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--color-text-muted)' }}>
              {modelDetailQuery.trim() ? '没有匹配的模型' : '该令牌当前没有可用模型'}
            </div>
          ))}
        </div>
        {modelDetail && modelDetail.total > 0 ? (
          <PaginationBar
            className="token-model-pagination"
            page={modelDetail.page}
            pageSize={modelDetail.pageSize}
            total={modelDetail.total}
            onPageChange={(nextPage) => setModelDetailPage(nextPage)}
            onPageSizeChange={(nextPageSize) => {
              setModelDetailPageSize(nextPageSize);
              setModelDetailPage(1);
            }}
            disabled={modelDetailLoading}
          />
        ) : null}
      </CenteredModal>
      {tokenTotal > 0 ? (
        <PaginationBar
          page={pagination.page}
          pageSize={pagination.pageSize}
          total={tokenTotal}
          onPageChange={pagination.setPage}
          onPageSizeChange={pagination.setPageSize}
          disabled={loading}
        />
      ) : null}
    </div>
  );
}

export default function Tokens() {
  const location = useLocation();
  // 分段合并后页签状态走 ?tab=tokens，旧 ?segment= 不再映射。
  const params = new URLSearchParams(location.search);
  params.delete('segment');
  params.set('tab', 'tokens');
  const nextSearch = params.toString();
  return <Navigate to={`/accounts${nextSearch ? `?${nextSearch}` : ''}`} replace />;
}
