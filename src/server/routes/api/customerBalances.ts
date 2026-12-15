import { FastifyInstance } from 'fastify';
import { db, schema } from '../../db/index.js';
import { formatUtcSqlDateTime } from '../../services/localTimeService.js';
import {
  clearCustomerBalanceSnapshotsBySite,
  getCustomerBalanceSnapshotDetail,
  getCustomerBalanceSnapshots,
  listCustomerBalanceSites,
  syncCustomerBalanceSite,
} from '../../services/customerBalanceService.js';
import { SiteChannelError, SiteChannelUpstreamError } from '../../services/siteChannelAdminAdapter.js';

function parsePositiveId(input: unknown): number | null {
  const parsed = Number.parseInt(String(input ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败';
}

function errorStatus(error: unknown): number {
  if (error instanceof SiteChannelError) return error.httpStatus;
  if (error instanceof SiteChannelUpstreamError) {
    if (error.kind === 'unauthorized') return 409;
    if (error.kind === 'insufficient_permission') return 403;
    return 502;
  }
  return 400;
}

export async function customerBalanceRoutes(app: FastifyInstance) {
  app.get('/api/customer-balances/sites', async () => ({
    sites: await listCustomerBalanceSites(),
  }));

  app.post<{ Params: { siteId: string } }>('/api/customer-balances/sites/:siteId/sync', async (request, reply) => {
    const siteId = parsePositiveId(request.params.siteId);
    if (!siteId) {
      return reply.code(400).send({ success: false, message: '站点 ID 无效' });
    }
    try {
      const result = await syncCustomerBalanceSite(siteId);
      try {
        await db.insert(schema.events).values({
          type: 'balance',
          title: '客户余额已同步',
          message: `已同步 ${result.snapshot.totalUsers} 个客户，余额合计 $${result.snapshot.totalBalance.toFixed(2)}`,
          level: 'info',
          relatedId: siteId,
          relatedType: 'site',
          createdAt: formatUtcSqlDateTime(new Date()),
        }).run();
      } catch {}
      return { success: true, ...result };
    } catch (error) {
      return reply.code(errorStatus(error)).send({ success: false, message: errorMessage(error) });
    }
  });

  app.get<{ Querystring: { siteId?: string } }>('/api/customer-balances/snapshots', async (request) => {
    const siteId = parsePositiveId(request.query.siteId);
    return {
      snapshots: await getCustomerBalanceSnapshots(siteId || undefined),
    };
  });

  app.get<{
    Params: { id: string };
    Querystring: {
      search?: string;
      status?: string;
      balance?: string;
    };
  }>('/api/customer-balances/snapshots/:id', async (request, reply) => {
    const id = parsePositiveId(request.params.id);
    if (!id) {
      return reply.code(400).send({ success: false, message: '快照 ID 无效' });
    }
    const detail = await getCustomerBalanceSnapshotDetail(id, {
      search: request.query.search,
      status: request.query.status,
      balance: request.query.balance,
    });
    if (!detail.snapshot) {
      return reply.code(404).send({ success: false, message: '快照不存在' });
    }
    return detail;
  });

  app.delete<{ Params: { siteId: string } }>('/api/customer-balances/sites/:siteId/snapshots', async (request, reply) => {
    const siteId = parsePositiveId(request.params.siteId);
    if (!siteId) {
      return reply.code(400).send({ success: false, message: '站点 ID 无效' });
    }
    await clearCustomerBalanceSnapshotsBySite(siteId);
    return { success: true };
  });
}
