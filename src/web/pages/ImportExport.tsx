import { CheckCircle, CloudUpload, Download, Upload } from 'lucide-react';
import PageHeader from '../components/PageHeader.js';
import { formInputStyle } from '../components/formStyles.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { showOperationResult } from './helpers/operationFeedback.js';
import { buildImportSuccessMessage, parseImportSummary, type BackupType } from './settings/backupSummary.js';
import { SettingsCard } from './settings/SettingsControls.js';
import WebdavSettingsSection from './settings/WebdavSettingsSection.js';
import { useToast } from '../components/Toast.js';
import { tr } from '../i18n.js';

function downloadJsonFile(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function ImportExport() {
  const toast = useToast();
  const [exportingType, setExportingType] = useState<BackupType | ''>('');
  const [importing, setImporting] = useState(false);
  const [importData, setImportData] = useState('');
  const [selectedFileName, setSelectedFileName] = useState('');
  const sourceRevision = useRef(0);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const summary = useMemo(() => parseImportSummary(importData), [importData]);

  useEffect(() => () => { sourceRevision.current += 1; }, []);

  const handleExport = async (type: BackupType) => {
    setExportingType(type);
    try {
      const data = await api.exportBackup(type);
      const date = new Date().toISOString().split('T')[0];
      const fileName: Record<BackupType, string> = {
        all: `metapi-backup-${date}.json`,
        accounts: `metapi-accounts-${date}.json`,
        preferences: `metapi-preferences-${date}.json`,
      };
      downloadJsonFile(data, fileName[type]);
      toast.success('导出成功');
    } catch (err: any) {
      toast.error(err?.message || '导出失败');
    } finally {
      setExportingType('');
    }
  };

  const readFile = (file: File) => {
    const revision = ++sourceRevision.current;
    setImportData('');
    setSelectedFileName(file.name);
    if (!file.name.endsWith('.json') && file.type !== 'application/json') {
      toast.error('请选择 JSON 格式的备份文件');
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      if (revision === sourceRevision.current) setImportData(String(e.target?.result || ''));
    };
    reader.onerror = () => {
      if (revision === sourceRevision.current) toast.error('读取文件失败');
    };
    reader.readAsText(file);
  };

  const handleImportFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    readFile(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) readFile(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  };

  const handleImport = async () => {
    if (!importData.trim()) {
      toast.error('请先选择或粘贴 JSON 备份内容');
      return;
    }
    if (!summary?.valid) {
      toast.error('当前 JSON 结构无法识别');
      return;
    }
    const confirmed = typeof window === 'undefined' || typeof window.confirm !== 'function'
      ? true
      : window.confirm('导入会覆盖备份中的连接/路由/策略配置或系统设置，但会保留本机日志、公告、缓存和统计，确认继续？');
    if (!confirmed) {
      return;
    }

    setImporting(true);
    const revision = sourceRevision.current;
    try {
      const parsed = JSON.parse(importData);
      const result = await api.importBackup(parsed);
      showOperationResult(toast, result, buildImportSuccessMessage(result));
      if (revision === sourceRevision.current && (result.allImported || result.success)) {
        setImportData('');
        setSelectedFileName('');
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    } catch (err: any) {
      toast.error(err?.message || '导入失败');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="animate-fade-in">
      <PageHeader
        title={tr('导入 / 导出')}
        description="支持配置型备份、分区备份与手动恢复。"
        actions={
          <>
            <span className="badge badge-muted" style={{ fontSize: 11 }}>Schema v2.1</span>
            <span className="badge badge-warning" style={{ fontSize: 11 }}>敏感数据请离线保管</span>
          </>
        }
      />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))', gap: 16 }}>
        {/* ====== 导出区 ====== */}
        <SettingsCard
          stagger={1}
          title="导出数据"
          icon={<Upload size={18} color="var(--color-primary)" aria-hidden />}
          description="将连接、路由策略与设置导出为 JSON 文件进行备份"
        >
          <div style={{ display: 'grid', gap: 8 }}>
            <button
              onClick={() => handleExport('all')}
              disabled={!!exportingType}
              className="btn btn-primary"
              style={{ justifyContent: 'space-between' }}
            >
              <span>导出全部（连接 + 路由 + 策略 + 设置）</span>
              {exportingType === 'all' ? <span className="spinner spinner-sm" style={{ borderTopColor: 'white', borderColor: 'rgba(255,255,255,0.3)' }} /> : null}
            </button>
            <button
              onClick={() => handleExport('accounts')}
              disabled={!!exportingType}
              className="btn btn-ghost"
              style={{ border: '1px solid var(--color-border)', justifyContent: 'space-between' }}
            >
              <span>仅导出连接与路由策略</span>
              {exportingType === 'accounts' ? <span className="spinner spinner-sm" /> : null}
            </button>
            <button
              onClick={() => handleExport('preferences')}
              disabled={!!exportingType}
              className="btn btn-ghost"
              style={{ border: '1px solid var(--color-border)', justifyContent: 'space-between' }}
            >
              <span>仅导出系统设置</span>
              {exportingType === 'preferences' ? <span className="spinner spinner-sm" /> : null}
            </button>
          </div>
        </SettingsCard>

        {/* ====== 导入区 ====== */}
        <SettingsCard
          stagger={2}
          title="导入数据"
          icon={<Download size={18} color="var(--color-primary)" aria-hidden />}
          description="从备份文件恢复数据"
        >
          <div style={{ display: 'grid', gap: 12 }}>
            {/* ---- 拖拽上传区 ---- */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportFile}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              aria-label={selectedFileName ? `重新选择备份文件：${selectedFileName}` : '选择 JSON 备份文件'}
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onClick={() => fileInputRef.current?.click()}
              style={{
                width: '100%',
                minWidth: 0,
                font: 'inherit',
                border: `2px dashed ${dragOver ? 'var(--color-primary)' : 'var(--color-border)'}`,
                borderRadius: 'var(--radius-md)',
                padding: '28px 20px',
                textAlign: 'center',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                background: dragOver ? 'var(--color-primary-light)' : 'var(--color-bg)',
              }}
            >
              {selectedFileName ? (
                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <CheckCircle size={32} color="var(--color-success)" aria-hidden />
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                    {selectedFileName}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    点击重新选择文件
                  </span>
                </span>
              ) : (
                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <CloudUpload size={36} color={dragOver ? 'var(--color-primary)' : 'var(--color-text-muted)'} aria-hidden />
                  <span style={{ fontSize: 13, fontWeight: 600, color: dragOver ? 'var(--color-primary)' : 'var(--color-text-secondary)' }}>
                    {dragOver ? '松开以导入文件' : '拖拽 JSON 备份文件到此处'}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    或 <span style={{ color: 'var(--color-primary)', fontWeight: 500 }}>点击选择文件</span>
                  </span>
                </span>
              )}
            </button>

            {/* ---- 数据预览 ---- */}
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: 6 }}>数据预览</div>
              <textarea
                aria-label="数据预览"
                value={importData}
                onChange={(e) => {
                  sourceRevision.current += 1;
                  setSelectedFileName('');
                  if (fileInputRef.current) fileInputRef.current.value = '';
                  setImportData(e.target.value);
                }}
                placeholder="粘贴 JSON 数据或通过上面的拖拽区域导入..."
                style={{
                  ...formInputStyle,
                  minHeight: 100,
                  resize: 'vertical',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                  padding: '10px 12px',
                }}
              />
            </div>

            {/* ---- 解析摘要 ---- */}
            {summary ? (
              <div
                style={{
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${summary.valid
                    ? 'color-mix(in srgb, var(--color-success) 35%, transparent)'
                    : 'color-mix(in srgb, var(--color-danger) 35%, transparent)'}`,
                  background: summary.valid
                    ? 'color-mix(in srgb, var(--color-success) 10%, transparent)'
                    : 'color-mix(in srgb, var(--color-danger) 10%, transparent)',
                  color: summary.valid ? 'var(--color-success)' : 'var(--color-danger)',
                  padding: '10px 12px',
                  fontSize: 12,
                  lineHeight: 1.6,
                }}
              >
                {summary.valid ? (
                  <>
                    <div>结构有效，版本：{summary.version}，时间：{summary.timestampLabel}</div>
                    <div>包含分区：{summary.hasAccounts ? '连接与路由策略' : ''}{summary.hasAccounts && summary.hasPreferences ? ' + ' : ''}{summary.hasPreferences ? '系统设置' : ''}</div>
                    {summary.isAllApiHubV2 ? (
                      <>
                        <div>检测到 ALL-API-Hub V2 兼容备份：将离线迁移可用连接。</div>
                        <div>
                          统计：账号 {summary.accountsCount} / 书签 {summary.bookmarksCount} / 独立 API 凭据 {summary.profilesCount}
                        </div>
                        {summary.ignoredSections.length ? (
                          <div>不会原生导入：{summary.ignoredSections.join('、')}</div>
                        ) : null}
                      </>
                    ) : null}
                    {(summary.sitesCount
                      || summary.accountsCount
                      || summary.tokensCount
                      || summary.routesCount
                      || summary.channelsCount
                      || summary.siteDisabledModelsCount
                      || summary.manualModelsCount
                      || summary.downstreamApiKeysCount
                      || summary.settingsCount) ? (
                      <div>
                        统计：站点 {summary.sitesCount} / 账号 {summary.accountsCount} / 令牌 {summary.tokensCount} / 路由 {summary.routesCount} / 通道 {summary.channelsCount} / 站点禁用模型 {summary.siteDisabledModelsCount} / 手工模型 {summary.manualModelsCount} / 下游 Key {summary.downstreamApiKeysCount} / 设置 {summary.settingsCount}
                      </div>
                    ) : null}
                    {summary.hasLegacyData ? <div>检测到兼容结构：将按兼容模式导入。</div> : null}
                  </>
                ) : (
                  <div>JSON 可解析，但结构不受支持。</div>
                )}
              </div>
            ) : null}

            {/* ---- 操作按钮 ---- */}
            <button
              onClick={handleImport}
              disabled={importing || !summary?.valid}
              className="btn btn-primary"
              style={{ width: '100%', padding: '10px 0', fontSize: 14, fontWeight: 600, borderRadius: 'var(--radius-sm)' }}
            >
              {importing ? <><span className="spinner spinner-sm" style={{ borderTopColor: 'white', borderColor: 'rgba(255,255,255,0.3)' }} /> 导入中...</> : '导入'}
            </button>
          </div>
        </SettingsCard>
      </div>

      <WebdavSettingsSection />

      <div className="card animate-slide-up stagger-4" style={{ marginTop: 14, padding: 16 }}>
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 8 }}>注意事项</div>
        <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.75 }}>
          <div>1. 导入连接分区会覆盖备份中的站点、账号、令牌、路由、禁用模型、手工模型和下游 Key 配置。</div>
          <div>2. 覆盖备份中的连接/路由/策略配置，但会保留本机日志、公告、缓存和统计。</div>
          <div>3. 为避免锁死管理界面，管理员登录令牌（`auth_token`）不会从备份导入。</div>
          <div>4. 建议先导出一份"全部备份"再执行导入操作。</div>
        </div>
      </div>
    </div>
  );
}
