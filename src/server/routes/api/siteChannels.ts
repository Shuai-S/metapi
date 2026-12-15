import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  parseSiteChannelCredentialPayload,
  parseSiteChannelIdParam,
  parseSiteChannelLinkCreatePayload,
  parseSiteChannelLinkPatchPayload,
  parseSiteChannelListQuery,
  parseSiteChannelReconcileQuery,
} from '../../contracts/siteChannels.js';
import { createRateLimitGuard } from '../../middleware/requestRateLimit.js';
import { SiteChannelError } from '../../services/siteChannelAdminAdapter.js';
import {
  deleteSiteCredential,
  saveSiteCredential,
  verifySiteCredential,
} from '../../services/siteChannelCredentialService.js';
import { reconcileChannelLinks } from '../../services/siteChannelLinkService.js';
import {
  createManualSiteChannelLink,
  getSiteChannelDetail,
  listChannelsForTokenGroup,
  listSiteChannelSites,
  listSiteChannels,
  updateSiteChannelLinkStatus,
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
    message: error instanceof Error ? error.message : '本站渠道操作失败',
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
          links: result.links,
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

  app.post<{ Body: unknown }>(
    '/api/site-channels/links',
    { preHandler: [limitWrite] },
    async (request, reply) => {
      const payload = parseSiteChannelLinkCreatePayload(request.body);
      if (!payload.success) return sendParseError(reply, payload.error);
      try {
        return await createManualSiteChannelLink(payload.data);
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.post<{ Querystring: unknown }>(
    '/api/site-channels/links/reconcile',
    { preHandler: [limitWrite] },
    async (request, reply) => {
      const query = parseSiteChannelReconcileQuery(request.query);
      if (!query.success) return sendParseError(reply, query.error);
      try {
        if (query.data.siteId !== undefined) {
          return await reconcileChannelLinks(query.data.siteId);
        }
        const sites = await listSiteChannelSites();
        const total = { linked: 0, suggested: 0, orphaned: 0 };
        for (const site of sites) {
          if (!site.credential) continue;
          const result = await reconcileChannelLinks(site.siteId);
          total.linked += result.linked;
          total.suggested += result.suggested;
          total.orphaned += result.orphaned;
        }
        return total;
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  app.patch<{ Params: { id: string }; Body: unknown }>(
    '/api/site-channels/links/:id',
    { preHandler: [limitWrite] },
    async (request, reply) => {
      const id = parseSiteChannelIdParam(request.params.id, '关联 ID');
      if (!id.success) return sendParseError(reply, id.error);
      const payload = parseSiteChannelLinkPatchPayload(request.body);
      if (!payload.success) return sendParseError(reply, payload.error);
      try {
        return await updateSiteChannelLinkStatus(id.data, payload.data.status);
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );
}
