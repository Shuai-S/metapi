import { describe, expect, it } from 'vitest';
import {
  SiteChannelError,
  SiteChannelUpstreamError,
  normalizeNewApiChannel,
  normalizeSub2ApiAccount,
  parseNewApiChannelPage,
  parseSub2ApiAccountModels,
  parseSub2ApiAccountPage,
  resolveSiteChannelAdminAdapter,
  type SiteChannelFetchLike,
} from './siteChannelAdminAdapter.js';

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

function site(url = 'https://api.example.com/') {
  return {
    id: 1,
    name: 'example',
    url,
    platform: 'new-api',
    proxyUrl: null,
    useSystemProxy: false,
    customHeaders: null,
    customHeadersOverrideRequestHeaders: false,
  };
}

describe('site channel admin adapter', () => {
  it('normalizes a new-api channel row', () => {
    const snapshot = normalizeNewApiChannel({
      id: 7,
      name: 'ChatGPT 主力',
      type: 1,
      status: 1,
      group: 'default, vip',
      models: 'gpt-4o,gpt-4o-mini,gpt-4o',
      priority: 0,
      weight: 0,
      key: 'sk-should-not-be-used',
    });
    expect(snapshot.externalId).toBe('7');
    expect(snapshot.entityKind).toBe('channel');
    expect(snapshot.status).toBe('enabled');
    expect(snapshot.groups).toEqual(['default', 'vip']);
    expect(snapshot.models).toEqual(['gpt-4o', 'gpt-4o-mini']);
    expect(snapshot.keyMasked).toBeNull();
    expect(snapshot.pricing).toBeNull();
    expect(snapshot.raw).toEqual({
      group: 'default, vip',
      id: 7,
      key: 'sk-should-not-be-used',
      models: 'gpt-4o,gpt-4o-mini,gpt-4o',
      name: 'ChatGPT 主力',
      priority: 0,
      status: 1,
      type: 1,
      weight: 0,
    });
  });

  it('maps new-api status codes to the shared vocabulary', () => {
    expect(normalizeNewApiChannel({ id: 1, status: 2 }).status).toBe('disabled');
    expect(normalizeNewApiChannel({ id: 2, status: 3 }).status).toBe('auto-disabled');
    expect(normalizeNewApiChannel({ id: 3, status: 99 }).status).toBe('disabled');
  });

  it('normalizes a sub2api account row without models or pricing', () => {
    const snapshot = normalizeSub2ApiAccount({
      id: 3,
      name: 'Claude 官方号',
      platform: 'anthropic',
      type: 'oauth',
      status: 'active',
      group_ids: [1, 2],
      concurrency: 3,
      priority: 2,
      rate_multiplier: 1.5,
      schedulable: false,
      temp_unschedulable_until: '2027-01-01T00:00:00Z',
      last_used_at: '2026-12-01T08:00:00Z',
      credentials: { api_key: 'sk-should-not-be-used' },
      model_mapping: { anthropic: { 'claude-3-5-sonnet': 'claude-3-5-sonnet-20241022' } },
    });
    expect(snapshot.entityKind).toBe('account');
    expect(snapshot.status).toBe('enabled');
    expect(snapshot.groups).toEqual(['1', '2']);
    expect(snapshot.models).toBeNull();
    expect(snapshot.pricing).toBeNull();
    expect(snapshot.keyMasked).toBeNull();
    expect(snapshot.platform).toBe('anthropic');
    expect(snapshot.accountType).toBe('oauth');
    expect(snapshot.concurrency).toBe(3);
    expect(snapshot.priority).toBe(2);
    expect(snapshot.rateMultiplier).toBe(1.5);
    expect(snapshot.schedulable).toBe(false);
    expect(snapshot.cooldownUntil).toBe('2027-01-01T00:00:00Z');
    expect(snapshot.lastUsedAt).toBe('2026-12-01T08:00:00Z');
  });

  it('maps sub2api account statuses', () => {
    expect(normalizeSub2ApiAccount({ id: 1, status: 'active' }).status).toBe('enabled');
    expect(normalizeSub2ApiAccount({ id: 2, status: 'disabled' }).status).toBe('disabled');
    expect(normalizeSub2ApiAccount({ id: 3, status: 'unused' }).status).toBe('disabled');
    expect(normalizeSub2ApiAccount({ id: 4, status: 'error' }).status).toBe('error');
    expect(normalizeSub2ApiAccount({ id: 5, status: 'expired' }).status).toBe('expired');
    expect(normalizeSub2ApiAccount({ id: 6, status: 'auto-disabled' }).status).toBe('auto-disabled');
  });

  it('parses sub2api model payloads from objects, strings and the models envelope', () => {
    expect(parseSub2ApiAccountModels({ success: true, data: [{ id: 'gpt-4o', type: 'openai' }, { id: 'gpt-4o' }] })).toEqual([
      'gpt-4o',
    ]);
    expect(parseSub2ApiAccountModels({ success: true, data: ['b-model', 'a-model'] })).toEqual([
      'a-model',
      'b-model',
    ]);
    expect(parseSub2ApiAccountModels({ success: true, data: { models: [{ model: 'claude-3-haiku' }] } })).toEqual([
      'claude-3-haiku',
    ]);
  });

  it('accepts both upstream list envelopes and rejects malformed payloads', () => {
    expect(parseNewApiChannelPage({ success: true, data: { items: [{ id: 1 }], total: 1 } })).toEqual({
      items: [{ id: 1 }],
      total: 1,
    });
    expect(parseSub2ApiAccountPage({ success: true, data: { items: [{ id: 2 }], total: 9 } })).toEqual({
      items: [{ id: 2 }],
      total: 9,
    });
    expect(() => parseNewApiChannelPage({ success: false, message: '令牌无效' })).toThrowError(
      /令牌无效/,
    );
    expect(() => parseSub2ApiAccountPage({ code: 1, message: '无权限' })).toThrowError(/无权限/);
    expect(() => parseSub2ApiAccountPage({ success: true, data: {} })).toThrowError(SiteChannelUpstreamError);
  });

  it('only resolves read adapters for new-api and sub2api', () => {
    expect(resolveSiteChannelAdminAdapter('new-api')?.entityKind).toBe('channel');
    expect(resolveSiteChannelAdminAdapter('SUB2API')?.entityKind).toBe('account');
    expect(resolveSiteChannelAdminAdapter('one-api')).toBeNull();
    expect(resolveSiteChannelAdminAdapter(null)).toBeNull();
  });

  it('paginates new-api with Bearer auth and stops on a short page', async () => {
    const calls: string[] = [];
    const fetchImpl: SiteChannelFetchLike = async (url, init) => {
      calls.push(String(url));
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer pat-123');
      return jsonResponse({ success: true, data: { items: [{ id: 1, name: 'a', status: 1 }], total: 1 } });
    };
    const adapter = resolveSiteChannelAdminAdapter('new-api');
    const result = await adapter!.listChannels({ site: site(), authKind: 'new-api-pat', secret: 'pat-123', fetchImpl });
    expect(calls).toEqual(['https://api.example.com/api/channel/?p=1&page_size=100']);
    expect(result.entityKind).toBe('channel');
    expect(result.channels).toHaveLength(1);
    expect(result.total).toBe(1);
  });

  it('lists sub2api accounts with lite=1 and x-api-key auth', async () => {
    const calls: string[] = [];
    const fetchImpl: SiteChannelFetchLike = async (url, init) => {
      calls.push(String(url));
      expect((init.headers as Record<string, string>)['x-api-key']).toBe('admin-key');
      return jsonResponse({ success: true, data: { items: [{ id: 7, name: 'acct', status: 'active', group_ids: [3] }], total: 1 } });
    };
    const adapter = resolveSiteChannelAdminAdapter('sub2api');
    const result = await adapter!.listChannels({ site: site(), authKind: 'sub2api-admin-key', secret: 'admin-key', fetchImpl });
    expect(calls).toEqual(['https://api.example.com/api/v1/admin/accounts?page=1&page_size=100&lite=1']);
    expect(result.entityKind).toBe('account');
    expect(result.channels[0]!.name).toBe('acct');
    expect(result.total).toBe(1);
  });

  it('fetches per-account models through the dedicated endpoint', async () => {
    const calls: string[] = [];
    const fetchImpl: SiteChannelFetchLike = async (url) => {
      calls.push(String(url));
      return jsonResponse({ success: true, data: [{ id: 'claude-3-haiku' }, { id: 'claude-3-5-sonnet' }] });
    };
    const adapter = resolveSiteChannelAdminAdapter('sub2api');
    const models = await adapter!.fetchEntityModels!({
      site: site(),
      authKind: 'sub2api-admin-key',
      secret: 'admin-key',
      fetchImpl,
    }, '7');
    expect(calls).toEqual(['https://api.example.com/api/v1/admin/accounts/7/models']);
    expect(models).toEqual(['claude-3-5-sonnet', 'claude-3-haiku']);
  });

  it('uses x-api-key for sub2api and reports 401 as unauthorized', async () => {
    const fetchImpl: SiteChannelFetchLike = async (_url, init) => {
      expect((init.headers as Record<string, string>)['x-api-key']).toBe('admin-key');
      return jsonResponse({ code: 401 }, 401);
    };
    const adapter = resolveSiteChannelAdminAdapter('sub2api');
    await expect(
      adapter!.listChannels({ site: site(), authKind: 'sub2api-admin-key', secret: 'admin-key', fetchImpl }),
    ).rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it('probes sub2api account, user and channel reads independently', async () => {
    const calls: string[] = [];
    const fetchImpl: SiteChannelFetchLike = async (url) => {
      calls.push(String(url));
      if (calls.length === 2) return jsonResponse({ code: 403, message: 'FORBIDDEN' }, 403);
      return jsonResponse({ success: true, data: { items: [], total: 0 } });
    };
    const adapter = resolveSiteChannelAdminAdapter('sub2api');
    const capabilities = await adapter!.probeCapabilities!({
      site: site(),
      authKind: 'sub2api-admin-key',
      secret: 'admin-key',
      fetchImpl,
    });
    expect(capabilities).toEqual({ accountsRead: true, usersRead: false, channelsRead: true });
    expect(calls).toEqual([
      'https://api.example.com/api/v1/admin/accounts?page=1&page_size=1&lite=1',
      'https://api.example.com/api/v1/admin/users?page=1&page_size=1&include_subscriptions=false&sort_by=created_at&sort_order=desc',
      'https://api.example.com/api/v1/admin/channels?page=1&page_size=1',
    ]);
  });

  it('fails the sub2api probe on 401 so the credential can be marked invalid', async () => {
    const fetchImpl: SiteChannelFetchLike = async () => jsonResponse({ code: 401 }, 401);
    const adapter = resolveSiteChannelAdminAdapter('sub2api');
    await expect(
      adapter!.probeCapabilities!({
        site: site(),
        authKind: 'sub2api-admin-key',
        secret: 'admin-key',
        fetchImpl,
      }),
    ).rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it('probes new-api with the New-Api-User header discovered from the current user', async () => {
    const calls: string[] = [];
    const fetchImpl: SiteChannelFetchLike = async (url, init) => {
      calls.push(String(url));
      const headers = init.headers as Record<string, string>;
      if (String(url).endsWith('/api/user/self')) {
        return jsonResponse({ success: true, data: { id: 10, role: 100 } });
      }
      if (String(url).includes('/api/user/')) {
        expect(headers['New-Api-User']).toBe('10');
        return jsonResponse({ success: false, message: '无权限' }, 403);
      }
      return jsonResponse({ success: true, data: { items: [], total: 0 } });
    };
    const adapter = resolveSiteChannelAdminAdapter('new-api');
    const capabilities = await adapter!.probeCapabilities!({
      site: site(),
      authKind: 'new-api-pat',
      secret: 'pat-123',
      fetchImpl,
    });
    expect(capabilities).toEqual({ accountsRead: null, usersRead: false, channelsRead: true });
    expect(calls).toEqual([
      'https://api.example.com/api/user/self',
      'https://api.example.com/api/channel/?p=1&page_size=1',
      'https://api.example.com/api/user/?p=1&page_size=1',
    ]);
  });

  it('rejects a non-admin new-api credential during probing', async () => {
    const fetchImpl: SiteChannelFetchLike = async () => jsonResponse({ success: true, data: { id: 10, role: 1 } });
    const adapter = resolveSiteChannelAdminAdapter('new-api');
    await expect(
      adapter!.probeCapabilities!({
        site: site(),
        authKind: 'new-api-pat',
        secret: 'pat-123',
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'CREDENTIAL_NOT_ADMIN' });
  });

  it('reports network failures as unreachable instead of http errors', async () => {
    const fetchImpl: SiteChannelFetchLike = async () => {
      throw new Error('ECONNREFUSED');
    };
    const adapter = resolveSiteChannelAdminAdapter('sub2api');
    await expect(
      adapter!.verifyCredential({ site: site(), authKind: 'sub2api-admin-key', secret: 'k', fetchImpl }),
    ).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('keeps the capability error for an empty site url', async () => {
    const adapter = resolveSiteChannelAdminAdapter('new-api');
    await expect(
      adapter!.verifyCredential({ site: site('  '), authKind: 'new-api-pat', secret: 'x' }),
    ).rejects.toBeInstanceOf(SiteChannelError);
  });
});
