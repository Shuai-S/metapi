// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import RowActionMenu from './RowActionMenu.js';

// jsdom 没有布局，这里给「更多」按钮一个固定视口矩形，验证浮层按按钮位置贴边。
function stubTriggerRect(host: HTMLElement) {
  const trigger = host.querySelector('.row-action-menu') as HTMLElement | null;
  if (!trigger) throw new Error('menu trigger missing');
  trigger.getBoundingClientRect = () =>
    ({ top: 100, bottom: 120, right: 900, left: 850, width: 50, height: 20, x: 850, y: 100, toJSON: () => ({}) }) as DOMRect;
}

function cleanup(host: HTMLElement, root: ReturnType<typeof createRoot>) {
  return async () => {
    await act(async () => root.unmount());
    host.remove();
    document.querySelectorAll('.row-action-menu-list').forEach((node) => node.remove());
    vi.unstubAllGlobals();
  };
}

describe('RowActionMenu 浮层层级', () => {
  it('展开后挂到 body 并用 fixed 定位，避免被表格行盖住', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = cleanup(host, root);
    try {
      await act(async () =>
        root.render(
          createElement('table', null,
            createElement('tbody', null,
              createElement('tr', null,
                createElement('td', null,
                  createElement(RowActionMenu, {
                    actions: [{ key: 'delete', label: '删除', onSelect: vi.fn() }],
                  }),
                ),
              ),
            ),
          ),
        ),
      );
      stubTriggerRect(host);
      const trigger = host.querySelector('button') as HTMLButtonElement;
      await act(async () => trigger.click());

      const list = document.querySelector('.row-action-menu-list') as HTMLElement;
      expect(list).toBeTruthy();
      // 关键断言：浮层不是表格行的后代，因此任何行级绘制层都盖不住它。
      expect(host.contains(list)).toBe(false);
      expect(list.parentElement).toBe(document.body);
      expect(list.style.position).toBe('fixed');
      expect(list.style.top).toBe('124px');
      expect(list.style.right).toBe(window.innerWidth - 900 + 'px');
    } finally {
      await done();
    }
  });

  it('点击浮层内的动作不会被当成外部点击提前关闭', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = cleanup(host, root);
    const onSelect = vi.fn();
    try {
      await act(async () =>
        root.render(
          createElement(RowActionMenu, {
            actions: [{ key: 'pin', label: '置顶', onSelect }],
          }),
        ),
      );
      stubTriggerRect(host);
      const trigger = host.querySelector('button') as HTMLButtonElement;
      await act(async () => trigger.click());

      const item = document.querySelector('[data-action="pin"]') as HTMLButtonElement;
      await act(async () => {
        item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        item.click();
      });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(document.querySelector('.row-action-menu-list')).toBeNull();
    } finally {
      await done();
    }
  });
});

