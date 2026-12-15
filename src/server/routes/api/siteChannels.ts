import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  listingExecutionBody,
  listingInventoryQuery,
  listingRegistrationBody,
  listingSummaryBody,
  parseSiteChannelCredentialPayload,
  parseSiteChannelIdParam,
  parseSiteChannelListQuery,
} from '../../contracts/siteChannels.js';
import { createRateLimitGuard } from '../../middleware/requestRateLimit.js';
import { SiteChannelError } from '../../services/siteChannelAdminAdapter.js';
import {
  deleteSiteCredential,
  saveSiteCredential,
  verifySiteCredential,
} from '../../services/siteChannelCredentialService.js';
import { listingActionBody } from '../../services/siteListingPlan.js';
import { executeListing, previewListing } from '../../services/siteListingOperationService.js';
import {
  getListingInventory,
  getListingSummaries,
  registerListing,
  releaseListing,
} from '../../services/siteListingQueryService.js';
import {
  getSiteChannelDetail,
  listChannelsForTokenGroup,
  listSiteChannelSites,
  listSiteChannels,
} from '../../services/siteChannelQueryService.js';
import { syncSiteChannels } from '../../services/siteChannelSyncService.js';

// 三种限流口径与 sub2api 号池一致：读 60/min、写 20/min、打上游 30/min。
const limitRead = createRateLimitGuard({
  bucket: 'site-channels-read',
  max: 60,
  windowMs: 60_000,
});

const limitWrite = createRateLimitGuard({
  bucket: 'site-channels-write',
  max: 20,
  windowMs: 60_000,
});

const limitUpstream = createRateLimitGuard({
  bucket: 'site-channels-upstream',
  max: 30,
  windowMs: 60_000,
});

function sendServiceError(reply: FastifyReply, error: unknown) {
  if (error instanceof SiteChannelError) {
    return reply.code(error.httpStatus).send({
      success: false,
      code: error.code,
      message: error.message,
    });
  }
  return reply.code(500).send({
    success: false,
    code: 'SITE_CHANNEL_ERROR',
    message: '本站资源操作失败，请核对配置或稍后重试',
  });
}

function sendParseError(reply: FastifyReply, message: string) {
  return reply.code(400).send({ success: false, code: 'INVALID_PARAMS', message });
}

