// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { buttonByText, renderPage } from '../../test-utils/renderer.js';
import OwnSiteResources from './OwnSiteChannels.js';
import { safeUpstreamUrl } from './components/siteChannelLabels.js';

const api = vi.hoisted(() => ({
  getSiteChannelSites: vi.fn(), listSiteChannels: vi.fn(), getSiteChannel: vi.fn(), syncSiteChannelSite: vi.fn(),
  getListingInventory: vi.fn(), registerListing: vi.fn(), releaseListing: vi.fn(), previewListing: vi.fn(), executeListing: vi.fn(),
}));
vi.mock('../../api.js', () => ({ api }));

const sites = [
  { siteId: 7, name: '散户站', platform: 'sub2api', credential: { status: 'verified' }, channelCount: 2, linkCount: 1, missingCount: 1 },
  { siteId: 9, name: '企业站', platform: 'new-api', credential: { status: 'verified' }, channelCount: 1, linkCount: 0, missingCount: 0 },
  { siteId: 10, name: '未配置站', platform: 'new-api', credential: null, channelCount: 0, linkCount: 0, missingCount: 0 },
];
const token = {
  tokenId: 45, tokenRevision: 2, tokenName: 'Kiro A1', upstreamSiteId: 87, upstreamSiteName: '上游甲',
  accountId: 111, accountName: 'A', groupId: 15, groupName: 'VIP', groupValue: 'vip', usable: true,
  upstreamUrl: 'https://registered.example/v1',
};
const manual = { ...token, id: 16, source: 'manual', stale: false, createdAt: '2026-12-15T08:00:00Z' };
const channel = {
  id: 21, siteId: 9, externalId: '22', entityKind: 'channel', name: '主线路', status: 'enabled', groups: ['vip', 'default'],
  models: ['chat', 'beta', 'legacy'], modelCount: 3, syncState: 'present', missingRounds: 0, isMultiKey: false,
  upstreamUrl: 'https://demo-user@api.example:8043/v1?auth=hidden#private', sources: [], comparisons: [],
};
const account = {
  ...channel, id: 11, siteId: 7, externalId: '128', entityKind: 'account', name: '兼容服务', platform: 'anthropic',
  accountType: 'apikey', schedulable: true, concurrency: 3, priority: 2, rateMultiplier: 1.5, sources: [manual],
  comparisons: [{
    tokenId: token.tokenId, tokenName: token.tokenName, source: 'manual', stale: false, modelSource: 'group',
    checkedAt: '2026-12-15T09:00:00Z', upstreamModels: ['alpha-v2', 'beta', 'gamma', 'delta'],
    rows: [{ local: 'chat', target: 'alpha-v2', status: 'matched' }, { local: 'beta', target: 'beta', status: 'matched' },
      { local: 'legacy', target: 'legacy', status: 'review' }], extra: ['gamma', 'delta'], excluded: ['epsilon'],
  }],
};
const preview = {
  planId: 'plan-a', resourceName: '主线路', siteName: '企业站', groups: ['vip'], models: ['beta'], warnings: ['并发风险'],
  action: { action: 'disable', siteId: 9, siteChannelId: 21 }, baseUrl: null, expiresAt: '2099-01-01T00:00:00Z',
};
const inventory = {
  items: [{ ...token, groupId: null, groupValue: null, groupName: null, positions: [], evidence: 'none', models: [], modelSource: 'unknown' }],
  total: 1, page: 1, pageSize: 10, counts: { total: 1, enabled: 0, disabled: 0, none: 1, pending: 0, duplicate: 0 },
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

const render = (search = 'siteId=9') => renderPage(<OwnSiteResources />, '/own-sites/resources?' + search);
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const click = async (element: HTMLElement) => act(async () => { element.click(); });
const press = (root: ParentNode, text: string) => click(buttonByText(root, text));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('innerWidth', 1440);
  api.getSiteChannelSites.mockResolvedValue(sites);
  api.listSiteChannels.mockImplementation(async (id: number) => id === 7 ? { items: [account, { ...account,
    id: 12, externalId: '129', name: '旧账号', status: 'error', syncState: 'missing', missingRounds: 2, sources: [], comparisons: [],
  }], total: 2 } : { items: [channel], total: 1 });
  api.getSiteChannel.mockImplementation(async (id: number) => id === 11 ? account : channel);
  api.syncSiteChannelSite.mockResolvedValue({ created: 1, updated: 0, missing: 1, modelsFetched: 1, modelsFailed: 0 });
  api.getListingInventory.mockResolvedValue(inventory);
  api.registerListing.mockResolvedValue({ success: true });
  api.releaseListing.mockResolvedValue({ success: true });
  api.previewListing.mockResolvedValue(preview);
  api.executeListing.mockResolvedValue({ status: 'succeeded', message: '已停用' });
});

