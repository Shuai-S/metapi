import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ConnectionActionTone } from "./connectionActions.js";

export interface RowActionMenuAction {
  key: string;
  label: string;
  tone?: ConnectionActionTone;
  loading?: boolean;
  trailing?: React.ReactNode;
  onSelect: () => void;
}

interface RowActionMenuProps {
  actions: RowActionMenuAction[];
  "data-testid"?: string;
}

const TONE_CLASS: Record<ConnectionActionTone, string> = {
  primary: "btn-link-primary",
  info: "btn-link-info",
  warning: "btn-link-warning",
  danger: "btn-link-danger",
};

/**
 * 同一时刻只允许一个行内菜单展开：菜单每行一个，同时展开会互相遮挡。
 * 用模块级回调登记当前打开者，新菜单打开前先关掉旧的。
 */
let closeActiveMenu: (() => void) | null = null;

/** 行内「更多」菜单：把溢出动作从表格里收起来，避免动作列换行。 */
export default function RowActionMenu({ actions, ...rest }: RowActionMenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const closeSelf = useCallback(() => setOpen(false), []);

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
    // 非 DOM 环境（react-test-renderer 单测）没有 document，跳过全局监听。
    if (!open || typeof document === "undefined") {
      return;
    }
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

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
      {open && (
        <div className="row-action-menu-list" role="menu">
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
      )}
    </div>
  );
}