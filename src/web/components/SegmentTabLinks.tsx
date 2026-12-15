import { NavLink } from "react-router-dom";

export type SegmentTabLink = { to: string; label: string };

type SegmentTabLinksProps = {
  items: SegmentTabLink[];
  /** 无障碍名称（nav aria-label）。 */
  label: string;
};

/**
 * 页内分段切换条：纯链接原语。
 * 不持有状态、不拦路由、不做段判断——高亮完全由当前 pathname 经 NavLink 推出，
 * 调用方只提供「路径 + 文案」数据。
 */
export function SegmentTabLinks({ items, label }: SegmentTabLinksProps) {
  return (
    <nav className="tabs segment-tab-links" aria-label={label}>
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end
          className={({ isActive }) => `tab${isActive ? " active" : ""}`}
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
