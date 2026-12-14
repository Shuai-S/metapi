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

function jsonResponse(
  body: unknown,
  status = 200,
  init: { statusText?: string; headers?: Record<string, string> } = {},
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: init.statusText ?? '',
    headers: new Headers(init.headers ?? {}),
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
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
    expect(byToken.get(11)).toEqual({ models: ['gpt-4o', 'claude-3'], errorMessage: null });
  });

  it('caches results so a second page does not hit the upstream again', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'gpt-4o' }] }));
    const input = { tokenId: 12, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-cache' };
    await probeTokenModelsByTokenId([input]);
    const second = await probeTokenModelsByTokenId([input]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.get(12)?.models).toEqual(['gpt-4o']);
  });

  it('reports the upstream status and error code when the key is refused', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ code: 'GROUP_NOT_ALLOWED' }, 403));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 13, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-denied' },
    ]);
    // 失败原因必须说清是上游拒绝（状态码 + 错误码），否则页面只能显示笼统的「未返回模型」。
    expect(byToken.get(13)).toEqual({ models: null, errorMessage: 'HTTP 403：GROUP_NOT_ALLOWED' });
  });

  it('carries the failure reason through the cache so repeat reads keep it', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ code: 'USER_INACTIVE' }, 401));
    const input = { tokenId: 16, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-inactive' };
    const first = await probeTokenModelsByTokenId([input]);
    const second = await probeTokenModelsByTokenId([input]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.get(16)?.errorMessage).toBe('HTTP 401：USER_INACTIVE');
    expect(second.get(16)?.errorMessage).toBe('HTTP 401：USER_INACTIVE');
  });

  it('keeps the response snippet short and free of the token', async () => {
    const longMessage = 'key sk-super-secret-value 余额不足 ' + 'x'.repeat(300);
    fetchMock.mockResolvedValue(jsonResponse({ message: longMessage }, 403));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 17, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-super-secret-value' },
    ]);
    const errorMessage = byToken.get(17)?.errorMessage ?? '';
    expect(errorMessage).toContain('HTTP 403');
    expect(errorMessage).toContain('[redacted]');
    expect(errorMessage).not.toContain('sk-super-secret-value');
    // 落库字段要短：状态前缀 + 200 字符上限。
    expect(errorMessage.length).toBeLessThanOrEqual('HTTP 403：'.length + 200);
  });

  it('recognizes a Cloudflare challenge instead of echoing the HTML page', async () => {
    fetchMock.mockResolvedValue(jsonResponse('<!DOCTYPE html><title>Just a moment...</title>', 503));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 18, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-cf' },
    ]);
    expect(byToken.get(18)?.errorMessage).toBe('HTTP 503：Cloudflare 挑战');
  });

  it('labels timeouts and network errors distinctly', async () => {
    const timeoutError = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    fetchMock.mockRejectedValueOnce(timeoutError).mockRejectedValueOnce(new Error('socket hang up'));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 19, platform: 'sub2api', siteUrl: 'https://slow.example.com', token: 'sk-slow' },
      { tokenId: 20, platform: 'sub2api', siteUrl: 'https://slow.example.com', token: 'sk-broken' },
    ]);
    expect(byToken.get(19)?.errorMessage).toBe('探测超时（12s）');
    expect(byToken.get(20)?.errorMessage).toBe('探测请求失败：socket hang up');
  });

  it('returns an empty model list when the upstream answers with no models', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 23, platform: 'sub2api', siteUrl: 'https://sub.example.com', token: 'sk-empty' },
    ]);
    // 空集合不是失败原因，但调用方必须据此落 failed，绝不能写成 ready。
    expect(byToken.get(23)).toEqual({ models: [], errorMessage: null });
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
    expect(byToken.get(21)?.models).toEqual(['gpt-4o']);
    expect(byToken.get(22)?.models).toEqual(['gpt-4o']);
  });

  it('keeps a failed probe on the failing token only', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ code: 'GROUP_NOT_ALLOWED' }, 403));
    const byToken = await probeTokenModelsByTokenId([
      { tokenId: 31, platform: 'sub2api', siteUrl: 'https://g2.example.com', token: 'sk-bad', group: '7' },
      { tokenId: 32, platform: 'sub2api', siteUrl: 'https://g2.example.com', token: 'sk-good', group: '7' },
    ]);
    // 同组只探测一次；失败不写分组缓存，下次加载会换下一个 key 再试。
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(byToken.get(31)?.models).toBeNull();
    expect(byToken.get(31)?.errorMessage).toBe('HTTP 403：GROUP_NOT_ALLOWED');
    expect(byToken.has(32)).toBe(false);
  });
});