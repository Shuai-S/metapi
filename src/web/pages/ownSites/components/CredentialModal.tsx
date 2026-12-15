import { useEffect, useState } from 'react';
import type { SiteChannelAuthKind, SiteChannelCredentialInput, SiteChannelSite } from '../../../api.js';
import CenteredModal from '../../../components/CenteredModal.js';
import ModernSelect from '../../../components/ModernSelect.js';
import { formFieldLabelStyle, formInputStyle } from '../../../components/formStyles.js';
import { tr } from '../../../i18n.js';

type CredentialModalProps = {
  site: SiteChannelSite | null;
  saving: boolean;
  onClose: () => void;
  onSubmit: (input: SiteChannelCredentialInput) => void;
  onRequestDelete: () => void;
};

const AUTH_KIND_OPTIONS = [
  {
    value: 'new-api-pat',
    label: 'new-api PAT',
    description: '站点为 new-api 部署时使用，只读拉取渠道与分组。',
  },
  {
    value: 'sub2api-admin-key',
    label: 'sub2api admin key',
    description: '站点为 sub2api 时使用，仅支持全文权限 admin key。',
  },
];

/** 站点管理凭据弹窗：只负责输入与脱敏展示，提交逻辑留在页面。 */
export default function CredentialModal({ site, saving, onClose, onSubmit, onRequestDelete }: CredentialModalProps) {
  const [authKind, setAuthKind] = useState<SiteChannelAuthKind>('new-api-pat');
  const [secret, setSecret] = useState('');

  useEffect(() => {
    if (!site) return;
    const current = site.credential?.authKind;
    setAuthKind(current === 'sub2api-admin-key' ? 'sub2api-admin-key' : 'new-api-pat');
    setSecret('');
  }, [site]);

  const submit = () => {
    const trimmed = secret.trim();
    if (!trimmed) return;
    onSubmit({ authKind, secret: trimmed });
  };

  const fullAccess = authKind === 'sub2api-admin-key';

  return (
    <CenteredModal
      open={site != null}
      onClose={onClose}
      title={site ? tr('配置管理凭据') + ' · ' + site.name : tr('配置管理凭据')}
      maxWidth={560}
      footer={
        <div style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
          <div>
            {site?.credential ? (
              <button type="button" className="btn btn-link-danger" onClick={onRequestDelete} disabled={saving}>
                {tr('删除凭据')}
              </button>
            ) : null}
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              {tr('取消')}
            </button>
            <button type="button" className="btn btn-primary" onClick={submit} disabled={saving || !secret.trim()}>
              {saving ? tr('保存中…') : tr('保存凭据')}
            </button>
          </div>
        </div>
      }
    >
      <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
        <div>
          <label style={formFieldLabelStyle}>{tr('凭据类型')}</label>
          <ModernSelect
            value={authKind}
            onChange={(value) => setAuthKind(value === 'sub2api-admin-key' ? 'sub2api-admin-key' : 'new-api-pat')}
            options={AUTH_KIND_OPTIONS}
            aria-label={tr('凭据类型')}
          />
        </div>
        {fullAccess ? (
          <div className="alert alert-error">
            <strong>{tr('全文权限 key')}</strong>
            <div style={{ marginTop: 'var(--space-1)' }}>
              {tr('上游未提供细粒度渠道权限，只能用 full-access admin key。该 key 可读写整个 sub2api 实例，请妥善保管。')}
            </div>
          </div>
        ) : null}
        <div>
          <label htmlFor="site-channel-credential-secret" style={formFieldLabelStyle}>
            {tr('密钥')}
          </label>
          <input
            id="site-channel-credential-secret"
            type="password"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            placeholder={site?.credential ? tr('当前 ') + site.credential.secretMasked : tr('粘贴 PAT 或 admin key')}
            style={formInputStyle}
            autoComplete="new-password"
            aria-label={tr('密钥')}
          />
          <div style={{ marginTop: 'var(--space-1)', fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}>
            {tr('密钥只保存在本地数据库，保存后立即验证并只在页面上展示脱敏值。')}
          </div>
        </div>
        {site?.credential?.lastError ? (
          <div className="alert alert-error">
            {tr('最近一次验证失败：') + site.credential.lastError}
          </div>
        ) : null}
      </div>
    </CenteredModal>
  );
}