import type { CSSProperties, ReactNode } from 'react';

type SettingsCardProps = {
  title?: ReactNode;
  icon?: ReactNode;
  description?: ReactNode;
  stagger: number;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
};

export function SettingsCard({
  title, icon, description, stagger, className = '', style, children,
}: SettingsCardProps) {
  return (
    <div
      className={`card animate-slide-up stagger-${stagger} surface-card ${className}`.trim()}
      style={{ minWidth: 0, overflowWrap: 'anywhere', ...style }}
    >
      {icon ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          {icon}
          <span className="card-title" style={{ marginBottom: 0 }}>{title}</span>
        </div>
      ) : title && <div className="card-title">{title}</div>}
      {description && (
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: icon ? 14 : 12 }}>
          {description}
        </div>
      )}
      {children}
    </div>
  );
}

type SettingsSaveButtonProps = {
  saving: boolean;
  onClick: () => void;
  children: ReactNode;
};

export function SettingsSaveButton({ saving, onClick, children }: SettingsSaveButtonProps) {
  return (
    <button type="button" onClick={onClick} disabled={saving} aria-busy={saving} className="btn btn-primary">
      {saving ? (
        <>
          <span className="spinner spinner-sm" style={{ borderColor: 'rgba(255,255,255,0.3)', borderTopColor: 'white' }} />
          保存中...
        </>
      ) : children}
    </button>
  );
}
