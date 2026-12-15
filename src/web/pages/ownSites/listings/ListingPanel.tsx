import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ListingInventoryQuery, ListingInventoryRow, ListingPosition, ListingResult } from '../../../../shared/siteListings.js';
import { api } from '../../../api.js';
import { MobileCard, MobileField } from '../../../components/MobileCard.js';
import { PaginationBar } from '../../../components/PaginationBar.js';
import ResponsiveFilterPanel from '../../../components/ResponsiveFilterPanel.js';
import { formInputStyle } from '../../../components/formStyles.js';
import { useAsyncResource } from '../../../components/useAsyncResource.js';
import { useIsMobile } from '../../../components/useIsMobile.js';
import { clampPage, usePagination } from '../../../components/usePagination.js';
import { tr } from '../../../i18n.js';
import { entityKindLabel, safeUpstreamUrl, sensitiveSearch, sourceLabel } from '../components/siteChannelLabels.js';
import ListingCreateModal, { modelReference } from './ListingCreateModal.js';
import { listingPlatform } from './listingPlatforms.js';

type Props = { siteId: number; platform: string; onChanged: () => void };
type State = NonNullable<ListingInventoryQuery['state']>;
const states = {
  none: '无投放记录', enabled: '有位置开启', disabled: '全部停用', pending: '待核对',
  duplicate: '多处配置', receipt: '投放回执', manual: '人工登记',
} as const satisfies Record<State, string>;
const sourceIds = { upstreamSiteId: '上游站点', accountId: '账号', groupId: '上游分组', tokenId: '令牌' } as const;
const controls = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } as const;

function parseFilters(siteId: number, params: URLSearchParams): ListingInventoryQuery | null {
  const query: ListingInventoryQuery = { siteId };
  for (const key of Object.keys(sourceIds) as (keyof typeof sourceIds)[]) {
    if (!params.has(key)) continue;
    const id = Number(params.get(key));
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    query[key] = id;
  }
  const state = params.get('state');
  if (state && Object.hasOwn(states, state)) query.state = state as State;
  for (const key of ['groupValue', 'q', 'model'] as const) {
    const text = params.get(key);
    if (text == null) continue;
    if (sensitiveSearch(text) || (key === 'groupValue' && !query.accountId && !query.groupId)) return null;
    query[key] = text;
  }
  return query;
}

function Position({ siteId, item }: { siteId: number; item: ListingPosition }) {
  const status = { enabled: '开启', disabled: '停用', unknown: '状态未知', missing: '资源缺失' };
  const label = `${entityKindLabel(item.kind)} ${item.name} ${item.externalId ? '#' + item.externalId : ''}`;
  return (
    <div>
      {item.siteChannelId ? (
        <Link to={`/own-sites/resources?siteId=${siteId}&channelId=${item.siteChannelId}`}>{label}</Link>
      ) : label}
      {' · '}{tr(status[item.state])}
      <div><small>{item.source === 'pending' ? tr('结果待核对') : sourceLabel(item.source)}
        {item.stale && tr(' · 记录已失效，待核对')}</small></div>
    </div>
  );
}

export default function ListingPanel(props: Props) {
  const [params, setParams] = useSearchParams();
  const query = parseFilters(props.siteId, params);
  const reset = () => {
    setParams({ siteId: String(props.siteId), tab: 'listings' }, { replace: true });
  };
  if (!query) return (
    <div role="alert" className="alert alert-warning">
      {tr('来源筛选无效，请检查编号，勿输入密钥。')}
      <button type="button" className="btn btn-ghost" onClick={reset}>{tr('清空筛选')}</button>
    </div>
  );
  // 切换目标或筛选时卸载旧的预览和请求，慢响应不会带到新目标。
  return <Inventory key={`${props.platform}:${props.siteId}:${params}`} {...props} query={query} reset={reset} />;
}

