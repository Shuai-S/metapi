// @vitest-environment jsdom
import { act, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ListingCreate, ListingInventory, ListingInventoryRow, ListingPreview } from '../../../../shared/siteListings.js';
import { buttonByText, renderPage, resizeViewport } from '../../../test-utils/renderer.js';
import ListingPanel from './ListingPanel.js';

const api = vi.hoisted(() => ({ getListingInventory: vi.fn(), previewListing: vi.fn(), executeListing: vi.fn() }));
vi.mock('../../../api.js', () => ({ api }));
const onChanged = vi.fn();
const source: ListingInventoryRow = {
  tokenId: 18, tokenRevision: 3, tokenName: 'A1', accountId: 17, accountName: '测试账号',
  upstreamSiteId: 15, upstreamSiteName: '测试上游', groupId: 16, groupName: '上游组', groupValue: 'vip',
  usable: true, upstreamUrl: 'https://demo.example/v1', positions: [], models: ['alpha'], modelSource: 'group', evidence: 'none',
};
const data: ListingInventory = {
  items: [source], page: 1, pageSize: 20, total: 1,
  counts: { total: 1, enabled: 0, disabled: 0, pending: 0, duplicate: 0, none: 1 },
};
function plan(action: ListingCreate): ListingPreview {
  return {
    action, planId: 'plan-1', siteName: '测试目标', resourceName: action.name, groups: action.groups,
    models: action.models, baseUrl: source.upstreamUrl, expiresAt: new Date(Date.now() + 60000).toISOString(), warnings: ['请核对范围'],
  };
}
function Panel({ platform }: { platform: string }) {
  const [siteId, setSiteId] = useState(7);
  return (
    <>
      <button type="button" onClick={() => setSiteId(8)}>切换目标</button>
      <output>{useLocation().search}</output>
      <ListingPanel siteId={siteId} platform={platform} onChanged={onChanged} />
    </>
  );
}
const show = (platform = 'new-api', query = '') => (
  renderPage(<Panel platform={platform} />, `/own-sites/resources?tab=listings&siteId=7${query}`)
);
const click = async (button: HTMLElement) => act(async () => { button.click(); });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
async function configure(page: HTMLElement, groups: string) {
  await click(buttonByText(page, '新增上架'));
  const modal = dialog();
  modal.querySelector<HTMLInputElement>('[name="name"]')!.value = '测试线路';
  modal.querySelector<HTMLInputElement>('[name="groups"]')!.value = groups;
  await click(modal.querySelector<HTMLElement>('[role="combobox"]')!);
  await click(buttonByText(document, 'OpenAI'));
  await click(modal.querySelector<HTMLInputElement>('[type="checkbox"]')!);
  return modal;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('innerWidth', 1300);
  api.getListingInventory.mockResolvedValue(data);
  api.previewListing.mockImplementation(async (action: ListingCreate) => plan(action));
  api.executeListing.mockResolvedValue({ status: 'succeeded', message: '已保存回执', externalId: '122' });
});

it('读取四级来源深链；分类重置页码，翻页保留分组和目标', async () => {
  api.getListingInventory.mockResolvedValue({ ...data, total: 33 });
  const page = await show('new-api', '&upstreamSiteId=15&accountId=17&groupId=16&groupValue=vip&tokenId=18&page=2&pageSize=10');
  expect(api.getListingInventory.mock.calls[0][0]).toEqual({
    siteId: 7, upstreamSiteId: 15, accountId: 17, groupId: 16, groupValue: 'vip', tokenId: 18, page: 2, pageSize: 10,
  });
  await click(page.querySelector<HTMLElement>('[aria-label="无投放记录"]')!);
  expect(api.getListingInventory.mock.calls.at(-1)?.[0]).toMatchObject({ state: 'none', page: 1, pageSize: 10 });
  await click(page.querySelector<HTMLElement>('[aria-label="下一页"]')!);
  const params = new URLSearchParams(page.querySelector('output')!.textContent!);
  expect(Object.fromEntries(params)).toMatchObject({ tab: 'listings', siteId: '7', page: '2', groupId: '16', state: 'none' });
  await click(buttonByText(page, '清空筛选'));
  expect(api.getListingInventory.mock.calls.at(-1)?.[0]).toEqual({ siteId: 7, page: 1, pageSize: 20 });
});

