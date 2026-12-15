import { useState } from 'react';
import type { AccountTokenCoverageSummary } from '../../api.js';

export type TokenCoverageCardProps = {
  summary: AccountTokenCoverageSummary | null;
};

type CoverageStat = {
  key: string;
  label: string;
  value: number;
  hint: string;
  className: string;
};

function buildCoverageStats(summary: AccountTokenCoverageSummary): CoverageStat[] {
  return [
    {
      key: 'covered',
      label: '已覆盖',
      value: summary.covered,
      hint: `已覆盖 ${summary.covered} / ${summary.activeGroups} 个上游可用分组`,
      className: 'badge-info',
    },
    {
      key: 'eligibleGaps',
      label: '可自动补建',
      value: summary.eligibleGaps,
      hint: '账号与站点都可用、只缺令牌：后台会继续自动补建',
      className: 'badge-warning',
    },
    {
      key: 'accountExpired',
      label: '账号过期',
      value: summary.accountExpired,
      hint: '账号登录态已过期，补建无意义，需先重新登录账号',
      className: 'badge-muted',
    },
    {
      key: 'accountDisabled',
      label: '账号禁用',
      value: summary.accountDisabled,
      hint: '账号本身已禁用，补建无意义，需先启用账号',
      className: 'badge-muted',
    },
    {
      key: 'siteDisabled',
      label: '站点停用',
      value: summary.siteDisabled,
      hint: '站点本身已停用，补建无意义，需先启用站点',
      className: 'badge-muted',
    },
    {
      key: 'missingCredential',
      label: '缺凭据',
      value: summary.missingCredential,
      hint: '账号站点可用但缺少访问令牌，补建无从下手，需先补充凭据',
      className: 'badge-muted',
    },
  ];
}

/**
 * 上游可用分组覆盖拆分：可折叠的一条说明卡片，加载失败时由父组件传 null 静默隐藏。
 */
export function TokenCoverageCard({ summary }: TokenCoverageCardProps) {
  const [collapsed, setCollapsed] = useState(false);
  if (!summary) return null;
  const stats = buildCoverageStats(summary);

  return (
    <div
      className="card"
      data-testid="token-coverage-card"
      style={{ padding: '10px 14px', marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>上游分组覆盖</span>
        <span className="badge badge-info" style={{ fontSize: 11 }}>
          已覆盖 {summary.covered} / {summary.activeGroups}
        </span>
        <span
          className="badge badge-warning"
          style={{ fontSize: 11 }}
          title="账号与站点都可用、只缺令牌：后台会继续自动补建"
        >
          可自动补建 {summary.eligibleGaps}
        </span>
        <button
          type="button"
          className="btn btn-link"
          data-testid="token-coverage-toggle"
          onClick={() => setCollapsed((current) => !current)}
          style={{ marginLeft: 'auto', fontSize: 12 }}
        >
          {collapsed ? '展开说明' : '收起说明'}
        </button>
      </div>
      {!collapsed ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {stats.map((stat) => (
              <span
                key={stat.key}
                className={`badge ${stat.className}`}
                data-testid={`token-coverage-${stat.key}`}
                title={stat.hint}
                style={{ fontSize: 11 }}
              >
                {stat.label} {stat.value}
              </span>
            ))}
          </div>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
            只有「可自动补建」是账号与站点都可用、只缺令牌，后台会继续自动补建；账号过期 / 账号禁用 / 站点停用是账号或站点本身不可用，补建无意义；缺凭据则是拿不到可用访问令牌，补建也无从下手。
          </div>
        </>
      ) : null}
    </div>
  );
}