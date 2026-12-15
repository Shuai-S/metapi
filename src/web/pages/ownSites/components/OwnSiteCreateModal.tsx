import { useEffect, useState } from 'react';
import CenteredModal from '../../../components/CenteredModal.js';
import ModernSelect from '../../../components/ModernSelect.js';
import { formFieldLabelStyle, formInputStyle } from '../../../components/formStyles.js';
import { tr } from '../../../i18n.js';

export type OwnSiteCreateInput = {
  name: string;
  url: string;
  platform?: string;
};

type OwnSiteCreateModalProps = {
  open: boolean;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: OwnSiteCreateInput) => void;
};

const PLATFORM_OPTIONS = [
  { value: 'auto', label: '自动检测', description: '按站点地址自动识别平台。' },
  { value: 'new-api', label: 'new-api', description: 'new-api 部署，渠道以「渠道」为单位。' },
  { value: 'sub2api', label: 'sub2api', description: 'sub2api 部署，上游口径的「渠道」其实是账号类型。' },
];

/** 新建自营站点：只填名称、地址与平台，管理凭据在列表里单独配置。 */
export default function OwnSiteCreateModal({ open, saving, error, onClose, onSubmit }: OwnSiteCreateModalProps) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [platform, setPlatform] = useState('auto');

  useEffect(() => {
    if (!open) return;
    setName('');
    setUrl('');
    setPlatform('auto');
  }, [open]);

  const trimmedName = name.trim();
  const trimmedUrl = url.trim();
  const canSubmit = trimmedName.length > 0 && trimmedUrl.length > 0 && !saving;

  const submit = () => {
    if (!canSubmit) return;
    onSubmit({
      name: trimmedName,
      url: trimmedUrl,
      platform: platform === 'auto' ? undefined : platform,
    });
  };

  return (
    <CenteredModal
      open={open}
      onClose={onClose}
      title={tr('新建自营站点')}
      maxWidth={560}
      footer={(
        <div style={{ display: 'flex', width: '100%', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            {tr('取消')}
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={!canSubmit}>
            {saving ? tr('创建中…') : tr('创建站点')}
          </button>
        </div>
      )}
    >
      <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
        <div>
          <label htmlFor="own-site-name" style={formFieldLabelStyle}>
            {tr('站点名称')}
          </label>
          <input
            id="own-site-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={tr('例如 自营站 A')}
            style={formInputStyle}
            aria-label={tr('站点名称')}
          />
        </div>
        <div>
          <label htmlFor="own-site-url" style={formFieldLabelStyle}>
            {tr('站点地址')}
          </label>
          <input
            id="own-site-url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com"
            style={formInputStyle}
            aria-label={tr('站点地址')}
          />
        </div>
        <div>
          <label style={formFieldLabelStyle}>{tr('平台')}</label>
          <ModernSelect
            value={platform}
            onChange={setPlatform}
            options={PLATFORM_OPTIONS}
            aria-label={tr('平台')}
          />
          <div style={{ marginTop: 'var(--space-1)', fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}>
            {tr('自营站点只保存渠道快照，不参与上游代理、签到与巡检。')}
          </div>
        </div>
        {error ? <div className="alert alert-error">{error}</div> : null}
      </div>
    </CenteredModal>
  );
}
