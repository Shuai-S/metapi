// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ListingScope, ListingSiteSummary } from '../../shared/siteListings.js';
import { ToastProvider } from '../components/Toast.js';
import { renderDom, renderPage, resizeViewport } from '../test-utils/renderer.js';
import Sites from './Sites.js';
import Accounts from './Accounts.js';

const api = vi.hoisted(() => ({
  getSites: vi.fn(), getAccountsPage: vi.fn(), getAccountsSnapshot: vi.fn(),
  getAccountTokenGroupPage: vi.fn(), getAccountTokensPage: vi.fn(), getAccountTokenCoverage: vi.fn(),
  getListingSummaries: vi.fn(), getOperationsSettings: vi.fn().mockResolvedValue({}),
}));
vi.mock('../api.js', () => ({ api }));

const upstream = { id: 7, name: '上游甲', url: 'https://a.example.org', platform: 'new-api', status: 'active' };
const accounts = [21, 22].map((id) => ({
  id, username: `账号${id}`, status: 'active', site: upstream, siteId: upstream.id, credentialMode: 'session',
  capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
}));
const groupValue = 'a/b & c';
const groups = accounts.map(({ id, username }) => ({
  accountId: id, accountName: username, siteId: upstream.id, siteName: upstream.name,
  group: groupValue, groupName: '同名组', status: 'ready', modelStatus: 'ready', tokenCount: 1, usableTokenCount: 1,
}));
const tokens = accounts.map((account) => ({
  id: account.id + 10, name: `令牌${account.id}`, accountId: account.id, account, site: upstream,
  tokenMasked: 'masked-sentinel', enabled: true, modelStatus: 'ready',
}));

function site(siteId: number, values: Partial<ListingSiteSummary> = {}): ListingSiteSummary {
  return { siteId, siteName: '同名站', total: 3, recorded: 0, enabled: 0, disabled: 0, pending: 0, ...values };
}
function summaries(sites: ListingSiteSummary[]) {
  api.getListingSummaries.mockImplementation(async (scopes: ListingScope[]) => (
    [...scopes].reverse().map((scope) => ({ scope, ownSites: sites }))
  ));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('innerWidth', 1400);
  api.getSites.mockResolvedValue([upstream]);
  api.getAccountsSnapshot.mockResolvedValue({ sites: [upstream], accounts });
  api.getAccountsPage.mockResolvedValue({ items: accounts, total: 2, page: 1, pageSize: 20 });
  api.getAccountTokenGroupPage.mockResolvedValue({ items: groups, total: 2, page: 1, pageSize: 20, stats: null });
  api.getAccountTokensPage.mockResolvedValue({ items: tokens, total: 2, page: 1, pageSize: 20 });
  api.getAccountTokenCoverage.mockResolvedValue(null);
  summaries([site(1), site(2, { recorded: 2, enabled: 1, disabled: 1 }), site(3, { pending: 1 })]);
});

const cases = [
  { path: '/sites', scopes: [{ upstreamSiteId: 7 }], extra: {} },
  { path: '/accounts', scopes: [{ accountId: 21 }, { accountId: 22 }], extra: { accountId: '21' } },
  { path: '/accounts/groups', scopes: [{ accountId: 21, groupValue }, { accountId: 22, groupValue }], extra: { accountId: '21', groupValue } },
  { path: '/accounts/tokens', scopes: [{ tokenId: 31 }, { tokenId: 32 }], extra: { accountId: '21', tokenId: '31' } },
];

