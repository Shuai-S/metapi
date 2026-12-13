import { formatDateTimeInputValue } from "../../dateTime.js";
import type { ProxyLogStatusFilter } from "../../api.js";
import { toPositiveInteger } from "../../numberFormat.js";

export const PAGE_SIZES = [20, 50, 100];
const DEFAULT_PAGE_SIZE = 50;

function readPositiveParam(raw: string | null): number | null {
  return toPositiveInteger(Number.parseInt(raw || "", 10));
}

function normalizeRoutePageSize(raw: string | null): number {
  const parsed = Number.parseInt(raw || "", 10);
  return PAGE_SIZES.includes(parsed) ? parsed : DEFAULT_PAGE_SIZE;
}

function normalizeRouteStatus(raw: string | null): ProxyLogStatusFilter {
  if (raw === "success" || raw === "failed") return raw;
  return "all";
}

function normalizeRouteSearch(raw: string | null): string {
  return (raw || "").trim();
}

function normalizeRouteClient(raw: string | null): string {
  const text = (raw || "").trim();
  if (!text) return "";
  return /^((app|family):)/i.test(text) ? text : "";
}

function normalizeRouteDateTimeInput(raw: string | null): string {
  const text = (raw || "").trim();
  if (!text) return "";
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return "";
  return formatDateTimeInputValue(parsed);
}

export function readProxyLogsRouteState(search: string) {
  const params = new URLSearchParams(search);
  return {
    page: readPositiveParam(params.get("page")) ?? 1,
    pageSize: normalizeRoutePageSize(params.get("pageSize")),
    status: normalizeRouteStatus(params.get("status")),
    search: normalizeRouteSearch(params.get("q")),
    client: normalizeRouteClient(params.get("client")),
    siteId: readPositiveParam(params.get("siteId")),
    from: normalizeRouteDateTimeInput(params.get("from")),
    to: normalizeRouteDateTimeInput(params.get("to")),
  };
}

export type ProxyLogsRouteState = ReturnType<typeof readProxyLogsRouteState>;

export function buildProxyLogsRouteSearch(input: ProxyLogsRouteState, search: string) {
  const params = new URLSearchParams(search);
  for (const key of ["page", "pageSize", "status", "q", "client", "siteId", "from", "to"]) {
    params.delete(key);
  }
  if (input.page > 1) params.set("page", String(input.page));
  if (input.pageSize !== DEFAULT_PAGE_SIZE)
    params.set("pageSize", String(input.pageSize));
  if (input.status !== "all") params.set("status", input.status);
  if (input.search.trim()) params.set("q", input.search.trim());
  if (input.client.trim()) params.set("client", input.client.trim());
  if (input.siteId) params.set("siteId", String(input.siteId));
  if (input.from.trim()) params.set("from", input.from.trim());
  if (input.to.trim()) params.set("to", input.to.trim());
  const next = params.toString();
  return next ? `?${next}` : "";
}

export function toApiTimeBoundary(value: string): string | undefined {
  const text = value.trim();
  if (!text) return undefined;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}