it('旧站点深链按平台进入账号页，快照与登记证据分别展示', async () => {
  const page = await render('siteId=7');
  const rows = page.querySelector('tbody')!;
  for (const expected of ['兼容服务', 'anthropic', 'apikey', '3 / 2 / 1.5×', '人工登记 · 未核验', '地址待核对', '缺失 · 2 轮']) {
    expect(rows.textContent).toContain(expected);
  }
  expect(page.textContent).toContain('原站不提供在线读回');
  expect(rows.querySelector('a[href="/sites?focusSiteId=87"]')).toBeTruthy();
  expect(rows.querySelector('a[href*="focusAccountId=111"]')?.getAttribute('href')).toContain('q=%23111');
  expect(rows.querySelector('a[href*="groupId=15"]')).toBeTruthy();
  expect(rows.querySelector('a[href*="groupValue="]')).toBeNull();
  expect(rows.querySelector('a[href*="focusTokenId=45"]')).toBeTruthy();
  expect(rows.querySelector('a[href*="tokenId=45"]')).toBeTruthy();
  expect(api.listSiteChannels.mock.calls[0][0]).toBe(7);
});

it('分类切换不隐式换站；明确选择兼容目标后才查询', async () => {
  const page = await render('siteId=7&kind=account');
  await click(buttonByContent(page, '本站渠道'));
  expect(page.textContent).toContain('请重新选择站点');
  expect(api.listSiteChannels).toHaveBeenCalledTimes(1);
  expect(buttonByText(page, '立即同步').disabled).toBe(true);
  await click(page.querySelector('button[aria-label="选择站点"]')!);
  await click(buttonByContent(page, '企业站'));
  expect(page.textContent).toContain('主线路');
  expect(api.listSiteChannels.mock.calls.at(-1)?.[0]).toBe(9);
});

it('上架深链保留来源筛选并支持在平台间显式切换目标', async () => {
  const page = await render('tab=listings&siteId=7&upstreamSiteId=87&accountId=111&groupId=15&tokenId=45');
  const filters = { upstreamSiteId: 87, accountId: 111, groupId: 15, tokenId: 45 };
  expect(api.getListingInventory.mock.calls[0][0]).toMatchObject({ ...filters, siteId: 7 });
  await click(page.querySelector('button[aria-label="选择站点"]')!);
  await click(buttonByContent(page, '企业站'));
  expect(api.getListingInventory.mock.calls.at(-1)?.[0]).toMatchObject({ ...filters, siteId: 9 });
  expect(api.listSiteChannels).not.toHaveBeenCalled();
  expect(api.previewListing).not.toHaveBeenCalled();
});

it('未配置凭据时不加载资源，也不切换到首站', async () => {
  const page = await render('siteId=10');
  expect(page.textContent).toContain('该站点还没有配置管理凭据');
  expect(api.listSiteChannels).not.toHaveBeenCalled();
});

it('目标失效时不自动回退到首站', async () => {
  const stale = await render('tab=listings&siteId=777');
  expect(stale.textContent).toContain('请重新选择站点');
  expect(api.listSiteChannels).not.toHaveBeenCalled();
  expect(api.getListingInventory).not.toHaveBeenCalled();
});

it('账号多协议入口只显示安全地址，没有单一地址时仍可跳转', async () => {
  api.listSiteChannels.mockResolvedValue({ items: [{ ...account, upstreamUrl: null, sources: [],
    protocolUrls: { responses: 'https://resp.example/v1?auth=hidden', anthropic: 'javascript:void(0)' },
  }], total: 1, page: 1, pageSize: 20 });
  const page = await render('siteId=7');
  expect(page.querySelector('tbody a[target="_blank"]')?.getAttribute('href')).toBe('https://resp.example/v1');
  expect(page.innerHTML).not.toContain('auth=hidden');
  expect(page.innerHTML).not.toContain('javascript:');
});

