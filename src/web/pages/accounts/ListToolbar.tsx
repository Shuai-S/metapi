import PageHeader from '../../components/PageHeader.js';
import React, { useEffect, useRef, useState } from 'react';
import ModernSelect from '../../components/ModernSelect.js';
import ResponsiveFilterPanel from '../../components/ResponsiveFilterPanel.js';
import { formInputStyle } from '../../components/formStyles.js';

export type ToolbarOption = { value: string; label: string };

export type ToolbarSearch = {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  testId?: string;
  mobileTestId?: string;
};

export type ToolbarFilter = {
  key: string;
  label: string;
  value: string;
  options: ToolbarOption[];
  onChange: (next: string) => void;
  width?: number;
  searchPlaceholder?: string;
  testId?: string;
};

export type ToolbarSort = {
  value: string;
  options: ToolbarOption[];
  onChange: (next: string) => void;
  direction: 'asc' | 'desc';
  onDirectionChange: (next: 'asc' | 'desc') => void;
  /** false 用于「自定义排序」这类没有方向的字段。 */
  showDirection?: boolean;
  width?: number;
  testId?: string;
};

export type ToolbarMoreItem = {
  key: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
};

export type ListToolbarProps = {
  title: string;
  summary?: React.ReactNode;
  primary?: React.ReactNode;
  tabs: React.ReactNode;
  search: ToolbarSearch;
  /**
   * 第二条独立搜索框（用「模型」这类跨字段关键词）：不和主搜索混在同一个输入框里，
   * 移动端也单独成一栏。
   */
  secondarySearch?: ToolbarSearch;
  filters?: ToolbarFilter[];
  sort?: ToolbarSort;
  more?: { items: ToolbarMoreItem[]; label?: string };
  onReset?: () => void;
  isDirty?: boolean;
  isMobile: boolean;
  mobilePanelTitle: string;
  testIdPrefix: string;
};

const SEARCH_STYLE: React.CSSProperties = {
  ...formInputStyle,
  height: 34,
  padding: '7px 12px',
};

/**
 * 列表页统一工具栏：第 1 行标题 + 统计 + 唯一主操作，第 2 行页签 + 查询控件。
 * 移动端复用同一份 search / filters / sort 描述生成筛选面板，页面不再手写 mobileContent。
 */
