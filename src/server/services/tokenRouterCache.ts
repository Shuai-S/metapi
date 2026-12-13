import type { RouteMode } from '../../shared/tokenRouteContract.js';
import { config } from '../config.js';
import type { schema } from '../db/index.js';
import type { OAuthRouteUnitSummary } from './oauth/routeUnitQueries.js';

export type RouteRow = typeof schema.tokenRoutes.$inferSelect & {
  routeMode: RouteMode;
  sourceRouteIds: number[];
};
export type ChannelRow = typeof schema.routeChannels.$inferSelect;

export interface RouteMatch {
  route: RouteRow;
  channels: Array<{
    channel: typeof schema.routeChannels.$inferSelect;
    account: typeof schema.accounts.$inferSelect;
    site: typeof schema.sites.$inferSelect;
    token: typeof schema.accountTokens.$inferSelect | null;
    routeUnit: OAuthRouteUnitSummary | null;
    routeUnitMembers: Array<{
      member: typeof schema.oauthRouteUnitMembers.$inferSelect;
      account: typeof schema.accounts.$inferSelect;
      site: typeof schema.sites.$inferSelect;
      token: null;
    }>;
  }>;
}

export type StableFirstObservationProgressState = {
  requestCount: number;
  lastObservationAtMs: number | null;
};

type StableFirstSelectionState = {
  selectedSites: Map<string, number>;
  progress: Map<string, StableFirstObservationProgressState>;
  cooldowns: Map<string, number>;
};

// 路由模拟会复制此状态。失效时只能清空原有 Map，已创建的路由器仍持有这些引用。
export const liveStableFirstSelectionState: StableFirstSelectionState = {
  selectedSites: new Map(),
  progress: new Map(),
  cooldowns: new Map(),
};

type RouteCacheSnapshot = {
  loadedAt: number;
  routes: RouteRow[];
};

type RouteMatchCacheSnapshot = {
  loadedAt: number;
  match: RouteMatch;
};

let routeCacheSnapshot: RouteCacheSnapshot = {
  loadedAt: 0,
  routes: [],
};

const routeMatchCache = new Map<number, RouteMatchCacheSnapshot>();

function resolveTokenRouterCacheTtlMs(): number {
  const raw = Math.trunc(config.tokenRouterCacheTtlMs);
  return Math.max(100, raw);
}

function isCacheFresh(loadedAt: number, nowMs: number): boolean {
  return nowMs - loadedAt < resolveTokenRouterCacheTtlMs();
}

export function getCachedRoutes(nowMs: number): RouteRow[] | undefined {
  return isCacheFresh(routeCacheSnapshot.loadedAt, nowMs) ? routeCacheSnapshot.routes : undefined;
}

export function cacheRoutes(routes: RouteRow[], loadedAt: number): void {
  routeCacheSnapshot = { routes, loadedAt };
}

export function getCachedRouteMatch(routeId: number, nowMs: number): RouteMatch | undefined {
  const cached = routeMatchCache.get(routeId);
  return cached && isCacheFresh(cached.loadedAt, nowMs) ? cached.match : undefined;
}

export function cacheRouteMatch(match: RouteMatch, loadedAt: number): void {
  routeMatchCache.set(match.route.id, { match, loadedAt });
}

export function patchCachedChannel(channelId: number, apply: (channel: ChannelRow) => void): void {
  for (const entry of routeMatchCache.values()) {
    const target = entry.match.channels.find((item) => item.channel.id === channelId);
    if (!target) continue;
    apply(target.channel);
  }
}

export function invalidateRouteScopedCache(routeId: number): void {
  if (!Number.isFinite(routeId) || routeId <= 0) return;
  routeMatchCache.delete(routeId);
  const routePrefix = `${routeId}:`;
  for (const cache of Object.values(liveStableFirstSelectionState)) {
    for (const key of cache.keys()) {
      if (key.startsWith(routePrefix)) cache.delete(key);
    }
  }
}

export function invalidateTokenRouterCache(): void {
  routeCacheSnapshot = { loadedAt: 0, routes: [] };
  routeMatchCache.clear();
  for (const cache of Object.values(liveStableFirstSelectionState)) cache.clear();
}
