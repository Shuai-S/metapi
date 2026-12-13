// @vitest-environment jsdom
import { act, StrictMode, useState } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { buttonByText, renderDom } from '../test-utils/renderer.js';
import CenteredModal from './CenteredModal.js';
import MobileDrawer from './MobileDrawer.js';
import MobileFilterSheet from './MobileFilterSheet.js';

async function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event;
}

async function click(button: HTMLElement) {
  await act(async () => {
    button.focus();
    button.click();
  });
}

describe('V1 dialog interactions', () => {
  it('labels the modal, skips inaccessible controls and wraps Tab in both directions', async () => {
    const onClose = vi.fn();
    await renderDom(
      <CenteredModal open title={<span>编辑</span>} onClose={onClose} showCloseButton={false}>
        <button disabled>禁用</button>
        <div hidden><button>隐藏</button></div>
        <input />
        <button>保存</button>
        <button tabIndex={-1}>跳过</button>
        <div style={{ display: 'none' }}><button>隐藏</button></div>
      </CenteredModal>,
    );
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(panel.getAttribute('aria-labelledby')!)?.textContent).toBe('编辑');
    const first = panel.querySelector('input')!;
    const last = buttonByText(panel, '保存');
    expect(document.activeElement).toBe(first);
    expect((await press('Tab', { shiftKey: true })).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
    expect((await press('Tab')).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    expect((await press('Tab')).defaultPrevented).toBe(false);
    await press('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps focus on a read-only panel when it has no tab stops', async () => {
    await renderDom(
      <CenteredModal open title="进度" onClose={vi.fn()} showCloseButton={false}>加载中</CenteredModal>,
    );
    const panel = document.querySelector('[role="dialog"]');
    expect(document.activeElement).toBe(panel);
    expect((await press('Tab')).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(panel);
  });

  it('ignores IME and handled Escape, then restores each opener and the original scroll state', async () => {
    document.body.style.overflow = 'scroll';
    onTestFinished(() => { document.body.style.overflow = ''; });
    function Example() {
      const [outer, setOuter] = useState(false);
      const [inner, setInner] = useState(false);
      return (
        <>
          <button onClick={() => setOuter(true)}>打开</button>
          <CenteredModal open={outer} title="查询" onClose={() => setOuter(false)} closeOnEscape>
            <button onClick={() => setInner(true)}>条件</button>
            <MobileFilterSheet open={inner} onClose={() => setInner(false)}>
              <input autoFocus />
            </MobileFilterSheet>
          </CenteredModal>
        </>
      );
    }
    const host = await renderDom(<StrictMode><Example /></StrictMode>);
    const opener = buttonByText(host, '打开');
    await click(opener);
    const innerOpener = buttonByText(document, '条件');
    await click(innerOpener);
    const drawer = document.querySelector('.mobile-drawer-panel')!;
    expect(document.getElementById(drawer.getAttribute('aria-labelledby')!)?.textContent).toBe('筛选');
    const input = drawer.querySelector('input')!;
    expect(document.activeElement).toBe(input);
    expect(document.body.style.overflow).toBe('hidden');
    await press('Escape', { isComposing: true });
    await press('Escape', { keyCode: 229 });
    input.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
    await press('Escape');
    expect(document.activeElement).toBe(input);
    await press('Escape');
    expect(document.activeElement).toBe(innerOpener);
    expect(document.body.style.overflow).toBe('hidden');
    expect(drawer.closest('[inert]')).toBeTruthy();
    await press('Escape');
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe('scroll');
  });

  it('keeps the child on top on simultaneous mount even if its Escape policy is disabled', async () => {
    const onClose = vi.fn();
    const closeChild = vi.fn();
    await renderDom(
      <MobileDrawer open onClose={onClose}>
        <CenteredModal open title="确认" onClose={closeChild}>确认内容</CenteredModal>
      </MobileDrawer>,
    );
    const lower = document.querySelector('.mobile-drawer-panel')!;
    expect(lower.getAttribute('aria-label')).toBe('导航');
    expect(lower.closest('[inert]')).toBeTruthy();
    const topClose = document.querySelector<HTMLButtonElement>('.modal-close-button')!;
    expect(document.activeElement).toBe(topClose);
    await press('Escape');
    await act(async () => lower.querySelector('button')!.click());
    expect(onClose).not.toHaveBeenCalled();
    expect(closeChild).not.toHaveBeenCalled();
    await click(topClose);
    expect(closeChild).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the scroll lock and the original opener when the lower dialog unmounts first', async () => {
    function Example() {
      const [lower, setLower] = useState(false);
      const [upper, setUpper] = useState(false);
      return (
        <>
          <button onClick={() => setLower(true)}>打开</button>
          {lower && <MobileDrawer open onClose={() => setLower(false)}>
            <button onClick={() => setUpper(true)}>详情</button>
          </MobileDrawer>}
          <CenteredModal open={upper} title="详情" onClose={() => setUpper(false)} closeOnEscape>
            <button onClick={() => setLower(false)}>卸载下层</button>
          </CenteredModal>
        </>
      );
    }
    const host = await renderDom(<Example />);
    const opener = buttonByText(host, '打开');
    await click(opener);
    await click(buttonByText(document, '详情'));
    const button = buttonByText(document, '卸载下层');
    await click(button);
    expect(document.activeElement).toBe(button);
    expect(document.body.style.overflow).toBe('hidden');
    await press('Escape');
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe('');
  });

  it('connects the Tab order across a portalled menu and gives the menu first Escape', async () => {
    const onClose = vi.fn();
    function Menu() {
      const [open, setOpen] = useState(true);
      return (
        <MobileDrawer open title="设置" onClose={onClose}>
          <button aria-haspopup="menu" aria-expanded={open} aria-controls="menu">选项</button>
          {open && createPortal(
            <div role="menu" id="menu" onKeyDown={(event) => {
              if (event.key === 'Escape') setOpen(false);
            }}>
              <button role="menuitem">菜单项</button>
            </div>,
            document.body,
          )}
          <button>保存</button>
        </MobileDrawer>
      );
    }
    await renderDom(<Menu />);
    const trigger = buttonByText(document, '选项');
    const item = buttonByText(document, '菜单项');
    trigger.focus();
    await press('Tab');
    expect(document.activeElement).toBe(item);
    await press('Tab');
    expect(document.activeElement).toBe(buttonByText(document, '保存'));
    await press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(item);
    await press('Escape');
    expect(item.isConnected).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    trigger.focus();
    await press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
