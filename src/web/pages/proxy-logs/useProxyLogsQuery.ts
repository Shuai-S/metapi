import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, type ProxyLogClientOption, type ProxyLogsSummary } from "../../api.js";
import { clampPage } from "../../components/usePagination.js";
import { useToast } from "../../components/Toast.js";
import {
  buildProxyLogsRouteSearch, readProxyLogsRouteState, toApiTimeBoundary,
  type ProxyLogsRouteState,
} from "./route.js";

type ProxyLogSiteFilterOption = {
  id: number;
  name: string;
  status: string | null;
};

const EMPTY_SUMMARY: ProxyLogsSummary = {
  totalCount: 0,
  successCount: 0,
  failedCount: 0,
  totalCost: 0,
  totalTokensAll: 0,
};

type ListResult = Awaited<ReturnType<typeof api.getProxyLogsQuery>>;
const EMPTY_ITEMS: ListResult["items"] = [];

export function useProxyLogsQuery() {
  const location = useLocation();
  const navigate = useNavigate();
  const route = useMemo(
    () => readProxyLogsRouteState(location.search),
    [location.search],
  );
  const { page, pageSize, status, search, client, siteId, from, to } = route;
  const [searchDraft, setSearchDraft] = useState(search);
  const searchInput = searchDraft.trim() === search ? searchDraft : search;
  const [sites, setSites] = useState<ProxyLogSiteFilterOption[]>([]);
  const [clientOptions, setClientOptions] = useState<ProxyLogClientOption[]>(
    [],
  );
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [summary, setSummary] = useState<ProxyLogsSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const toast = useToast();
  const loadSeq = useRef(0);
  const metaLoadSeq = useRef(0);

  const start = toApiTimeBoundary(from);
  const end = toApiTimeBoundary(to);
  const hasInvalidTimeRange = Boolean(start && end && start >= end);
  const filters = useMemo(() => ({
    status, search,
    ...(client ? { client } : {}),
    ...(siteId ? { siteId } : {}),
    ...(start ? { from: start } : {}),
    ...(end ? { to: end } : {}),
  }), [status, search, client, siteId, start, end]);
  const request = useMemo(() => ({
    ...filters, limit: pageSize, offset: (page - 1) * pageSize,
  }), [filters, pageSize, page]);
  const [result, setResult] = useState<{ request: typeof request; data: ListResult }>();
  const data = result?.request === request ? result.data : undefined;

  // 只由当前 URL 派生筛选和页码。初次加载、前进后退时，不用旧查询的总条数截断新页码。
  const replaceRoute = useCallback((next: ProxyLogsRouteState) => {
    const nextSearch = buildProxyLogsRouteSearch(next, location.search);
    if (nextSearch === location.search) return;
    navigate({ pathname: location.pathname, search: nextSearch, hash: location.hash }, {
      replace: true, state: location.state,
    });
  }, [location, navigate]);
  useEffect(() => {
    const validPage = data ? clampPage(page, pageSize, data.total) : page;
    replaceRoute({ ...route, page: validPage });
  }, [route, data, page, pageSize, replaceRoute]);

  function updateFilters(patch: Partial<Omit<ProxyLogsRouteState, "page">>) {
    if (patch.search !== undefined) setSearchDraft(patch.search);
    replaceRoute({ ...route, ...patch, page: 1 });
  }

  const load = useCallback(async (silent = false) => {
    const seq = ++loadSeq.current;
    if (hasInvalidTimeRange) {
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const response = await api.getProxyLogsQuery(request);
      if (seq === loadSeq.current) setResult({ request, data: response });
    } catch (error) {
      if (!silent && seq === loadSeq.current) {
        toast.error(error instanceof Error ? error.message : "加载日志失败");
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [hasInvalidTimeRange, request, toast]);

  const loadMeta = useCallback(
    async (forceRefresh = false) => {
      const seq = ++metaLoadSeq.current;
      if (hasInvalidTimeRange) {
        setSummary(EMPTY_SUMMARY);
        setClientOptions([]);
        return;
      }

      try {
        const data = await api.getProxyLogsMeta({
          ...filters,
          ...(forceRefresh ? { refresh: 1 } : {}),
        });
        if (seq !== metaLoadSeq.current) return;
        setSummary(data.summary);
        setClientOptions(data.clientOptions);
        const normalized: ProxyLogSiteFilterOption[] = data.sites
          .map((site) => ({
            id: site.id,
            name: site.name.trim() || `站点 #${site.id}`,
            status: site.status ?? null,
          }))
          .filter((site: ProxyLogSiteFilterOption) => site.id > 0)
          .sort(
            (left: ProxyLogSiteFilterOption, right: ProxyLogSiteFilterOption) =>
              left.name.localeCompare(right.name, "zh-CN"),
          );
        setSites(normalized);
      } catch (error) {
        if (seq !== metaLoadSeq.current) return;
        console.error("Failed to load proxy log meta:", error);
      }
    },
    [filters, hasInvalidTimeRange],
  );

  useEffect(() => {
    void load();
    return () => { loadSeq.current += 1; };
  }, [load]);

  useEffect(() => {
    void loadMeta();
    return () => { metaLoadSeq.current += 1; };
  }, [loadMeta]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      void load(true);
    }, 2000);
    return () => clearInterval(timer);
  }, [autoRefresh, load]);

  return {
    route, searchInput, updateFilters,
    setPage: (next: number) => replaceRoute({ ...route, page: next }),
    logs: data?.items ?? EMPTY_ITEMS, total: data?.total ?? 0, loading,
    sites, clientOptions, summary, autoRefresh, setAutoRefresh, hasInvalidTimeRange,
    refresh: () => {
      void load();
      void loadMeta(true);
    },
  };
}
