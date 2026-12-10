import { renderWithAct } from '../test-utils/renderer.js';
import { describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import SiteBadgeLink from './SiteBadgeLink.js';

describe('SiteBadgeLink', () => {
  it('renders a focus-navigation link when site id is valid', () => {
    const root = renderWithAct(
      <MemoryRouter>
        <SiteBadgeLink siteId={7} siteName="Demo Site" />
      </MemoryRouter>,
    );

    const link = root.root.findByType('a');
    expect(String(link.props.href || '')).toContain('/sites?focusSiteId=7');
    expect(String(link.props.className || '')).toContain('badge-link');
    expect(root.root.findByProps({ className: 'badge badge-muted' }).children.join('')).toContain('Demo Site');

    root.unmount();
  });

  it('opens the site url directly when provided', () => {
    const root = renderWithAct(
      <MemoryRouter>
        <SiteBadgeLink
          siteId={7}
          siteName="Demo Site"
          siteUrl="https://demo.example.com"
        />
      </MemoryRouter>,
    );

    const link = root.root.findByType('a');
    expect(String(link.props.href || '')).toBe('https://demo.example.com');
    expect(link.props.target).toBe('_blank');
    expect(link.props.rel).toBe('noopener noreferrer');

    root.unmount();
  });

  it('falls back to plain badge text when site id is invalid', () => {
    const root = renderWithAct(
      <MemoryRouter>
        <SiteBadgeLink siteId={0} siteName="Unknown Site" />
      </MemoryRouter>,
    );

    expect(root.root.findAllByType('a')).toHaveLength(0);
    expect(root.root.findByProps({ className: 'badge badge-muted' }).children.join('')).toContain('Unknown Site');

    root.unmount();
  });
});
