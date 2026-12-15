// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { flushMicrotasks, renderPage } from '../../test-utils/renderer.js';
import OwnSiteResources from './OwnSiteChannels.js';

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
    name: '散户站',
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
    name: '企业站',
    url: 'https://b.example.com',
    platform: 'new-api',
    credential: {
      authKind: 'new-api-pat',
      secretMasked: 'pat-****',
      status: 'verified',
      lastVerifiedAt: '2026-12-15T08:00:00Z',
      lastError: null,
    },
    channelCount: 1,
    linkCount: 1,
    suggestedCount: 0,
    missingCount: 0,
    lastSyncedAt: '2026-12-15T09:30:00Z',
  },
  {
    siteId: 10,
    name: '未配置站',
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

const accountRows = [
  {
    id: 11,
    externalId: 'acct-claude',
    entityKind: 'account',
    name: 'claude 官方号',
    status: 'enabled',
    platform: 'anthropic',
    accountType: 'oauth',
    schedulable: true,
    concurrency: 3,
    priority: 2,
    rateMultiplier: 1.5,
    cooldownUntil: '2026-12-15T10:00:00Z',
    groups: ['claude'],
    models: ['claude-3-5-sonnet'],
    modelCount: 1,
    keyMasked: null,
    billingMode: null,
    modelsError: null,
    syncState: 'present',
    missingRounds: 0,
    lastSeenAt: '2026-12-15T09:00:00Z',
    links: [
      { id: 1, tokenGroupId: 5, groupLabel: 'claude', matchSource: 'auto', status: 'active', confidence: 0.9 },
      { id: 2, tokenGroupId: 6, groupLabel: 'claude-haiku', matchSource: 'auto', status: 'suggested', confidence: 0.5 },
    ],
  },
  {
    id: 12,
    externalId: 'acct-legacy',
    entityKind: 'account',
    name: 'legacy 账号',
    status: 'error',
    platform: 'openai',
    accountType: 'apikey',
    schedulable: false,
    concurrency: 1,
    priority: 0,
    rateMultiplier: null,
    cooldownUntil: null,
    groups: [],
    models: [],
    modelCount: 0,
    keyMasked: null,
    billingMode: null,
    modelsError: '账号模型拉取失败',
    syncState: 'missing',
    missingRounds: 2,
    lastSeenAt: null,
    links: [
      { id: 3, tokenGroupId: 8, groupLabel: 'legacy', matchSource: 'auto', status: 'orphan', confidence: 0.2 },
    ],
  },
];

const channelRows = [
  {
    id: 21,
    externalId: 'ch-1',
    entityKind: 'channel',
    name: 'gpt-4o 渠道',
    status: 'enabled',
    platform: null,
    accountType: null,
    groups: ['vip', 'default'],
    models: ['gpt-4o', 'gpt-4o-mini'],
    modelCount: 2,
    keyMasked: 'sk-****',
    billingMode: 'quota',
    modelsError: null,
    syncState: 'present',
    missingRounds: 0,
    lastSeenAt: '2026-12-15T09:00:00Z',
    links: [
      { id: 4, tokenGroupId: 9, groupLabel: 'vip', matchSource: 'manual', status: 'active', confidence: 1 },
    ],
  },
];

const detail = {
  ...accountRows[0],
  raw: { id: 11, name: 'claude 官方号', platform: 'anthropic' },
  pricing: null,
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
  listChannels.mockImplementation(async (siteId: number) => (
    siteId === 7
      ? { items: accountRows, total: 2, page: 1, pageSize: 20 }
      : { items: channelRows, total: 1, page: 1, pageSize: 20 }
  ));
  getChannel.mockResolvedValue(detail);
  syncSite.mockResolvedValue({
    created: 1,
    updated: 0,
    missing: 1,
    modelsFetched: 1,
    modelsFailed: 0,
    links: { linked: 1, suggested: 0, orphaned: 0 },
  });
  createLink.mockResolvedValue({ id: 9, tokenGroupId: 42, groupLabel: 'vip', matchSource: 'manual', status: 'active', confidence: 1 });
  patchLink.mockResolvedValue({ id: 2, tokenGroupId: 6, groupLabel: 'svip', matchSource: 'auto', status: 'active', confidence: 0.5 });
  reconcileLinks.mockResolvedValue({ linked: 2, suggested: 1, orphaned: 0 });
});

