import React, { createContext, useContext, useState, useCallback, useMemo, useRef } from 'react';

type ToastType = 'success' | 'error' | 'info';

/** 轻量动作按钮：Toast 只承接「去某处看一眼」这类跳转，复杂操作仍应进页面。 */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface Toast {
  id: number;
  type: ToastType;
  message: string;
  exiting?: boolean;
  action?: ToastAction;
}

interface ToastContextValue {
  toast: (type: ToastType, message: string, action?: ToastAction) => void;
  success: (message: string, action?: ToastAction) => void;
  error: (message: string, action?: ToastAction) => void;
  info: (message: string, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

const icons: Record<ToastType, React.ReactNode> = {
  success: <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>,
  error: <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" /></svg>,
  info: <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);

  const removeToast = useCallback((id: number) => {
    setToasts(prev => prev.map(t => t.id === id ? { ...t, exiting: true } : t));
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 250);
  }, []);

  const addToast = useCallback((type: ToastType, message: string, action?: ToastAction) => {
    const id = ++idRef.current;
    setToasts(prev => [...prev, { id, type, message, action }]);
    // 带动作的提示留出足够的点击时间。
    setTimeout(() => removeToast(id), action ? 6000 : 3200);
  }, [removeToast]);

  const success = useCallback((msg: string, action?: ToastAction) => addToast('success', msg, action), [addToast]);
  const error = useCallback((msg: string, action?: ToastAction) => addToast('error', msg, action), [addToast]);
  const info = useCallback((msg: string, action?: ToastAction) => addToast('info', msg, action), [addToast]);

  // Keep the context object stable so effect dependencies on `useToast()` do not refire
  // every time the toast list changes.
  const value = useMemo<ToastContextValue>(() => ({
    toast: addToast,
    success,
    error,
    info,
  }), [addToast, error, info, success]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-container">
        {toasts.map(t => (
          <div
            key={t.id}
            className={`toast toast-${t.type} ${t.exiting ? 'toast-exit' : ''}`}
            onClick={() => removeToast(t.id)}
            style={{ cursor: 'pointer' }}
          >
            <span style={{ flexShrink: 0, marginTop: 1 }}>{icons[t.type]}</span>
            <span style={{ fontSize: 13, lineHeight: 1.5 }}>{t.message}</span>
            {t.action ? (
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="toast-action"
                style={{ flexShrink: 0, border: '1px solid currentColor', color: 'inherit' }}
                onClick={(event) => {
                  event.stopPropagation();
                  removeToast(t.id);
                  t.action?.onClick();
                }}
              >
                {t.action.label}
              </button>
            ) : null}
            <div className="toast-progress" />
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
