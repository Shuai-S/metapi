import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const refreshModelsForAccountMock = vi.fn();
const rebuildRoutesOnlyMock = vi.fn();

vi.mock('../../services/modelService.js', async () => {
  const actual = await vi.importActual<typeof import('../../services/modelService.js')>('../../services/modelService.js');
  return {
    ...actual,
    refreshModelsForAccount: (...args: unknown[]) => refreshModelsForAccountMock(...args),
  };
});

vi.mock('../../services/routeRefreshWorkflow.js', async () => {
  const actual = await vi.importActual<typeof import('../../services/routeRefreshWorkflow.js')>('../../services/routeRefreshWorkflow.js');
  return {
    ...actual,
    rebuildRoutesOnly: (...args: unknown[]) => rebuildRoutesOnlyMock(...args),
  };
});

describe('POST /api/models/check/:accountId', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await migrateTestDb();
    const routesModule = await import('./stats.js');
    app = await createRouteApp(routesModule.statsRoutes);
  });

  beforeEach(() => {
    refreshModelsForAccountMock.mockReset();
    rebuildRoutesOnlyMock.mockReset();
  });

  it('does not rebuild routes when the account refresh fails', async () => {
    refreshModelsForAccountMock.mockResolvedValue({
      accountId: 7,
      refreshed: true,
      status: 'failed',
      errorCode: 'empty_models',
      errorMessage: '模型获取失败：未获取到可用模型',
      modelCount: 0,
      modelsPreview: [],
      tokenScanned: 0,
      discoveredByCredential: false,
      discoveredApiToken: false,
      availabilityRestored: true,
    });

    const response = await app.inject({ method: 'POST', url: '/api/models/check/7' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      refresh: { status: 'failed', availabilityRestored: true },
      rebuild: null,
    });
    expect(refreshModelsForAccountMock).toHaveBeenCalledWith(7);
    expect(rebuildRoutesOnlyMock).not.toHaveBeenCalled();
  });

  it('rebuilds routes after a successful refresh', async () => {
    refreshModelsForAccountMock.mockResolvedValue({
      accountId: 7,
      refreshed: true,
      status: 'success',
      errorCode: null,
      errorMessage: '',
      modelCount: 2,
      modelsPreview: ['gpt-4.1', 'gpt-4o'],
      tokenScanned: 1,
      discoveredByCredential: true,
      discoveredApiToken: false,
    });
    rebuildRoutesOnlyMock.mockResolvedValue({
      addedChannels: 2,
      removedChannels: 0,
      updatedChannels: 0,
    });

    const response = await app.inject({ method: 'POST', url: '/api/models/check/7' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      refresh: { status: 'success', modelCount: 2 },
      rebuild: { addedChannels: 2, removedChannels: 0 },
    });
    expect(rebuildRoutesOnlyMock).toHaveBeenCalledTimes(1);
  });
});
