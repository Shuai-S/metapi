import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { flushMicrotasks } from '../../test-utils/renderer.js';
import {
  DEFAULT_LOW_BALANCE_THRESHOLD_USD,
  isLowBalanceAmount,
  normalizeLowBalanceThreshold,
  useLowBalanceThreshold,
} from './balanceThreshold.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { getOperationsSettings: vi.fn() },
}));

vi.mock('../../api.js', () => ({ api: apiMock }));

function ThresholdProbe() {
  const threshold = useLowBalanceThreshold();
  return <div data-testid="threshold">{String(threshold)}</div>;
}

describe('balance threshold helpers', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('falls back to the default for invalid or negative thresholds', () => {
    expect(normalizeLowBalanceThreshold(undefined)).toBe(DEFAULT_LOW_BALANCE_THRESHOLD_USD);
    expect(normalizeLowBalanceThreshold(Number.NaN)).toBe(DEFAULT_LOW_BALANCE_THRESHOLD_USD);
    expect(normalizeLowBalanceThreshold(-2)).toBe(DEFAULT_LOW_BALANCE_THRESHOLD_USD);
    expect(normalizeLowBalanceThreshold(0)).toBe(0);
    expect(normalizeLowBalanceThreshold('2.5')).toBe(2.5);
  });

  it('treats only finite balances below the threshold as low', () => {
    expect(isLowBalanceAmount(-0.02, 1)).toBe(true);
    expect(isLowBalanceAmount(0.5, 1)).toBe(true);
    expect(isLowBalanceAmount(1, 1)).toBe(false);
    expect(isLowBalanceAmount(3, 2)).toBe(false);
    expect(isLowBalanceAmount(null, 1)).toBe(false);
    expect(isLowBalanceAmount(undefined, 1)).toBe(false);
  });

  it('reads the threshold from runtime settings', async () => {
    apiMock.getOperationsSettings.mockResolvedValue({ notifyBalanceThresholdUsd: 2.5 });
    let root!: WebTestRenderer;
    try {
      await act(async () => { root = create(<ThresholdProbe />); });
      await flushMicrotasks();
      expect(apiMock.getOperationsSettings).toHaveBeenCalledTimes(1);
      expect(root.root.findAll((node) => node.props?.['data-testid'] === 'threshold')[0].children).toEqual(['2.5']);
    } finally {
      root?.unmount();
    }
  });

  it('keeps the default threshold when settings loading fails', async () => {
    apiMock.getOperationsSettings.mockRejectedValue(new Error('boom'));
    let root!: WebTestRenderer;
    try {
      await act(async () => { root = create(<ThresholdProbe />); });
      await flushMicrotasks();
      expect(root.root.findAll((node) => node.props?.['data-testid'] === 'threshold')[0].children).toEqual([String(DEFAULT_LOW_BALANCE_THRESHOLD_USD)]);
    } finally {
      root?.unmount();
    }
  });
});