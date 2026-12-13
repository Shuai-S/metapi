import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import Accounts from './Accounts.js';
import { installAccountsSnapshotCompat } from '../test-utils/testApiCompat.js';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: {
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getSites: vi.fn(),
    updateAccount: vi.fn(),
    updateSiteDisabledModels: vi.fn(),
    rebuildRoutes: vi.fn(),
    refreshAccountHealth: vi.fn(),
    checkModels: vi.fn(),
    getAccountModels: vi.fn(),
  },
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    toast: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

vi.mock('../components/Toast.js', () => ({
  ToastProvider: ({ children }: { children: ReactNode }) => children,
  useToast: () => toastMock,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 换连接方式必须先勾选显式确认，否则保存按钮禁用。 */
async function confirmKindSwitch(root: WebTestRenderer) {
  const checkbox = root.root.findByProps({ 'data-testid': 'edit-kind-switch-confirm' });
  await act(async () => {
    checkbox.props.onChange({ target: { checked: true } });
  });
}

async function selectModernOption(root: WebTestRenderer, testId: string, label: string) {
  const select = root.root.findByProps({ 'data-testid': testId });
  const trigger = select.find((node) => (
    node.type === 'button'
    && typeof node.props.className === 'string'
    && node.props.className.includes('modern-select-trigger')
  ));
  await act(async () => {
    trigger.props.onClick();
  });
  const option = select.findAll((node) => (
    node.type === 'button'
    && typeof node.props.className === 'string'
    && node.props.className.includes('modern-select-option')
    && collectText(node).includes(label)
  ))[0];
  await act(async () => {
    option!.props.onClick();
  });
}

/** 动作收敛后，模型等次级动作收进每行的「更多」菜单。 */
async function openAccountRowMenu(root: WebTestRenderer, accountId: number) {
  const row = root.root.findByProps({ 'data-testid': `account-row-${accountId}` });
  const trigger = row.find((node) => node.type === 'button' && node.props['aria-haspopup'] === 'menu');
  await act(async () => {
    trigger.props.onClick();
  });
}

function rowMenuAction(root: WebTestRenderer, accountId: number, action: string) {
  const row = root.root.findByProps({ 'data-testid': `account-row-${accountId}` });
  return row.find((node) => node.type === 'button' && node.props['data-action'] === action);
}

describe('Accounts edit panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installAccountsSnapshotCompat(apiMock);
    apiMock.getSites.mockResolvedValue([
      { id: 1, name: 'Site A', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        siteId: 1,
        username: 'alpha',
        accessToken: 'session-alpha',
        status: 'active',
        site: { id: 1, name: 'Site A', status: 'active', platform: 'new-api' },
      },
    ]);
    apiMock.updateAccount.mockResolvedValue({ success: true });
    apiMock.updateSiteDisabledModels.mockResolvedValue({ success: true });
    apiMock.rebuildRoutes.mockResolvedValue({ success: true });
    apiMock.refreshAccountHealth.mockResolvedValue({ success: true });
    apiMock.getAccountModels.mockResolvedValue({
      siteId: 1,
      siteName: 'Site A',
      models: [
        { name: 'gpt-4', latencyMs: 120, disabled: false },
        { name: 'gpt-3.5', latencyMs: 80, disabled: false },
      ],
      totalCount: 2,
      disabledCount: 0,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('opens edit panel from account row action', async () => {
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const editButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '编辑'
      ));

      await act(async () => {
        editButton.props.onClick();
      });
      await flushMicrotasks();

      const usernameInput = root.root.find((node) => (
        node.type === 'input'
        && node.props.placeholder === '连接名称'
      ));
      expect(usernameInput.props.value).toBe('alpha');
    } finally {
      root?.unmount();
    }
  });

  it('converts a session account to API Token from the edit panel', async () => {
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const editButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '编辑'
      ));
      await act(async () => {
        editButton.props.onClick();
      });
      await flushMicrotasks();

      await selectModernOption(root, 'edit-connection-type-select', 'API Token');
      await confirmKindSwitch(root);

      const apiKeyInput = root.root.find((node) => (
        node.type === 'textarea'
        && node.props.placeholder === '粘贴用于模型 / API 调用的上游 API Token'
      ));
      await act(async () => {
        apiKeyInput.props.onChange({ target: { value: 'sk-converted' } });
      });

      const saveButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '保存修改'
      ));
      await act(async () => {
        await saveButton.props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.updateAccount).toHaveBeenCalledTimes(1);
      const [, payload] = apiMock.updateAccount.mock.calls[0]!;
      expect(payload).toMatchObject({
        accessToken: '',
        apiToken: 'sk-converted',
        checkinEnabled: false,
        credentialMode: 'apikey',
      });
      const extraConfig = JSON.parse(payload.extraConfig);
      expect(extraConfig.credentialMode).toBeUndefined();
      expect(extraConfig.autoRelogin).toBeUndefined();
    } finally {
      root?.unmount();
    }
  });

  it('updates management API user id from the edit panel', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        siteId: 1,
        username: 'alpha',
        accessToken: '',
        apiToken: 'sk-old',
        status: 'active',
        checkinEnabled: false,
        credentialMode: 'apikey',
        extraConfig: JSON.stringify({ credentialMode: 'apikey', platformUserId: 1001 }),
        capabilities: { canCheckin: false, canRefreshBalance: false, proxyOnly: true },
        site: { id: 1, name: 'Site A', status: 'active', platform: 'new-api' },
      },
    ]);

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const editButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '编辑'
      ));
      await act(async () => {
        editButton.props.onClick();
      });
      await flushMicrotasks();

      const platformUserIdInput = root.root.find((node) => (
        node.type === 'input'
        && node.props.placeholder === '管理 API 用户 ID（New-Api-User / User-ID，可选）'
      ));
      expect(platformUserIdInput.props.value).toBe('1001');
      await act(async () => {
        platformUserIdInput.props.onChange({ target: { value: '2002' } });
      });

      const saveButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '保存修改'
      ));
      await act(async () => {
        await saveButton.props.onClick();
      });
      await flushMicrotasks();

      const [, payload] = apiMock.updateAccount.mock.calls[0]!;
      const extraConfig = JSON.parse(payload.extraConfig);
      expect(extraConfig).toMatchObject({
        credentialMode: 'apikey',
        platformUserId: 2002,
      });
    } finally {
      root?.unmount();
    }
  });

  it('sends password when converting an API Token account to Password', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        siteId: 1,
        username: 'alpha',
        accessToken: '',
        apiToken: 'sk-old',
        status: 'active',
        checkinEnabled: false,
        credentialMode: 'apikey',
        capabilities: { canCheckin: false, canRefreshBalance: false, proxyOnly: true },
        site: { id: 1, name: 'Site A', status: 'active', platform: 'new-api' },
      },
    ]);

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const editButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '编辑'
      ));
      await act(async () => {
        editButton.props.onClick();
      });
      await flushMicrotasks();

      await selectModernOption(root, 'edit-connection-type-select', 'Password');
      await confirmKindSwitch(root);

      const passwordInput = root.root.find((node) => (
        node.type === 'input'
        && node.props.type === 'password'
        && String(node.props.placeholder || '').includes('Password')
      ));
      await act(async () => {
        passwordInput.props.onChange({ target: { value: 'new-password' } });
      });

      const saveButton = root.root.find((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '保存修改'
      ));
      await act(async () => {
        await saveButton.props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.updateAccount).toHaveBeenCalledTimes(1);
      const [, payload] = apiMock.updateAccount.mock.calls[0]!;
      expect(payload).toMatchObject({
        password: 'new-password',
      });
      expect(payload).not.toHaveProperty('accessToken');
      expect(payload).not.toHaveProperty('apiToken');
      expect(payload).toMatchObject({ credentialMode: 'session' });
      const extraConfig = JSON.parse(payload.extraConfig);
      expect(extraConfig.credentialMode).toBeUndefined();
    } finally {
      root?.unmount();
    }
  });

  it('opens model modal when clicking model button', async () => {
    apiMock.getAccountModels.mockResolvedValue({
      siteId: 1,
      siteName: 'Site A',
      models: [
        { name: 'gpt-4', latencyMs: 120, disabled: false },
        { name: 'gpt-3.5', latencyMs: 80, disabled: false },
      ],
      totalCount: 2,
      disabledCount: 0,
    });

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      await openAccountRowMenu(root, 1);
      const modelAction = rowMenuAction(root, 1, 'models');
      expect(modelAction).toBeTruthy();

      await act(async () => {
        await modelAction.props.onClick();
      });
      await flushMicrotasks();

      // Should call getAccountModels to open the model management modal
      expect(apiMock.getAccountModels).toHaveBeenCalledWith(1);
    } finally {
      root?.unmount();
    }
  });

  it('ignores stale model modal loads after switching accounts', async () => {
    const firstLoad = deferred<any>();
    const secondLoad = deferred<any>();
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        siteId: 1,
        username: 'alpha',
        accessToken: 'session-alpha',
        status: 'active',
        site: { id: 1, name: 'Site A', status: 'active', platform: 'new-api' },
      },
      {
        id: 2,
        siteId: 2,
        username: 'beta',
        accessToken: 'session-beta',
        status: 'active',
        site: { id: 2, name: 'Site B', status: 'active', platform: 'new-api' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 1, name: 'Site A', platform: 'new-api', status: 'active' },
      { id: 2, name: 'Site B', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountModels.mockImplementation((accountId: number) => {
      if (accountId === 1) return firstLoad.promise;
      if (accountId === 2) return secondLoad.promise;
      return Promise.resolve({ siteId: accountId, siteName: 'Unknown', models: [] });
    });

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      await openAccountRowMenu(root, 1);
      await act(async () => {
        void rowMenuAction(root, 1, 'models').props.onClick();
      });
      await flushMicrotasks();

      await openAccountRowMenu(root, 2);
      await act(async () => {
        void rowMenuAction(root, 2, 'models').props.onClick();
      });
      await flushMicrotasks();

      secondLoad.resolve({
        siteId: 2,
        siteName: 'Site B',
        models: [{ name: 'model-b', latencyMs: 66, disabled: false }],
      });
      await flushMicrotasks();

      firstLoad.resolve({
        siteId: 1,
        siteName: 'Site A',
        models: [{ name: 'model-a', latencyMs: 33, disabled: false }],
      });
      await flushMicrotasks();

      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('模型管理 · Site B');
      expect(rendered).toContain('model-b');
      expect(rendered).not.toContain('model-a');
    } finally {
      root?.unmount();
    }
  });

  it('reports route rebuild failure without claiming success', async () => {
    apiMock.getAccountModels.mockResolvedValue({
      siteId: 1,
      siteName: 'Site A',
      models: [{ name: 'gpt-4', latencyMs: 120, disabled: false }],
      totalCount: 1,
      disabledCount: 0,
    });
    apiMock.rebuildRoutes.mockRejectedValue(new Error('rebuild failed'));

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      await openAccountRowMenu(root, 1);
      await act(async () => {
        await rowMenuAction(root, 1, 'models').props.onClick();
      });
      await flushMicrotasks();

      const saveButtons = root.root.findAll((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && collectText(node).trim() === '保存'
      ));

      await act(async () => {
        await saveButtons[saveButtons.length - 1]!.props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.updateSiteDisabledModels).toHaveBeenCalledWith(1, []);
      expect(apiMock.rebuildRoutes).toHaveBeenCalledWith(false, false);
      expect(toastMock.error).toHaveBeenCalledWith('模型禁用设置已保存，但路由重建失败，请手动刷新路由');
      expect(toastMock.success).not.toHaveBeenCalledWith('模型禁用设置已保存，路由已重建');
    } finally {
      root?.unmount();
    }
  });
});