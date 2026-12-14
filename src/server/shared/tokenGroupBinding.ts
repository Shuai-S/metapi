import type { ApiTokenGroupInfo } from '../services/platforms/base.js';

/**
 * 令牌分组 → 分组目录的绑定解析（唯一入口）。
 *
 * 设计约束（docs/plans/token-group-catalog-design.md §3.2/§3.3）
 * - I3：令牌上的分组只是「绑定引用」，解析不到目录行就是 orphan，绝不因此新建目录行。
 * - 目录是唯一真值来源；这里的函数只读目录行，不做任何写入。
 */

export const TOKEN_GROUP_BINDING_STATUSES = ['bound', 'retired', 'orphan', 'unbound'] as const;
export type TokenGroupBindingStatus = (typeof TOKEN_GROUP_BINDING_STATUSES)[number];

/** 目录里参与绑定判定的最小字段集。 */
export type TokenGroupCatalogBindingRow = {
  id: number;
  groupValue: string;
  status: string;
};

export type TokenGroupBindingResolution = {
  groupRefId: number | null;
  bindingStatus: TokenGroupBindingStatus;
  /** 命中的目录行；未命中为 null。 */
  row: TokenGroupCatalogBindingRow | null;
};

/** 绑定键归一：去空白、忽略大小写。落库仍保留上游原文。 */
export function normalizeTokenGroupValue(raw: string | null | undefined): string {
  return String(raw ?? '').trim().toLowerCase();
}

/** 令牌的分组是否为空（空表示刻意不绑定，不参与补齐）。 */
export function isBlankTokenGroup(raw: string | null | undefined): boolean {
  return normalizeTokenGroupValue(raw) === '';
}

/**
 * 解析令牌分组到目录行：
 * - 空分组 → unbound
 * - 命中 active → bound
 * - 命中 missing/retired → retired（保留引用，供页面提示「分组已下线」）
 * - 未命中 → orphan（历史分组，需人工重绑或等目录恢复）
 */
export function resolveTokenGroupBinding(
  rawGroupValue: string | null | undefined,
  catalogRows: readonly TokenGroupCatalogBindingRow[],
): TokenGroupBindingResolution {
  const key = normalizeTokenGroupValue(rawGroupValue);
  if (!key) {
    return { groupRefId: null, bindingStatus: 'unbound', row: null };
  }
  const matched = catalogRows.find((row) => normalizeTokenGroupValue(row.groupValue) === key) ?? null;
  if (!matched) {
    return { groupRefId: null, bindingStatus: 'orphan', row: null };
  }
  const usable = matched.status === 'active';
  return {
    groupRefId: matched.id,
    bindingStatus: usable ? 'bound' : 'retired',
    row: matched,
  };
}

/** 绑定是否可用于刷新目标与补齐（只有 bound 参与）。 */
export function isTokenGroupBindingUsable(status: string | null | undefined): boolean {
  return status === 'bound';
}

/**
 * 把绑定结果回写给 `account_tokens` 需要的字段；供落库层直接展开。
 */
export function toTokenBindingColumns(resolution: TokenGroupBindingResolution): {
  groupRefId: number | null;
  bindingStatus: TokenGroupBindingStatus;
} {
  return { groupRefId: resolution.groupRefId, bindingStatus: resolution.bindingStatus };
}

/** 目录行转成绑定判定用的最小行（避免调用方重复映射）。 */
export function toCatalogBindingRows(
  rows: readonly { id: number; groupValue: string; status: string }[],
): TokenGroupCatalogBindingRow[] {
  return rows.map((row) => ({ id: row.id, groupValue: row.groupValue, status: row.status }));
}

/** 供补齐逻辑使用：目录行对应的显示名（空名退 group_value）。 */
export function resolveCatalogGroupDisplayName(row: { name?: string | null; groupValue: string }): string {
  const name = String(row.name ?? '').trim();
  return name || String(row.groupValue ?? '').trim();
}

/** 上游分组明细 → 目录候选值（去空、去重，保持原顺序）。 */
export function uniqueGroupValues(groups: readonly ApiTokenGroupInfo[]): string[] {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const group of groups) {
    const value = String(group?.value ?? '').trim();
    if (!value) continue;
    const key = normalizeTokenGroupValue(value);
    if (seen.has(key)) continue;
    seen.add(key);
    values.push(value);
  }
  return values;
}
