import type { FastifyInstance } from 'fastify';
import { getAccountTokenGroupPage } from '../../services/accountTokenGroupService.js';

type AccountTokenGroupPageQuery = {
  page?: string;
  pageSize?: string;
  q?: string;
  sort?: string;
  order?: string;
  siteId?: string;
  /** ready|stale|failed|missing; 'all'/empty is ignored. */
  status?: string;
};

function toPositiveInteger(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Math.trunc(Number(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export async function accountTokenGroupsRoutes(app: FastifyInstance) {
  app.get<{ Querystring: AccountTokenGroupPageQuery }>('/api/account-token-groups/page', async (request, reply) => {
    const query = request.query;
    const payload = await getAccountTokenGroupPage({
      page: toPositiveInteger(query.page),
      pageSize: toPositiveInteger(query.pageSize),
      q: query.q,
      sort: query.sort,
      order: query.order,
      siteId: toPositiveInteger(query.siteId),
      status: query.status,
    });
    reply.header('Cache-Control', 'no-store');
    return payload;
  });
}
