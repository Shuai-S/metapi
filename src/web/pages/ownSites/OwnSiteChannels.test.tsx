// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { flushMicrotasks, renderPage } from '../../test-utils/renderer.js';
import OwnSiteChannels from './OwnSiteChannels.js';

const { getSites, listChannels, getChannel, syncSite, createLink, patchLink, reconcileLinks } = vi.hoisted(() => ({
  getSites: vi.fn(),
  listChannels: vi.fn(),
  getChannel: vi.fn(),
  syncSite: vi.fn(),
  createLink: vi.fn(),
  patchLink: vi.fn(),
  reconcileLinks: vi.fn(),
}));

vi.mock('../../api.js', () => ({
  api: {
    getSiteChannelSites: getSites,
    listSiteChannels: listChannels,
    getSiteChannel: getChannel,
    syncSiteChannelSite: syncSite,
    createSiteChannelLink: createLink,
    patchSiteChannelLink: patchLink,
    reconcileSiteChannelLinks: reconcileLinks,
  },
}));

const sites = [
  {
    siteId: 7,
    name: '主站',
    url: 'https://a.example.com',
    platform: 'sub2api',
    credential: {
      authKind: 'sub2api-admin-key',
      secretMasked: 'adm-****',
      status: 'verified',
      lastVerifiedAt: '2026-12-15T08:00:00Z',
      lastError: null,
    },
    channelCount: 2,
    linkCount: 2,
    suggestedCount: 1,
    missingCount: 1,
    lastSyncedAt: '2026-12-15T09:00:00Z',
  },
  {
    siteId: 9,
    name: '备站',
    url: 'https://b.example.com',
    platform: 'new-api',
    credential: null,
    channelCount: 0,
    linkCount: 0,
    suggestedCount: 0,
    missingCount: 0,
    lastSyncedAt: null,
  },
];

const rows = [
  {
    id: 11,
    externalId: 'ch-1',
    entityKind: 'channel',
    name: 'gpt-4o 渠道',
    status: 'enabled',
    groups: ['vip', 'default'],
    models: ['gpt-4o', 'gpt-4o-mini'],
    modelCount: 2,
    keyMasked: 'sk-****',
    billingMode: 'quota',
    syncState: 'present',
    missingRounds: 0,
    lastSeenAt: '2026-12-15T09:00:00Z',
    links: [
      { id: 1, tokenGroupId: 5, groupLabel: 'vip', matchSource: 'auto', status: 'active', confidence: 0.9 },
      { id: 2, tokenGroupId: 6, groupLabel: 'svip', matchSource: 'auto', status: 'suggested', confidence: 0.5 },
    ],
  },
  {
    id: 12,
    externalId: 'acct-claude',
    entityKind: 'account-type',
    name: 'claude 账号',
    status: 'disabled',
    groups: [],
    models: [],
    modelCount: 0,
    keyMasked: null,
    billingMode: null,
    syncState: 'missing',
    missingRounds: 2,
    lastSeenAt: null,
    links: [
      { id: 3, tokenGroupId: 8, groupLabel: 'legacy', matchSource: 'auto', status: 'orphan', confidence: 0.2 },
    ],
  },
];

const detail = {
  ...rows[0],
  raw: { channel_id: 11, name: 'gpt-4o 渠道' },
  pricing: { model: 'gpt-4o', input: 2.5 },
};

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function buttonByContent(root: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll('button'))
    .find((item) => (item.textContent ?? '').includes(text));
  if (!button) throw new Error('找不到按钮：' + text);
  return button;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('innerWidth', 1440);
  getSites.mockResolvedValue(sites);
  listChannels.mockResolvedValue({ items: rows, total: 2, page: 1, pageSize: 20 });
  getChannel.mockResolvedValue(detail);
  syncSite.mockResolvedValue({ created: 1, updated: 0, missing: 1, links: { linked: 1, suggested: 0, orphaned: 0 } });
  createLink.mockResolvedValue({ id: 9, tokenGroupId: 42, groupLabel: 'vip', matchSource: 'manual', status: 'active', confidence: 1 });
  patchLink.mockResolvedValue({ id: 2, tokenGroupId: 6, groupLabel: 'svip', matchSource: 'auto', status: 'active', confidence: 0.5 });
  reconcileLinks.mockResolvedValue({ linked: 2, suggested: 1, orphaned: 0 });
});

