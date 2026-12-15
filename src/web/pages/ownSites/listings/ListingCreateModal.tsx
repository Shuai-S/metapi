import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ListingCreate, ListingInventoryRow, ListingPreview, ListingResult } from '../../../../shared/siteListings.js';
import { api } from '../../../api.js';
import CenteredModal from '../../../components/CenteredModal.js';
import ModernSelect from '../../../components/ModernSelect.js';
import { formFieldLabelStyle, formInputStyle } from '../../../components/formStyles.js';
import { tr } from '../../../i18n.js';
import { safeUpstreamUrl, sensitiveSearch } from '../components/siteChannelLabels.js';
import ListingPreviewDetails from './ListingPreviewDetails.js';
import type { ListingPlatform } from './listingPlatforms.js';

type Props = {
  siteId: number;
  row: ListingInventoryRow;
  platform: ListingPlatform;
  onClose: () => void;
  onResult: (result: ListingResult) => void;
};

export function modelReference(row: ListingInventoryRow) {
  if (row.modelSource === 'unknown' || !row.models.length) return tr('模型待刷新 · 仅供参考');
  return row.modelSource === 'token' ? tr('令牌目录 · 仅供参考') : tr('分组推算 · 仅供参考');
}

/** 组和模型只取本次输入，不从来源组或目录自动补齐。 */
function buildAction(form: FormData, { siteId, row, platform }: Props): ListingCreate {
  const name = String(form.get('name') || '').trim();
  const protocol = String(form.get('protocol') || '');
  const groups = [...new Set(String(form.get('groups') || '').split(/[,，]/).map((x) => x.trim()).filter(Boolean))];
  if (!name || sensitiveSearch(name) || !platform.options.some((item) => item.value === protocol)) {
    throw new Error(tr('请填写资源名称并选择协议，勿输入密钥。'));
  }
  if (!groups.length || groups.length > 100 || groups.some(sensitiveSearch)) {
    throw new Error(tr('请明确指定 1–100 个本站投放组，勿输入密钥。'));
  }
  if (platform.account && groups.some((g) => !/^[1-9]\d*$/.test(g) || !Number.isSafeInteger(Number(g)))) {
    throw new Error(tr('sub2api 投放组必须是本站的正整数 ID。'));
  }
  const models = new Set<string>();
  const mapping = new Map<string, string>();
  for (const line of String(form.get('models') || '').split(/[,，\n]/)) {
    if (!line.trim()) continue;
    const [model, target = model, ...rest] = line.split('=').map((part) => part.trim());
    if (!model || !target || rest.length || models.has(model) || /[*?]/.test(line)
      || sensitiveSearch(model) || sensitiveSearch(target)) {
      throw new Error(tr('模型名需唯一，映射请用「对外模型=上游模型」，勿输入通配符或密钥。'));
    }
    models.add(model);
    if (model !== target) mapping.set(model, target);
  }
  if (!models.size || models.size > 500 || [...mapping.values()].some((target) => mapping.has(target))) {
    throw new Error(tr('请指定 1–500 个模型，不支持链式或循环映射。'));
  }
  return {
    action: 'create', siteId, tokenId: row.tokenId, tokenRevision: row.tokenRevision,
    name, groups, models: [...models],
    ...(mapping.size ? { mapping: Object.fromEntries(mapping) } : {}),
    priority: Number(form.get('priority')),
    ...(platform.account
      ? { platform: protocol, concurrency: Number(form.get('concurrency')) }
      : { channelType: Number(protocol), weight: Number(form.get('weight')) }),
  };
}

