import type { ReactNode } from 'react';

type PageHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  actionsClassName?: string;
};

/** 管理页只提供内容，标题间距、操作区换行和窄屏排列由共用样式负责。 */
export default function PageHeader({
  title, description, actions, children, className = '', actionsClassName = '',
}: PageHeaderProps) {
  return (
    <div className={`page-header ${className}`.trim()}>
      <div className="page-heading">
        <h2 className="page-title">{title}</h2>
        {description != null && <div className="page-description">{description}</div>}
      </div>
      {children}
      {actions != null && <div className={`page-actions ${actionsClassName}`.trim()}>{actions}</div>}
    </div>
  );
}
