// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { buttonByText, renderPage } from '../../test-utils/renderer.js';
import OwnSites from './OwnSites.js';

const { getSites, putCredential, deleteCredential, syncSite, verifyCredential } = vi.hoisted(() => ({
  getSites: vi.fn(),
  putCredential: vi.fn(),
  deleteCredential: vi.fn(),
  syncSite: vi.fn(),
  verifyCredential: vi.fn(),
}));

vi.mock('../../api.js', () => ({
  api: {
    getSiteChannelSites: getSites,
    putSiteChannelCredential: putCredential,
    deleteSiteChannelCredential: deleteCredential,
    verifySiteChannelCredential: verifyCredential,
    syncSiteChannelSite: syncSite,
  },
}));

const sites = [
  {
    siteId: 1,
    name: '主站',
    url: 'https://a.example.com',
    platform: 'new-api',
    credential: {
      authKind: 'new-api-pat',
      secretMasked: 'pat-****',
      capabilities: { accountsRead: null, usersRead: true, channelsRead: true },
      capabilityCheckedAt: '2026-12-15T08:00:00Z',
      status: 'verified',
      lastVerifiedAt: '2026-12-15T08:00:00Z',
      lastError: null,
    },
    channelCount: 12,
    linkCount: 9,
    suggestedCount: 2,
    missingCount: 1,
    lastSyncedAt: '2026-12-15T09:00:00Z',
  },
  {
    siteId: 2,
    name: '子站',
    url: 'https://b.example.com',
    platform: 'sub2api',
    credential: {
      authKind: 'sub2api-admin-key',
      secretMasked: 'adm-****',
      capabilities: { accountsRead: true, usersRead: true, channelsRead: false },
      capabilityCheckedAt: '2026-12-15T08:10:00Z',
      status: 'verified',
      lastVerifiedAt: null,
      lastError: null,
    },
    channelCount: 3,
    linkCount: 1,
    suggestedCount: 0,
    missingCount: 2,
    lastSyncedAt: null,
  },
  {
    siteId: 3,
    name: '新站',
    url: 'https://c.example.com',
    platform: 'new-api',
    credential: null,
    channelCount: 0,
    linkCount: 0,
    suggestedCount: 0,
    missingCount: 0,
    lastSyncedAt: null,
  },
];

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function optionWithText(root: HTMLElement, text: string): HTMLElement {
  const option = Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'))
    .find((item) => (item.textContent ?? '').includes(text));
  if (!option) throw new Error('找不到选项：' + text);
  return option;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('innerWidth', 1440);
  getSites.mockResolvedValue(sites);
  putCredential.mockResolvedValue({});
  deleteCredential.mockResolvedValue({ success: true });
  syncSite.mockResolvedValue({
    created: 3,
    updated: 1,
    missing: 2,
    links: { linked: 4, suggested: 2, orphaned: 1 },
  });
  verifyCredential.mockResolvedValue({});
});

it('桌面表格展示凭据状态与实测权限徽章', async () => {
  const page = await renderPage(<OwnSites />, '/own-sites');
  expect(page.querySelector('table')).not.toBeNull();
  const text = page.textContent ?? '';
  expect(text).toContain('主站');
  expect(text).toContain('子站');
  expect(text).toContain('已验证');
  expect(text).toContain('未配置');
  expect(text).toContain('权限充足');
  expect(text).toContain('权限受限');
  expect(text).not.toContain('全文权限');
  // 权限长句与错误信息进 title，避免把表格列撑宽。
  const hint = page.querySelector('[title*="账号读取"]');
  expect(hint).not.toBeNull();
  expect(text).toContain('—');
});

it('配置凭据弹窗提交凭据类型与密钥', async () => {
  const page = await renderPage(<OwnSites />, '/own-sites');
  await act(async () => {
    (page.querySelector('[data-testid="own-site-row-menu-3"] button') as HTMLButtonElement).click();
  });
  await act(async () => {
    buttonByText(document.body, '配置凭据').click();
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog?.textContent).toContain('配置管理凭据');
  const trigger = dialog?.querySelector<HTMLButtonElement>('button[aria-label="凭据类型"]');
  expect(trigger).toBeTruthy();
  await act(async () => trigger?.click());
  await act(async () => {
    optionWithText(trigger?.parentElement as HTMLElement, 'sub2api admin key').click();
  });
  expect(dialog?.textContent).toContain('权限由服务端实测');
  const secret = dialog?.querySelector<HTMLInputElement>('input[type="password"]');
  expect(secret).toBeTruthy();
  await act(async () => setInputValue(secret as HTMLInputElement, 'admin-key-123'));
  await act(async () => {
    buttonByText(dialog as HTMLElement, '保存凭据').click();
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(putCredential).toHaveBeenCalledWith(3, { authKind: 'sub2api-admin-key', secret: 'admin-key-123' });
  expect(getSites).toHaveBeenCalledTimes(2);
});

it('立即同步展示结果并刷新站点列表', async () => {
  const page = await renderPage(<OwnSites />, '/own-sites');
  await act(async () => {
    buttonByText(page, '立即同步').click();
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(syncSite).toHaveBeenCalledWith(1);
  expect(document.body.textContent).toContain('同步完成');
  expect(getSites).toHaveBeenCalledTimes(2);
});

it('删除凭据需要二次确认', async () => {
  const page = await renderPage(<OwnSites />, '/own-sites');
  await act(async () => {
    (page.querySelector('[data-testid="own-site-row-menu-1"] button') as HTMLButtonElement).click();
  });
  await act(async () => {
    buttonByText(document.body, '删除凭据').click();
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain('删除后该站点将无法同步渠道');
  await act(async () => {
    buttonByText(dialog as HTMLElement, '删除凭据').click();
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(deleteCredential).toHaveBeenCalledWith(1);
});

it('没有站点时展示添加引导', async () => {
  getSites.mockResolvedValue([]);
  const page = await renderPage(<OwnSites />, '/own-sites');
  expect(page.querySelector('table')).toBeNull();
  expect(page.textContent).toContain('点击右上角「新建自营站点」添加站点');
  expect(buttonByText(page, '新建自营站点')).toBeTruthy();
});

it('手机端使用卡片展示站点', async () => {
  vi.stubGlobal('innerWidth', 360);
  const page = await renderPage(<OwnSites />, '/own-sites');
  expect(page.querySelector('table')).toBeNull();
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(3);
  expect(page.textContent).toContain('权限受限');
});
