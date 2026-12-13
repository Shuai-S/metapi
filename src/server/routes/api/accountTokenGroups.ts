import type { FastifyInstance } from 'fastify';
import {
  getAccountTokenGroupPage,
} from '../../services/accountTokenGroupService.js';
import { getAccountGroupModelRecord } from '../../services/accountGroupModelService.js';

type AccountTokenGroupPageQuery = {
  page?: string;
  pageSize?: string;
  q?: string;
  /** 模型关键词：命中该「账号 × 分组」已落库的模型名。 */
  model?: string;
  sort?: string;
  order?: string;
  siteId?: string;
  /** ready|stale|failed|missing; 'all'/empty is ignored. */
  status?: string;
};

type AccountGroupModelsQuery = {
  page?: string;
  pageSize?: string;
  q?: string;
};

const DEFAULT_GROUP_MODELS_PAGE_SIZE = 50;
const MAX_GROUP_MODELS_PAGE_SIZE = 200;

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
      model: query.model,
      sort: query.sort,
      order: query.order,
      siteId: toPositiveInteger(query.siteId),
      status: query.status,
    });
    reply.header('Cache-Control', 'no-store');
    return payload;
  });

  /**
   * 某个「账号 × 分组」下已落库的模型清单。数据全部来自 account_group_models，
   * 后台刷新任务负责搬运上游目录/探测结果，所以这里不发任何上游请求。
   */
  app.get<{ Params: { accountId: string; groupValue: string }; Querystring: AccountGroupModelsQuery }>(
    '/api/account-token-groups/:accountId/:groupValue/models',
    async (request, reply) => {
      const accountId = toPositiveInteger(request.params.accountId);
      if (!accountId) {
        reply.code(400);
        return { error: 'invalid accountId' };
      }
      const groupValue = decodeURIComponent(request.params.groupValue ?? '');
      const record = await getAccountGroupModelRecord(accountId, groupValue);
      const query = (request.query.q ?? '').trim().toLowerCase();
      const matched = record
        ? record.models.filter((model) => !query || model.toLowerCase().includes(query))
        : [];
      const pageSize = Math.min(
        MAX_GROUP_MODELS_PAGE_SIZE,
        Math.max(1, Math.trunc(Number(request.query.pageSize)) || DEFAULT_GROUP_MODELS_PAGE_SIZE),
      );
      const pageCount = Math.max(1, Math.ceil(matched.length / pageSize));
      const page = Math.min(pageCount, Math.max(1, Math.trunc(Number(request.query.page)) || 1));
      const start = (page - 1) * pageSize;
      reply.header('Cache-Control', 'no-store');
      return {
        accountId,
        groupValue,
        status: record?.status ?? 'pending',
        source: record?.source ?? null,
        fetchedAt: record?.fetchedAt ?? null,
        errorMessage: record?.errorMessage ?? null,
        total: matched.length,
        modelTotal: record?.models.length ?? 0,
        page,
        pageSize,
        hasMore: start + pageSize < matched.length,
        models: matched.slice(start, start + pageSize),
      };
    },
  );
}