it('多处配置逐个链接内部 ID；待核对、不可用与人工登记均无新增入口，移动端保留位置', async () => {
  api.getListingInventory.mockResolvedValue({ ...data, total: 3, items: [
    { ...source, evidence: 'receipt', positions: [
      { name: '线路一', kind: 'channel', state: 'enabled', source: 'receipt', siteChannelId: 75, externalId: '101' },
      { name: '线路二', kind: 'channel', state: 'disabled', source: 'manual', siteChannelId: 76, externalId: '102' },
    ] },
    { ...source, tokenId: 19, evidence: 'pending' },
    { ...source, tokenId: 20, usable: false, models: [], modelSource: 'unknown' },
  ] });
  const page = await show();
  for (const width of [1300, 380]) {
    await resizeViewport(width);
    expect(page.textContent).toContain('模型待刷新');
    expect(page.textContent).toContain('人工登记 · 未核验');
    expect(page.textContent).toContain('当前值未复核');
    expect(page.textContent).not.toContain('新增上架');
    expect([...page.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/own-sites/resources?siteId=7&channelId=75', '/own-sites/resources?siteId=7&channelId=76',
    ]);
  }
  expect(api.previewListing).not.toHaveBeenCalled();
});

it('只预览选中的一把令牌，确认重复风险后仅允许执行一次，回执刷新库存', async () => {
  const page = await show();
  const modal = await configure(page, 'customer, trial');
  expect(modal.textContent).toContain('停用状态创建');
  await click(buttonByText(modal, '预览新增'));
  expect(api.previewListing).toHaveBeenCalledWith({
    action: 'create', siteId: 7, tokenId: 18, tokenRevision: 3, name: '测试线路', groups: ['customer', 'trial'],
    models: ['alpha'], channelType: 1, weight: 0, priority: 0,
  });
  expect(modal.textContent).toContain('测试目标 #7');
  expect(modal.textContent).toContain('请核对范围');
  const confirm = buttonByText(modal, '确认执行上架');
  expect(confirm.disabled).toBe(true);
  expect(api.executeListing).not.toHaveBeenCalled();
  await click(modal.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  await act(async () => { confirm.click(); confirm.click(); });
  expect(api.executeListing).toHaveBeenCalledTimes(1);
  expect(api.executeListing).toHaveBeenCalledWith('plan-1');
  expect(page.textContent).toContain('远端 ID 122');
  expect(api.getListingInventory).toHaveBeenCalledTimes(2);
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it('sub2api 拦截来源组名，显式指定本站 ID；超时展示待核对且不重试', async () => {
  api.executeListing.mockRejectedValue(new Error('timeout'));
  const page = await show('sub2api');
  const modal = await configure(page, 'vip');
  expect(modal.textContent).toContain('创建即可能接流量');
  await click(buttonByText(modal, '预览新增'));
  expect(api.previewListing).not.toHaveBeenCalled();
  modal.querySelector<HTMLInputElement>('[name="groups"]')!.value = '35';
  await click(buttonByText(modal, '预览新增'));
  expect(api.previewListing.mock.calls[0][0]).toMatchObject({ groups: ['35'], platform: 'openai', concurrency: 1 });
  await click(modal.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  await click(buttonByText(modal, '确认执行上架'));
  expect(page.textContent).toContain('结果待核对');
  expect(page.textContent).not.toContain('新增上架');
  expect(api.executeListing).toHaveBeenCalledTimes(1);
});

it('预览版本不一致拒绝执行；重新预览后切站清空旧选择及确认', async () => {
  api.previewListing.mockImplementationOnce(async (input: ListingCreate) => plan({ ...input, tokenRevision: 4 }));
  const page = await show();
  const modal = await configure(page, 'test');
  await click(buttonByText(modal, '预览新增'));
  expect(modal.textContent).toContain('不一致');
  expect(modal.textContent).not.toContain('确认执行上架');
  await click(buttonByText(modal, '预览新增'));
  expect(modal.textContent).toContain('确认执行上架');
  await click(buttonByText(page, '切换目标'));
  expect(dialog()).toBeNull();
  expect(api.getListingInventory.mock.calls.at(-1)?.[0].siteId).toBe(8);
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('无分组值与未指定分组不同；误粘凭据样式的内容不发送到接口', async () => {
  const page = await show('new-api', '&accountId=17&groupValue=');
  expect(api.getListingInventory.mock.calls[0][0]).toMatchObject({ accountId: 17, groupValue: '' });
  page.querySelector<HTMLInputElement>('[name="q"]')!.value = 'sk-fake-fixture';
  await click(buttonByText(page, '搜索'));
  expect(api.getListingInventory).toHaveBeenCalledTimes(1);
  expect(page.querySelector('output')!.textContent).not.toContain('sk-fake-fixture');
});

it('目录待刷新时允许手填别名；返回修改需重新预览，过期计划无法执行', async () => {
  api.getListingInventory.mockResolvedValue({ ...data, items: [{ ...source, models: [], modelSource: 'unknown' }] });
  const page = await show();
  await click(buttonByText(page, '新增上架'));
  const modal = dialog();
  expect(modal.textContent).toContain('模型待刷新 · 仅供参考');
  modal.querySelector<HTMLInputElement>('[name="name"]')!.value = '独立线路';
  modal.querySelector<HTMLInputElement>('[name="groups"]')!.value = 'trial';
  await click(modal.querySelector<HTMLElement>('[role="combobox"]')!);
  await click(buttonByText(document, 'Gemini'));
  const input = modal.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'chat=beta\nalpha');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(buttonByText(modal, '预览新增'));
  expect(api.previewListing.mock.calls[0][0]).toMatchObject({
    channelType: 24, models: ['chat', 'alpha'], mapping: { chat: 'beta' },
  });
  expect(modal.textContent).toContain('chat → beta');
  await click(buttonByText(modal, '返回修改'));
  api.previewListing.mockImplementationOnce(async (action: ListingCreate) => ({
    ...plan(action), expiresAt: new Date(Date.now() - 1000).toISOString(),
  }));
  await click(buttonByText(modal, '预览新增'));
  expect(modal.textContent).toContain('预览已过期');
  expect(buttonByText(modal, '确认执行上架').disabled).toBe(true);
  expect(api.executeListing).not.toHaveBeenCalled();
});

it('未选择本站组或模型时不预览，服务端返回不同平台或地址时不允许确认', async () => {
  const page = await show();
  const modal = await configure(page, '');
  await click(buttonByText(modal, '预览新增'));
  modal.querySelector<HTMLInputElement>('[name="groups"]')!.value = 'trial';
  const checkbox = modal.querySelector<HTMLInputElement>('[type="checkbox"]')!;
  await click(checkbox);
  await click(buttonByText(modal, '预览新增'));
  expect(api.previewListing).not.toHaveBeenCalled();
  await click(checkbox);
  api.previewListing.mockImplementationOnce(async (action: ListingCreate) => ({
    ...plan(action), baseUrl: 'https://other.example/v1',
  }));
  await click(buttonByText(modal, '预览新增'));
  expect(modal.textContent).toContain('不一致');
  expect(modal.textContent).not.toContain('确认执行上架');
  api.previewListing.mockImplementationOnce(async (action: ListingCreate) => plan({ ...action, platform: 'openai' }));
  await click(buttonByText(modal, '预览新增'));
  expect(modal.textContent).not.toContain('确认执行上架');
  expect(api.executeListing).not.toHaveBeenCalled();
});