export default function ListingCreateModal(props: Props) {
  const { siteId, row, platform, onClose, onResult } = props;
  const [protocol, setProtocol] = useState('');
  const [modelText, setModelText] = useState('');
  const [preview, setPreview] = useState<ListingPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitted = useRef(false);
  const expires = preview ? Date.parse(preview.expiresAt) : 0;
  useEffect(() => {
    if (!preview) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [preview, expires]);

  const requestPreview = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || preview) return;
    setError('');
    let input: ListingCreate;
    try {
      input = buildAction(new FormData(event.currentTarget), props);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('请检查投放配置。'));
      return;
    }
    setBusy(true);
    try {
      const plan = await api.previewListing(input);
      const { action } = plan;
      if (action.action !== 'create' || action.siteId !== siteId || action.tokenId !== row.tokenId
        || action.tokenRevision !== row.tokenRevision || !plan.planId || !plan.baseUrl
        || action.platform !== input.platform || action.channelType !== input.channelType
        || safeUpstreamUrl(plan.baseUrl) !== plan.baseUrl.replace(/\/+$/, '')
        || safeUpstreamUrl(plan.baseUrl) !== safeUpstreamUrl(row.upstreamUrl)
        || !plan.groups.length || !plan.models.length || !Number.isFinite(Date.parse(plan.expiresAt))) {
        setError(tr('预览与所选目标、令牌或地址不一致，或配置不完整。请刷新库存后核对。'));
        return;
      }
      setConfirmed(false);
      setExpired(Date.parse(plan.expiresAt) <= Date.now());
      setPreview(plan);
    } catch {
      setError(tr('无法生成预览，请核对管理权限、令牌状态、投放组和模型范围后刷新库存。'));
    } finally {
      setBusy(false);
    }
  };

  const execute = async () => {
    if (!preview || !confirmed || submitted.current || expired || Date.now() >= expires) return;
    submitted.current = true;
    setBusy(true);
    let result: ListingResult;
    try {
      result = await api.executeListing(preview.planId);
    } catch {
      result = { status: 'pending', message: tr('未收到执行回执，请先对账，勿重复创建。') };
    }
    onResult(result);
  };

  const modelEntries = modelText.split(/[,，\n]/).map((entry) => entry.trim()).filter(Boolean);
  return (
    <CenteredModal
      open
      maxWidth={650}
      showCloseButton={!busy}
      onClose={onClose}
      title={(preview ? tr('确认上架') : tr('新增上架')) + ' · ' + platform.resource}
      bodyStyle={{ display: 'grid', gap: 'var(--space-3)', overflowWrap: 'anywhere' }}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{tr('取消')}</button>
          {preview ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setPreview(null)} disabled={busy}>{tr('返回修改')}</button>
              <button type="button" className="btn btn-primary" onClick={execute} disabled={!confirmed || busy || expired}>
                {busy ? tr('执行中…') : tr('确认执行上架')}
              </button>
            </>
          ) : (
            <button type="submit" form="listing-create" className="btn btn-primary" disabled={busy}>
              {busy ? tr('预览中…') : tr('预览新增')}
            </button>
          )}
        </>
      )}
    >
      <div>{row.upstreamSiteName} / {row.accountName} / <strong>{row.tokenName} #{row.tokenId}</strong> · v{row.tokenRevision}</div>
      <div className="alert alert-warning">{tr('无投放记录不代表本站未配置，新增可能重复。')}{platform.effect}</div>
      {preview && (
        <>
          <ListingPreviewDetails preview={preview} />
          {expired ? <div role="alert">{tr('预览已过期，请返回修改后重新预览。')}</div> : (
            <label>
              <input type="checkbox" checked={confirmed} disabled={busy} onChange={(e) => setConfirmed(e.target.checked)} />
              {tr('我已核对目标站点、地址、组和模型，接受重复风险，确认')}
              {platform.account ? tr('立即投放此账号。') : tr('创建此停用渠道。')}
            </label>
          )}
        </>
      )}
      <form id="listing-create" hidden={!!preview} onSubmit={requestPreview}>
        <fieldset disabled={busy || !!preview} style={{ display: 'grid', gap: 10, padding: 0, border: 0, minWidth: 0 }}>
          <div>{tr('目标站点')} #{siteId} · {tr('上游 API 地址')}：{safeUpstreamUrl(row.upstreamUrl)}</div>
          <label style={formFieldLabelStyle}>{tr('资源名称')}
            <input name="name" style={formInputStyle} required maxLength={100} />
          </label>
          <div>
            <span style={formFieldLabelStyle}>{platform.protocol}</span>
            <input type="hidden" name="protocol" value={protocol} />
            <ModernSelect value={protocol} onChange={setProtocol} options={platform.options} aria-label={platform.protocol}
              emptyLabel={tr('请选择')} disabled={busy || !!preview} />
          </div>
          <label style={formFieldLabelStyle}>{platform.groups} · {tr('多个用逗号分隔，不沿用上游组')}
            <input name="groups" style={formInputStyle} required />
          </label>
          <div>{modelReference(row)}</div>
          {row.models.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, maxHeight: 130, overflow: 'auto' }}>
              {row.models.map((model) => (
                <label key={model}>
                  <input type="checkbox" checked={modelEntries.includes(model)} onChange={(e) => setModelText(
                    (e.target.checked ? [...modelEntries, model] : modelEntries.filter((entry) => entry !== model)).join('\n'),
                  )} /> {model}
                </label>
              ))}
            </div>
          )}
          <label style={formFieldLabelStyle}>{tr('模型范围 · 每行一个模型或「对外模型=上游模型」')}
            <textarea name="models" style={formInputStyle} required rows={3} value={modelText} onChange={(e) => setModelText(e.target.value)} />
          </label>
          <small>{platform.account
            ? tr('sub2api 将所选模型写入账号映射；未指定别名时同名映射。账号目录仅供参考。')
            : tr('new-api 使用对外模型名作为渠道模型，按显式映射请求上游。')}</small>
          <div style={{ display: 'flex', gap: 12 }}>
            <label style={formFieldLabelStyle}>{tr('优先级')}
              <input name="priority" type="number" min={0} max={1000000} defaultValue={0} style={formInputStyle} required />
            </label>
            <label style={formFieldLabelStyle}>{platform.account ? tr('并发') : tr('权重')}
              <input name={platform.account ? 'concurrency' : 'weight'} type="number" max={10000} required
                min={platform.account ? 1 : 0} defaultValue={platform.account ? 1 : 0} style={formInputStyle} />
            </label>
          </div>
        </fieldset>
      </form>
      {error && <div role="alert" className="alert alert-error">{error}</div>}
    </CenteredModal>
  );
}