it('账号视图表格展示平台、倍率、冷却与关联 badge', async () => {
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=7&kind=account');
  await flushMicrotasks(3);
  expect(page.querySelector('table')).not.toBeNull();
  const text = page.textContent ?? '';
  expect(text).toContain('claude 官方号');
  expect(text).toContain('anthropic');
  expect(text).toContain('oauth');
  expect(text).toContain('3 / 2 / 1.5×');
  expect(text).toContain('冷却至');
  expect(text).toContain('异常');
  expect(text).toContain('自动 · claude');
  expect(text).toContain('建议 · claude-haiku');
  expect(text).toContain('孤立 · legacy');
  expect(text).toContain('上游已删除');
  expect(listChannels.mock.calls[0][0]).toBe(7);
  expect(listChannels.mock.calls[0][1]).toMatchObject({ page: 1, pageSize: 20 });
});

it('切换到本站渠道 tab 后改用 new-api 站点', async () => {
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=7&kind=account');
  await flushMicrotasks(3);
  await act(async () => {
    buttonByContent(page, '本站渠道').click();
  });
  await flushMicrotasks(3);
  expect(listChannels.mock.calls.map((call) => call[0])).toContain(9);
  expect(page.textContent).toContain('gpt-4o 渠道');
});

it('URL 中的 siteId 优先于站点列表首项', async () => {
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=9&kind=channel');
  await flushMicrotasks(3);
  expect(listChannels.mock.calls[0][0]).toBe(9);
  expect(page.textContent).toContain('企业站');
});

it('行点击打开账号详情并展示 raw 与账号字段', async () => {
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=7&kind=account');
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
  expect(dialog?.textContent).toContain('anthropic');
  expect(dialog?.textContent).toContain('claude 官方号');
  await act(async () => {
    buttonByContent(dialog as HTMLElement, '采纳').click();
  });
  await flushMicrotasks(3);
  expect(patchLink).toHaveBeenCalledWith(2, { status: 'active' });
});

it('详情里可以按 tokenGroupId 创建手工关联', async () => {
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=7&kind=account');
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
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=7&kind=account');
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

it('同步按钮回传模型拉取结果并刷新列表', async () => {
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=7&kind=account');
  await flushMicrotasks(3);
  await act(async () => {
    buttonByContent(page, '立即同步').click();
  });
  await flushMicrotasks(3);
  expect(syncSite).toHaveBeenCalledWith(7);
  expect(document.body.textContent).toContain('同步完成');
  expect(document.body.textContent).toContain('模型 1 / 失败 0');
  expect(listChannels.mock.calls.length).toBeGreaterThan(1);
});

it('站点未配置凭据时展示引导且不请求资源', async () => {
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=10&kind=channel');
  await flushMicrotasks(3);
  await flushMicrotasks(3);
  expect(page.textContent).toContain('该站点还没有配置管理凭据');
  expect(page.querySelector('table')).toBeNull();
  expect(listChannels).not.toHaveBeenCalled();
});

it('手机端用卡片展示并可通过筛选面板搜索账号', async () => {
  vi.stubGlobal('innerWidth', 360);
  const page = await renderPage(<OwnSiteResources />, '/own-sites/resources?siteId=7&kind=account');
  await flushMicrotasks(3);
  expect(page.querySelector('table')).toBeNull();
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(2);
  await act(async () => {
    buttonByContent(page, '筛选').click();
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain('筛选账号');
  const search = dialog?.querySelector<HTMLInputElement>('#site-channel-search');
  expect(search).toBeTruthy();
  await act(async () => setInputValue(search as HTMLInputElement, 'claude'));
  await flushMicrotasks(3);
  const lastCall = listChannels.mock.calls[listChannels.mock.calls.length - 1];
  expect(lastCall[1]).toMatchObject({ q: 'claude', page: 1 });
});
