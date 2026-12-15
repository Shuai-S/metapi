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
  safeSiteResourceUrl,
  type SiteChannelAdminContext,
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
      base_url: null, model_mapping: {}, is_multi_key: false, type: 1, weight: 0,
    });
    expect(JSON.stringify(snapshot)).not.toContain('sk-should-not-be-used');
  });

  it('maps new-api status codes to the shared vocabulary', () => {
    expect(normalizeNewApiChannel({ id: 1, status: 2 }).status).toBe('disabled');
    expect(normalizeNewApiChannel({ id: 2, status: 3 }).status).toBe('auto-disabled');
    expect(normalizeNewApiChannel({ id: 3, status: 99 }).status).toBe('error');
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
    expect(snapshot.raw).toEqual({ base_url: null, model_mapping: {}, is_multi_key: false, group_ids: [1, 2] });
    expect(JSON.stringify(snapshot)).not.toContain('sk-should-not-be-used');
  });

  it('maps sub2api account statuses', () => {
    expect(normalizeSub2ApiAccount({ id: 1, status: 'active' }).status).toBe('enabled');
    expect(normalizeSub2ApiAccount({ id: 2, status: 'disabled' }).status).toBe('disabled');
    expect(normalizeSub2ApiAccount({ id: 3, status: 'unused' }).status).toBe('error');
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
    expect(() => parseNewApiChannelPage({ success: false, message: '令牌无效' })).toThrowError(/拒绝/);
    expect(() => parseSub2ApiAccountPage({ code: 1, message: '无权限' })).toThrowError(/拒绝/);
    expect(() => parseSub2ApiAccountPage({ success: true, data: {} })).toThrowError(SiteChannelUpstreamError);
  });

  it('only resolves admin adapters for new-api and sub2api', () => {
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

function adminContext(platform: 'new-api' | 'sub2api', fetchImpl: SiteChannelFetchLike): SiteChannelAdminContext {
  return {
    site: { ...site(), platform },
    authKind: platform === 'new-api' ? 'new-api-pat' : 'sub2api-admin-key',
    secret: 'mock-admin', fetchImpl,
  };
}

const listing = {
  action: 'create' as const, siteId: 1, tokenId: 9, tokenRevision: 1, name: 'sample', groups: ['7'], models: ['chat', 'beta'],
  mapping: { chat: 'upstream-chat' }, priority: 10, baseUrl: 'https://provider.example/api/v1',
  token: 'mock-token', operationId: 'operation-1',
};

describe('public resource snapshots', () => {
  it('removes authority credentials, query and hash, retaining only trusted paths', () => {
    expect(safeSiteResourceUrl('https://admin:private@api.example:9443/api/v1/?key=private#secret'))
      .toBe('https://api.example:9443/api/v1');
    for (const path of ['/sk-private/v1', '/%73k-private', '/anything-unknown', '/key/abcd']) {
      expect(safeSiteResourceUrl('http://api.example' + path)).toBe('http://api.example');
    }
    for (const bad of [undefined, {}, 'javascript:alert(1)', 'data:text/plain,bad', '//api.example', 'file:///tmp/x']) {
      expect(safeSiteResourceUrl(bad)).toBeNull();
    }
  });

  it('does not persist credentials, private headers, status reasons or unsafe model values', () => {
    const snapshot = normalizeNewApiChannel({
      id: 17, key: 'private', header_override: 'private', setting: 'private', remark: 'private',
      channel_info: { is_multi_key: true, multi_key_disabled_reason: { 1: 'private' } },
      base_url: 'https://api.example/v1?key=private', models: 'chat,sk-private',
      model_mapping: JSON.stringify({ chat: 'model', other: 'sk-private', nested: { other: 'private' } }),
    });
    expect(JSON.stringify(snapshot)).not.toContain('private');
    expect(snapshot.models).toEqual(['chat']);
    expect(snapshot.raw).toEqual({
      base_url: 'https://api.example/v1', base_url_redacted: true, model_mapping: { chat: 'model' }, is_multi_key: true,
    });
  });

  it('retains only known protocol addresses and protects account cooldowns', () => {
    const account = normalizeSub2ApiAccount({
      id: 9, status: 'active', temp_unschedulable_until: '2026-12-10T01:02:03Z',
      rate_limit_reset_at: '2026-12-11T01:02:03Z',
      credentials: { api_base_urls: {
        chat_completions: 'https://api.example/v1?key=private', responses: 'javascript:private',
        anthropic: 'https://api.example/anthropic', other: 'https://private.example',
      } },
    });
    expect(account.raw.base_url).toBeNull();
    expect(account.raw.api_base_urls).toEqual({
      chat_completions: 'https://api.example/v1', anthropic: 'https://api.example/anthropic',
    });
    expect(account.cooldownUntil).toBe('2026-12-11T01:02:03Z');
    expect(JSON.stringify(account)).not.toContain('private');
  });

  it('reads scoped account mappings without assuming a base URL', () => {
    const snapshot = normalizeSub2ApiAccount({
      id: 4, credentials: { api_key: 'private', model_mapping: { chat: 'upstream-chat' } },
      group_ids: [23], extra: { email: 'private' }, proxy: { url: 'https://proxy.example' },
    });
    expect(snapshot.raw).toEqual({
      base_url: null, model_mapping: { chat: 'upstream-chat' }, group_ids: [23], is_multi_key: false,
    });
    expect(JSON.stringify(snapshot)).not.toContain('private');
  });

  it('does not clear a successful account catalog on malformed replies', () => {
    expect(() => parseSub2ApiAccountModels({ code: 0, data: {} })).toThrow(SiteChannelUpstreamError);
    expect(() => parseSub2ApiAccountModels({ code: 0, data: [{}] })).toThrow(SiteChannelUpstreamError);
  });
});

describe.each(['new-api', 'sub2api'] as const)('%s inventory integrity', (platform) => {
  const adapter = resolveSiteChannelAdminAdapter(platform)!;
  const items = Array.from({ length: 100 }, (_, index) => ({ id: index + 1 }));
  it('accepts a complete snapshot with a partial last page', async () => {
    let calls = 0;
    const result = await adapter.listChannels(adminContext(platform, async () => {
      const page = ++calls;
      return jsonResponse({ code: 0, data: {
        items: page === 1 ? items : [{ id: 101 }], total: 101, page, page_size: 100,
      } });
    }));
    expect(result.channels).toHaveLength(101);
    expect(calls).toBe(2);
  });

  it.each([
    ['missing total', { items: [] }],
    ['early end', { items: [{ id: 1 }], total: 3 }],
    ['extra row', { items: [{ id: 1 }], total: 0 }],
    ['duplicate rows', { items: [{ id: 1 }, { id: 1 }], total: 2 }],
    ['page limit', { items, total: 5001 }],
    ['truncation', { items: [], total: 0, truncated: true }],
    ['unexpected next page', { items: [], total: 0, has_more: true }],
  ])('rejects %s', async (_case, data) => {
    const context = adminContext(platform, async () => jsonResponse({ success: true, data }));
    await expect(adapter.listChannels(context)).rejects.toMatchObject({ kind: 'malformed' });
  });

  it.each([
    ['repeated page', { items, total: 200, page: 2 }],
    ['moving total', { items: [{ id: 101 }], total: 101 }],
    ['stale page number', { items: items.map(({ id }) => ({ id: id + 100 })), total: 200, page: 1 }],
  ])('rejects %s instead of returning a partial snapshot', async (_case, second) => {
    let calls = 0;
    const context = adminContext(platform, async () => jsonResponse({
      success: true, data: ++calls === 1 ? { items, total: 200, page: 1 } : second,
    }));
    await expect(adapter.listChannels(context)).rejects.toMatchObject({ kind: 'malformed' });
    expect(calls).toBe(2);
  });
});

describe('confirmed resource management requests', () => {
  const channels = resolveSiteChannelAdminAdapter('new-api')!;
  const accounts = resolveSiteChannelAdminAdapter('sub2api')!;
  it('creates one disabled channel and accepts only a consistent single receipt', async () => {
    const context = adminContext('new-api', async (url, init) => {
      expect(url).toBe('https://api.example.com/api/channel/');
      expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
      expect(JSON.parse(String(init?.body))).toEqual({
        mode: 'single', channel: {
          type: 14, name: 'sample', key: 'mock-token', status: 2, base_url: listing.baseUrl,
          group: '7', models: 'chat,beta', model_mapping: JSON.stringify(listing.mapping), weight: 5, priority: 10,
        },
      });
      return jsonResponse({ success: true, data: { id: 42, ids: [42], results: [{ input_index: 0, channel_id: 42 }] } });
    });
    const receipt = await channels.createResource!(context, { ...listing, channelType: 14, weight: 5 });
    expect(receipt).toEqual({ externalId: '42' });
  });

  it('creates one immediately schedulable account with explicit groups and a model allowlist', async () => {
    const context = adminContext('sub2api', async (url, init) => {
      expect(url).toBe('https://api.example.com/api/v1/admin/accounts');
      expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
      expect(new Headers(init?.headers as HeadersInit).get('Idempotency-Key')).toBe(listing.operationId);
      expect(JSON.parse(String(init?.body))).toEqual({
        platform: 'gemini', type: 'apikey', name: 'sample', concurrency: 3, priority: 10, group_ids: [7],
        credentials: {
          base_url: listing.baseUrl, api_key: 'mock-token', model_mapping: { chat: 'upstream-chat', beta: 'beta' },
        },
      });
      return jsonResponse({ code: 0, data: { id: 13, credentials: { api_key: 'private' } } });
    });
    const receipt = await accounts.createResource!(context, { ...listing, platform: 'gemini', concurrency: 3 });
    expect(receipt).toEqual({ externalId: '13' });
  });

  it('uses the status and schedulable endpoints without sending any other fields', async () => {
    const sent: [string, unknown][] = [];
    const capture: SiteChannelFetchLike = async (url, init) => {
      sent.push([url, JSON.parse(String(init?.body))]);
      return url.endsWith('/status') ? jsonResponse({ success: true, data: true })
        : jsonResponse({ code: 0, data: { id: 4, status: 'active' } });
    };
    for (const enabled of [true, false]) {
      await channels.setResourceEnabled!(adminContext('new-api', capture), '4', enabled);
      await accounts.setResourceEnabled!(adminContext('sub2api', capture), '4', enabled);
    }
    expect(sent).toEqual([
      ['https://api.example.com/api/channel/4/status', { status: 1 }],
      ['https://api.example.com/api/v1/admin/accounts/4/schedulable', { schedulable: true }],
      ['https://api.example.com/api/channel/4/status', { status: 2 }],
      ['https://api.example.com/api/v1/admin/accounts/4/schedulable', { schedulable: false }],
    ]);
  });

  it('reads only the requested resource and rejects an ID mismatch', async () => {
    const ctx = adminContext('sub2api', async (url, init) => {
      expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
      expect(url).toBe('https://api.example.com/api/v1/admin/accounts/71');
      return jsonResponse({ code: 0, data: { id: 71, credentials: { base_url: listing.baseUrl } } });
    });
    expect((await accounts.getResource!(ctx, '71')).raw.base_url).toBe(listing.baseUrl);
    const wrong = adminContext('new-api', async () => jsonResponse({ success: true, data: { id: 7 } }));
    await expect(channels.getResource!(wrong, '8')).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('rejects non-unique, malformed, missing or contradictory receipts without retry', async () => {
    for (const data of [{}, { id: 0 }, { ids: [1, 2] }, { id: 1, ids: [2] },
      { id: 1, results: [{ channel_id: 1, input_index: 3 }] }]) {
      let calls = 0;
      const ctx = adminContext('new-api', async () => {
        calls++; return jsonResponse({ success: true, data });
      });
      await expect(channels.createResource!(ctx, listing)).rejects.toMatchObject({ kind: 'malformed' });
      expect(calls).toBe(1);
    }
  });

  it('blocks untrusted paths and mismatched targets before sending a request', async () => {
    let calls = 0;
    const context = adminContext('sub2api', async () => { calls++; return jsonResponse({}); });
    for (const id of ['../data', '1/key', '-1', '9007199254740992']) {
      await expect(accounts.setResourceEnabled!(context, id, false)).rejects.toThrow();
    }
    for (const change of [{ siteId: 5 }, { groups: [] }, { groups: ['3a'] }, { models: [] },
      { baseUrl: 'https://api.example/unknown-secret' }, { baseUrl: 'https://api.example?key=private' }]) {
      await expect(accounts.createResource!(context, { ...listing, ...change })).rejects.toThrow();
    }
    await expect(channels.createResource!(context, listing)).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it('does not echo transport errors, response bodies, or business error messages', async () => {
    const replies: SiteChannelFetchLike[] = [
      async () => { throw new Error('private'); },
      async () => jsonResponse({ message: 'private' }, 307),
      async () => jsonResponse({ message: 'private' }, 500),
      async () => jsonResponse({ success: false, message: 'private' }),
      async () => jsonResponse({ code: 42, message: 'private' }),
      async () => ({ status: 200, ok: true, text: async () => { throw new Error('private'); } }),
    ];
    for (const fetch of replies) {
      const context = adminContext('new-api', fetch);
      await expect(channels.createResource!(context, listing)).rejects.toMatchObject({
        name: 'SiteChannelUpstreamError', message: expect.not.stringContaining('private'),
      });
    }
  });
});
