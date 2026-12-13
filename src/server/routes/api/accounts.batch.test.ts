import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { refreshBalanceMock, rebuildRoutesMock } = vi.hoisted(() => ({
  refreshBalanceMock: vi.fn(),
  rebuildRoutesMock: vi.fn(),
}));

vi.mock('../../services/routeRefreshWorkflow.js', () => ({
  rebuildRoutesBestEffort: rebuildRoutesMock,
}));

vi.mock('../../services/balanceService.js', () => ({
  refreshBalance: refreshBalanceMock,
}));

type DbModule = typeof import('../../db/index.js');

describe('accounts batch routes', () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    const routesModule = await import('./accounts.js');

    app = await createRouteApp(routesModule.accountsRoutes);
  });

  beforeEach(async () => {
    rebuildRoutesMock.mockReset().mockResolvedValue(true);
    refreshBalanceMock.mockReset();
    refreshBalanceMock.mockImplementation(async (id: number) => {
      if (id === 999) return null;
      return { id, balance: 12.5 };
    });
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();

    await db.insert(schema.sites).values({
      id: 1,
      name: 'site-1',
      url: 'https://site-1.example.com',
      platform: 'new-api',
    }).run();

    await db.insert(schema.accounts).values([
      {
        id: 1,
        siteId: 1,
        username: 'alpha',
        accessToken: 'session-alpha',
        status: 'active',
      },
      {
        id: 2,
        siteId: 1,
        username: 'beta',
        accessToken: 'session-beta',
        status: 'active',
      },
    ]).run();
  });

  it('keeps single deletion idempotent even when a post-delete rebuild fails', async () => {
    rebuildRoutesMock.mockResolvedValue(false);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await app.inject({ method: 'DELETE', url: '/api/accounts/1' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: true });
    }
    expect(await db.select({ id: schema.accounts.id }).from(schema.accounts).all()).toEqual([{ id: 2 }]);
    expect(rebuildRoutesMock).toHaveBeenCalledTimes(2);
  });

  it('deletes in input order and rebuilds only once per batch with successful deletions', async () => {
    const remove = (ids: number[]) => app.inject({
      method: 'POST', url: '/api/accounts/batch', payload: { ids, action: 'delete' },
    });
    rebuildRoutesMock.mockResolvedValue(false);
    const response = await remove([2, 999, 2, 1]);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      success: true,
      successIds: [2, 1],
      failedItems: [
        { id: 999, message: 'Account not found' },
        { id: 2, message: 'Account not found' },
      ],
    });
    expect(await db.select().from(schema.accounts).all()).toHaveLength(0);
    expect(rebuildRoutesMock).toHaveBeenCalledTimes(1);
    expect((await remove([1])).json()).toEqual({
      success: true, successIds: [], failedItems: [{ id: 1, message: 'Account not found' }],
    });
    expect(rebuildRoutesMock).toHaveBeenCalledTimes(1);
  });

  it('changes only selected account statuses without rebuilding routes', async () => {
    for (const [action, status] of [['disable', 'disabled'], ['enable', 'active']]) {
      const response = await app.inject({
        method: 'POST', url: '/api/accounts/batch', payload: { ids: [999, 1], action },
      });
      expect(response.json()).toEqual({
        success: true, successIds: [1], failedItems: [{ id: 999, message: 'Account not found' }],
      });
      const rows = await db.select().from(schema.accounts).orderBy(schema.accounts.id).all();
      expect(rows).toMatchObject([{ id: 1, status }, { id: 2, status: 'active' }]);
    }
    expect(rebuildRoutesMock).not.toHaveBeenCalled();
  });

  it('continues after a balance refresh throws and keeps the per-item error', async () => {
    refreshBalanceMock.mockRejectedValueOnce({ message: 'refresh unavailable' });
    const response = await app.inject({
      method: 'POST', url: '/api/accounts/batch', payload: { ids: [1, 2], action: 'refreshBalance' },
    });
    expect(response.json()).toEqual({
      success: true, successIds: [2], failedItems: [{ id: 1, message: 'refresh unavailable' }],
    });
    expect(rebuildRoutesMock).not.toHaveBeenCalled();
  });

  it('refreshes balance for selected accounts and reports failures', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/batch',
      payload: {
        ids: [1, 2, 999],
        action: 'refreshBalance',
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      successIds?: number[];
      failedItems?: Array<{ id: number; message: string }>;
    };
    expect(body.successIds).toEqual([1, 2]);
    expect(body.failedItems).toHaveLength(1);
    expect(body.failedItems?.[0]?.id).toBe(999);
    expect(refreshBalanceMock).toHaveBeenCalledTimes(3);
  });

  it('rejects invalid accounts batch action', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/batch',
      payload: {
        ids: [1],
        action: 'nope',
      },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toContain('action');
  });

  it('rejects batch payloads whose ids include non-number values', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/batch',
      payload: {
        ids: [1, '2'],
        action: 'enable',
      },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toContain('ids');
  });
});
