import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { collectText } from '../test-utils/renderer.js';
import CustomerBalances from './CustomerBalances.js';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: {
    getCustomerBalanceSites: vi.fn(),
    getCustomerBalanceSnapshots: vi.fn(),
    getCustomerBalanceSnapshot: vi.fn(),
    syncCustomerBalanceSite: vi.fn(),
    clearCustomerBalanceSnapshots: vi.fn(),
  },
  toastMock: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../api.js', () => ({ api: apiMock }));
vi.mock('../components/Toast.js', () => ({ useToast: () => toastMock }));

const SNAPSHOT = {
  id: 99,
  siteAccountId: 1,
  siteId: 1,
  platform: 'new-api',
  totalUsers: 3,
  activeUsers: 3,
  totalBalance: -2.59,
  lowBalanceUsers: 3,
  negativeBalanceUsers: 3,
  zeroBalanceUsers: 0,
  createdAt: '2026-12-12T19:56:28.000Z',
};

const USERS = [
  {
    id: 7,
    upstreamUserId: '7',
    displayName: 'gli',
    email: 'gli1912@126.com',
    status: 'active',
    balance: -2.43,
    used: 2.43,
    quota: 0,
    groupName: 'default',
    lastActiveAt: '2026-06-10T08:05:33.000Z',
  },
  {
    id: 13,
    upstreamUserId: '13',
    displayName: 'SoIVdXV',
    email: 'soivdxv@example.com',
    status: 'active',
    balance: -0.14,
    used: 9500.14,
    quota: 9500,
    groupName: 'default',
    lastActiveAt: '2026-07-15T01:07:19.000Z',
  },
  {
    id: 20,
    upstreamUserId: '20',
    displayName: 'tokenlb',
    email: '749161356@qq.com',
    status: 'active',
    balance: -0.02,
    used: 49999.87,
    quota: 49999.85,
    groupName: 'default',
    lastActiveAt: '2026-08-26T10:52:24.000Z',
  },
];

async function renderPage() {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<MemoryRouter><CustomerBalances /></MemoryRouter>);
  });
  // load() → loadSnapshots() → loadSnapshotDetail() 串联时要多刷几轮微任务。
  for (let turn = 0; turn < 4; turn++) {
    await act(async () => { await Promise.resolve(); });
  }
  return root;
}

function firstColumn(root: ReactTestRenderer): string[] {
  const tbody = root.root.findByType('tbody');
  return tbody.findAllByType('tr').map((row) => {
    const cells = row.findAllByType('td');
    if (cells.length === 0) return '';
    const name = cells[0].findAllByType('strong')[0];
    return name ? collectText(name).trim() : collectText(cells[0]).trim();
  });
}

function headerAriaSort(root: ReactTestRenderer, field: string): string | null {
  const button = root.root.findByProps({ 'data-testid': `customer-balance-sort-${field}` });
  const th = button.parent;
  return th?.props?.['aria-sort'] ?? null;
}

async function clickSort(root: ReactTestRenderer, field: string) {
  await act(async () => {
    root.root.findByProps({ 'data-testid': `customer-balance-sort-${field}` }).props.onClick();
  });
}

describe('CustomerBalances sorting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.getCustomerBalanceSites.mockResolvedValue({
      sites: [{
        siteId: 1,
        siteName: '自家hub企业站点',
        siteUrl: 'https://hub.nexarel.com',
        platform: 'new-api',
        credential: { status: 'verified', capabilities: { usersRead: true } },
        lastSyncedAt: '2026-12-12T19:56:28.000Z',
        latestSnapshot: SNAPSHOT,
      }],
    });
    apiMock.getCustomerBalanceSnapshots.mockResolvedValue({ snapshots: [SNAPSHOT] });
    apiMock.getCustomerBalanceSnapshot.mockResolvedValue({ snapshot: SNAPSHOT, users: USERS });
  });

  it('keeps the server order (balance ascending) by default', async () => {
    const root = await renderPage();
    try {
      expect(firstColumn(root).slice(0, 3).map((text) => text.split('\n')[0])).toEqual(['gli', 'SoIVdXV', 'tokenlb']);
      expect(headerAriaSort(root, 'balance')).toBe('ascending');
      expect(headerAriaSort(root, 'used')).toBe('none');
    } finally {
      act(() => root.unmount());
    }
  });

  it('toggles balance order without refetching the snapshot', async () => {
    const root = await renderPage();
    try {
      await clickSort(root, 'balance');
      expect(firstColumn(root).slice(0, 3).map((text) => text.split('\n')[0])).toEqual(['tokenlb', 'SoIVdXV', 'gli']);
      expect(headerAriaSort(root, 'balance')).toBe('descending');
      expect(apiMock.getCustomerBalanceSnapshot).toHaveBeenCalledTimes(1);

      await clickSort(root, 'balance');
      expect(firstColumn(root).slice(0, 3).map((text) => text.split('\n')[0])).toEqual(['gli', 'SoIVdXV', 'tokenlb']);
      expect(headerAriaSort(root, 'balance')).toBe('ascending');
    } finally {
      act(() => root.unmount());
    }
  });

  it('sorts recent activity descending first, then ascending', async () => {
    const root = await renderPage();
    try {
      await clickSort(root, 'lastActive');
      expect(firstColumn(root).slice(0, 3).map((text) => text.split('\n')[0])).toEqual(['tokenlb', 'SoIVdXV', 'gli']);
      expect(headerAriaSort(root, 'lastActive')).toBe('descending');

      await clickSort(root, 'lastActive');
      expect(firstColumn(root).slice(0, 3).map((text) => text.split('\n')[0])).toEqual(['gli', 'SoIVdXV', 'tokenlb']);
    } finally {
      act(() => root.unmount());
    }
  });

  it('sorts customer names and ids as text', async () => {
    const root = await renderPage();
    try {
      await clickSort(root, 'user');
      expect(firstColumn(root).slice(0, 3).map((text) => text.split('\n')[0])).toEqual(['gli', 'SoIVdXV', 'tokenlb']);
      await clickSort(root, 'upstreamUserId');
      expect(firstColumn(root).slice(0, 3).map((text) => text.split('\n')[0])).toEqual(['gli', 'SoIVdXV', 'tokenlb']);
      expect(headerAriaSort(root, 'upstreamUserId')).toBe('ascending');
      expect(headerAriaSort(root, 'user')).toBe('none');
    } finally {
      act(() => root.unmount());
    }
  });
});
