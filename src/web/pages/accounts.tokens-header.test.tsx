import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import Accounts from './Accounts.js';
import { installAccountsSnapshotCompat } from '../test-utils/testApiCompat.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getSites: vi.fn(),
    getAccountTokens: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

describe('Accounts tokens embedded header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installAccountsSnapshotCompat(apiMock);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('reuses the accounts page header when showing the 账号令牌 segment', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'session-user',
        accessToken: 'session-token',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Session Site', platform: 'new-api', status: 'active', url: 'https://session.example.com' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Session Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokens.mockResolvedValue([]);

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts?tab=tokens']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const pageHeaders = root.root.findAll((node) => {
        const className = node.props?.className;
        return typeof className === 'string' && className.split(/\s+/).includes('page-header');
      });
      expect(pageHeaders).toHaveLength(1);

      // 唯一主操作留在工具栏右侧，同步类全局动作收进「⋯ 更多」菜单。
      const primaryButtons = root.root.findAll(
        (node) => node.props?.['data-testid'] === 'tokens-primary-action',
      );
      expect(primaryButtons.length).toBeGreaterThan(0);
      expect(collectText(primaryButtons[0])).toBe('+ 新增令牌');

      const moreButton = root.root.findAll(
        (node) => node.props?.['data-testid'] === 'accounts-more',
      )[0];
      expect(moreButton).toBeTruthy();
      await act(async () => {
        moreButton.props.onClick();
      });

      const syncAll = root.root.findAll(
        (node) => node.props?.['data-testid'] === 'tokens-sync-all',
      );
      const syncAccount = root.root.findAll(
        (node) => node.props?.['data-testid'] === 'tokens-sync-account',
      );
      expect(syncAll.length).toBeGreaterThan(0);
      expect(collectText(syncAll[0])).toBe('同步全部账号');
      expect(syncAccount.length).toBeGreaterThan(0);
      expect(collectText(syncAccount[0])).toBe('同步当前所选账号');
    } finally {
      root?.unmount();
    }
  });
});
