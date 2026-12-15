import { useEffect, useRef, useState } from 'react';
import type { ListingInventoryQuery, ListingLink, ListingToken } from '../../../../shared/siteListings.js';
import { api, type SiteChannelRow } from '../../../api.js';
import { PaginationBar } from '../../../components/PaginationBar.js';
import { formInputStyle } from '../../../components/formStyles.js';
import { useAsyncResource } from '../../../components/useAsyncResource.js';
import { useToast } from '../../../components/Toast.js';
import { tr } from '../../../i18n.js';
import { SourcePath } from './ResourceFields.js';
import { entityKindLabel, safeUpstreamUrl, sensitiveSearch } from './siteChannelLabels.js';

type Props = { row: SiteChannelRow; siteName: string; onChanged: () => void };
type Selection = { kind: 'register'; token: ListingToken } | { kind: 'release'; token: ListingLink };

function tokenPath(item: ListingToken) {
  return `${item.upstreamSiteName} #${item.upstreamSiteId} / ${item.accountName} #${item.accountId} / ${item.groupName || item.groupValue || tr('未绑定')} / ${item.tokenName} #${item.tokenId}`;
}

function TokenPicker({ siteId, onPick }: { siteId: number; onPick: (item: ListingToken) => void }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  type SourceScope = Pick<ListingInventoryQuery, 'upstreamSiteId' | 'accountId' | 'groupId' | 'groupValue'>;
  const [scope, setScope] = useState<SourceScope>({});
  const narrow = (next: SourceScope) => {
    setScope(next);
    setPage(1);
    setQuery('');
  };
  const rejected = sensitiveSearch(query);
  const { data, loading, error, reload } = useAsyncResource((signal) => api.getListingInventory({
    siteId, ...scope, q: query.trim() || undefined, page, pageSize: 10,
  }, { signal }), { autoLoad: false, enabled: !rejected });
  useEffect(() => { void reload(); }, [query, page, scope, reload]);
  return (
    <div className="resource-section">
      <label>{tr('搜索上游站点、账号、分组或令牌名')}
        <input type="search" autoComplete="off" style={formInputStyle} maxLength={100} value={query} aria-label={tr('搜索上游令牌')} onChange={(event) => {
          setQuery(event.target.value); setPage(1);
        }} />
      </label>
      <div className="resource-line resource-meta">
        {tr('点站点、账号或分组名称缩小范围，再选择具体令牌。')}
        {!!Object.keys(scope).length && <button type="button" className="btn btn-link btn-compact" onClick={() => narrow({})}>{tr('清除范围')}</button>}
      </div>
      {rejected ? <span className="resource-warning">{tr('请勿搜索明文 Key')}</span>
        : loading ? <span>{tr('加载令牌…')}</span>
        : error ? <button type="button" className="btn btn-link" onClick={() => void reload()}>{tr('加载失败，重试')}</button>
        : data && <>
          {data.items.map((item) => <div className="resource-choice" key={item.tokenId}>
            <div>
              <button type="button" className="btn btn-link btn-compact" onClick={() => narrow({ upstreamSiteId: item.upstreamSiteId })}>{item.upstreamSiteName} #{item.upstreamSiteId}</button> /{' '}
              <button type="button" className="btn btn-link btn-compact" onClick={() => narrow({ accountId: item.accountId })}>{item.accountName} #{item.accountId}</button> /{' '}
              <button type="button" className="btn btn-link btn-compact" onClick={() => narrow(item.groupId ? { accountId: item.accountId, groupId: item.groupId } : { accountId: item.accountId, groupValue: item.groupValue ?? '' })}>
                {item.groupName || item.groupValue || tr('未绑定')}
              </button> / {item.tokenName} #{item.tokenId}
              <div className="resource-meta">{safeUpstreamUrl(item.upstreamUrl) || tr('地址未知')}
              {item.positions.length > 0 && ` · ${tr('本站已有记录')} ${item.positions.length}`}
              {!item.usable && ` · ${tr('令牌不可用')}`}</div></div>
            <button type="button" className="btn btn-ghost btn-compact" disabled={item.evidence === 'pending'} onClick={() => onPick(item)}>{tr('选择')}</button>
          </div>)}
          {!data.items.length && <span>{tr('暂无匹配的令牌')}</span>}
          <PaginationBar page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} labelPrefix={tr('令牌')} />
        </>}
    </div>
  );
}

export default function SourceRegistration({ row, siteName, onChanged }: Props) {
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const canRegister = row.syncState === 'present' && !row.sources.length && !row.isMultiKey
    && (row.entityKind === 'channel' || row.accountType === 'apikey');
  const submit = async () => {
    if (!selection || busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      if (selection.kind === 'release') {
        await api.releaseListing(selection.token.id);
        toast.success(tr('已解除人工登记，远端配置未改变'));
      } else {
        const { tokenId, tokenRevision } = selection.token;
        await api.registerListing({ siteChannelId: row.id, tokenId, tokenRevision });
        toast.success(tr('已登记来源，当前 Key 未核验'));
      }
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tr('保存失败，请刷新核对'));
    } finally {
      busy.current = false;
      setSaving(false);
      setSelection(null);
      setPicking(false);
    }
  };
  return (
    <section className="resource-section">
      <strong>{tr('上游来源 / Key')}</strong>
      {!row.sources.length && <span className="resource-meta">{tr('来源未确认')}</span>}
      {row.sources.map((item) => (
        <div key={item.id} className="resource-choice">
          <SourcePath source={item} detailed />
          {item.source === 'manual' && !selection && <button type="button" className="btn btn-link-danger btn-compact"
            onClick={() => setSelection({ kind: 'release', token: item })}>{tr('解除登记')}</button>}
        </div>
      ))}
      {selection ? <div className="resource-section">
        <strong>{siteName} #{row.siteId} · {entityKindLabel(row.entityKind)} #{row.externalId} · {row.name}</strong>
        <span>{tokenPath(selection.token)} · {tr('令牌版本')} {selection.token.tokenRevision}</span>
        <span className="resource-warning">{tr('仅变更本地人工登记，不修改远端配置或开关，不代表当前 Key 已核验。')}</span>
        <div className="resource-line">
          <button type="button" className="btn btn-primary" disabled={saving} onClick={submit}>
            {selection.kind === 'release' ? tr('确认解除登记') : tr('确认登记')}</button>
          <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => setSelection(null)}>{tr('取消')}</button>
        </div>
      </div> : canRegister && <>
        <div><button type="button" className="btn btn-ghost btn-compact" onClick={() => setPicking(!picking)}>
          {picking ? tr('取消选择') : tr('登记来源')}</button></div>
        {picking && <TokenPicker siteId={row.siteId} onPick={(token) => setSelection({ kind: 'register', token })} />}
      </>}
    </section>
  );
}
