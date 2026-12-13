import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const verifyTokenMock = vi.fn();
const loginMock = vi.fn();
const getApiTokenMock = vi.fn();
const getApiTokensMock = vi.fn();
const convergeAccountMutationMock = vi.fn();
const rebuildRoutesMock = vi.fn();

vi.mock('../../services/platforms/index.js', () => ({
  getAdapter: () => ({
    verifyToken: (...args: unknown[]) => verifyTokenMock(...args),
    login: (...args: unknown[]) => loginMock(...args),
    getApiToken: (...args: unknown[]) => getApiTokenMock(...args),
    getApiTokens: (...args: unknown[]) => getApiTokensMock(...args),
  }),
}));

// 重绑之后的余额、模型和路由收敛由 accountMutationWorkflow 自己的测试覆盖，这里只检查路由请求了收敛。
vi.mock('../../services/accountMutationWorkflow.js', () => ({
  convergeAccountMutation: (...args: unknown[]) => convergeAccountMutationMock(...args),
  rebuildRoutesBestEffort: (...args: unknown[]) => rebuildRoutesMock(...args),
}));

type DbModule = typeof import('../../db/index.js');

describe('accounts rebind-session api', { timeout: 15_000 }, () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    const routesModule = await import('./accounts.js');

    app = await createRouteApp(routesModule.accountsRoutes);
  });

  beforeEach(async () => {
    verifyTokenMock.mockReset();
    loginMock.mockReset();
    getApiTokenMock.mockReset();
    getApiTokensMock.mockReset();
    convergeAccountMutationMock.mockReset();
    rebuildRoutesMock.mockReset();
    convergeAccountMutationMock.mockResolvedValue({
      refreshedBalance: null,
      refreshedModels: null,
    });

    await db.delete(schema.proxyLogs).run();
    await db.delete(schema.checkinLogs).run();
    await db.delete(schema.routeChannels).run();
    await db.delete(schema.tokenRoutes).run();
    await db.delete(schema.tokenModelAvailability).run();
    await db.delete(schema.modelAvailability).run();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  it.each(['PUT', 'POST'] as const)('rejects an old editor revision before a %s credential update', async (method) => {
    const site = await db.insert(schema.sites).values({ name: 'revision', url: 'https://revision.example', platform: 'new-api' }).returning().get();
    const account = await db.insert(schema.accounts).values({ siteId: site.id, accessToken: 'current', identityRevision: 2 }).returning().get();
    const response = await app.inject({ method, url: `/api/accounts/${account.id}${method === 'POST' ? '/rebind-session' : '?view=management'}`, payload: { accessToken: 'late', expectedIdentityRevision: 1 } });
    expect(response.statusCode).toBe(409);
    expect(verifyTokenMock).not.toHaveBeenCalled();
    expect((await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get()).accessToken).toBe('current');
  });

  it('rejects rebinding when token is not verified as session', async () => {
    verifyTokenMock.mockResolvedValueOnce({ tokenType: 'unknown' });

    const site = await db.insert(schema.sites).values({
      name: 'Rebind Site',
      url: 'https://rebind.example.com',
      platform: 'new-api',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'linuxdo_1001',
      accessToken: 'old-access-token',
      status: 'expired',
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: {
        accessToken: 'new-access-token',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      success: false,
    });

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.accessToken).toBe('old-access-token');
    expect(latest?.status).toBe('expired');
  });

  it('rejects non-string accessToken payload before session rebind verification', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'Rebind Site',
      url: 'https://rebind.example.com',
      platform: 'new-api',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'linuxdo_1001',
      accessToken: 'old-access-token',
      status: 'expired',
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: {
        accessToken: { value: 'bad-token' },
      },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toContain('accessToken');
    expect(verifyTokenMock).not.toHaveBeenCalled();
  });

  it('returns rebind hint when verify reports invalid access token', async () => {
    verifyTokenMock.mockRejectedValueOnce(new Error('无权进行此操作，access token 无效'));

    const site = await db.insert(schema.sites).values({
      name: 'Rebind Site',
      url: 'https://rebind.example.com',
      platform: 'new-api',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'linuxdo_1001',
      accessToken: 'old-access-token',
      status: 'expired',
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: {
        accessToken: 'new-access-token',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      success: false,
      message: '无权进行此操作，access token 无效，请在中转站重新生成系统访问令牌后重新绑定账号',
    });
  });

  it('reactivates expired account when session token verification succeeds', async () => {
    verifyTokenMock.mockResolvedValueOnce({
      tokenType: 'session',
      userInfo: { username: 'linuxdo_1002' },
      apiToken: 'sk-rebound-token',
    });

    const site = await db.insert(schema.sites).values({
      name: 'Rebind Site',
      url: 'https://rebind.example.com',
      platform: 'new-api',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'linuxdo_1001',
      accessToken: 'old-access-token',
      status: 'expired',
      extraConfig: JSON.stringify({ platformUserId: 1001 }),
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: {
        accessToken: 'new-session-token',
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as { success?: boolean; apiTokenFound?: boolean };
    expect(body.success).toBe(true);
    expect(body.apiTokenFound).toBe(true);

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.accessToken).toBe('new-session-token');
    expect(latest?.apiToken).toBe('sk-rebound-token');
    expect(latest?.username).toBe('linuxdo_1002');
    expect(latest?.status).toBe('active');
    expect(convergeAccountMutationMock).toHaveBeenCalledWith({
      accountId: account.id,
      expectedIdentityRevision: account.identityRevision + 1,
      preferredApiToken: 'sk-rebound-token',
      defaultTokenSource: 'sync',
      refreshBalance: true,
      refreshModels: true,
      rebuildRoutes: true,
      continueOnError: true,
    });
  });

  it('persists the verified upstream user id instead of stale stored or guessed ids', async () => {
    verifyTokenMock.mockResolvedValueOnce({ tokenType: 'session', platformUserId: 5566, userInfo: { username: 'alice_999' } });
    const site = await db.insert(schema.sites).values({ name: 'Identity Site', url: 'https://identity.example.com', platform: 'new-api' }).returning().get();
    const account = await db.insert(schema.accounts).values({
      siteId: site.id, username: 'alice_999', accessToken: 'old', status: 'expired',
      extraConfig: JSON.stringify({ platformUserId: 123 }),
    }).returning().get();
    const response = await app.inject({ method: 'POST', url: `/api/accounts/${account.id}/rebind-session`, payload: { accessToken: 'new' } });
    expect(response.statusCode, response.body).toBe(200);
    const stored = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(JSON.parse(stored.extraConfig).platformUserId).toBe(5566);
  });

  it('reactivates an expired account by logging in with its username and password', async () => {
    loginMock.mockResolvedValueOnce({
      success: true,
      accessToken: 'password-session-token',
      username: 'password-user',
      platformUserId: 1004,
    });
    getApiTokenMock.mockResolvedValueOnce('sk-password-token');
    getApiTokensMock.mockResolvedValueOnce([
      { name: 'default', key: 'sk-password-token', enabled: true },
    ]);

    const site = await db.insert(schema.sites).values({
      name: 'Password Rebind Site',
      url: 'https://password-rebind.example.com',
      platform: 'new-api',
    }).returning().get();
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'password-user',
      accessToken: 'expired-access-token',
      status: 'expired',
      extraConfig: JSON.stringify({ credentialMode: 'session' }),
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-password`,
      payload: {
        username: 'password-user',
        password: 'current-password',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      tokenType: 'session',
      credentialMode: 'session',
      apiTokenFound: true,
    });
    expect(loginMock).toHaveBeenCalledWith(
      site.url,
      'password-user',
      'current-password',
    );

    const latest = await db.select().from(schema.accounts)
      .where(eq(schema.accounts.id, account.id)).get();
    const extra = JSON.parse(String(latest?.extraConfig || '{}')) as {
      autoRelogin?: { username?: string; passwordCipher?: string };
      platformUserId?: number;
    };
    expect(latest?.accessToken).toBe('password-session-token');
    expect(latest?.apiToken).toBe('sk-password-token');
    expect(latest?.status).toBe('active');
    expect(extra.autoRelogin?.username).toBe('password-user');
    expect(extra.autoRelogin?.passwordCipher).toBeTruthy();
    expect(extra.platformUserId).toBe(1004);
  });

  it('keeps a disabled connection disabled when its session token is rebound', async () => {
    verifyTokenMock.mockResolvedValueOnce({
      tokenType: 'session',
      userInfo: { username: 'disabled-rebind' },
      apiToken: 'disabled-rebind-key',
    });
    const site = await db.insert(schema.sites).values({
      name: 'Disabled Rebind Site',
      url: 'https://disabled-rebind.example.com',
      platform: 'new-api',
    }).returning().get();
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'disabled-rebind',
      accessToken: 'old-disabled-access',
      status: 'disabled',
      extraConfig: JSON.stringify({ platformUserId: 2001 }),
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: { accessToken: 'fresh-session-token' },
    });

    expect(response.statusCode, response.body).toBe(200);
    const latest = await db.select().from(schema.accounts)
      .where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.status).toBe('disabled');
    expect(latest?.accessToken).toBe('fresh-session-token');
    expect(latest?.identityRevision).toBe(account.identityRevision + 1);
    expect(rebuildRoutesMock).not.toHaveBeenCalled();
  });

  it('keeps a disabled connection disabled and skips the route rebuild when it is reauthorized with a password', async () => {
    loginMock.mockResolvedValueOnce({
      success: true,
      accessToken: 'relogin-disabled-session',
      username: 'disabled-password-user',
      platformUserId: 2002,
    });
    getApiTokenMock.mockResolvedValueOnce('disabled-password-key');
    getApiTokensMock.mockResolvedValueOnce([
      { name: 'default', key: 'disabled-password-key', enabled: true },
    ]);

    const site = await db.insert(schema.sites).values({
      name: 'Disabled Password Site',
      url: 'https://disabled-password.example.com',
      platform: 'new-api',
    }).returning().get();
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'disabled-password-user',
      accessToken: 'old-disabled-access',
      status: 'disabled',
      identityRevision: 1,
      extraConfig: JSON.stringify({ credentialMode: 'session' }),
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-password`,
      payload: {
        username: 'disabled-password-user',
        password: 'current-secret-value',
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    const latest = await db.select().from(schema.accounts)
      .where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.status).toBe('disabled');
    expect(latest?.identityRevision).toBe(account.identityRevision + 1);
    expect(convergeAccountMutationMock).toHaveBeenCalledWith(expect.objectContaining({
      accountId: account.id,
      defaultTokenSource: 'password-relogin',
      rebuildRoutes: false,
    }));
  });

  it('keeps a disabled connection disabled when the edit form only rotates its password', async () => {
    loginMock.mockResolvedValueOnce({
      success: true,
      accessToken: 'put-relogin-session',
      username: 'disabled-put-user',
      platformUserId: 2003,
    });
    getApiTokenMock.mockResolvedValueOnce('disabled-put-key');
    getApiTokensMock.mockResolvedValueOnce([
      { name: 'default', key: 'disabled-put-key', enabled: true },
    ]);

    const site = await db.insert(schema.sites).values({
      name: 'Disabled Edit Site',
      url: 'https://disabled-edit.example.com',
      platform: 'new-api',
    }).returning().get();
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'disabled-put-user',
      accessToken: 'old-disabled-access',
      status: 'disabled',
      identityRevision: 1,
      extraConfig: JSON.stringify({ credentialMode: 'session', platformUserId: 2003 }),
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: { username: 'disabled-put-user', password: 'rotated-secret-value' },
    });

    expect(response.statusCode, response.body).toBe(200);
    const latest = await db.select().from(schema.accounts)
      .where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.status).toBe('disabled');
    expect(latest?.accessToken).toBe('put-relogin-session');
    expect(latest?.identityRevision).toBe(account.identityRevision + 1);
  });

  it('stores managed sub2api refresh token fields when provided during rebind', async () => {
    verifyTokenMock.mockResolvedValueOnce({
      tokenType: 'session',
      userInfo: { username: 'sub2_user' },
    });

    const site = await db.insert(schema.sites).values({
      name: 'Sub2 Rebind Site',
      url: 'https://sub2.example.com',
      platform: 'sub2api',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'sub2_user',
      accessToken: 'old-access-token',
      status: 'expired',
      extraConfig: JSON.stringify({
        sub2apiAuth: {
          refreshToken: 'old-refresh-token',
          tokenExpiresAt: 1750000000000,
        },
      }),
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: {
        accessToken: 'new-session-token',
        refreshToken: 'new-refresh-token',
        tokenExpiresAt: 1760000000000,
      },
    });

    expect(response.statusCode, response.body).toBe(200);

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    const parsedExtra = JSON.parse(String(latest?.extraConfig || '{}')) as {
      sub2apiAuth?: { refreshToken?: string; tokenExpiresAt?: number };
    };
    expect(parsedExtra.sub2apiAuth?.refreshToken).toBe('new-refresh-token');
    expect(parsedExtra.sub2apiAuth?.tokenExpiresAt).toBe(1760000000000);
  });

  it('keeps existing sub2api refresh token when rebind payload refreshToken is empty', async () => {
    verifyTokenMock.mockResolvedValueOnce({
      tokenType: 'session',
      userInfo: { username: 'sub2_user' },
    });

    const site = await db.insert(schema.sites).values({
      name: 'Sub2 Rebind Site',
      url: 'https://sub2.example.com',
      platform: 'sub2api',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'sub2_user',
      accessToken: 'old-access-token',
      status: 'expired',
      extraConfig: JSON.stringify({
        sub2apiAuth: {
          refreshToken: 'kept-refresh-token',
          tokenExpiresAt: 1750000000000,
        },
      }),
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: {
        accessToken: 'new-session-token',
        refreshToken: '',
        tokenExpiresAt: 1760000000000,
      },
    });

    expect(response.statusCode, response.body).toBe(200);

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    const parsedExtra = JSON.parse(String(latest?.extraConfig || '{}')) as {
      sub2apiAuth?: { refreshToken?: string; tokenExpiresAt?: number };
    };
    expect(parsedExtra.sub2apiAuth?.refreshToken).toBe('kept-refresh-token');
    expect(parsedExtra.sub2apiAuth?.tokenExpiresAt).toBe(1760000000000);
  });

  it('ignores managed sub2api refresh token fields for non-sub2api rebind', async () => {
    verifyTokenMock.mockResolvedValueOnce({
      tokenType: 'session',
      userInfo: { username: 'linuxdo_1003' },
    });

    const site = await db.insert(schema.sites).values({
      name: 'Rebind Site',
      url: 'https://rebind.example.com',
      platform: 'new-api',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'linuxdo_1001',
      accessToken: 'old-access-token',
      status: 'expired',
      extraConfig: JSON.stringify({ platformUserId: 1001 }),
    }).returning().get();

    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/${account.id}/rebind-session`,
      payload: {
        accessToken: 'new-session-token',
        refreshToken: 'should-be-ignored',
        tokenExpiresAt: 1760000000000,
      },
    });

    expect(response.statusCode, response.body).toBe(200);

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    const parsedExtra = JSON.parse(String(latest?.extraConfig || '{}')) as {
      sub2apiAuth?: { refreshToken?: string; tokenExpiresAt?: number };
      platformUserId?: number;
    };
    expect(parsedExtra.platformUserId).toBe(1001);
    expect(parsedExtra.sub2apiAuth).toBeUndefined();
  });
});
