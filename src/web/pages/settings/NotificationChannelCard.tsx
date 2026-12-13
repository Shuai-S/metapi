import type { ReactNode } from 'react';
import { SettingsCard } from './SettingsControls.js';

type ChannelCardProps = {
  title: string;
  description: string;
  icon: ReactNode;
  enabled: boolean;
  stagger: number;
  warning?: boolean;
  toggles: ReactNode;
  children: ReactNode;
};

export function NotificationChannelCard({
  title, description, icon, enabled, stagger, warning, toggles, children,
}: ChannelCardProps) {
  return (
    <SettingsCard
      stagger={stagger}
      style={{ borderColor: enabled ? 'var(--color-primary)' : 'var(--color-border-light)' }}
    >
      <div className="notification-card-header">
        <div className="notification-card-heading">
          <div aria-hidden style={{
            width: 32, height: 32, borderRadius: 8,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: warning ? 'var(--color-warning)' : 'var(--color-primary)',
            background: warning ? 'var(--color-warning-soft)' : 'var(--color-primary-light)',
          }}>
            {icon}
          </div>
          <div>
            <div className="card-title" style={{ marginBottom: 0 }}>{title}</div>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{description}</div>
          </div>
        </div>
        <div className="notification-card-toggles">{toggles}</div>
      </div>
      {children}
    </SettingsCard>
  );
}

type ChannelToggleProps = {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
};

export function ChannelToggle({ label, checked, onChange }: ChannelToggleProps) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 38, cursor: 'pointer' }}>
      <span style={{ fontSize: 13, fontWeight: 500, color: checked ? 'var(--color-primary)' : 'var(--color-text-muted)' }}>
        {label}
      </span>
      <input
        type="checkbox"
        style={{ width: 16, height: 16, cursor: 'pointer' }}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}
