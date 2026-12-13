// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { buttonByText, renderPage, resizeViewport } from '../test-utils/renderer.js';
import Monitors from './Monitors.js';

vi.mock('../api.js', () => ({
  api: {
    getMonitorConfig: async () => ({ ldohCookieConfigured: false }),
    initMonitorSession: async () => ({}),
  },
}));

beforeEach(() => vi.stubGlobal('innerWidth', 320));

it('窄屏和桌面共用站点切换、刷新与新窗口操作', async () => {
  const page = await renderPage(<Monitors />);
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    const tabs = page.querySelectorAll<HTMLButtonElement>('.monitor-tab');
    await act(async () => tabs[1].click());
    expect(tabs[1].getAttribute('aria-pressed')).toBe('true');
    const frame = page.querySelector('iframe');
    const actions = page.querySelector('.page-header .page-actions')!;
    await act(async () => buttonByText(actions, '刷新').click());
    expect(page.querySelector('iframe')).not.toBe(frame);
    await resizeViewport(1200);
    await act(async () => buttonByText(actions, '新窗口打开').click());
    expect(open).toHaveBeenCalledWith(frame?.src, '_blank', 'noopener,noreferrer');
  } finally {
    open.mockRestore();
  }
});
