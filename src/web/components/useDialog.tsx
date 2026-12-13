import { createContext, useContext, useId, useInsertionEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const ParentDialog = createContext<string | null>(null);

interface DialogLayer {
  id: string;
  parentId: string | null;
  panel: HTMLDivElement | null;
  opener: HTMLElement | null;
  escape: (event: KeyboardEvent) => void;
}

const dialogs = new WeakMap<Document, { stack: DialogLayer[]; overflow: string }>();
const popupTrigger = '[aria-expanded="true"]:is([aria-haspopup], [role="combobox"])';

function candidates(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]',
  ));
}

function isTabStop(node: HTMLElement) {
  if (node.tabIndex < 0 || node.matches(':disabled, input[type="hidden"]')) return false;
  if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true });
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function focusPanel(panel: HTMLElement) {
  if (!panel.contains(panel.ownerDocument.activeElement)) {
    (candidates(panel).find(isTabStop) ?? panel).focus({ preventScroll: true });
  }
}

function cycleTab(panel: HTMLElement, event: KeyboardEvent) {
  const doc = panel.ownerDocument;
  const active = doc.activeElement;
  const stops = candidates(panel).filter(isTabStop);
  const trigger = panel.querySelector<HTMLElement>(popupTrigger);
  const controls = trigger?.getAttribute('aria-controls');
  const popup = controls ? doc.getElementById(controls) : null;
  // 通过 portal 渲染的菜单在 DOM 中不跟随触发器，按逻辑顺序衔接焦点。
  if (trigger && popup && !panel.contains(popup)) {
    stops.splice(stops.indexOf(trigger) + 1, 0, ...candidates(popup).filter(isTabStop));
  }
  const index = stops.findIndex((stop) => stop === active);
  const next = index + (event.shiftKey ? -1 : 1);
  if (index >= 0 && next >= 0 && next < stops.length
    && panel.contains(active) === panel.contains(stops[next])) return;
  event.preventDefault();
  const target = index < 0 || !stops[next] ? stops.at(event.shiftKey ? -1 : 0) : stops[next];
  (target ?? panel).focus();
}

function handleKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const layer = dialogs.get(event.currentTarget as Document)?.stack.at(-1);
  if (!layer) return;
  if (event.key === 'Tab' && layer.panel) cycleTab(layer.panel, event);
  if (event.key === 'Escape' && !layer.panel?.querySelector(popupTrigger)) layer.escape(event);
}

function syncLayers(stack: DialogLayer[]) {
  stack.forEach(({ panel }, index) => {
    const backdrop = panel?.parentElement;
    if (!backdrop) return;
    backdrop.toggleAttribute('inert', index !== stack.length - 1);
    // 抽屉与居中弹窗的默认层级不同，混合嵌套时以打开顺序为准。
    backdrop.style.zIndex = index ? `calc(var(--z-drawer) + ${index})` : '';
  });
}

function mountDialog(doc: Document, layer: DialogLayer) {
  const body = doc.body;
  const state = dialogs.get(doc) ?? { stack: [], overflow: body.style.overflow };
  const { stack } = state;
  if (!stack.length) {
    dialogs.set(doc, state);
    body.style.overflow = 'hidden';
    doc.addEventListener('keydown', handleKeyDown);
  }
  // 同次挂载时，React 先执行子组件的布局 effect。
  const child = stack.findIndex((item) => item.parentId === layer.id);
  stack.splice(child < 0 ? stack.length : child, 0, layer);
  syncLayers(stack);
  if (stack.at(-1) === layer && layer.panel) focusPanel(layer.panel);

  return () => {
    const index = stack.indexOf(layer);
    stack.splice(index, 1);
    syncLayers(stack);
    if (!stack.length) {
      dialogs.delete(doc);
      doc.removeEventListener('keydown', handleKeyDown);
      body.style.overflow = state.overflow;
    }
    if (stack[index]) {
      stack[index].opener = layer.opener;
      return;
    }
    // 带退出动画的面板仍在 DOM 中，等 React 提交时的选区恢复结束后再归还焦点。
    const previous = stack.at(-1);
    queueMicrotask(() => {
      if (dialogs.get(doc)?.stack.at(-1) !== previous) return;
      const parent = previous?.panel;
      if (layer.opener?.isConnected && (!parent || parent.contains(layer.opener))) {
        layer.opener.focus({ preventScroll: true });
      }
      if (parent) focusPanel(parent);
    });
  };
}

export function useDialog(active: boolean, onClose: () => void, closeOnEscape = true) {
  const id = useId();
  const parentId = useContext(ParentDialog);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const escape = useRef<(() => void) | null>(null);
  const doc = typeof document !== 'undefined' && document.body?.style ? document : null;

  // 子元素的 autoFocus 会在布局 effect 前执行，先保存触发按钮。
  useInsertionEffect(() => {
    if (active && doc) opener.current = doc.activeElement as HTMLElement | null;
  }, [active, doc]);

  useLayoutEffect(() => {
    escape.current = closeOnEscape ? onClose : null;
  }, [closeOnEscape, onClose]);

  useLayoutEffect(() => {
    if (!active || !doc) return;
    return mountDialog(doc, {
      id, parentId, panel: panel.current, opener: opener.current,
      escape(event) {
        if (!escape.current) return;
        event.preventDefault();
        escape.current();
      },
    });
  }, [active, doc, id, parentId]);

  function close() {
    if (active && (!doc || dialogs.get(doc)?.stack.at(-1)?.id === id)) onClose();
  }

  function render(content: ReactNode) {
    const dialog = <ParentDialog value={id}>{content}</ParentDialog>;
    return doc && typeof doc.body.appendChild === 'function' && typeof doc.body.removeChild === 'function'
      ? createPortal(dialog, doc.body)
      : dialog;
  }

  const panelProps = { ref: panel, role: 'dialog', 'aria-modal': true, tabIndex: -1 };
  return { titleId: id, panelProps, close, render };
}