it('上游 URL、提示与复制只用同一安全地址，独立点击不触发行详情', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const page = await render();
  const link = page.querySelector<HTMLAnchorElement>('tbody a[target="_blank"]')!;
  expect(link.href).toBe('https://api.example:8043/v1');
  expect(link.title).toBe(link.href);
  expect(link.rel).toBe('noopener noreferrer');
  expect(page.innerHTML).not.toContain('auth=hidden');
  await click(link);
  await press(page, '复制');
  expect(writeText).toHaveBeenCalledWith(link.href);
  expect(api.getSiteChannel).not.toHaveBeenCalled();
  expect(safeUpstreamUrl('javascript:void(0)')).toBeNull();
  expect(safeUpstreamUrl('https://host.example/private/value')).toBe('https://host.example');
  Reflect.deleteProperty(navigator, 'clipboard');
});

it('按显式映射展示 3 对 4 的参考差异，可筛选和搜索可补模型', async () => {
  const page = await render('siteId=7');
  await click(buttonByContent(page, '3 / 4 · 待查 1 · 可补 2'));
  const modal = dialog();
  expect(api.getSiteChannel).toHaveBeenCalledTimes(1);
  for (const name of ['与人工登记 Key 对比', '分组推算', '仅供参考', '映射一致', 'alpha-v2', 'epsilon']) expect(modal.textContent).toContain(name);
  await click(modal.querySelector('button[aria-label="对比分类"]')!);
  await press(modal, '上游可补');
  expect(modal.querySelectorAll('tbody tr')).toHaveLength(2);
  await act(async () => setInputValue(modal.querySelector('input[type=search]')!, 'gamma'));
  expect(modal.querySelectorAll('tbody tr')).toHaveLength(1);
  expect(modal.querySelector('tbody')?.textContent).toContain('gamma');
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('无记录时仅展示本站清单，选择具体令牌并确认后仅发送内部 ID 和版本', async () => {
  const page = await render();
  await click(page.querySelector('tbody tr')!);
  const modal = dialog();
  expect(modal.textContent).toContain('来源未确认');
  expect(modal.textContent).toContain('legacy');
  expect(modal.textContent).not.toContain('上游分组 ID');
  expect(modal.textContent).not.toContain('原始 JSON');
  await press(modal, '登记来源');
  expect(modal.textContent).toContain('未绑定');
  await press(modal, '未绑定');
  expect(api.getListingInventory.mock.calls.at(-1)?.[0]).toMatchObject({ siteId: 9, accountId: 111, groupValue: '' });
  await press(modal, '选择');
  expect(api.registerListing).not.toHaveBeenCalled();
  expect(modal.textContent).toContain('企业站 #9 · 渠道 #22');
  await press(modal, '确认登记');
  expect(api.registerListing).toHaveBeenCalledWith({ siteChannelId: 21, tokenId: 45, tokenRevision: 2 });
  expect(api.getSiteChannel).toHaveBeenCalledTimes(2);
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('只允许确认解除人工登记', async () => {
  await render('siteId=7&channelId=11');
  await press(dialog(), '解除登记');
  expect(api.releaseListing).not.toHaveBeenCalled();
  await press(dialog(), '确认解除登记');
  expect(api.releaseListing).toHaveBeenCalledWith(16);
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('OAuth 账号不开放静态令牌登记', async () => {
  api.getSiteChannel.mockResolvedValue({ ...account, accountType: 'oauth', sources: [], comparisons: [] });
  await render('siteId=7&channelId=11');
  expect(dialog().textContent).not.toContain('登记来源');
});

it('不对创建回执提供解除入口', async () => {
  api.getSiteChannel.mockResolvedValue({ ...channel, sources: [{ ...manual, source: 'receipt' }] });
  await render('siteId=9&channelId=21');
  expect(dialog().textContent).toContain('Metapi 已投放 · 当前值未复核');
  expect(dialog().textContent).not.toContain('解除登记');
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('目标深链打开详情后，可按远端对象预览，取消不会执行', async () => {
  await render('siteId=9&channelId=21');
  await press(dialog(), '停用此渠道');
  expect(api.previewListing).toHaveBeenCalledExactlyOnceWith(preview.action);
  await press(dialog(), '关闭');
  expect(dialog().textContent).toContain('本站投放组');
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('跨站详情链接不显示其他站点数据或操作', async () => {
  await render('siteId=7&channelId=21');
  expect(dialog().textContent).toContain('资源与目标站点或分类不符');
  expect(dialog().textContent).not.toContain('主线路');
  expect(api.registerListing).not.toHaveBeenCalled();
});

it('按资源单独预览启停，明确确认后只提交一次计划 ID', async () => {
  const page = await render();
  await press(page, '停用此渠道');
  expect(api.previewListing).toHaveBeenCalledWith(preview.action);
  expect(api.getSiteChannel).not.toHaveBeenCalled();
  expect(api.executeListing).not.toHaveBeenCalled();
  for (const message of ['渠道 #22', '企业站 #9', '并发风险', 'vip', '当前 Key 不可复核']) expect(dialog().textContent).toContain(message);
  const confirm = buttonByText(dialog(), '确认停用此渠道');
  await act(async () => { confirm.click(); confirm.click(); });
  expect(api.executeListing).toHaveBeenCalledExactlyOnceWith('plan-a');
  expect(dialog().textContent).toContain('操作成功');
  expect(api.listSiteChannels).toHaveBeenCalledTimes(2);
});

it('跨站预览和失效计划都不能执行', async () => {
  const page = await render();
  api.previewListing.mockResolvedValueOnce({ ...preview, action: { ...preview.action, siteId: 7 } });
  await press(page, '停用此渠道');
  expect(dialog().textContent).toContain('预览与目标不一致');
  expect(dialog().textContent).not.toContain('确认停用此渠道');
  await press(dialog(), '关闭');
  api.previewListing.mockResolvedValueOnce({ ...preview, expiresAt: '2001-01-01T00:00:00Z' });
  await press(page, '停用此渠道');
  await press(dialog(), '确认停用此渠道');
  expect(dialog().textContent).toContain('预览已失效');
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('超时保留待核对提示，不能重复执行', async () => {
  const page = await render();
  api.executeListing.mockRejectedValueOnce(new Error('Timeout'));
  await press(page, '停用此渠道');
  await press(dialog(), '确认停用此渠道');
  expect(dialog().textContent).toContain('结果待核对');
  expect(dialog().textContent).not.toContain('确认停用此渠道');
  expect(api.executeListing).toHaveBeenCalledTimes(1);
});

it('多 Key、来源过期及自动保护对象不开放开关', async () => {
  api.listSiteChannels.mockResolvedValue({ items: [{ ...channel, isMultiKey: true },
    { ...channel, id: 23, sources: [{ ...manual, stale: true }] }, { ...channel, id: 24, status: 'auto-disabled' }], total: 3 });
  const page = await render();
  const body = page.querySelector('tbody')!;
  expect(body.textContent).toContain('位置覆盖未知');
  expect(body.textContent).toContain('来源已变化');
  expect(body.querySelector('a[href*="focusTokenId="]')).toBeNull();
  expect(body.textContent).not.toContain('停用此渠道');
  expect(body.textContent).not.toContain('恢复此渠道');
});

it('恢复账号只针对调度开关；冷却中的账号不给恢复入口', async () => {
  api.listSiteChannels.mockResolvedValue({ items: [{ ...account, schedulable: false },
    { ...account, id: 13, schedulable: false, cooldownUntil: '2099-01-01T00:00:00Z' }], total: 2 });
  const page = await render('siteId=7');
  expect(page.querySelector('tbody tr:last-child')?.textContent).toContain('冷却至');
  expect(page.querySelector('tbody tr:last-child')?.textContent).not.toContain('恢复调度');
  await press(page, '恢复调度');
  expect(api.previewListing).toHaveBeenCalledWith({ action: 'enable', siteId: 7, siteChannelId: 11 });
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('同步按钮回传模型拉取结果并刷新列表', async () => {
  const page = await render('siteId=7');
  await press(page, '立即同步');
  expect(api.syncSiteChannelSite).toHaveBeenCalledWith(7);
  expect(document.body.textContent).toContain('模型 1 / 失败 0');
  expect(api.listSiteChannels).toHaveBeenCalledTimes(2);
});

it('移动卡片展示同一批证据，可筛选账号并阻止输入疑似密钥', async () => {
  vi.stubGlobal('innerWidth', 360);
  const page = await render('siteId=7');
  expect(page.querySelector('table')).toBeNull();
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(2);
  expect(page.querySelector('.mobile-card')?.textContent).toContain('人工登记 · 未核验');
  await click(buttonByContent(page, '筛选'));
  const search = dialog().querySelector<HTMLInputElement>('#site-channel-search')!;
  await act(async () => setInputValue(search, 'claude'));
  expect(api.listSiteChannels.mock.calls.at(-1)?.[1]).toMatchObject({ q: 'claude', page: 1 });
  await act(async () => setInputValue(search, 'sk-example-only'));
  expect(api.listSiteChannels.mock.calls.at(-1)?.[1]).toMatchObject({ q: 'claude' });
});
