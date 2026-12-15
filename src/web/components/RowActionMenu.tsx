import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
/** 行内菜单色调：与 Accounts 页 connectionActions 的 RowActionMenuTone 同构，不跨域 import。 */
export type RowActionMenuTone = "primary" | "info" | "warning" | "danger";

export interface RowActionMenuAction {
  key: string;
  label: string;
  tone?: RowActionMenuTone;
  loading?: boolean;
  trailing?: React.ReactNode;
  onSelect: () => void;
}

interface RowActionMenuProps {
  actions: RowActionMenuAction[];
  "data-testid"?: string;
}

const TONE_CLASS: Record<RowActionMenuTone, string> = {
  primary: "btn-link-primary",
  info: "btn-link-info",
  warning: "btn-link-warning",
  danger: "btn-link-danger",
};

const MENU_MIN_WIDTH = 132;
const MENU_GAP = 4;
const MENU_VIEWPORT_MARGIN = 8;
/** 菜单浮在表格之上，但要低于弹层（--z-overlay: 320）与抽屉（--z-drawer: 340）。 */
const MENU_Z_INDEX = 300;

export interface RowMenuAnchor {
  bottom: number;
  right: number;
  width: number;
}

export interface RowMenuPosition {
  top: number;
  right: number;
  minWidth: number;
}

/**
 * 把「更多」按钮的视口矩形换算成浮层坐标：贴按钮下沿、右对齐、至少不越出视口右边。
 * 拆成纯函数是为了能在没有 DOM 的单测里验证。
 */
export function resolveRowMenuPosition(
  anchor: RowMenuAnchor,
  viewportWidth: number,
): RowMenuPosition {
  const right = Math.max(
    MENU_VIEWPORT_MARGIN,
    Math.round(viewportWidth - anchor.right),
  );
  return {
    top: Math.round(anchor.bottom + MENU_GAP),
    right,
    minWidth: Math.max(MENU_MIN_WIDTH, Math.round(anchor.width)),
  };
}

/**
 * 同一时刻只允许一个行内菜单展开：菜单每行一个，同时展开会互相遮挡。
 * 用模块级回调登记当前打开者，新菜单打开前先关掉旧的。
 */
let closeActiveMenu: (() => void) | null = null;

/**
 * 行内「更多」菜单：把溢出动作从表格里收起来，避免动作列换行。
 *
 * 展开后的浮层挂到 document.body 上并用 fixed 定位。
 * 表格行会建立自己的绘制层（行高亮、hover、动作列），绝对定位的浮层留在行内时会被后续行盖住，
 * 也会被祖先的 overflow/transform 裁剪，所以这里统一走 portal + fixed。
 */
export default function RowActionMenu({ actions, ...rest }: RowActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<RowMenuPosition | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeSelf = useCallback(() => setOpen(false), []);
  const canPortal = typeof document !== "undefined" && Boolean(document.body);

  const syncPosition = useCallback(() => {
    const trigger = containerRef.current;
    if (!trigger || typeof window === "undefined") {
      return;
    }
    const rect = trigger.getBoundingClientRect();
    setPosition(
      resolveRowMenuPosition(
        { bottom: rect.bottom, right: rect.right, width: rect.width },
        window.innerWidth,
      ),
    );
  }, []);

  const handleToggle = () => {
    if (open) {
      closeSelf();
      if (closeActiveMenu === closeSelf) {
        closeActiveMenu = null;
      }
      return;
    }
    closeActiveMenu?.();
    closeActiveMenu = closeSelf;
    setOpen(true);
  };

  useEffect(() => () => {
    if (closeActiveMenu === closeSelf) {
      closeActiveMenu = null;
    }
  }, [closeSelf]);

  useEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    syncPosition();
  }, [open, syncPosition]);

  useEffect(() => {
    // 非 DOM 环境（react-test-renderer 单测）没有 document，跳过全局监听。
    if (!open || typeof document === "undefined") {
      return;
    }
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (
        !containerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    // 浮层是 fixed 定位，滚动/改窗口大小后要跟着按钮重新贴边。
    const handleReposition = () => syncPosition();
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("resize", handleReposition);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("resize", handleReposition);
    };
  }, [open, syncPosition]);

  const menu = useMemo(() => {
    if (!open) {
      return null;
    }
    // portal 模式下等第一次测量完成再渲染，避免菜单先在左上角闪一下。
    if (canPortal && !position) {
      return null;
    }
    return (
      <div
        className="row-action-menu-list"
        role="menu"
        ref={menuRef}
        style={
          canPortal && position
            ? {
                position: "fixed",
                top: position.top,
                right: position.right,
                left: "auto",
                minWidth: position.minWidth,
                zIndex: MENU_Z_INDEX,
              }
            : undefined
        }
      >
        {actions.map((action) => (
          <button
            key={action.key}
            type="button"
            role="menuitem"
            className="btn btn-link"
            data-action={action.key}
            onClick={() => {
              closeSelf();
              if (closeActiveMenu === closeSelf) {
                closeActiveMenu = null;
              }
              action.onSelect();
            }}
          >
            {action.loading ? (
              <span className="spinner spinner-sm" />
            ) : (
              <span className={`row-action-menu-label ${action.tone ? TONE_CLASS[action.tone] : ""}`}>
                {action.label}
                {action.trailing}
              </span>
            )}
          </button>
        ))}
      </div>
    );
  }, [actions, canPortal, closeSelf, open, position]);

  if (actions.length === 0) {
    return null;
  }

  return (
    <div
      className="row-action-menu"
      ref={containerRef}
      data-testid={rest["data-testid"]}
    >
      <button
        type="button"
        className="btn btn-link"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={handleToggle}
      >
        更多
      </button>
      {canPortal ? (menu ? createPortal(menu, document.body) : null) : menu}
    </div>
  );
}