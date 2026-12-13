import { useState } from 'react';
import { api, type RuntimeSettingsPayload } from '../../api.js';
import ModernSelect from '../../components/ModernSelect.js';
import { formInputStyle } from '../../components/formStyles.js';
import { useToast } from '../../components/Toast.js';
import { showOperationResult } from '../helpers/operationFeedback.js';
import { SettingsCard, SettingsSaveButton } from './SettingsControls.js';

const CHECKIN_SCHEDULE_MODE_OPTIONS = [
  { value: 'cron', label: 'Cron' },
  { value: 'interval', label: '间隔签到' },
] as const;
const CHECKIN_INTERVAL_OPTIONS = Array.from({ length: 24 }, (_, index) => {
  const hour = index + 1;
  return {
    value: String(hour),
    label: `${hour} 小时`,
  };
});

const REFRESH_INTERVAL_MIN = 5;
const REFRESH_INTERVAL_MAX = 24 * 60;
const REFRESH_INTERVAL_DEFAULT = 60;

function resolveRefreshIntervalMinutes(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < REFRESH_INTERVAL_MIN) return REFRESH_INTERVAL_DEFAULT;
  return Math.min(REFRESH_INTERVAL_MAX, Math.trunc(value));
}

function clampRefreshIntervalMinutes(raw: string, fallback: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(REFRESH_INTERVAL_MAX, Math.max(REFRESH_INTERVAL_MIN, Math.trunc(value)));
}

type ScheduleSettings = Required<Pick<RuntimeSettingsPayload,
  | 'checkinCron' | 'checkinScheduleMode' | 'checkinIntervalHours' | 'balanceRefreshCron'
  | 'accountTokenGroupRefreshIntervalMinutes' | 'accountTokenModelRefreshIntervalMinutes'
  | 'logCleanupCron' | 'logCleanupUsageLogsEnabled' | 'logCleanupProgramLogsEnabled' | 'logCleanupRetentionDays'
>>;

export function resolveScheduleSettings(input: Partial<ScheduleSettings>): ScheduleSettings {
  return {
    checkinCron: input.checkinCron || '0 8 * * *',
    checkinScheduleMode: input.checkinScheduleMode === 'interval' ? 'interval' : 'cron',
    checkinIntervalHours: Number(input.checkinIntervalHours) >= 1
      ? Math.min(24, Math.trunc(Number(input.checkinIntervalHours)))
      : 6,
    balanceRefreshCron: input.balanceRefreshCron || '0 * * * *',
    accountTokenGroupRefreshIntervalMinutes: resolveRefreshIntervalMinutes(input.accountTokenGroupRefreshIntervalMinutes),
    accountTokenModelRefreshIntervalMinutes: resolveRefreshIntervalMinutes(input.accountTokenModelRefreshIntervalMinutes),
    logCleanupCron: input.logCleanupCron || '0 6 * * *',
    logCleanupUsageLogsEnabled: !!input.logCleanupUsageLogsEnabled,
    logCleanupProgramLogsEnabled: !!input.logCleanupProgramLogsEnabled,
    logCleanupRetentionDays: Number(input.logCleanupRetentionDays) >= 1
      ? Math.trunc(Number(input.logCleanupRetentionDays))
      : 30,
  };
}

type ScheduleSettingsSectionProps = {
  initial: ScheduleSettings;
  isMobile: boolean;
};

