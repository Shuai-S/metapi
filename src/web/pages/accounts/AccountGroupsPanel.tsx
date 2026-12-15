import { useMemo, useState } from "react";
import { MobileCard, MobileField } from "../../components/MobileCard.js";
import { useListingSites } from "../../components/ListingSites.js";
import { useIsMobile } from "../../components/useIsMobile.js";
import { PaginationBar } from "../../components/PaginationBar.js";
import type { PaginationControls } from "../../components/usePagination.js";
import SortableHeader from "../../components/SortableHeader.js";
import SiteBadgeLink from "../../components/SiteBadgeLink.js";
import type { AccountTokenGroupPageRow, AccountTokenGroupPageStats } from "../../../shared/accountTokenGroups.js";
import GroupModelsModal, { type GroupModelsTarget } from "./GroupModelsModal.js";

/** 分组表可排序字段：全部由服务端/快照排序。 */
export type GroupSortField =
  | "account"
  | "site"
  | "group"
  | "rateMultiplier"
  | "status"
  | "modelCount";

function formatGroupRateMultiplier(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "-";
  return `${value.toFixed(2).replace(/\.?0+$/, "")}x`;
}

/**
 * 分组行状态标签：missing=本轮目录没返回这个分组，retired=已下线；
 * 空分组值的汇总行（没有目录行）保持「待查询/拉取失败」，不冒充目录状态。
 */
function resolveGroupRowStatus(row: AccountTokenGroupPageRow): {
  label: string;
  className: string;
  tooltip?: string;
} {
  if (!row.group) {
    return row.status === "failed"
      ? { label: "拉取失败", className: "badge-error", tooltip: row.statusMessage ?? undefined }
      : { label: "待查询", className: "badge-muted" };
  }
  switch (row.status) {
    case "ready":
      return { label: "可用", className: "badge-success" };
    case "stale":
      return { label: "上次成功", className: "badge-warning", tooltip: "本次刷新失败，展示上次成功的模型清单" };
    case "failed":
      return { label: "拉取失败", className: "badge-error" };
    case "missing":
      return { label: "目录缺失", className: "badge-warning", tooltip: "本轮上游分组目录里没有返回这个分组" };
    case "retired":
      return { label: "已下线", className: "badge-muted", tooltip: "该分组已从上游目录下线，仅保留历史记录" };
    default:
      return { label: "待查询", className: "badge-muted" };
  }
}

/** 覆盖补齐状态：none/planned/created/covered/failed。 */
const PROVISION_STATE_LABELS: Record<string, string> = {
  none: "未补齐",
  planned: "待补齐",
  created: "已创建",
  covered: "已覆盖",
  failed: "失败",
};

function resolveProvisionState(row: AccountTokenGroupPageRow): {
  label: string;
  className: string;
  tooltip?: string;
} | null {
  const state = String(row.provisionState || "");
  const label = PROVISION_STATE_LABELS[state];
  if (!label) return null;
  return {
    label,
    className: state === "failed" ? "badge-error" : state === "covered" ? "badge-success" : "badge-muted",
    tooltip: state === "failed" ? (row.provisionError ?? undefined) : undefined,
  };
}

type Props = {
  groupPageItems: AccountTokenGroupPageRow[];
  groupStats: AccountTokenGroupPageStats | null;
  focusGroup: { accountId: number; groupId: number; groupValue: string | null } | null;
  groupPageTotal: number | null;
  groupPagination: PaginationControls;
  groupSort: { field: GroupSortField; order: "asc" | "desc" };
  handleGroupHeaderSort: (field: string, firstOrder: "asc" | "desc") => void;
  accountGroupsLoading: boolean;
  accountGroupsRefreshing: boolean;
  hasGroupSearch: boolean;
  onReset: () => void;
};

const groupListingOrigin = (row: AccountTokenGroupPageRow) => {
  if (!row.groupId && !row.group) return null;
  return {
    scope: row.groupId ? { groupId: row.groupId } : { accountId: row.accountId, groupValue: row.group },
    accountId: row.accountId,
    upstreamSiteId: row.siteId,
  };
};

