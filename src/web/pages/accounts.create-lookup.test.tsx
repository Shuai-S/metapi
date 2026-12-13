import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import Accounts from './Accounts.js';
import { installAccountsSnapshotCompat } from '../test-utils/testApiCompat.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getSites: vi.fn(),
    getAccountTokens: vi.fn(),
    verifyToken: vi.fn(),
    lookupAccounts: vi.fn(),
    addAccount: vi.fn(),
    addAccountAvailableModels: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({ api: apiMock }));

function LocationSpy({ onChange }: { onChange: (search: string) => void }) {
  const location = useLocation();
  onChange(location.search);
  return null;
}

async function renderAccounts(
  initialEntry: string,
  accounts: any[] = [],
) {
  apiMock.getAccounts.mockResolvedValue(accounts);
  apiMock.getSites.mockResolvedValue([
    { id: 10, name: 'Demo Site', url: 'https://demo.example.com', platform: 'new-api', status: 'active' },
  ]);
  apiMock.getAccountTokens.mockResolvedValue([]);

  const location = { search: initialEntry.includes('?') ? `?${initialEntry.split('?')[1]}` : '' };
  let root!: WebTestRenderer;
  await act(async () => {
    root = create(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ToastProvider>
          <LocationSpy onChange={(search) => { location.search = search; }} />
          <Accounts />
        </ToastProvider>
      </MemoryRouter>,
    );
  });
  await flushMicrotasks();
  return { root, location };
}

function nodeText(node: any): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  const { children } = node;
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map((child: any) => nodeText(child)).join('');
  return '';
}

function findButton(root: any, label: string) {
  return root.root.find((node: any) => (
    node.type === 'button'
    && typeof node.props.onClick === 'function'
    && nodeText(node).includes(label)
  ));
}

async function fillInput(root: any, placeholder: string, value: string) {
  const input = root.root.find((node: any) =>
    (node.type === 'input' || node.type === 'textarea')
    && node.props.placeholder === placeholder,
  );
  await act(async () => {
    input.props.onChange({ target: { value } });
  });
  await flushMicrotasks();
}

describe('Accounts create dedupe and post-create focus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installAccountsSnapshotCompat(apiMock);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('asks before creating a second connections with the same upstream identity', async () => {
    apiMock.verifyToken.mockResolvedValue({ success: true, tokenType: 'session', userInfo: { username: 'alpha' } });
    apiMock.lookupAccounts.mockResolvedValue({
      success: true,
      matches: [{ id: 7, username: 'alpha', status: 'active', credentialMode: 'session' }],
    });
    apiMock.addAccount.mockResolvedValue({ id: 9 });

    const { root, location } = await renderAccounts('/accounts?create=1&siteId=10');
    try {
      await fillInput(root, '粘贴 Session Access Token 或浏览器 Cookie', 'session-token');
      await fillInput(root, '用户 ID（可选）', '1001');

      await act(async () => {
        findButton(root, '验证 Token').props.onClick();
      });
      await flushMicrotasks();

      await act(async () => {
        findButton(root, '添加连接').props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.lookupAccounts).toHaveBeenCalledWith({ siteId: 10, platformUserId: 1001 });
      expect(apiMock.addAccount).not.toHaveBeenCalled();
      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('已存在相同身份的连接');

      await act(async () => {
        root.root.findByProps({ 'data-testid': 'duplicate-create-anyway' }).props.onClick();
      });
      await flushMicrotasks();
      expect(apiMock.lookupAccounts).toHaveBeenCalledTimes(1);
      expect(apiMock.addAccount).toHaveBeenCalledTimes(1);
      // 新建成功后统一走 ?focusAccountId 深链落点，不在当前页时还有「查看」兜底。
      expect(location.search).toContain('focusAccountId=9');
    } finally {
      root?.unmount();
    }
  });

  it('clears search and filters before focusing a deep-linked connection', async () => {
    const { root, location } = await renderAccounts(
      '/accounts?focusAccountId=1&clearFilters=1&health=unhealthy&q=zzz',
      [
        {
          id: 1,
          username: 'alpha',
          status: 'active',
          credentialMode: 'session',
          site: { id: 10, name: 'Demo Site', platform: 'new-api' },
        },
      ],
    );
    try {
      await flushMicrotasks();
      await flushMicrotasks();
      expect(location.search).not.toContain('health=');
      expect(location.search).not.toContain('q=zzz');
      expect(location.search).not.toContain('focusAccountId');
    } finally {
      root?.unmount();
    }
  });
});
