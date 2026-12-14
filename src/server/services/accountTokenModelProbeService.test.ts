import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearTokenModelProbeCache,
  probeTokenModelsByTokenId,
  supportsTokenModelProbe,
} from './accountTokenModelProbeService.js';

const fetchMock = vi.fn();

const withSiteProxyRequestInitMock = vi.fn(async (_url: string, init?: Record<string, unknown>) => init ?? {});

vi.mock('./siteProxy.js', () => ({
  withSiteProxyRequestInit: (url: string, init?: Record<string, unknown>) => withSiteProxyRequestInitMock(url, init),
}));

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('account token model probe', () => {
  beforeEach(() => {
    clearTokenModelProbeCache();
    withSiteProxyRequestInitMock.mockClear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('follows the platform capability declaration instead of a hard-coded list', () => {
    expect(supportsTokenModelProbe('sub2api')).toBe(true);
    // New API 协议族同样按 API key 暴露模型清单，令牌优先必须一并生效。
    expect(supportsTokenModelProbe('new-api')).toBe(true);
    expect(supportsTokenModelProbe('one-api')).toBe(true);
    expect(supportsTokenModelProbe('veloera')).toBe(true);
    // 未声明能力的平台保持走定价目录。
    expect(supportsTokenModelProbe('claude')).toBe(false);
    expect(supportsTokenModelProbe(null)).toBe(false);
  });

  it('reads the model list from /api/v1/models for each token', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'gpt-4o' }, { id: 'claude-3' }, { id: 'gpt-4o' }] }));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 11, platform: 'sub2api', siteUrl: 'https://sub.example.com/', token: 'sk-live' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://sub.example.com/v1/models');
    expect((fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer sk-live');
    expect(byToken.get(11)).toEqual(['gpt-4o', 'claude-3']);
  });

  it('caches results so a second page does not hit the upstream again', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'gpt-4o' }] }));
    const input = { tokenId: 12, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-cache' };
    await probeTokenModelsByTokenId([input]);
    const second = await probeTokenModelsByTokenId([input]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.get(12)).toEqual(['gpt-4o']);
  });

  it('returns null when the upstream refuses the key', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ code: 'GROUP_NOT_ALLOWED' }, 403));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 13, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-denied' },
    ]);
    expect(byToken.get(13)).toBeNull();
  });

  it('skips unsupported platforms without touching the network', async () => {
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 14, platform: 'claude', siteUrl: 'https://alpha.example.com', token: 'sk-alpha' },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(byToken.size).toBe(0);
  });

  it('sends the probe through the site proxy configuration', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'gpt-4o' }] }));
    await probeTokenModelsByTokenId([
      { tokenId: 15, platform: 'sub2api', siteUrl: 'https://ss.example.com', token: 'sk-proxy' },
    ]);
    expect(withSiteProxyRequestInitMock).toHaveBeenCalledTimes(1);
    // 代理解析与真实请求必须用同一个 URL，否则出口配置会错位。
    expect(withSiteProxyRequestInitMock.mock.calls[0]?.[0]).toBe(fetchMock.mock.calls[0]?.[0]);
  });

  it('probes once per site group and shares the result with the group', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'gpt-4o' }] }));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 21, platform: 'sub2api', siteUrl: 'https://g.example.com', token: 'sk-a', group: '65' },
      { tokenId: 22, platform: 'sub2api', siteUrl: 'https://g.example.com', token: 'sk-b', group: '65' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(byToken.get(21)).toEqual(['gpt-4o']);
    expect(byToken.get(22)).toEqual(['gpt-4o']);
  });

  it('keeps a failed probe on the failing token only', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ code: 'GROUP_NOT_ALLOWED' }, 403));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 31, platform: 'sub2api', siteUrl: 'https://g2.example.com', token: 'sk-bad', group: '7' },
      { tokenId: 32, platform: 'sub2api', siteUrl: 'https://g2.example.com', token: 'sk-good', group: '7' },
    ]);
    // 同组只探测一次；失败不写分组缓存，下次加载会换下一个 key 再试。
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(byToken.get(31)).toBeNull();
    expect(byToken.has(32)).toBe(false);
  });
});