export default function ListToolbar({
  title,
  summary,
  primary,
  tabs,
  search,
  secondarySearch,
  filters = [],
  sort,
  more,
  onReset,
  isDirty = false,
  isMobile,
  mobilePanelTitle,
  testIdPrefix,
}: ListToolbarProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    if (typeof document === 'undefined') return;
    const close = (event: any) => {
      if (menuRef.current && event?.target && menuRef.current.contains(event.target)) return;
      setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const filterNodes = filters.map((filter) => (
    <div
      key={filter.key}
      className="list-toolbar-filter"
      style={{ minWidth: filter.width ?? 132, position: 'relative', zIndex: 20 }}
    >
      <ModernSelect
        size="sm"
        value={filter.value}
        onChange={filter.onChange}
        options={filter.options}
        placeholder={filter.label}
        aria-label={filter.label}
        searchable={Boolean(filter.searchPlaceholder)}
        searchPlaceholder={filter.searchPlaceholder}
        data-testid={filter.testId ?? `${testIdPrefix}-filter-${filter.key}`}
      />
    </div>
  ));

  const showDirection = Boolean(sort && (sort.showDirection ?? sort.value !== 'custom'));
  const sortNode = sort ? (
    <div className="list-toolbar-sort" style={{ position: 'relative', zIndex: 20 }}>
      <div style={{ minWidth: sort.width ?? 132 }}>
        <ModernSelect
          size="sm"
          value={sort.value}
          onChange={sort.onChange}
          options={sort.options}
          placeholder="排序"
          data-testid={sort.testId ?? `${testIdPrefix}-sort`}
        />
      </div>
      {showDirection && (
        <div className="list-toolbar-direction">
          <button
            type="button"
            aria-label="升序"
            title="升序"
            data-testid={`${testIdPrefix}-sort-asc`}
            className={`list-toolbar-direction-button${sort.direction === 'asc' ? ' is-active' : ''}`}
            onClick={() => sort.onDirectionChange('asc')}
          >
            ↑
          </button>
          <button
            type="button"
            aria-label="降序"
            title="降序"
            data-testid={`${testIdPrefix}-sort-desc`}
            className={`list-toolbar-direction-button${sort.direction === 'desc' ? ' is-active' : ''}`}
            onClick={() => sort.onDirectionChange('desc')}
          >
            ↓
          </button>
        </div>
      )}
    </div>
  ) : null;

  const moreNode = more && more.items.length > 0 ? (
    <div className="list-toolbar-more" ref={menuRef}>
      <button
        type="button"
        className="btn btn-ghost"
        style={{ border: '1px solid var(--color-border)' }}
        aria-label={more.label ?? '更多操作'}
        data-testid={`${testIdPrefix}-more`}
        onClick={() => setMenuOpen((open) => !open)}
      >
        {more.label ?? '⋯'}
      </button>
      {menuOpen && (
        <div className="list-toolbar-menu" role="menu">
          {more.items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="list-toolbar-menu-item"
              disabled={item.disabled}
              data-testid={item.testId ?? `${testIdPrefix}-more-${item.key}`}
              onClick={() => {
                setMenuOpen(false);
                item.onClick();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  ) : null;

  const resetNode = onReset && isDirty ? (
    <button
      type="button"
      className="btn btn-ghost list-toolbar-reset"
      style={{ border: '1px solid var(--color-border)' }}
      data-testid={`${testIdPrefix}-reset`}
      onClick={onReset}
    >
      重置
    </button>
  ) : null;

  const searchNode = (testId?: string) => (
    <div className="list-toolbar-search">
      <input
        {...(testId ? { 'data-testid': testId } : {})}
        value={search.value}
        onChange={(event) => search.onChange(event.target.value)}
        placeholder={search.placeholder}
        style={SEARCH_STYLE}
      />
    </div>
  );

  const secondarySearchNode = (testId?: string) => (
    <div className="list-toolbar-secondary-search">
      <input
        {...(testId ? { 'data-testid': testId } : {})}
        value={secondarySearch?.value ?? ''}
        onChange={(event) => secondarySearch?.onChange(event.target.value)}
        placeholder={secondarySearch?.placeholder ?? ''}
        style={SEARCH_STYLE}
      />
    </div>
  );

  const moreButtons = more
    ? more.items.map((item) => (
        <button
          key={item.key}
          type="button"
          className="btn btn-ghost"
          style={{ border: '1px solid var(--color-border)' }}
          disabled={item.disabled}
          data-testid={`${testIdPrefix}-mobile-more-${item.key}`}
          onClick={() => {
            setPanelOpen(false);
            item.onClick();
          }}
        >
          {item.label}
        </button>
      ))
    : [];

  const mobileContent = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>关键词查询</div>
        {searchNode(search.mobileTestId ?? search.testId)}
      </div>
      {secondarySearch && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>模型名称</div>
          {secondarySearchNode(
            secondarySearch.mobileTestId ?? secondarySearch.testId ?? `${testIdPrefix}-mobile-model-search`,
          )}
        </div>
      )}
      {filters.map((filter) => (
        <div
          key={`mobile-${filter.key}`}
          style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{filter.label}</div>
          <ModernSelect
            value={filter.value}
            onChange={filter.onChange}
            options={filter.options}
            placeholder={filter.label}
            aria-label={filter.label}
            searchable={Boolean(filter.searchPlaceholder)}
            searchPlaceholder={filter.searchPlaceholder}
          />
        </div>
      ))}
      {sort && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>排序方式</div>
          <ModernSelect
            value={sort.value}
            onChange={sort.onChange}
            options={sort.options}
            placeholder="排序"
          />
          {showDirection && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className={`btn btn-ghost${sort.direction === 'asc' ? ' is-active' : ''}`}
                style={{ border: '1px solid var(--color-border)' }}
                aria-label="升序"
                onClick={() => sort.onDirectionChange('asc')}
              >
                ↑ 升序
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ border: '1px solid var(--color-border)' }}
                aria-label="降序"
                onClick={() => sort.onDirectionChange('desc')}
              >
                ↓ 降序
              </button>
            </div>
          )}
        </div>
      )}
      {moreButtons.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>更多操作</div>
          {moreButtons}
        </div>
      )}
      {onReset && (
        <button
          type="button"
          className="btn btn-ghost"
          style={{ border: '1px solid var(--color-border)' }}
          data-testid={`${testIdPrefix}-mobile-reset`}
          onClick={() => {
            setPanelOpen(false);
            onReset();
          }}
        >
          重置查询条件
        </button>
      )}
    </div>
  );

  return (
    <div className="list-toolbar" data-testid={`${testIdPrefix}-toolbar`}>
      <PageHeader
        title={title}
        description={summary ? <span className="list-toolbar-summary" data-testid={`${testIdPrefix}-summary`}>{summary}</span> : null}
        className="list-toolbar-head"
        actionsClassName="accounts-page-actions"
        actions={primary || isMobile ? (
          <>
            {primary}
            {isMobile && (
              <button
                type="button"
                className="btn btn-ghost list-toolbar-mobile-trigger"
                data-testid={`${testIdPrefix}-mobile-filter-trigger`}
                onClick={() => setPanelOpen(true)}
              >
                筛选
              </button>
            )}
          </>
        ) : null}
      >
        <div className="list-toolbar-tabs">{tabs}</div>
      </PageHeader>

      {!isMobile && (
        <div className="list-toolbar-row">
          <div className="list-toolbar-query">
            <div className="list-toolbar-search-group">
              {searchNode(search.testId)}
              {secondarySearch ? secondarySearchNode(secondarySearch.testId) : null}
            </div>
            {filterNodes}
            {sortNode}
            {moreNode}
            {resetNode}
          </div>
        </div>
      )}

      <ResponsiveFilterPanel
        isMobile={isMobile}
        mobileOpen={panelOpen}
        onMobileClose={() => setPanelOpen(false)}
        mobileTitle={mobilePanelTitle}
        mobileContent={mobileContent}
      />
    </div>
  );
}
