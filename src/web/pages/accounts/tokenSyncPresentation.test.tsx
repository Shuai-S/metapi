import { describe, expect, it } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText } from '../../test-utils/renderer.js';
import { TokenCoverageCard } from './TokenCoverageCard.js';
import { buildTokenSyncBadge } from './tokenSyncPresentation.js';

const syncedAt = '2026-12-15T06:00:00.000Z';

describe('buildTokenSyncBadge', () => {
  it('maps failed, skipped, never and masked-pending to distinct badges', () => {
    const failed = buildTokenSyncBadge({
      lastSyncStatus: 'failed',
      lastSyncMessage: '账号登录已过期',
      lastSyncAt: syncedAt,
    });
    expect(failed.status).toBe('failed');
    expect(failed.label).toBe('⚠');
    expect(failed.className).toBe('badge-error');
    expect(failed.tooltip).toContain('同步失败：账号登录已过期');
    expect(failed.tooltip).toContain(' · ');

    const skipped = buildTokenSyncBadge({
      lastSyncStatus: 'skipped',
      lastSyncReason: 'no_session',
      lastSyncAt: syncedAt,
    });
    expect(skipped.label).toBe('跳过');
    expect(skipped.className).toBe('badge-warning');
    expect(skipped.tooltip).toContain('同步跳过：no_session');

    const never = buildTokenSyncBadge({ lastSyncStatus: 'never' });
    expect(never.label).toBe('未同步');
    expect(never.className).toBe('badge-muted');

    const masked = buildTokenSyncBadge({
      lastSyncStatus: 'synced',
      lastSyncMaskedPending: 2,
      lastSyncTokenTotal: 5,
      lastSyncAt: syncedAt,
    });
    expect(masked.label).toBe('2 条脱敏');
    expect(masked.className).toBe('badge-warning');
    expect(masked.tooltip).toContain('重新登录');

    const synced = buildTokenSyncBadge({
      lastSyncStatus: 'synced',
      lastSyncTokenTotal: 3,
      lastSyncAt: syncedAt,
    });
    expect(synced.label).toBe('已同步');
    expect(synced.className).toBe('badge-success');
    expect(synced.tooltip).toContain('3 条令牌');
  });
});

describe('TokenCoverageCard', () => {
  it('renders all coverage buckets and hides when summary is null', () => {
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(
        <TokenCoverageCard
          summary={{
            activeGroups: 5,
            covered: 3,
            gaps: 2,
            eligibleGaps: 1,
            accountExpired: 2,
            accountDisabled: 3,
            siteDisabled: 4,
            missingCredential: 6,
            byPlatform: [],
          }}
        />,
      );
    });
    const text = collectText(root.root);
    expect(text).toContain('已覆盖 3 / 5');
    expect(text).toContain('可自动补建 1');
    expect(text).toContain('账号过期 2');
    expect(text).toContain('账号禁用 3');
    expect(text).toContain('站点停用 4');
    expect(text).toContain('缺凭据 6');
    expect(text).toContain('补建无意义');
    root.unmount();

    let hidden!: ReturnType<typeof create>;
    act(() => { hidden = create(<TokenCoverageCard summary={null} />); });
    expect(hidden.toJSON()).toBeNull();
    hidden.unmount();
  });
});