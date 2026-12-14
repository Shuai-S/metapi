import { useEffect, useState } from 'react';
import CenteredModal from '../../components/CenteredModal.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { api, type AccountGroupModelsPageResult } from '../../api.js';

/** 要查看模型的分组：一行 = 账号 × 分组。 */
export type GroupModelsTarget = {
  accountId: number;
  accountName: string;
  groupValue: string;
  groupName: string;
  rateMultiplier: number | null;
};

export type GroupModelsModalProps = {
  target: GroupModelsTarget | null;
  onClose: () => void;
};

const STATUS_LABELS: Record<string, string> = {
  ready: '已就绪',
  stale: '上次成功结果（本次刷新失败）',
  failed: '后台拉取失败',
  unsupported: '上游未提供目录',
  pending: '后台拉取中',
};

function formatRateMultiplier(value: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  return `${Number(value.toFixed(2))}x`;
}

/**
 * 分组模型清单弹窗。数据全部来自 account_group_models（后台任务写入），
 * 打开即本地查询，不会触发任何上游请求。
 */
export default function GroupModelsModal({ target, onClose }: GroupModelsModalProps) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<AccountGroupModelsPageResult | null>(null);

  useEffect(() => {
    if (!target) return;
    setQuery('');
    setPage(1);
    setDetail(null);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      api.getAccountGroupModelsPage(target.accountId, target.groupValue, {
        page,
        pageSize,
        q: query.trim() || undefined,
      }).then((result) => {
        if (!cancelled) setDetail(result);
      }).catch(() => {
        if (!cancelled) setDetail(null);
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, query.trim() ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [target, query, page, pageSize]);

  return (
    <CenteredModal
      open={Boolean(target)}
      onClose={onClose}
      closeOnEscape
      title={`分组模型${target?.groupName ? ` · ${target.groupName}` : ''}`}
      maxWidth={640}
      bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12, overflow: 'hidden', minHeight: 0, flex: '1 1 auto' }}
    >
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="badge badge-muted" style={{ fontSize: 11 }}>
          账号 {target?.accountName || '-'}
        </span>
        <span className="badge badge-muted" style={{ fontSize: 11 }}>
          分组值 {target?.groupValue || '-'}
        </span>
        <span className="badge badge-muted" style={{ fontSize: 11 }}>
          倍率 {formatRateMultiplier(target?.rateMultiplier ?? null)}
        </span>
        <span className="badge badge-muted" style={{ fontSize: 11 }} data-testid="group-models-status">
          {STATUS_LABELS[detail?.status ?? 'pending'] ?? detail?.status}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--color-text-muted)' }}>
          共 {detail?.modelTotal ?? 0} 个模型
        </span>
      </div>
      <input
        className="input"
        type="search"
        placeholder="搜索模型名称"
        value={query}
        data-testid="group-model-search"
        onChange={(event) => {
          setQuery(event.target.value);
          setPage(1);
        }}
      />
      {/* 只有模型列表自己滚动：正文不滚、标题/搜索/分页不动，列表再用 maxHeight 限制高度。 */}
      <div style={{ flex: '1 1 auto', minHeight: 0, maxHeight: 'min(50vh, 440px)', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
        {loading ? (
          <div style={{ padding: 24, textAlign: 'center' }}><span className="spinner spinner-sm" /></div>
        ) : detail?.models.length ? (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {detail.models.map((modelName) => (
              <li
                key={modelName}
                style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)', fontFamily: 'var(--font-mono)', fontSize: 12 }}
              >
                {modelName}
              </li>
            ))}
          </ul>
        ) : (
          <div
            style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--color-text-muted)' }}
            data-testid="group-models-empty"
          >
            {query.trim()
              ? '没有匹配的模型'
              : detail?.status === 'failed'
                ? `拉取失败：${detail.errorMessage || '未知原因'}`
                : detail?.status === 'unsupported'
                  ? '上游没有提供该分组的模型目录'
                  : '后台正在拉取该分组的模型，稍后刷新即可'}
          </div>
        )}
      </div>
      {detail && detail.total > 0 ? (
        <PaginationBar
          className="token-model-pagination"
          page={detail.page}
          pageSize={detail.pageSize}
          total={detail.total}
          onPageChange={(nextPage) => setPage(nextPage)}
          onPageSizeChange={(nextPageSize) => {
            setPageSize(nextPageSize);
            setPage(1);
          }}
          disabled={loading}
        />
      ) : null}
    </CenteredModal>
  );
}
