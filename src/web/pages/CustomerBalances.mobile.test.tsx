// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { buttonByText, renderPage, resizeViewport } from '../test-utils/renderer.js';
import CustomerBalances from './CustomerBalances.js';

const { snapshot, sync } = vi.hoisted(() => ({ snapshot: vi.fn(), sync: vi.fn() }));
const summary = { id: 10, siteId: 1, totalUsers: 2, totalBalance: 5, activeUsers: 1, lowBalanceUsers: 1 };
const users = [
  { id: 1, upstreamUserId: '100', username: 'Ada', groupName: 'basic', status: 'active', balance: -1, used: 2, quota: 1 },
  { id: 2, upstreamUserId: '101', username: 'Lin', groupName: 'pro', status: 'disabled', balance: 6, used: 7, quota: 13 },
];
vi.mock('../api.js', () => ({
  api: {
    getCustomerBalanceSites: async () => ({
      sites: [{
        siteId: 1,
        siteName: 'Hub',
        siteUrl: 'https://hub.example.com',
        platform: 'new-api',
        credential: { status: 'verified', capabilities: { usersRead: true } },
        latestSnapshot: summary,
      }],
    }),
    getCustomerBalanceSnapshots: async () => ({ snapshots: [summary] }),
    getCustomerBalanceSnapshot: snapshot,
    syncCustomerBalanceSite: sync,
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('innerWidth', 360);
  snapshot.mockResolvedValue({ users });
  sync.mockResolvedValue({ snapshot: summary });
});

it('手机卡片支持全部桌面排序字段，切换方向及屏宽时保留结果且不重查', async () => {
  const page = await renderPage(<CustomerBalances />);
  expect(page.querySelector('table')).toBeNull();
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(2);
  expect(page.querySelector('.mobile-card')?.textContent).toContain('basic');
  expect(page.querySelector('.mobile-card')?.textContent).toContain('$-1.00');
  const names = () => [...page.querySelectorAll('.mobile-card-title')].map((item) => item.textContent);
  expect(names()).toEqual(['Ada', 'Lin']);
  const sort = page.querySelector<HTMLButtonElement>('button[aria-label="客户排序字段"]')!;
  expect(sort.parentElement?.querySelectorAll('[role="option"]')).toHaveLength(8);
  await act(async () => sort.click());
  await act(async () => buttonByText(sort.parentElement!, '按已用排序').click());
  expect(names()).toEqual(['Lin', 'Ada']);
  await act(async () => buttonByText(page, '降序 ↓').click());
  expect(names()).toEqual(['Ada', 'Lin']);
  await resizeViewport(1200);
  expect(page.querySelector('.mobile-card')).toBeNull();
  expect(page.querySelector('th[aria-sort="ascending"]')?.textContent).toContain('已用');
  expect(snapshot).toHaveBeenCalledTimes(1);
});

it('筛选变化时忽略旧响应，清空筛选后可同步当前站点', async () => {
  const page = await renderPage(<CustomerBalances />);
  await act(async () => buttonByText(page, '筛选').click());
  const panel = document.querySelector('[role="dialog"]')!;
  expect(panel.textContent).toContain('筛选客户余额');
  let resolveOld!: (value: { users: typeof users }) => void;
  snapshot.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }))
    .mockResolvedValueOnce({ users: [users[0]] });
  await act(async () => buttonByText(panel, '全部状态').click());
  await act(async () => buttonByText(panel, 'active').click());
  const previousSignal = snapshot.mock.calls.at(-1)![2].signal;
  await act(async () => buttonByText(panel, '全部余额').click());
  await act(async () => buttonByText(panel, '负余额').click());
  expect(previousSignal.aborted).toBe(true);
  expect(snapshot.mock.calls.at(-1)![1]).toEqual({ search: '', status: 'active', balance: 'negative' });
  await act(async () => resolveOld({ users }));
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(1);
  await act(async () => buttonByText(panel, '清空筛选').click());
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(2);
  await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="关闭筛选"]')!.click());
  await act(async () => buttonByText(page, '同步余额').click());
  expect(sync).toHaveBeenCalledWith(1);
});
