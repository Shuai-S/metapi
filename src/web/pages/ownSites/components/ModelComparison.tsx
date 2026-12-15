import { useState } from 'react';
import type { ListingComparison } from '../../../../shared/siteListings.js';
import type { SiteChannelRow } from '../../../api.js';
import ModernSelect from '../../../components/ModernSelect.js';
import { formInputStyle } from '../../../components/formStyles.js';
import { tr } from '../../../i18n.js';
import { CopyName } from './ResourceFields.js';
import { formatSyncTime, modelCountLabel } from './siteChannelLabels.js';

function differenceLabel(item: ListingComparison): string {
  if (item.modelSource === 'unknown' || item.stale) return tr('目录待刷新');
  const review = item.rows.filter((row) => row.status === 'review').length;
  const unknown = item.rows.filter((row) => row.status === 'unknown').length;
  const matched = item.rows.filter((row) => row.status === 'matched').length;
  return [`${item.upstreamModels.length}`, `${tr('待查')} ${review}`, `${tr('可补')} ${item.extra.length}`,
    `${tr('匹配')} ${matched}`, unknown ? `${tr('无法确定')} ${unknown}` : ''].filter(Boolean).join(' · ');
}

export function comparisonSummary(row: SiteChannelRow): string {
  const current = row.comparisons.filter((item) => !item.stale);
  if (row.isMultiKey) return `${modelCountLabel(row)} · ${tr('位置覆盖未知')}`;
  if (current.length !== 1 || row.modelsError) return modelCountLabel(row);
  return `${modelCountLabel(row)} / ${differenceLabel(current[0])} · ${tr('参考')}`;
}

const categories = { matched: '一致', review: '本站待查', extra: '上游可补', excluded: '策略排除', unknown: '无法确定' };
type Category = keyof typeof categories;
type Difference = { local?: string; target?: string | null; upstream?: string; status: Category };

function ModelName({ name }: { name?: string | null }) {
  return name ? <>{name} <CopyName value={name} label={`${tr('复制模型')} ${name}`} /></> : <>—</>;
}

function Comparison({ item }: { item: ListingComparison }) {
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const source = item.modelSource === 'token' ? tr('逐令牌发现') : item.modelSource === 'group' ? tr('分组推算') : tr('目录待刷新');
  const directory = new Set(item.upstreamModels);
  const rows: Difference[] = [
    ...item.rows.map((row) => ({ ...row, upstream: row.target && directory.has(row.target) ? row.target : undefined })),
    ...item.extra.map((upstream) => ({ upstream, status: 'extra' as const })),
    ...item.excluded.map((upstream) => ({ upstream, status: 'excluded' as const })),
  ];
  const visible = rows.filter((row) => (!category || row.status === category)
    && [row.local, row.target, row.upstream].some((name) => name?.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <section className="resource-section">
      <strong>{item.source === 'manual' ? tr('与人工登记 Key 对比') : tr('与投放时 Key 对比')} · {item.tokenName} #{item.tokenId} · {tr('仅供参考')}</strong>
      <div className="resource-meta">{source} · {formatSyncTime(item.checkedAt)} · {tr('上游')} {differenceLabel(item)}</div>
      {item.note && <div className="resource-warning">{item.note}</div>}
      <div className="resource-line">
        <div className="resource-select"><ModernSelect aria-label={tr('对比分类')} value={category} onChange={setCategory}
          options={[{ value: '', label: tr('全部') }, ...Object.entries(categories).map(([value, label]) => ({ value, label: tr(label) }))]} /></div>
        <input type="search" style={{ ...formInputStyle, flex: '1 1 180px' }} aria-label={tr('搜索模型')} placeholder={tr('搜索模型')} value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="table-container">
        <table className="data-table resource-differences">
          <thead><tr><th>{tr('本站对外模型')}</th><th>{tr('实际请求上游模型')}</th><th>{tr('Key 目录')}</th><th>{tr('结论')}</th></tr></thead>
          <tbody>{visible.map(({ local, target, upstream, status }) => (
            <tr key={`${status}:${local ?? upstream}`}>
              <td><ModelName name={local} /></td><td>{target || '—'}</td>
              <td>{local ? upstream || '—' : <ModelName name={upstream} />}</td>
              <td>{status === 'matched' && local !== target ? tr('映射一致') : tr(categories[status])}</td>
            </tr>
          ))}</tbody>
        </table>
        {!visible.length && <p>{tr('暂无匹配的模型')}</p>}
      </div>
    </section>
  );
}

export default function ModelComparison({ row }: { row: SiteChannelRow }) {
  return (
    <section className="resource-section">
      <strong>{tr('模型对比')} · {modelCountLabel(row)} · {formatSyncTime(row.entityKind === 'account' ? row.modelsFetchedAt : row.lastSeenAt)}</strong>
      {row.entityKind === 'account' && <span className="resource-meta">{tr('账号目录可能包含平台默认模型，不代表实际白名单。')}</span>}
      {row.modelsError && <span className="resource-warning">{tr('模型同步失败，已有目录待刷新。')}</span>}
      {row.isMultiKey && <span className="resource-warning">{tr('多 Key 位置覆盖未知，请在原站按位置核对。')}</span>}
      {!row.comparisons.length || row.isMultiKey ? (
        <div className="resource-line">{row.models.length ? row.models.map((name) => (
          <span key={name}><ModelName name={name} /></span>
        )) : tr('暂无可见模型')}</div>
      ) : row.comparisons.map((item, index) => <Comparison key={`${item.tokenId}:${index}`} item={item} />)}
    </section>
  );
}