export default function ScheduleSettingsSection({ initial, isMobile }: ScheduleSettingsSectionProps) {
  const toast = useToast();
  const [schedule, setSchedule] = useState(initial);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [testingCheckin, setTestingCheckin] = useState(false);

  const saveSchedule = async () => {
    setSavingSchedule(true);
    try {
      const result = await api.updateRuntimeSettings(schedule);
      showOperationResult(toast, result, '定时任务设置已保存');
    } catch (err: any) {
      toast.error(err?.message || '保存失败');
    } finally {
      setSavingSchedule(false);
    }
  };

  const triggerScheduleCheckin = async () => {
    setTestingCheckin(true);
    try {
      await api.triggerCheckinAll();
      toast.success('已开始全部签到，请稍后查看签到日志');
    } catch (err: any) {
      toast.error(err?.message || '触发签到失败');
    } finally {
      setTestingCheckin(false);
    }
  };

  return (
    <SettingsCard stagger={2} title="定时任务">
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '180px 180px auto', gap: 12, alignItems: 'end', marginBottom: 12 }}>
        <div>
          <div className="field-label">签到方式</div>
          <ModernSelect
            value={schedule.checkinScheduleMode}
            onChange={(value) => setSchedule((prev) => ({
              ...prev,
              checkinScheduleMode: value === 'interval' ? 'interval' : 'cron',
            }))}
            options={CHECKIN_SCHEDULE_MODE_OPTIONS.map((item) => ({ ...item }))}
          />
        </div>
        <div>
          <div className="field-label">签到间隔</div>
          <ModernSelect
            value={String(schedule.checkinIntervalHours)}
            onChange={(value) => setSchedule((prev) => ({
              ...prev,
              checkinIntervalHours: Math.min(24, Math.max(1, Math.trunc(Number(value) || 1))),
            }))}
            disabled={schedule.checkinScheduleMode !== 'interval'}
            options={CHECKIN_INTERVAL_OPTIONS}
          />
        </div>
        <button
          onClick={triggerScheduleCheckin}
          disabled={testingCheckin}
          className="btn btn-ghost"
          style={{ border: '1px solid var(--color-border)', whiteSpace: 'nowrap' }}
        >
          {testingCheckin ? '触发中...' : '测试一次签到'}
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
        <div>
          <div className="field-label">签到 Cron</div>
          <input
            value={schedule.checkinCron}
            onChange={(e) => setSchedule((prev) => ({ ...prev, checkinCron: e.target.value }))}
            style={{ ...formInputStyle, fontFamily: 'var(--font-mono)' }}
            disabled={schedule.checkinScheduleMode !== 'cron'}
          />
        </div>
        <div>
          <div className="field-label">余额刷新 Cron</div>
          <input
            value={schedule.balanceRefreshCron}
            onChange={(e) => setSchedule((prev) => ({ ...prev, balanceRefreshCron: e.target.value }))}
            style={{ ...formInputStyle, fontFamily: 'var(--font-mono)' }}
          />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12, marginTop: 12 }}>
        <div>
          <div className="field-label">令牌分组刷新周期（分钟）</div>
          <input
            type="number"
            min={REFRESH_INTERVAL_MIN}
            max={REFRESH_INTERVAL_MAX}
            data-testid="settings-token-group-refresh-interval"
            value={schedule.accountTokenGroupRefreshIntervalMinutes}
            onChange={(e) => setSchedule((prev) => ({
              ...prev,
              accountTokenGroupRefreshIntervalMinutes: clampRefreshIntervalMinutes(e.target.value, prev.accountTokenGroupRefreshIntervalMinutes),
            }))}
            style={formInputStyle}
          />
        </div>
        <div>
          <div className="field-label">模型目录刷新周期（分钟）</div>
          <input
            type="number"
            min={REFRESH_INTERVAL_MIN}
            max={REFRESH_INTERVAL_MAX}
            data-testid="settings-token-model-refresh-interval"
            value={schedule.accountTokenModelRefreshIntervalMinutes}
            onChange={(e) => setSchedule((prev) => ({
              ...prev,
              accountTokenModelRefreshIntervalMinutes: clampRefreshIntervalMinutes(e.target.value, prev.accountTokenModelRefreshIntervalMinutes),
            }))}
            style={formInputStyle}
          />
        </div>
      </div>
      <div
        style={{
          marginTop: 16,
          paddingTop: 16,
          borderTop: '1px solid var(--color-border-light)',
          display: 'grid',
          gap: 12,
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 13 }}>自动清理日志</div>
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 160px', gap: 12 }}>
          <div>
            <div className="field-label">清理 Cron</div>
            <input
              value={schedule.logCleanupCron}
              onChange={(e) => setSchedule((prev) => ({ ...prev, logCleanupCron: e.target.value }))}
              style={{ ...formInputStyle, fontFamily: 'var(--font-mono)' }}
            />
          </div>
          <div>
            <div className="field-label">保留天数</div>
            <input
              type="number"
              min={1}
              value={schedule.logCleanupRetentionDays}
              onChange={(e) => setSchedule((prev) => {
                const nextValue = Number(e.target.value);
                return {
                  ...prev,
                  logCleanupRetentionDays: Number.isFinite(nextValue) && nextValue >= 1
                    ? Math.trunc(nextValue)
                    : prev.logCleanupRetentionDays,
                };
              })}
              style={formInputStyle}
            />
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            <input
              type="checkbox"
              checked={schedule.logCleanupUsageLogsEnabled}
              onChange={(e) => setSchedule((prev) => ({ ...prev, logCleanupUsageLogsEnabled: e.target.checked }))}
            />
            清理使用日志
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            <input
              type="checkbox"
              checked={schedule.logCleanupProgramLogsEnabled}
              onChange={(e) => setSchedule((prev) => ({ ...prev, logCleanupProgramLogsEnabled: e.target.checked }))}
            />
            清理程序日志
          </label>
        </div>
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.6 }}>
          默认每天早上 6 点执行。按每次定时任务执行时间，清理早于“保留天数”的日志；两个选项都不勾选时不会实际删除日志。
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <SettingsSaveButton onClick={saveSchedule} saving={savingSchedule}>保存定时任务</SettingsSaveButton>
      </div>
    </SettingsCard>
  );
}
