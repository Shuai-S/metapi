import type { AccountTokenSyncStatus } from '../../api.js';
import { formatDateTimeLocal } from '../helpers/checkinLogTime.js';

export type TokenSyncBadgeModel = {
  status: AccountTokenSyncStatus;
  label: string;
  className: string;
  tooltip: string;
};

export type TokenSyncFields = {
  lastSyncStatus?: string | null;
  lastSyncReason?: string | null;
  lastSyncMessage?: string | null;
  lastSyncAt?: string | null;
  lastSyncTokenTotal?: number;
  lastSyncMaskedPending?: number;
};

function normalizeSyncStatus(value: unknown): AccountTokenSyncStatus {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'synced' || raw === 'skipped' || raw === 'failed' || raw === 'never') return raw;
  return 'never';
}

function pickSyncReason(fields: TokenSyncFields, fallback: string): string {
  const message = typeof fields.lastSyncMessage === 'string' ? fields.lastSyncMessage.trim() : '';
  if (message) return message;
  const reason = typeof fields.lastSyncReason === 'string' ? fields.lastSyncReason.trim() : '';
  return reason || fallback;
}

/**
 * 最近一次令牌同步结果的展示映射：failed 红色 ⚠、skipped 黄色、never 灰色「未同步」、
 * synced 有脱敏待补全时提示「N 条脱敏」，其余 synced 显示绿色「已同步」。
 */
export function buildTokenSyncBadge(token: TokenSyncFields | null | undefined): TokenSyncBadgeModel {
  const fields = token ?? {};
  const status = normalizeSyncStatus(fields.lastSyncStatus);
  const time = fields.lastSyncAt ? formatDateTimeLocal(fields.lastSyncAt) : '时间未知';

  if (status === 'failed') {
    return {
      status,
      label: '⚠',
      className: 'badge-error',
      tooltip: `同步失败：${pickSyncReason(fields, '未知原因')} · ${time}`,
    };
  }
  if (status === 'skipped') {
    return {
      status,
      label: '跳过',
      className: 'badge-warning',
      tooltip: `同步跳过：${pickSyncReason(fields, '当前账号不满足同步条件')} · ${time}`,
    };
  }
  if (status === 'synced') {
    const maskedPending = Number(fields.lastSyncMaskedPending) || 0;
    const total = Number(fields.lastSyncTokenTotal) || 0;
    if (maskedPending > 0) {
      return {
        status,
        label: `${maskedPending} 条脱敏`,
        className: 'badge-warning',
        tooltip: `上游返回了 ${maskedPending} 条脱敏令牌：请重新登录该账号后重新同步，再补全明文令牌 · ${time}`,
      };
    }
    return {
      status,
      label: '已同步',
      className: 'badge-success',
      tooltip: `最近同步成功：${total} 条令牌 · ${time}`,
    };
  }
  return {
    status: 'never',
    label: '未同步',
    className: 'badge-muted',
    tooltip: '后台还没有同步过该账号的令牌',
  };
}