// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { buttonByText, enclosingGrid, renderPage, resizeViewport } from '../test-utils/renderer.js';
import { api } from '../api.js';
import ImportExport from './ImportExport.js';
import NotificationSettings from './NotificationSettings.js';
import Settings from './Settings.js';

vi.mock('../api.js', () => ({
  api: {
    getAuthInfo: async () => ({ masked: 'sk-****' }),
    getRuntimeSettings: async () => ({ checkinCron: '0 8 * * *', webhookEnabled: true, barkEnabled: true }),
    updateRuntimeSettings: vi.fn(async () => ({ success: true })),
    getBackupWebdavConfig: async () => ({ config: {} }),
    getRuntimeDatabaseConfig: async () => ({ active: { dialect: 'postgres' } }),
    getBrandList: async () => ({ brands: [] }),
    getModelTokenCandidates: async () => ({ models: {} }),
    getUpdateCenterStatus: async () => ({ supported: false, config: { enabled: false, autoCheck: false, channel: 'stable' } }),
  },
}));

it('窄屏将签到方式、Cron 和数据库连接字段从多列收为一列', async () => {
  const page = await renderPage(<Settings />);
  const schedule = enclosingGrid(buttonByText(page, '测试一次签到'));
  const cron = enclosingGrid(page.querySelector('input[value="0 8 * * *"]')!);
  const database = enclosingGrid(page.querySelector('input[placeholder="Host (required)"]')!);
  const columns = () => [schedule, cron, database].map((grid) => grid.style.gridTemplateColumns);
  expect(columns()).toEqual(['180px 180px auto', '1fr 1fr', '1fr 1fr 1fr']);

  await resizeViewport(390);
  expect(columns()).toEqual(['1fr', '1fr', '1fr']);
});

it('定时任务只保存自身字段，不带入代理、路由等设置', async () => {
  const page = await renderPage(<Settings />);
  await act(async () => buttonByText(page, '保存定时任务').click());
  expect(api.updateRuntimeSettings).toHaveBeenCalledWith({
    checkinCron: '0 8 * * *',
    checkinScheduleMode: 'cron',
    checkinIntervalHours: 6,
    balanceRefreshCron: '0 * * * *',
    accountTokenGroupRefreshIntervalMinutes: 60,
    accountTokenModelRefreshIntervalMinutes: 60,
    logCleanupCron: '0 6 * * *',
    logCleanupUsageLogsEnabled: false,
    logCleanupProgramLogsEnabled: false,
    logCleanupRetentionDays: 30,
  });
});

it('窄屏可以聚焦原生文件选择按钮，WebDAV 操作不依赖本地备份', async () => {
  const page = await renderPage(<ImportExport />);
  await resizeViewport(320);
  const picker = page.querySelector<HTMLButtonElement>('button[aria-label="选择 JSON 备份文件"]')!;
  const file = page.querySelector<HTMLInputElement>('input[type="file"]')!;
  const click = vi.spyOn(file, 'click');
  picker.focus();
  expect(document.activeElement).toBe(picker);
  picker.click();
  expect(click).toHaveBeenCalledTimes(1);
  expect(buttonByText(page, '导入').disabled).toBe(true);
  expect(buttonByText(page, '保存 WebDAV 配置').disabled).toBe(false);
  expect(buttonByText(page, '从 WebDAV 拉取').disabled).toBe(false);
  expect(buttonByText(page, '立即导出到 WebDAV').disabled).toBe(false);
});

it('窄屏通知操作可用，单独切换 Webhook 不会禁用 Bark', async () => {
  const page = await renderPage(<NotificationSettings />);
  await resizeViewport(320);
  const actions = page.querySelector('.page-header .page-actions')!;
  expect(buttonByText(actions, '发送测试通知').disabled).toBe(false);
  expect(buttonByText(actions, '保存通知设置').disabled).toBe(false);
  const toggle = Array.from(page.querySelectorAll('label')).find((item) => item.textContent?.includes('启用 Webhook'))!;
  const webhook = page.querySelector<HTMLInputElement>('input[placeholder*="your-webhook-url"]')!;
  const bark = page.querySelector<HTMLInputElement>('input[placeholder*="api.day.app"]')!;
  expect(webhook.disabled).toBe(false);
  await act(async () => toggle.click());
  expect(webhook.disabled).toBe(true);
  expect(bark.disabled).toBe(false);
});