describe('四级上游反查', () => {
  it.each(cases)('$path 按页查询一次，桌面和窄屏只渲染一列，链接仅携带来源标识', async ({ path, scopes, extra }) => {
    const host = await renderPage(path === '/sites' ? <Sites /> : <Accounts />, path);
    expect(api.getListingSummaries).toHaveBeenCalledTimes(1);
    expect(api.getListingSummaries.mock.calls[0][0]).toEqual(scopes);
    const headers = Array.from(host.querySelectorAll('thead th')).map((th) => th.textContent);
    expect(headers.filter((title) => title === '自营站点')).toHaveLength(1);
    const cell = host.querySelectorAll<HTMLTableRowElement>('tbody tr')[0].cells[headers.indexOf('自营站点')];
    expect(cell.textContent).toContain('同名站 #2 · 有记录 2/3 · 开启 1 · 停用 1');
    expect(cell.textContent).toContain('同名站 #3 · 待核对 1');
    expect(cell.textContent).toContain('+1');
    const links = cell.querySelectorAll('a');
    expect(links).toHaveLength(2);
    const url = new URL(links[0].href);
    expect(url.pathname).toBe('/own-sites/resources');
    expect(Object.fromEntries(url.searchParams)).toEqual({ tab: 'listings', siteId: '2', upstreamSiteId: '7', ...extra });
    await resizeViewport(375);
    const fields = Array.from(host.querySelectorAll('.mobile-card .mobile-field')).filter((field) => field.textContent?.includes('自营站点'));
    expect(fields).toHaveLength(scopes.length);
    expect(fields[0].querySelectorAll('a')).toHaveLength(1);
    expect(fields[0].querySelector('a')?.href).toBe(url.href);
    expect(fields[0].textContent).toContain('+2');
    expect(api.getListingSummaries).toHaveBeenCalledTimes(1);
  });

  it('不可用令牌保留已登记去向且不计入可用分母', async () => {
    summaries([site(1, { total: 0 }), site(2, { total: 0, unavailableRecorded: 1 })]);
    const host = await renderPage(<Accounts />, '/accounts/tokens');
    const record = Array.from(host.querySelectorAll('a')).find((a) => a.textContent?.includes('来源不可用 1'));
    expect(record?.textContent).toContain('同名站 #2');
    expect(record?.textContent).not.toContain('/0');
    expect(record?.href).toContain('siteId=2');
  });

  it('20 个同名站点按实际 ID 搜索和按状态过滤，点开不选中原行', async () => {
    summaries(Array.from({ length: 20 }, (_, i) => site(i + 1, i === 19 ? { recorded: 1, disabled: 1 } : {})));
    const host = await renderPage(<Sites />, '/sites');
    const more = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('+18'));
    await act(async () => more!.click());
    expect(host.querySelector<HTMLInputElement>('[data-testid=site-select-7]')?.checked).toBe(false);
    const dialog = document.querySelector<HTMLElement>('[role=dialog]')!;
    expect(dialog.querySelectorAll('a')).toHaveLength(20);
    await act(async () => dialog.querySelector<HTMLElement>('[aria-label=投放状态]')!.click());
    const option = Array.from(dialog.querySelectorAll<HTMLElement>('[role=option]')).find((el) => el.textContent === '无投放记录');
    await act(async () => option!.click());
    expect(dialog.querySelectorAll('a')).toHaveLength(19);
    const search = dialog.querySelector<HTMLInputElement>('input[type=search]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '#17');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(dialog.querySelectorAll('a')).toHaveLength(1);
    expect(dialog.querySelector('a')?.href).toContain('siteId=17');
    expect(dialog.textContent).not.toContain('未配置');
    expect(api.getListingSummaries).toHaveBeenCalledTimes(1);
  });

  it('失败不冒充零站点；重试后区分零站点、零分母和无记录', async () => {
    api.getListingSummaries.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([
      { scope: { accountId: 21 }, ownSites: [] },
      { scope: { accountId: 22 }, ownSites: [site(42, { total: 0 })] },
      { scope: { accountId: 23 }, ownSites: [site(12), site(13)] },
    ]);
    api.getAccountsPage.mockResolvedValue({ items: [...accounts, { ...accounts[0], id: 23 }], total: 3 });
    const host = await renderPage(<Accounts />, '/accounts');
    expect(host.textContent).not.toContain('添加自营站点');
    const retry = Array.from(host.querySelectorAll('button')).find((btn) => btn.textContent?.includes('查询失败'));
    await act(async () => retry!.click());
    expect(host.querySelector('a[href="/own-sites"]')?.textContent).toBe('添加自营站点');
    expect(host.textContent).toContain('同名站 #42 · —');
    expect(host.textContent).toContain('待核对 2 站');
    expect(host.textContent).toContain('无投放记录');
    expect(host.textContent).not.toContain('未配置');
  });

  it('按 200 个来源分片，避免逐站查询', async () => {
    api.getSites.mockResolvedValue(Array.from({ length: 201 }, (_, id) => ({ ...upstream, id: id + 1 })));
    summaries([]);
    await renderPage(<Sites />, '/sites');
    expect(api.getListingSummaries.mock.calls.map(([scopes]) => scopes.length)).toEqual([200, 1]);
  });

  it('从同名组进入目标再返回，保留筛选、页码和滚动位置', async () => {
    const scroll = vi.fn();
    vi.stubGlobal('scrollY', 880);
    vi.stubGlobal('scrollTo', scroll);
    api.getAccountTokenGroupPage.mockResolvedValue({ items: groups, page: 2, pageSize: 10, total: 12, stats: null });
    function Destination() {
      const location = useLocation();
      const navigate = useNavigate();
      return <button id="back" onClick={() => navigate(-1)}>{location.search}</button>;
    }
    const host = await renderDom(
      <MemoryRouter initialEntries={['/accounts/groups?page=2&pageSize=10&q=demo&model=chat&siteId=7&status=ready']}>
        <ToastProvider>
          <Routes>
            <Route path="/accounts/groups" element={<Accounts />} />
            <Route path="/own-sites/resources" element={<Destination />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
    const link = host.querySelectorAll<HTMLTableRowElement>('tbody tr')[1].querySelector<HTMLAnchorElement>('a[href*=listings]')!;
    await act(async () => link.click());
    const back = host.querySelector<HTMLButtonElement>('#back')!;
    expect(Object.fromEntries(new URLSearchParams(back.textContent!))).toMatchObject({ siteId: '2', upstreamSiteId: '7', accountId: '22', groupValue });
    await act(async () => back.click());
    expect(api.getAccountTokenGroupPage).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 2, pageSize: 10, q: 'demo', model: 'chat', siteId: 7, status: 'ready',
    }));
    expect(scroll).toHaveBeenCalledWith({ top: 880 });
  });

  it('本站来源按分组主键定位，反查不把组名写入 URL', async () => {
    api.getAccountTokenGroupPage.mockResolvedValue({ items: [{ ...groups[1], groupId: 42 }], total: 1, stats: null });
    const host = await renderPage(<Accounts />, '/accounts/groups?siteId=7&accountId=22&groupId=42');
    expect(api.getAccountTokenGroupPage).toHaveBeenCalledWith(expect.objectContaining({ siteId: 7, accountId: 22, groupId: 42 }));
    expect(api.getListingSummaries.mock.calls[0][0]).toEqual([{ groupId: 42 }]);
    const link = host.querySelector<HTMLAnchorElement>('tr.row-focus-highlight a[href*=listings]')!;
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
      tab: 'listings', siteId: '2', upstreamSiteId: '7', accountId: '22', groupId: '42',
    });
  });

  it('从本站精确定位单个令牌，清除定位后仍保留账号筛选', async () => {
    vi.stubGlobal('innerWidth', 375);
    api.getAccountTokensPage.mockResolvedValueOnce({ items: [tokens[1]], total: 1, page: 1, pageSize: 20 });
    const host = await renderPage(<Accounts />, '/accounts/tokens?accountId=22&focusTokenId=32&tokenId=32');
    expect(api.getAccountTokensPage).toHaveBeenCalledTimes(1);
    expect(api.getAccountTokensPage).toHaveBeenCalledWith(expect.objectContaining({ accountId: 22, tokenId: 32 }));
    expect(host.querySelector('.mobile-card.row-focus-highlight')?.textContent).toContain('令牌22');
    const clear = Array.from(host.querySelectorAll('button')).find((btn) => btn.textContent?.includes('清除定位'));
    await act(async () => clear!.click());
    expect(api.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, accountId: 22 });
  });

  it('反向定位停用站点时，仅当前网址显示隐藏项，不改用户偏好', async () => {
    const store = new Map([['metapi:sites:enabled-only', 'true']]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) });
    api.getSites.mockResolvedValue([{ ...upstream, status: 'disabled' }]);
    const host = await renderPage(<Sites />, '/sites?focusSiteId=7');
    expect(host.querySelector('tr.row-focus-highlight')?.textContent).toContain('上游甲');
    expect(store.get('metapi:sites:enabled-only')).toBe('true');
  });

  it('翻页时丢弃迟到的旧摘要', async () => {
    api.getAccountsPage.mockImplementation(async ({ page }) => ({ items: [accounts[page - 1]], page, total: 21, pageSize: 20 }));
    let finish!: () => void;
    api.getListingSummaries.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve([{ scope: { accountId: 21 }, ownSites: [site(101)] }]);
    }));
    const host = await renderPage(<Accounts />, '/accounts');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label=下一页]')!.click());
    expect(api.getListingSummaries.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => finish());
    expect(host.textContent).toContain('同名站 #2');
    expect(host.textContent).not.toContain('同名站 #101');
  });
});
