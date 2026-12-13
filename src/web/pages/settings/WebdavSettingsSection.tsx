import { useEffect, useState, type CSSProperties } from 'react';
import { Cloud } from 'lucide-react';
import { api } from '../../api.js';
import { formInputStyle } from '../../components/formStyles.js';
import ModernSelect from '../../components/ModernSelect.js';
import { useToast } from '../../components/Toast.js';
import { showOperationResult } from '../helpers/operationFeedback.js';
import { buildImportSuccessMessage, type BackupType } from './backupSummary.js';
import { SettingsCard, SettingsSaveButton } from './SettingsControls.js';

type WebdavPayload = Parameters<typeof api.saveBackupWebdavConfig>[0];

type WebdavConfigForm = {
  enabled: boolean;
  fileUrl: string;
  username: string;
  password: string;
  exportType: BackupType;
  autoSyncEnabled: boolean;
  autoSyncCron: string;
  hasPassword: boolean;
  passwordMasked: string;
};

type WebdavSyncState = {
  lastSyncAt: string | null;
  lastError: string | null;
};

const DEFAULT_WEBDAV_CONFIG: WebdavConfigForm = {
  enabled: false,
  fileUrl: '',
  username: '',
  password: '',
  exportType: 'all',
  autoSyncEnabled: false,
  autoSyncCron: '0 */6 * * *',
  hasPassword: false,
  passwordMasked: '',
};

const WEBDAV_EXPORT_TYPE_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'accounts', label: '连接与路由策略' },
  { value: 'preferences', label: '系统设置' },
] as const;

const webdavToggleStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 13,
  cursor: 'pointer',
};

function buildWebdavForm(config: Partial<WebdavConfigForm>): WebdavConfigForm {
  return {
    enabled: config.enabled === true,
    fileUrl: String(config.fileUrl || ''),
    username: String(config.username || ''),
    password: '',
    exportType: config.exportType === 'accounts' || config.exportType === 'preferences' ? config.exportType : 'all',
    autoSyncEnabled: config.autoSyncEnabled === true,
    autoSyncCron: String(config.autoSyncCron || DEFAULT_WEBDAV_CONFIG.autoSyncCron),
    hasPassword: config.hasPassword === true,
    passwordMasked: String(config.passwordMasked || ''),
  };
}

