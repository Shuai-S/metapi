import type { FastifyInstance } from 'fastify';
import {
  getAccountTokenGroupPage,
} from '../../services/accountTokenGroupService.js';
import { getAccountGroupModelRecord } from '../../services/accountGroupModelService.js';
import { startBackgroundTask } from '../../services/backgroundTaskService.js';
import {
  reconcileAccountTokenCoverage,
  type TokenCoverageProvisionResult,
} from '../../services/accountTokenCoverageService.js';
import { summarizeAccountTokenCoverage } from '../../services/accountTokenCoverageSummaryService.js';

type AccountTokenGroupPageQuery = {
  page?: string;
  pageSize?: string;
  q?: string;
  /** 模型关键词：命中该「账号 × 分组」已落库的模型名。 */
  model?: string;
  sort?: string;
  order?: string;
  siteId?: string;
  accountId?: string;
  groupId?: string;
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

/** 只接受正整数数组；非数组（含未传）表示全部候选账号。 */
function toAccountIdFilter(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value
    .map((item) => Math.trunc(Number(item)))
    .filter((item) => Number.isFinite(item) && item > 0);
  return [...new Set(ids)];
}

export async function accountTokenGroupsRoutes(app: FastifyInstance) {
  /**
   * 覆盖情况汇总：只读，把「未覆盖」拆成可补 / 账号过期 / 账号禁用 / 站点禁用 / 缺凭据。
   * 路由只做适配，统计口径在 accountTokenCoverageSummaryService。
   */
  app.get('/api/account-token-groups/coverage', async (_request, reply) => {
    const summary = await summarizeAccountTokenCoverage();
    reply.header('Cache-Control', 'no-store');
    return { success: true, ...summary };
  });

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
      accountId: toPositiveInteger(query.accountId),
      groupId: toPositiveInteger(query.groupId),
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

  /**
   * 分组覆盖补齐：dry-run 同步返回「将补建」清单；否则入后台任务（去重键固定）跑一轮 reconcile。
   * body: { dryRun?: boolean; accountIds?: number[] }
   */
  app.post<{ Body: { dryRun?: boolean; accountIds?: number[] } }>(
    '/api/account-token-groups/provision',
    async (request, reply) => {
      const body = (request.body ?? {}) as { dryRun?: unknown; accountIds?: unknown };
      const accountIds = toAccountIdFilter(body.accountIds);
      if (body.dryRun === true) {
        const outcome = await reconcileAccountTokenCoverage({ dryRun: true, accountIds });
        reply.header('Cache-Control', 'no-store');
        return {
          success: true,
          dryRun: true,
          enabled: outcome.enabled,
          total: outcome.planned.length,
          planned: outcome.planned,
          skipped: outcome.skipped,
        };
      }
      const { task, reused } = startBackgroundTask({
        type: 'token',
        title: '补齐分组令牌',
        dedupeKey: 'provision-account-token-groups',
        notifyOnFailure: true,
        successTitle: () => '分组覆盖补齐完成',
        failureTitle: () => '分组覆盖补齐失败',
        successMessage: (current) => {
          const result = current.result as TokenCoverageProvisionResult | undefined;
          if (!result) return '分组覆盖补齐已完成';
          if (!result.enabled) return '覆盖补齐开关已关闭，本轮只做了规划';
          return `补建 ${result.created} 个令牌，失败 ${result.failed} 个，回写已覆盖 ${result.coveredMarked} 个分组`;
        },
        failureMessage: (current) => current.error || '分组覆盖补齐失败',
      }, async () => reconcileAccountTokenCoverage({ accountIds }));
      return reply.code(202).send({
        success: true,
        queued: true,
        reused,
        jobId: task.id,
        status: task.status,
        message: reused ? '覆盖补齐已在执行中' : '覆盖补齐已开始执行',
      });
    },
  );
}
