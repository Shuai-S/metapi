import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import Settings from './Settings.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAuthInfo: vi.fn(),
    getRuntimeSettings: vi.fn(),
    getDownstreamApiKeys: vi.fn(),
    getRoutesLite: vi.fn(),
    getRuntimeDatabaseConfig: vi.fn(),
    getBrandList: vi.fn(),
    updateRuntimeSettings: vi.fn(),
    triggerCheckinAll: vi.fn(),
    getModelTokenCandidates: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

vi.mock('../components/BrandIcon.js', () => ({
  BrandGlyph: () => null,
  InlineBrandIcon: () => null,
  getBrand: () => null,
  normalizeBrandIconKey: (icon: string) => icon,
}));

function buildRuntimeSettings(overrides: Record<string, unknown> = {}) {
  return {
    checkinCron: '0 8 * * *',
    checkinScheduleMode: 'interval',
    checkinIntervalHours: 6,
    balanceRefreshCron: '0 * * * *',
    logCleanupCron: '15 4 * * *',
    logCleanupUsageLogsEnabled: true,
    logCleanupProgramLogsEnabled: true,
    logCleanupRetentionDays: 14,
    routingFallbackUnitCost: 1,
    routingWeights: {},
    adminIpAllowlist: [],
    systemProxyUrl: '',
    ...overrides,
  };
}

async function renderSettings() {
  let root!: WebTestRenderer;
  await act(async () => {
    root = create(
      <MemoryRouter>
        <ToastProvider>
          <Settings />
        </ToastProvider>
      </MemoryRouter>,
    );
  });
  await flushMicrotasks();
  return root;
}

function intervalInput(root: WebTestRenderer, testId: string) {
  return root.root.find((node) => node.props?.['data-testid'] === testId);
}

async function saveSchedule(root: WebTestRenderer) {
  const saveButton = root.root.find((node) => (
    node.type === 'button'
    && typeof node.props.onClick === 'function'
    && collectText(node).trim() === '保存定时任务'
  ));
  await act(async () => {
    saveButton.props.onClick();
  });
  await flushMicrotasks();
}

describe('Settings background refresh intervals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.getAuthInfo.mockResolvedValue({ masked: 'sk-****' });
    apiMock.getRuntimeSettings.mockResolvedValue(buildRuntimeSettings());
    apiMock.getDownstreamApiKeys.mockResolvedValue({ items: [] });
    apiMock.getRoutesLite.mockResolvedValue([]);
    apiMock.getBrandList.mockResolvedValue({ brands: [] });
    apiMock.getRuntimeDatabaseConfig.mockResolvedValue({
      active: { dialect: 'sqlite', connection: '(default sqlite path)', ssl: false },
      saved: null,
      restartRequired: false,
    });
    apiMock.updateRuntimeSettings.mockResolvedValue({ success: true });
    apiMock.getModelTokenCandidates.mockResolvedValue({ models: {} });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('defaults both intervals to 60 minutes when the server has no value yet', async () => {
    const root = await renderSettings();
    try {
      expect(intervalInput(root, 'settings-token-group-refresh-interval').props.value).toBe(60);
      expect(intervalInput(root, 'settings-token-model-refresh-interval').props.value).toBe(60);

      await saveSchedule(root);
      expect(apiMock.updateRuntimeSettings).toHaveBeenCalledWith(expect.objectContaining({
        accountTokenGroupRefreshIntervalMinutes: 60,
        accountTokenModelRefreshIntervalMinutes: 60,
      }));
    } finally {
      root.unmount();
    }
  });

  it('keeps configured values, clamps edits to 5..1440 and saves them', async () => {
    apiMock.getRuntimeSettings.mockResolvedValue(buildRuntimeSettings({
      accountTokenGroupRefreshIntervalMinutes: 15,
      accountTokenModelRefreshIntervalMinutes: 240,
    }));
    const root = await renderSettings();
    try {
      const groupInput = intervalInput(root, 'settings-token-group-refresh-interval');
      expect(groupInput.props.value).toBe(15);
      expect(intervalInput(root, 'settings-token-model-refresh-interval').props.value).toBe(240);

      await act(async () => {
        groupInput.props.onChange({ target: { value: '1' } });
      });
      const modelInput = intervalInput(root, 'settings-token-model-refresh-interval');
      await act(async () => {
        modelInput.props.onChange({ target: { value: '9999' } });
      });

      expect(intervalInput(root, 'settings-token-group-refresh-interval').props.value).toBe(5);
      expect(intervalInput(root, 'settings-token-model-refresh-interval').props.value).toBe(1440);

      await saveSchedule(root);
      expect(apiMock.updateRuntimeSettings).toHaveBeenCalledWith(expect.objectContaining({
        accountTokenGroupRefreshIntervalMinutes: 5,
        accountTokenModelRefreshIntervalMinutes: 1440,
      }));
    } finally {
      root.unmount();
    }
  });

  it('falls back to 60 minutes when the persisted value is below the minimum or not a number', async () => {
    apiMock.getRuntimeSettings.mockResolvedValue(buildRuntimeSettings({
      accountTokenGroupRefreshIntervalMinutes: 2,
      accountTokenModelRefreshIntervalMinutes: 'oops',
    }));
    const root = await renderSettings();
    try {
      expect(intervalInput(root, 'settings-token-group-refresh-interval').props.value).toBe(60);
      expect(intervalInput(root, 'settings-token-model-refresh-interval').props.value).toBe(60);
    } finally {
      root.unmount();
    }
  });
});