it('桌面表格展示渠道、关联 badge 与缺失标记', async () => {
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=7');
  await flushMicrotasks(3);
  expect(page.querySelector('table')).not.toBeNull();
  const text = page.textContent ?? '';
  expect(text).toContain('gpt-4o 渠道');
  expect(text).toContain('claude 账号');
  expect(text).toContain('渠道');
  expect(text).toContain('账号类型');
  expect(text).toContain('自动 · vip');
  expect(text).toContain('建议 · svip');
  expect(text).toContain('孤立 · legacy');
  expect(text).toContain('上游已删除');
  expect(text).toContain('最近同步');
  expect(listChannels.mock.calls[0][0]).toBe(7);
  expect(listChannels.mock.calls[0][1]).toMatchObject({ page: 1, pageSize: 20 });
});

it('URL 中的 siteId 优先于站点列表首项', async () => {
  getSites.mockResolvedValue([sites[0], { ...sites[0], siteId: 9, name: '备站' }]);
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=9');
  await flushMicrotasks(3);
  expect(listChannels.mock.calls[0][0]).toBe(9);
  expect(page.textContent).toContain('备站');
});

it('行点击打开详情并展示 raw/pricing，采纳建议关联调用 PATCH', async () => {
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=7');
  await flushMicrotasks(3);
  const firstRow = page.querySelector('tbody tr');
  expect(firstRow).not.toBeNull();
  await act(async () => {
    (firstRow as HTMLElement).click();
  });
  await flushMicrotasks(3);
  expect(getChannel).toHaveBeenCalledWith(11);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain('原始 JSON');
  expect(dialog?.textContent).toContain('pricing');
  expect(dialog?.textContent).toContain('gpt-4o 渠道');
  await act(async () => {
    buttonByContent(dialog as HTMLElement, '采纳').click();
  });
  await flushMicrotasks(3);
  expect(patchLink).toHaveBeenCalledWith(2, { status: 'active' });
});

it('详情里可以按 tokenGroupId 创建手工关联', async () => {
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=7');
  await flushMicrotasks(3);
  await act(async () => {
    (page.querySelector('tbody tr') as HTMLElement).click();
  });
  await flushMicrotasks(3);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  const input = dialog?.querySelector<HTMLInputElement>('#site-channel-manual-group');
  expect(input).toBeTruthy();
  await act(async () => setInputValue(input as HTMLInputElement, '42'));
  await act(async () => {
    buttonByContent(dialog as HTMLElement, '手工关联').click();
  });
  await flushMicrotasks(3);
  expect(createLink).toHaveBeenCalledWith({ siteChannelId: 11, tokenGroupId: 42, note: undefined });
});

it('重算自动关联使用当前站点', async () => {
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=7');
  await flushMicrotasks(3);
  await act(async () => {
    (page.querySelector('tbody tr') as HTMLElement).click();
  });
  await flushMicrotasks(3);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  await act(async () => {
    buttonByContent(dialog as HTMLElement, '重算自动关联').click();
  });
  await flushMicrotasks(3);
  expect(reconcileLinks).toHaveBeenCalledWith(7);
});

it('同步按钮回传结果并刷新列表', async () => {
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=7');
  await flushMicrotasks(3);
  await act(async () => {
    buttonByContent(page, '立即同步').click();
  });
  await flushMicrotasks(3);
  expect(syncSite).toHaveBeenCalledWith(7);
  expect(document.body.textContent).toContain('同步完成');
  expect(listChannels.mock.calls.length).toBeGreaterThan(1);
});

it('站点未配置凭据时展示引导且不请求渠道', async () => {
  getSites.mockResolvedValue([sites[1]]);
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=9');
  await flushMicrotasks(3);
  await flushMicrotasks(3);
  expect(page.textContent).toContain('该站点还没有配置管理凭据');
  expect(page.querySelector('table')).toBeNull();
  expect(listChannels).not.toHaveBeenCalled();
});

it('手机端用卡片展示并可通过筛选面板搜索', async () => {
  vi.stubGlobal('innerWidth', 360);
  const page = await renderPage(<OwnSiteChannels />, '/own-sites/channels?siteId=7');
  await flushMicrotasks(3);
  expect(page.querySelector('table')).toBeNull();
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(2);
  await act(async () => {
    buttonByContent(page, '筛选').click();
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain('筛选渠道');
  const search = dialog?.querySelector<HTMLInputElement>('#site-channel-search');
  expect(search).toBeTruthy();
  await act(async () => setInputValue(search as HTMLInputElement, 'claude'));
  await flushMicrotasks(3);
  const lastCall = listChannels.mock.calls[listChannels.mock.calls.length - 1];
  expect(lastCall[1]).toMatchObject({ q: 'claude', page: 1 });
});