export async function siteChannelRoutes(app: FastifyInstance) {
  app.get('/api/site-channels/sites', { preHandler: [limitRead] }, async (_, reply) => {
    try {
      return await listSiteChannelSites();
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  app.put<{ Params: { siteId: string }; Body: unknown }>(
    '/api/site-channels/sites/:siteId/credential',
    { preHandler: [limitWrite] },
    async (request, reply) => {
      const siteId = parseSiteChannelIdParam(request.params.siteId, '站点 ID');
      if (!siteId.success) return sendParseError(reply, siteId.error);
      const payload = parseSiteChannelCredentialPayload(request.body);
      if (!payload.success) return sendParseError(reply, payload.error);
      try {
        return await saveSiteCredential(siteId.data, payload.data);
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.delete<{ Params: { siteId: string } }>(
    '/api/site-channels/sites/:siteId/credential',
    { preHandler: [limitWrite] },
    async (request, reply) => {
      const siteId = parseSiteChannelIdParam(request.params.siteId, '站点 ID');
      if (!siteId.success) return sendParseError(reply, siteId.error);
      try {
        const result = await deleteSiteCredential(siteId.data);
        return { success: true, deleted: result.deleted };
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.post<{ Params: { siteId: string } }>(
    '/api/site-channels/sites/:siteId/credential/verify',
    { preHandler: [limitUpstream] },
    async (request, reply) => {
      const siteId = parseSiteChannelIdParam(request.params.siteId, '站点 ID');
      if (!siteId.success) return sendParseError(reply, siteId.error);
      try {
        return await verifySiteCredential(siteId.data);
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.post<{ Params: { siteId: string } }>(
    '/api/site-channels/sites/:siteId/sync',
    { preHandler: [limitUpstream] },
    async (request, reply) => {
      const siteId = parseSiteChannelIdParam(request.params.siteId, '站点 ID');
      if (!siteId.success) return sendParseError(reply, siteId.error);
      try {
        const result = await syncSiteChannels(siteId.data);
        return {
          created: result.created,
          updated: result.updated,
          missing: result.missing,
          modelsFetched: result.modelsFetched,
          modelsFailed: result.modelsFailed,
        };
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.get<{ Params: { siteId: string }; Querystring: unknown }>(
    '/api/site-channels/sites/:siteId/channels',
    { preHandler: [limitRead] },
    async (request, reply) => {
      const siteId = parseSiteChannelIdParam(request.params.siteId, '站点 ID');
      if (!siteId.success) return sendParseError(reply, siteId.error);
      const query = parseSiteChannelListQuery(request.query);
      if (!query.success) return sendParseError(reply, query.error);
      try {
        return await listSiteChannels(siteId.data, {
          status: query.data.status,
          source: query.data.source,
          q: query.data.q,
          page: query.data.page ?? 1,
          pageSize: query.data.pageSize ?? 20,
        });
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/site-channels/channels/:id',
    { preHandler: [limitRead] },
    async (request, reply) => {
      const id = parseSiteChannelIdParam(request.params.id, '渠道 ID');
      if (!id.success) return sendParseError(reply, id.error);
      try {
        return await getSiteChannelDetail(id.data);
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.get<{ Params: { tokenGroupId: string } }>(
    '/api/site-channels/groups/:tokenGroupId/channels',
    { preHandler: [limitRead] },
    async (request, reply) => {
      const tokenGroupId = parseSiteChannelIdParam(request.params.tokenGroupId, '分组 ID');
      if (!tokenGroupId.success) return sendParseError(reply, tokenGroupId.error);
      try {
        return await listChannelsForTokenGroup(tokenGroupId.data);
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.get('/api/site-listings/inventory', { preHandler: [limitRead] }, async (request, reply) => {
    const params = listingInventoryQuery.safeParse(request.query);
    if (!params.success) return sendParseError(reply, '库存查询参数无效');
    try {
      return await getListingInventory(params.data);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  app.post('/api/site-listings/summaries', { preHandler: [limitRead] }, async (request, reply) => {
    const params = listingSummaryBody.safeParse(request.body);
    if (!params.success) return sendParseError(reply, '上游来源查询参数无效，最多查询 200 项');
    try {
      return await getListingSummaries(params.data.scopes);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  app.post('/api/site-listings/registrations', { preHandler: [limitWrite] }, async (request, reply) => {
    const body = listingRegistrationBody.safeParse(request.body);
    if (!body.success) return sendParseError(reply, '请提供本站资源、上游令牌和令牌版本');
    try {
      await registerListing(body.data);
      return { success: true };
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/site-listings/registrations/:id', { preHandler: [limitWrite] }, async (request, reply) => {
    const id = parseSiteChannelIdParam(request.params.id, '登记 ID');
    if (!id.success) return sendParseError(reply, id.error);
    try {
      await releaseListing(id.data);
      return { success: true };
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  app.post('/api/site-listings/preview', { preHandler: [limitUpstream] }, async (request, reply) => {
    const body = listingActionBody.safeParse(request.body);
    if (!body.success) return sendParseError(reply, '请核对目标资源、投放分组和模型配置');
    try {
      return await previewListing(body.data);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  app.post('/api/site-listings/execute', { preHandler: [limitWrite] }, async (request, reply) => {
    const body = listingExecutionBody.safeParse(request.body);
    if (!body.success) return sendParseError(reply, '请先预览本次操作');
    try {
      return await executeListing(body.data.planId);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });
}
