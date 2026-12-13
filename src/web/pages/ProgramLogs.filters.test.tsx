// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { buttonByText, renderPage, resizeViewport } from '../test-utils/renderer.js';
import ProgramLogs from './ProgramLogs.js';

const { getEvents, markEventRead } = vi.hoisted(() => ({ getEvents: vi.fn(), markEventRead: vi.fn() }));
vi.mock('../api.js', () => ({ api: { getEvents, markEventRead } }));
const events = Array.from({ length: 50 }, (_, index) => ({
  id: index + 1, type: 'status', title: `事件 ${index + 1}`, level: 'info', read: false,
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('innerWidth', 390);
  getEvents.mockResolvedValue(events);
  markEventRead.mockResolvedValue({ success: true });
});

it('仅看未读时，标记一行后从当前列表长度继续加载，并保留桌面筛选状态', async () => {
  const page = await renderPage(<ProgramLogs />);
  await act(async () => buttonByText(page, '筛选').click());
  const panel = document.querySelector('[role="dialog"]')!;
  await act(async () => panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="关闭筛选"]')!.click());
  await act(async () => buttonByText(page, '标记已读').click());
  expect(markEventRead).toHaveBeenCalledWith(1);
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(49);
  getEvents.mockResolvedValueOnce([{ ...events[0], id: 51, title: '最新一条' }]);
  await act(async () => buttonByText(page, '加载更多').click());
  expect(getEvents.mock.calls.at(-1)![0]).toBe('limit=50&offset=49&read=false');
  expect(page.textContent).toContain('最新一条');
  await resizeViewport(1200);
  expect(page.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  expect(page.querySelectorAll('tbody tr')).toHaveLength(50);
});

it('切换日志条件时，过期请求不会覆盖当前列表', async () => {
  let resolveOld!: (value: typeof events) => void;
  getEvents.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }))
    .mockResolvedValueOnce([events[1]]);
  const page = await renderPage(<ProgramLogs />);
  await act(async () => buttonByText(page, '筛选').click());
  const panel = document.querySelector('[role="dialog"]')!;
  await act(async () => panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => resolveOld(events));
  expect(page.querySelectorAll('.mobile-card')).toHaveLength(1);
  expect(page.querySelector('.mobile-card-title')?.textContent).toBe('事件 2');
});
