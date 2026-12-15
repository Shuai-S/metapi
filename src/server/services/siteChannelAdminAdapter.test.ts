import { describe, expect, it } from 'vitest';
import {
  SiteChannelError,
  SiteChannelUpstreamError,
  normalizeNewApiChannel,
  normalizeSub2ApiChannel,
  parseNewApiChannelPage,
  parseSub2ApiChannelPage,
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

  it('normalizes a sub2api channel row with pricing and string group ids', () => {
    const snapshot = normalizeSub2ApiChannel({
      id: 3,
      name: 'Claude 官方',
      status: 'active',
      billing_model_source: 'model_pricing',
      group_ids: [1, 2],
      model_pricing: [
        {
          platform: 'anthropic',
          models: ['claude-3-5-sonnet', 'claude-3-haiku'],
          billing_mode: 'per_token',
          input_price: 0.000003,
          output_price: 0.000015,
        },
      ],
      model_mapping: { anthropic: { 'claude-3-5-sonnet': 'claude-3-5-sonnet-20241022' } },
    });
    expect(snapshot.entityKind).toBe('account-type');
    expect(snapshot.status).toBe('enabled');
    expect(snapshot.groups).toEqual(['1', '2']);
    expect(snapshot.models).toEqual(['claude-3-5-sonnet', 'claude-3-haiku']);
    expect(snapshot.billingMode).toBe('model_pricing');
    expect(snapshot.pricing).toEqual([
      {
        platform: 'anthropic',
        models: ['claude-3-5-sonnet', 'claude-3-haiku'],
        billingMode: 'per_token',
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: null,
        cacheReadPrice: null,
        perRequestPrice: null,
      },
    ]);
  });

  it('falls back to model_mapping destinations when sub2api has no pricing rows', () => {
    const snapshot = normalizeSub2ApiChannel({
      id: 4,
      name: 'OpenAI',
      status: 'disabled',
      group_ids: [],
      model_mapping: { openai: { 'gpt-4o': 'gpt-4o-2024-11-20' } },
    });
    expect(snapshot.status).toBe('disabled');
    expect(snapshot.models).toEqual(['gpt-4o-2024-11-20']);
    expect(snapshot.pricing).toBeNull();
  });

  it('accepts both upstream list envelopes and rejects malformed payloads', () => {
    expect(parseNewApiChannelPage({ success: true, data: { items: [{ id: 1 }], total: 1 } })).toEqual({
      items: [{ id: 1 }],
      total: 1,
    });
    expect(parseSub2ApiChannelPage({ code: 0, data: { channels: [{ id: 2 }], count: 9 } })).toEqual({
      items: [{ id: 2 }],
      total: 9,
    });
    expect(() => parseNewApiChannelPage({ success: false, message: '令牌无效' })).toThrowError(
      /令牌无效/,
    );
    expect(() => parseSub2ApiChannelPage({ code: 1, message: '无权限' })).toThrowError(/无权限/);
    expect(() => parseSub2ApiChannelPage({ code: 0, data: {} })).toThrowError(SiteChannelUpstreamError);
  });

  it('only resolves read adapters for new-api and sub2api', () => {
    expect(resolveSiteChannelAdminAdapter('new-api')?.entityKind).toBe('channel');
    expect(resolveSiteChannelAdminAdapter('SUB2API')?.entityKind).toBe('account-type');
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
