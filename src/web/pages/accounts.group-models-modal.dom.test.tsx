// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { renderDom, flushMicrotasks } from '../test-utils/renderer.js';
import GroupModelsModal from './accounts/GroupModelsModal.js';

const { getAccountGroupModelsPage } = vi.hoisted(() => ({
  getAccountGroupModelsPage: vi.fn(),
}));

vi.mock('../api.js', () => ({
  api: { getAccountGroupModelsPage },
}));

const TARGET = {
  accountId: 7,
  accountName: 'alpha',
  groupValue: 'vip',
  groupName: 'VIP 分组',
  rateMultiplier: 0.8,
};

// 弹框布局只能在真实 DOM 里验证：只让模型列表滚动，且 Esc 可关闭。
describe('GroupModelsModal 布局', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('scrolls only the model list and closes on Escape', async () => {
    getAccountGroupModelsPage.mockResolvedValue({
      accountId: 7,
      groupValue: 'vip',
      status: 'ready',
      source: 'pricing',
      fetchedAt: '2026-01-02T00:00:00.000Z',
      errorMessage: null,
      total: 2,
      modelTotal: 2,
      page: 1,
      pageSize: 50,
      hasMore: false,
      models: ['claude-3', 'gpt-4o'],
    });

    const onClose = vi.fn();
    await renderDom(<GroupModelsModal target={TARGET} onClose={onClose} />);
    await flushMicrotasks(3);

    // CenteredModal 通过 createPortal 挂到 document.body，不在 renderDom 的宿主节点里。
    const body = document.querySelector('.modal-body') as HTMLElement;
    expect(body.style.overflow).toBe('hidden');
    const list = body.querySelector('ul')?.parentElement as HTMLElement;
    expect(list.style.overflowY).toBe('auto');
    expect(list.style.maxHeight).toContain('50vh');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
