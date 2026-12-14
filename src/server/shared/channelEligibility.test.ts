import { describe, expect, it } from 'vitest';
import {
  isExplicitTokenChannel,
  isTokenChannelAccountUsable,
  resolveAccountStatusEligibilityReason,
} from './channelEligibility.js';

describe('通道准入口径', () => {
  it('按 tokenId 判定显式令牌通道', () => {
    expect(isExplicitTokenChannel({ tokenId: 7 })).toBe(true);
    expect(isExplicitTokenChannel({ tokenId: 0 })).toBe(false);
    expect(isExplicitTokenChannel({ tokenId: null })).toBe(false);
    expect(isExplicitTokenChannel({})).toBe(false);
    expect(isExplicitTokenChannel(null)).toBe(false);
    expect(isExplicitTokenChannel(undefined)).toBe(false);
  });

  it('令牌通道只排除停用账号，会话过期放行', () => {
    expect(resolveAccountStatusEligibilityReason({ accountStatus: 'active', explicitTokenChannel: true })).toBeNull();
    expect(resolveAccountStatusEligibilityReason({ accountStatus: 'expired', explicitTokenChannel: true })).toBeNull();
    expect(resolveAccountStatusEligibilityReason({ accountStatus: 'error', explicitTokenChannel: true })).toBeNull();
    expect(resolveAccountStatusEligibilityReason({ accountStatus: 'disabled', explicitTokenChannel: true })).toBe('账号状态=disabled');
  });

  it('会话通道要求 active', () => {
    expect(resolveAccountStatusEligibilityReason({ accountStatus: 'active', explicitTokenChannel: false })).toBeNull();
    expect(resolveAccountStatusEligibilityReason({ accountStatus: 'expired', explicitTokenChannel: false })).toBe('账号状态=expired');
    expect(resolveAccountStatusEligibilityReason({ accountStatus: 'disabled', explicitTokenChannel: false })).toBe('账号状态=disabled');
  });

  it('缺失状态不阻塞路由，也仍视为令牌通道可用', () => {
    expect(resolveAccountStatusEligibilityReason({ accountStatus: null, explicitTokenChannel: false })).toBeNull();
    expect(resolveAccountStatusEligibilityReason({ accountStatus: '  ', explicitTokenChannel: false })).toBeNull();
    expect(isTokenChannelAccountUsable('expired')).toBe(true);
    expect(isTokenChannelAccountUsable(undefined)).toBe(true);
    expect(isTokenChannelAccountUsable('disabled')).toBe(false);
  });
});