export default function AccountGroupsPanel({
  groupPageItems, groupStats, groupPageTotal, groupPagination, groupSort, handleGroupHeaderSort,
  accountGroupsLoading, accountGroupsRefreshing, hasGroupSearch, onReset, focusGroup,
}: Props) {
  const isMobile = useIsMobile();
  const listingSites = useListingSites(groupPageItems, isMobile, groupListingOrigin);
  const [groupModelsTarget, setGroupModelsTarget] = useState<GroupModelsTarget | null>(null);
  const visibleGroupRows = useMemo(
    () =>
      groupPageItems.map((row) => {
        const status = resolveGroupRowStatus(row);
        const provision = resolveProvisionState(row);
        const tokenCount = Number(row.tokenCount) || 0;
        return {
          ...row,
          key: `${row.accountId}:${row.group || "__status"}`,
          focused: focusGroup?.groupId ? focusGroup.groupId === row.groupId
            : focusGroup?.accountId === row.accountId && focusGroup.groupValue === row.group,
          accountStatus: row.accountStatus ?? "",
          groupValue: row.group || "-",
          groupName: row.group
            ? row.groupName
            : row.status === "failed"
              ? "拉取失败"
              : "未查询",
          groupDescription: row.description ?? undefined,
          rateMultiplier: row.rateMultiplier ?? null,
          errorMessage: row.statusMessage ?? undefined,
          modelCount: Number(row.modelCount) || 0,
          modelStatus: row.modelStatus ?? "pending",
          statusLabel: status.label,
          statusBadge: status.className,
          statusTooltip: status.tooltip,
          tokenCount,
          usableTokenCount: Number(row.usableTokenCount) || 0,
          tokenCountMissing: row.catalogStatus === "active" && tokenCount === 0,
          provisionLabel: provision?.label ?? null,
          provisionBadge: provision?.className ?? null,
          provisionTooltip: provision?.tooltip,
        };
      }),
    [groupPageItems, focusGroup],
  );

  return (
    <div className="card account-groups-panel" aria-busy={accountGroupsLoading || accountGroupsRefreshing}>
      <div className="account-groups-status" role="status">
        <span className="badge badge-info">服务端定时刷新</span>
        {focusGroup && (
          <button type="button" className="btn btn-link" onClick={onReset}>
            {focusGroup.groupId ? `分组 #${focusGroup.groupId}` : `账号 #${focusGroup.accountId}`} · 清除定位
          </button>
        )}
        {accountGroupsLoading || accountGroupsRefreshing ? (
          <span>{accountGroupsLoading ? "加载分组快照..." : "服务端刷新上游分组中..."}</span>
        ) : !groupStats?.lastRefreshAt ? <span>等待首次刷新</span> : null}
        {groupStats?.catalogGroupCount != null ? (
          <span title="账号分组目录里持久化的分组总数">共 {groupStats.catalogGroupCount} 个分组</span>
        ) : null}
        {(groupStats?.orphanTokenCount ?? 0) > 0 ? (
          <span
            className="badge badge-warning"
            style={{ fontSize: 11 }}
            title="这些令牌的分组不在账号分组目录里，需要到令牌页点「重新绑定」"
          >
            {groupStats?.orphanTokenCount} 个令牌的分组未绑定目录
          </span>
        ) : null}
      </div>
      {visibleGroupRows.length > 0 ? (
        isMobile ? (
          <div className="mobile-card-list">
            {visibleGroupRows.map((row) => (
              <MobileCard
                key={row.key}
                className={row.focused ? "row-focus-highlight" : undefined}
                title={row.group ? <span translate="no">{row.groupName}</span> : row.groupName}
                headerActions={(
                  <span
                    className={`badge ${row.statusBadge}`}
                    style={{ fontSize: 10 }}
                    data-tooltip={row.statusTooltip}
                  >
                    {row.statusLabel}
                  </span>
                )}
              >
                <MobileField label="分组值" value={<span translate="no">{row.groupValue}</span>} />
                {row.groupDescription ? (
                  <MobileField
                    label="分组描述"
                    stacked
                    value={<span translate="no">{row.groupDescription}</span>}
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
                <MobileField
                  label="令牌数"
                  value={(
                    <span>
                      {row.tokenCountMissing ? (
                        <span
                          className="badge badge-warning"
                          style={{ fontSize: 11 }}
                          data-tooltip="该分组在目录中可用，但账号下没有令牌绑定它"
                        >
                          0 个
                        </span>
                      ) : (
                        <span style={{ fontVariantNumeric: "tabular-nums" }}>{row.tokenCount} 个</span>
                      )}
                      {row.tokenCount > 0 ? (
                        <span style={{ marginLeft: 6, fontSize: 11, color: "var(--color-text-muted)" }}>
                          可用 {row.usableTokenCount}
                        </span>
                      ) : null}
                    </span>
                  )}
                />
                {listingSites(row)}
                {row.provisionLabel ? (
                  <MobileField
                    label="补齐状态"
                    value={(
                      <span
                        className={`badge ${row.provisionBadge ?? "badge-muted"}`}
                        style={{ fontSize: 11 }}
                        data-tooltip={row.provisionTooltip}
                      >
                        {row.provisionLabel}
                      </span>
                    )}
                  />
                ) : null}
                <MobileField label="账号" value={<span translate="no">{row.accountName} (#{row.accountId})</span>} />
                <MobileField
                  label="站点"
                  value={
                    <SiteBadgeLink
                      siteId={row.siteId}
                      siteName={row.siteName}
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
          <div className="group-table-scroll">
          <table className="data-table group-results-table" style={{ tableLayout: "auto" }}>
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
                <th title="绑定到该分组的令牌数与其中可用数">令牌数</th>
                <th>自营站点</th>
                <th title="该分组的令牌补齐进度">补齐状态</th>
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
                  className={`animate-slide-up stagger-${Math.min(index + 1, 5)}${row.focused ? " row-focus-highlight" : ""}`}
                >
                  <td>
                    <div style={{ fontWeight: 600 }}>
                      <span translate="no">{row.accountName}</span>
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
                      badgeStyle={{ fontSize: 11 }}
                    />
                  </td>
                  <td style={{ color: "var(--color-text-primary)" }}>
                    <div translate={row.group ? "no" : undefined} style={{ fontWeight: 600 }}>{row.groupName}</div>
                  </td>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                    <span translate="no">{row.groupValue}</span>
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
                        translate="no"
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
                  <td style={{ fontVariantNumeric: "tabular-nums" }}>
                    {row.tokenCountMissing ? (
                      <span
                        className="badge badge-warning"
                        style={{ fontSize: 11 }}
                        data-tooltip="该分组在目录中可用，但账号下没有令牌绑定它"
                      >
                        0 个
                      </span>
                    ) : (
                      <span title={row.tokenCount > 0 ? `其中可用 ${row.usableTokenCount} 个` : "没有令牌绑定该分组"}>
                        {row.tokenCount} 个
                      </span>
                    )}
                    {row.tokenCount > 0 ? (
                      <div style={{ marginTop: 2, fontSize: 11, color: "var(--color-text-muted)" }}>
                        可用 {row.usableTokenCount}
                      </div>
                    ) : null}
                  </td>
                  {listingSites(row)}
                  <td>
                    {row.provisionLabel ? (
                      <span
                        className={`badge ${row.provisionBadge ?? "badge-muted"}`}
                        style={{ fontSize: 11 }}
                        data-tooltip={row.provisionTooltip}
                      >
                        {row.provisionLabel}
                      </span>
                    ) : (
                      <span style={{ color: "var(--color-text-muted)" }}>-</span>
                    )}
                  </td>
                  <td>
                    <span
                      className={`badge ${row.statusBadge}`}
                      style={{ fontSize: 11 }}
                      data-tooltip={row.statusTooltip || row.errorMessage || undefined}
                    >
                      {row.statusLabel}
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
          </div>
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
                : groupPageTotal !== null
                  ? "暂无可用分组"
                  : "正在加载分组快照"}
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
              onClick={onReset}
            >
              重置筛选
            </button>
          )}
        </div>
      )}
      {groupPageTotal !== null && groupPageTotal > 0 && (
        <PaginationBar
          page={groupPagination.page}
          pageSize={groupPagination.pageSize}
          total={groupPageTotal}
          onPageChange={groupPagination.setPage}
          onPageSizeChange={groupPagination.setPageSize}
          disabled={accountGroupsLoading}
        />
      )}
      <GroupModelsModal target={groupModelsTarget} onClose={() => setGroupModelsTarget(null)} />
    </div>
  );
}
