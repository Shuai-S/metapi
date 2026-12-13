import { invalidateSiteProxyCache } from './siteProxy.js';
import { invalidateTokenRouterCache } from './tokenRouterCache.js';

export function invalidateSiteCaches() {
  invalidateSiteProxyCache();
  invalidateTokenRouterCache();
}
