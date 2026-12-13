// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { buttonByText, renderPage, resizeViewport } from '../test-utils/renderer.js';
import OAuthManagement from './OAuthManagement.js';

vi.mock('../api.js', () => ({
  api: {
    getOAuthProviders: async () => ({ providers: [] }),
    getOAuthConnections: async () => ({ items: [], total: 0 }),
  },
}));

it.each(['筛选与操作', '导入 JSON', '新建 OAuth 连接'])('手机页头可打开%s', async (action) => {
  await resizeViewport(390);
  const page = await renderPage(<OAuthManagement />);
  const actions = page.querySelector('.page-header .page-actions')!;
  await act(async () => buttonByText(actions, action).click());
  if (action === '筛选与操作') {
    expect(document.querySelector('[placeholder="搜索账号 / 邮箱 / 站点 / 项目"]')).not.toBeNull();
    expect(buttonByText(actions, action).getAttribute('aria-expanded')).toBe('true');
  } else if (action === '导入 JSON') {
    expect(document.querySelector('[data-testid="oauth-import-file-input"]')).not.toBeNull();
    expect(buttonByText(document, '添加').disabled).toBe(true);
  } else {
    expect(document.querySelector('.oauth-drawer-header .modal-title')?.textContent).toBe(action);
  }
});

it('桌面页头保留导入和新建，筛选直接显示', async () => {
  await resizeViewport(1280);
  const page = await renderPage(<OAuthManagement />);
  const actions = page.querySelector('.page-header .page-actions')!;
  expect(Array.from(actions.querySelectorAll('button'), (button) => button.textContent)).toEqual([
    '导入 JSON', '新建 OAuth 连接',
  ]);
  expect(page.querySelector('[placeholder="搜索账号 / 邮箱 / 站点 / 项目"]')).not.toBeNull();
});