export default function WebdavSettingsSection() {
  const toast = useToast();
  const [webdavConfig, setWebdavConfig] = useState<WebdavConfigForm>(DEFAULT_WEBDAV_CONFIG);
  const [savedWebdavConfig, setSavedWebdavConfig] = useState(DEFAULT_WEBDAV_CONFIG);
  const [webdavState, setWebdavState] = useState<WebdavSyncState>({ lastSyncAt: null, lastError: null });
  const [webdavSaving, setWebdavSaving] = useState(false);
  const [webdavAction, setWebdavAction] = useState<'export' | 'import' | ''>('');
  const [clearWebdavPassword, setClearWebdavPassword] = useState(false);

  const applyWebdavResponse = (result: any) => {
    const config = result?.config;
    if (config) {
      const form = buildWebdavForm(config);
      setWebdavConfig(form);
      setSavedWebdavConfig(form);
      setClearWebdavPassword(false);
    }
    const state = result?.state || result;
    setWebdavState((prev) => ({
      lastSyncAt: typeof state?.lastSyncAt === 'string' ? state.lastSyncAt : prev.lastSyncAt,
      lastError: typeof state?.lastError === 'string'
        ? state.lastError
        : (state?.lastError === null ? null : prev.lastError),
    }));
  };

  const webdavConfigDirty = (
    webdavConfig.enabled !== savedWebdavConfig.enabled
    || webdavConfig.fileUrl !== savedWebdavConfig.fileUrl
    || webdavConfig.username !== savedWebdavConfig.username
    || webdavConfig.exportType !== savedWebdavConfig.exportType
    || webdavConfig.autoSyncEnabled !== savedWebdavConfig.autoSyncEnabled
    || webdavConfig.autoSyncCron !== savedWebdavConfig.autoSyncCron
    || webdavConfig.hasPassword !== savedWebdavConfig.hasPassword
    || webdavConfig.password.trim().length > 0
    || clearWebdavPassword
  );

  useEffect(() => {
    let alive = true;
    void api.getBackupWebdavConfig()
      .then((result: any) => {
        if (!alive) return;
        applyWebdavResponse(result);
      })
      .catch((err: any) => {
        if (!alive) return;
        toast.error(err?.message || '加载 WebDAV 配置失败');
      });
    return () => {
      alive = false;
    };
  }, [toast]);

  const handleSaveWebdavConfig = async () => {
    setWebdavSaving(true);
    try {
      const nextPassword = webdavConfig.password.trim();
      const payload: WebdavPayload = {
        enabled: webdavConfig.enabled,
        fileUrl: webdavConfig.fileUrl,
        username: webdavConfig.username,
        exportType: webdavConfig.exportType,
        autoSyncEnabled: webdavConfig.autoSyncEnabled,
        autoSyncCron: webdavConfig.autoSyncCron,
      };
      if (nextPassword) {
        payload.password = webdavConfig.password;
      } else if (clearWebdavPassword) {
        payload.clearPassword = true;
      }
      const result = await api.saveBackupWebdavConfig(payload);
      applyWebdavResponse(result);
      toast.success('WebDAV 配置已保存');
    } catch (err: any) {
      toast.error(err?.message || '保存 WebDAV 配置失败');
    } finally {
      setWebdavSaving(false);
    }
  };

  const handleExportToWebdav = async () => {
    setWebdavAction('export');
    try {
      const result = await api.exportBackupToWebdav(webdavConfig.exportType);
      applyWebdavResponse(result);
      toast.success(`已导出到 WebDAV：${result?.fileUrl || webdavConfig.fileUrl}`);
    } catch (err: any) {
      toast.error(err?.message || '导出到 WebDAV 失败');
    } finally {
      setWebdavAction('');
    }
  };

  const handleImportFromWebdav = async () => {
    const confirmed = typeof window === 'undefined' || typeof window.confirm !== 'function'
      ? true
      : window.confirm('从 WebDAV 导入会覆盖备份中的连接/路由/策略配置或系统设置，但会保留本机日志、公告、缓存和统计，确认继续？');
    if (!confirmed) return;
    setWebdavAction('import');
    try {
      const result = await api.importBackupFromWebdav();
      applyWebdavResponse(result);
      showOperationResult(toast, result, buildImportSuccessMessage(result));
    } catch (err: any) {
      toast.error(err?.message || '从 WebDAV 导入失败');
    } finally {
      setWebdavAction('');
    }
  };

  return (
    <SettingsCard
      stagger={3}
      title="WebDAV 同步"
      icon={<Cloud size={18} color="var(--color-primary)" aria-hidden />}
      description="支持手动推送、手动拉取，以及定时自动导出到 WebDAV。"
      style={{ marginTop: 16 }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '16px 20px' }}>
        <div style={{ gridColumn: '1 / -1' }}>
          <div className="field-label">文件 URL</div>
          <input
            aria-label="文件 URL"
            value={webdavConfig.fileUrl}
            onChange={(e) => setWebdavConfig((prev) => ({ ...prev, fileUrl: e.target.value }))}
            placeholder="https://dav.example.com/backups/metapi.json"
            style={formInputStyle}
          />
        </div>
        <div>
          <div className="field-label">用户名</div>
          <input
            aria-label="用户名"
            value={webdavConfig.username}
            onChange={(e) => setWebdavConfig((prev) => ({ ...prev, username: e.target.value }))}
            placeholder="可留空"
            style={formInputStyle}
          />
        </div>
        <div>
          <div className="field-label">密码</div>
          <input
            aria-label="密码"
            type="password"
            value={webdavConfig.password}
            onChange={(e) => {
              const nextPassword = e.target.value;
              setWebdavConfig((prev) => ({ ...prev, password: nextPassword }));
              if (nextPassword.trim()) {
                setClearWebdavPassword(false);
              }
            }}
            placeholder={clearWebdavPassword
              ? '保存后将清空已存密码'
              : (webdavConfig.hasPassword ? `已保存 ${webdavConfig.passwordMasked}，留空则保持不变` : '请输入密码')}
            disabled={clearWebdavPassword}
            style={formInputStyle}
          />
          {webdavConfig.hasPassword ? (
            <label style={{ ...webdavToggleStyle, marginTop: 8, fontSize: 12, color: 'var(--color-text-secondary)' }}>
              <input
                type="checkbox"
                checked={clearWebdavPassword}
                onChange={(e) => {
                  const checked = e.target.checked === true;
                  setClearWebdavPassword(checked);
                  if (checked) {
                    setWebdavConfig((prev) => ({ ...prev, password: '' }));
                  }
                }}
                style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--color-primary)' }}
              />
              清空已保存密码
            </label>
          ) : null}
        </div>
        <div>
          <div className="field-label">导出分区</div>
          <ModernSelect
            value={webdavConfig.exportType}
            onChange={(value) => setWebdavConfig((prev) => ({ ...prev, exportType: value as BackupType }))}
            options={[...WEBDAV_EXPORT_TYPE_OPTIONS]}
          />
        </div>
        <div>
          <div className="field-label">自动同步 Cron</div>
          <input
            aria-label="自动同步 Cron"
            value={webdavConfig.autoSyncCron}
            onChange={(e) => setWebdavConfig((prev) => ({ ...prev, autoSyncCron: e.target.value }))}
            placeholder="0 */6 * * *"
            style={{ ...formInputStyle, fontFamily: 'var(--font-mono)' }}
          />
        </div>
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 16 }}>
        <label
          style={{
            ...webdavToggleStyle,
            color: webdavConfig.enabled ? 'var(--color-primary)' : 'var(--color-text-secondary)',
          }}
        >
          <input
            type="checkbox"
            checked={webdavConfig.enabled}
            onChange={(e) => setWebdavConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
            style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--color-primary)' }}
          />
          启用 WebDAV
        </label>
        <label
          style={{
            ...webdavToggleStyle,
            color: webdavConfig.autoSyncEnabled ? 'var(--color-primary)' : 'var(--color-text-secondary)',
          }}
        >
          <input
            type="checkbox"
            checked={webdavConfig.autoSyncEnabled}
            onChange={(e) => setWebdavConfig((prev) => ({ ...prev, autoSyncEnabled: e.target.checked }))}
            style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--color-primary)' }}
          />
          自动同步
        </label>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
        <SettingsSaveButton onClick={handleSaveWebdavConfig} saving={webdavSaving}>保存 WebDAV 配置</SettingsSaveButton>
        <button
          onClick={handleExportToWebdav}
          disabled={webdavAction !== '' || webdavSaving || webdavConfigDirty}
          className="btn btn-ghost"
          style={{ border: '1px solid var(--color-border)' }}
        >
          {webdavAction === 'export' ? '导出中...' : '立即导出到 WebDAV'}
        </button>
        <button
          onClick={handleImportFromWebdav}
          disabled={webdavAction !== '' || webdavSaving || webdavConfigDirty}
          className="btn btn-ghost"
          style={{ border: '1px solid var(--color-border)' }}
        >
          {webdavAction === 'import' ? '拉取中...' : '从 WebDAV 拉取'}
        </button>
      </div>

      {webdavConfigDirty ? (
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--color-warning)' }}>
          当前 WebDAV 配置有未保存改动，请先保存后再执行导入或导出。
        </div>
      ) : null}

      <div style={{ marginTop: 12, fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.7 }}>
        <div>上次同步：{webdavState.lastSyncAt ? new Date(webdavState.lastSyncAt).toLocaleString() : '尚未同步'}</div>
        <div>最近错误：{webdavState.lastError || '无'}</div>
      </div>
    </SettingsCard>
  );
}
