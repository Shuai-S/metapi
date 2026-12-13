import React, { useEffect, useState, useCallback } from 'react';
import { useDialog } from './useDialog.js';

type MobileDrawerProps = {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  title?: React.ReactNode;
  closeLabel?: string;
  side?: 'left' | 'right';
};

function MobileDrawer({
  open,
  onClose,
  children,
  title,
  closeLabel = '关闭导航',
  side = 'left',
}: MobileDrawerProps) {
  const [shouldRender, setShouldRender] = useState(open);
  const [isClosing, setIsClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setShouldRender(true);
      setIsClosing(false);
    } else if (shouldRender) {
      setIsClosing(true);
      const timer = setTimeout(() => {
        setShouldRender(false);
        setIsClosing(false);
      }, 280);
      return () => clearTimeout(timer);
    }
  }, [open]);

  const handleClose = useCallback(() => {
    setIsClosing(true);
    onClose();
  }, [onClose]);

  const dialog = useDialog(open && shouldRender, handleClose);

  if (!shouldRender) return null;

  return dialog.render(
    <div className={`mobile-drawer-root ${isClosing ? 'is-closing' : ''}`} inert={!open}>
      <div
        className="mobile-drawer-backdrop"
        onClick={dialog.close}
        aria-hidden="true"
      />
      <div
        {...dialog.panelProps}
        className={`mobile-drawer-panel mobile-drawer-panel-${side}`}
        aria-labelledby={title ? dialog.titleId : undefined}
        aria-label={title ? undefined : '导航'}
      >
        <div className="mobile-drawer-toolbar">
          {title ? (
            <div className="mobile-drawer-title" id={dialog.titleId}>
              {title}
            </div>
          ) : <div />}
          <button type="button" className="mobile-drawer-close" onClick={dialog.close} aria-label={closeLabel}>
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export { MobileDrawer };
export default MobileDrawer;