function Inventory({ siteId, platform, onChanged, query, reset }: Props & { query: ListingInventoryQuery; reset: () => void }) {
  const [params, setParams] = useSearchParams();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [selected, setSelected] = useState<ListingInventoryRow | null>(null);
  const [result, setResult] = useState<(ListingResult & { tokenId: number }) | null>(null);
  const target = listingPlatform(platform);
  const { page, pageSize, setPage, setPageSize } = usePagination({ total: null });
  const { data, loading, error, reload } = useAsyncResource((signal) => (
    api.getListingInventory({ ...query, page, pageSize }, { signal })
  ));
  useEffect(() => {
    if (data && page !== clampPage(page, pageSize, data.total)) setPage(clampPage(page, pageSize, data.total));
  }, [page, pageSize, data, setPage]);

  const filter = (changes: Partial<ListingInventoryQuery>) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [key, value] of Object.entries(changes)) {
      if (value == null) next.delete(key);
      else next.set(key, String(value));
    }
    setOpen(false);
    setInvalid(false);
    setParams(next, { replace: true });
  };
  const search = (
    <form style={controls} onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const q = String(form.get('q') || '').trim();
      const model = String(form.get('model') || '').trim();
      if (sensitiveSearch(q) || sensitiveSearch(model)) {
        setInvalid(true);
        return;
      }
      filter({ q: q || undefined, model: model || undefined });
    }}>
      <input name="q" type="search" aria-label={tr('按上游来源或令牌名搜索')} defaultValue={query.q} maxLength={100}
        placeholder={tr('站点、账号、分组或令牌名')} style={{ ...formInputStyle, flex: '2 1 220px' }} />
      <input name="model" type="search" aria-label={tr('按模型搜索')} defaultValue={query.model} maxLength={100}
        placeholder={tr('模型名')} style={{ ...formInputStyle, flex: '1 1 120px' }} />
      <button type="submit" className="btn btn-primary">{tr('搜索')}</button>
      {invalid && <span role="alert">{tr('仅按名称搜索，请勿输入密钥。')}</span>}
    </form>
  );

  const renderRow = (row: ListingInventoryRow) => {
    const { upstreamSiteId, accountId, groupId, groupValue, tokenId } = row;
    const source = (
      <div>
        <button type="button" className="btn btn-link btn-compact" onClick={() => filter({ upstreamSiteId })}>
          {row.upstreamSiteName} #{upstreamSiteId}
        </button>
        <div>
          <button type="button" className="btn btn-link btn-compact" onClick={() => filter({ accountId })}>
            {row.accountName} #{accountId}
          </button> /
          <button type="button" className="btn btn-link btn-compact" onClick={() => filter(groupId
            ? { accountId, groupId, groupValue: undefined } : { accountId, groupValue: groupValue ?? '' })}>
            {row.groupName || groupValue || tr('未绑定')}{groupId ? ` #${groupId}` : ''}
          </button>
        </div>
      </div>
    );
    const token = (
      <div>
        <button type="button" className="btn btn-link btn-compact" onClick={() => filter({ tokenId })}>
          {row.tokenName} #{tokenId}
        </button>
        {!row.usable && <span className="badge badge-warning">{tr('不可用')}</span>}
      </div>
    );
    const models = row.models.length ? (
      <details>
        <summary>{modelReference(row)} ({row.models.length})</summary>
        <div style={{ maxWidth: 280, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{row.models.join('、')}</div>
      </details>
    ) : modelReference(row);
    const positions = (
      <div>
        {row.evidence === 'pending' && <strong>{tr('状态待核对')}</strong>}
        {row.evidence === 'none' && !row.positions.length && tr('无投放记录')}
        {row.positions.map((item, index) => <Position key={index} siteId={siteId} item={item} />)}
      </div>
    );
    let action = null;
    if (row.evidence === 'none' && !row.positions.length && row.usable) {
      if (!target) action = tr('该平台暂不支持新增');
      else if (!safeUpstreamUrl(row.upstreamUrl)) action = tr('请先核对上游地址');
      else if (result?.tokenId === tokenId && result.status !== 'failed') action = tr('请核对回执');
      else action = (
        <button type="button" className="btn btn-primary btn-compact" onClick={() => setSelected(row)}>
          {tr('新增上架')}
        </button>
      );
    }
    return isMobile ? (
      <MobileCard key={tokenId} title={token} footerActions={action}>
        <MobileField label={tr('上游来源')} value={source} stacked />
        <MobileField label={tr('模型')} value={models} stacked />
        <MobileField label={tr('本站位置')} value={positions} stacked />
      </MobileCard>
    ) : (
      <tr key={tokenId}>
        <td>{source}</td><td>{token}</td><td>{models}</td><td>{positions}</td><td>{action || '—'}</td>
      </tr>
    );
  };

  return (
    <section aria-label={tr('上游库存')} style={{ display: 'grid', gap: 'var(--space-3)', minWidth: 0 }}>
      <div style={controls}>
        <strong>{tr('上游库存')}</strong>
        <small>{tr('按令牌去重，含不可用项。投放记录和资源开关不能证明当前 Key 一致。')}</small>
        <button type="button" className="btn btn-ghost btn-compact" disabled={loading} onClick={() => void reload()}>
          {tr('刷新库存')}
        </button>
      </div>
      <div style={controls}>
        {([undefined, ...Object.keys(states) as State[]]).map((state) => {
          const count = !state ? data?.counts.total : state === 'manual' || state === 'receipt' ? null : data?.counts[state];
          const label = state ? tr(states[state]) : tr('全部库存');
          return (
            <button key={state || 'all'} type="button" aria-pressed={query.state === state} aria-label={label}
              className={`btn btn-compact ${query.state === state ? 'btn-primary' : 'btn-ghost'}`} onClick={() => filter({ state })}>
              {label}{count != null && ` ${count}`}
            </button>
          );
        })}
      </div>
      <ResponsiveFilterPanel isMobile={isMobile} mobileOpen={open} onMobileOpen={() => setOpen(true)}
        onMobileClose={() => setOpen(false)} mobileTitle={tr('筛选库存')} desktopContent={search} mobileContent={search} />
      <div style={controls}>
        {(Object.keys(sourceIds) as (keyof typeof sourceIds)[]).map((key) => query[key] && (
          <span className="badge badge-info" key={key}>{tr(sourceIds[key])} #{query[key]}</span>
        ))}
        {query.groupValue != null && <span className="badge badge-info">{query.groupValue || tr('未绑定')}</span>}
        {isMobile && <small>{[query.q, query.model].filter(Boolean).join(' · ')}</small>}
        <button type="button" className="btn btn-link btn-compact" onClick={reset}>{tr('清空筛选')}</button>
        <small>{tr('点击来源或令牌名筛选，点击本站位置管理具体资源。')}</small>
      </div>
      {result && (
        <div role="status" className={'alert alert-' + ({ failed: 'error', succeeded: 'success', pending: 'warning' })[result.status]}>
          {tr('令牌')} #{result.tokenId} · {tr(({ failed: '上架失败', succeeded: '创建成功', pending: '结果待核对，勿重复创建' })[result.status])}
          {result.externalId && ` · ${tr('远端 ID')} ${result.externalId}`}：{result.message}
        </div>
      )}
      {loading && <div>{tr('加载库存…')}</div>}
      {error && <div role="alert" className="alert alert-error">{tr('库存加载失败，请刷新库存。')}</div>}
      {!loading && !error && data && (
        <>
          {!data.items.length ? <div className="empty-state">{tr('没有匹配的上游令牌')}</div> : isMobile ? data.items.map(renderRow) : (
            <div className="table-container">
              <table className="data-table">
                <thead><tr>
                  <th>{tr('上游来源')}</th><th>{tr('令牌')}</th><th>{tr('模型')}</th>
                  <th>{tr('本站位置与依据')}</th><th>{tr('操作')}</th>
                </tr></thead>
                <tbody>{data.items.map(renderRow)}</tbody>
              </table>
            </div>
          )}
          <PaginationBar page={page} pageSize={pageSize} total={data.total} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </>
      )}
      {selected && target && (
        <ListingCreateModal siteId={siteId} row={selected} platform={target} onClose={() => setSelected(null)}
          onResult={(receipt) => {
            setSelected(null);
            setResult({ ...receipt, tokenId: selected.tokenId });
            void reload();
            onChanged();
          }} />
      )}
    </section>
  );
}
