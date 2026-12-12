import { and, eq, gte } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import type {
  MarketplaceAccount,
  MarketplaceModel,
  ModelPricingSource,
} from '../shared/modelsMarketplace.js';
import {
  connectedMarketplaceAccountFilter,
  connectedMarketplaceTokenFilter,
} from './dashboardResourceSummary.js';
import { getLocalRangeStartUtc } from './localTimeService.js';
import { fetchModelPricingCatalog } from './modelPricingService.js';
import { getProxyLogBaseSelectFields } from './proxyLogStore.js';
import { getUpstreamModelDescriptionsCached } from './upstreamModelDescriptionService.js';

// 已连接模型目录沿用原有的两档展示时效：只含可用性证据时 15 秒，附带定价目录时 90 秒。
// 定价目录本身由 modelPricingService 缓存 10 分钟，这里只控制可连接证据视图的展示时效。
const CONNECTED_MODELS_CACHE_TTL_MS = {
  base: 15_000,
  pricing: 90_000,
} as const;

type ConnectedModelsCacheKey = keyof typeof CONNECTED_MODELS_CACHE_TTL_MS;

type ConnectedModelsCacheEntry = {
  expiresAt: number;
  models: MarketplaceModel[];
};

type ModelLogStats = {
  success: number;
  total: number;
  totalLatency: number;
};

type ConnectedModelMetadata = {
  description: string | null;
  tags: Set<string>;
  supportedEndpointTypes: Set<string>;
  pricingSources: ModelPricingSource[];
};

type ConnectedModelAggregate = {
  name: string;
  accountsById: Map<number, MarketplaceAccount>;
};

const connectedModelsCache = new Map<
  ConnectedModelsCacheKey,
  ConnectedModelsCacheEntry
>();

function cacheKeyOf(includePricing: boolean): ConnectedModelsCacheKey {
  return includePricing ? 'pricing' : 'base';
}

function readConnectedModelsCache(
  includePricing: boolean,
): MarketplaceModel[] | null {
  const key = cacheKeyOf(includePricing);
  const cached = connectedModelsCache.get(key);
  if (!cached) return null;
  if (Date.now() >= cached.expiresAt) {
    connectedModelsCache.delete(key);
    return null;
  }
  return cached.models;
}

function writeConnectedModelsCache(
  includePricing: boolean,
  models: MarketplaceModel[],
): void {
  const key = cacheKeyOf(includePricing);
  connectedModelsCache.set(key, {
    expiresAt: Date.now() + CONNECTED_MODELS_CACHE_TTL_MS[key],
    models,
  });
}

/** 模型广场强制刷新时丢弃已连接视图缓存，下一次读取会重新装配。 */
export function invalidateConnectedModelsMarketplaceCache(): void {
  connectedModelsCache.clear();
}

/** 只读窥视：优先含定价视图、其次基础视图；命中过期条目按未命中处理，且不触发装配。 */
export function peekConnectedModelsMarketplaceCache(): MarketplaceModel[] | null {
  return readConnectedModelsCache(true) ?? readConnectedModelsCache(false);
}

export type ConnectedModelsMarketplaceResult = {
  models: MarketplaceModel[];
  cacheHit: boolean;
};

export async function getConnectedModelsMarketplace(
  includePricing: boolean,
): Promise<ConnectedModelsMarketplaceResult> {
  const cached = readConnectedModelsCache(includePricing);
  if (cached) return { models: cached, cacheHit: true };

  const models = await assembleConnectedModelsMarketplace(includePricing);
  writeConnectedModelsCache(includePricing, models);
  return { models, cacheHit: false };
}

async function assembleConnectedModelsMarketplace(
  includePricing: boolean,
): Promise<MarketplaceModel[]> {
  const proxyLogBaseFields = getProxyLogBaseSelectFields();
  const availability = await db
    .select()
    .from(schema.tokenModelAvailability)
    .innerJoin(
      schema.accountTokens,
      eq(schema.tokenModelAvailability.tokenId, schema.accountTokens.id),
    )
    .innerJoin(
      schema.accounts,
      eq(schema.accountTokens.accountId, schema.accounts.id),
    )
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(connectedMarketplaceTokenFilter())
    .all();
  const accountAvailability = await db
    .select()
    .from(schema.modelAvailability)
    .innerJoin(
      schema.accounts,
      eq(schema.modelAvailability.accountId, schema.accounts.id),
    )
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(connectedMarketplaceAccountFilter())
    .all();

  const last7d = getLocalRangeStartUtc(7);
  const recentLogs = await db
    .select(proxyLogBaseFields)
    .from(schema.proxyLogs)
    .where(gte(schema.proxyLogs.createdAt, last7d))
    .all();

  const modelLogStats: Record<string, ModelLogStats> = {};
  for (const log of recentLogs) {
    const model = log.modelActual || log.modelRequested || '';
    if (!modelLogStats[model])
      modelLogStats[model] = { success: 0, total: 0, totalLatency: 0 };
    modelLogStats[model].total++;
    if (log.status === 'success') modelLogStats[model].success++;
    modelLogStats[model].totalLatency += log.latencyMs || 0;
  }

  const modelMetadataMap = new Map<string, ConnectedModelMetadata>();
  if (includePricing) {
    const activeAccountRows = await db
      .select()
      .from(schema.accounts)
      .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
      .where(
        and(
          eq(schema.accounts.status, 'active'),
          eq(schema.sites.status, 'active'),
        ),
      )
      .all();

    const metadataResults = await Promise.all(
      activeAccountRows.map(async (row) => {
        const catalog = await fetchModelPricingCatalog({
          site: {
            id: row.sites.id,
            url: row.sites.url,
            platform: row.sites.platform,
          },
          account: {
            id: row.accounts.id,
            accessToken: row.accounts.accessToken,
            apiToken: row.accounts.apiToken,
          },
          modelName: '__metadata__',
          totalTokens: 0,
        });

        return {
          account: row.accounts,
          site: row.sites,
          catalog,
        };
      }),
    );

    for (const result of metadataResults) {
      if (!result.catalog) continue;

      for (const model of result.catalog.models) {
        const key = model.modelName.toLowerCase();
        if (!modelMetadataMap.has(key)) {
          modelMetadataMap.set(key, {
            description: null,
            tags: new Set<string>(),
            supportedEndpointTypes: new Set<string>(),
            pricingSources: [],
          });
        }

        const aggregate = modelMetadataMap.get(key)!;
        if (!aggregate.description && model.modelDescription) {
          aggregate.description = model.modelDescription;
        }

        for (const tag of model.tags) aggregate.tags.add(tag);
        for (const endpointType of model.supportedEndpointTypes) {
          aggregate.supportedEndpointTypes.add(endpointType);
        }

        aggregate.pricingSources.push({
          siteId: result.site.id,
          siteName: result.site.name,
          accountId: result.account.id,
          username: result.account.username,
          ownerBy: model.ownerBy,
          enableGroups: model.enableGroups,
          groupPricing: model.groupPricing,
        });
      }
    }
  }

  const modelMap: Record<string, ConnectedModelAggregate> = {};

  for (const row of availability) {
    const m = row.token_model_availability;
    const t = row.account_tokens;
    const a = row.accounts;
    const s = row.sites;
    if (
      !m.available ||
      !t.enabled ||
      a.status !== 'active' ||
      s.status !== 'active'
    )
      continue;

    if (!modelMap[m.modelName]) {
      modelMap[m.modelName] = {
        name: m.modelName,
        accountsById: new Map(),
      };
    }

    const existingAccount = modelMap[m.modelName].accountsById.get(a.id);
    if (!existingAccount) {
      modelMap[m.modelName].accountsById.set(a.id, {
        id: a.id,
        site: s.name,
        username: a.username,
        latency: m.latencyMs,
        unitCost: a.unitCost,
        balance: a.balance || 0,
        tokens: [{ id: t.id, name: t.name, isDefault: !!t.isDefault }],
      });
    } else {
      const nextLatency = (() => {
        if (existingAccount.latency == null) return m.latencyMs;
        if (m.latencyMs == null) return existingAccount.latency;
        return Math.min(existingAccount.latency, m.latencyMs);
      })();
      existingAccount.latency = nextLatency;
      if (!existingAccount.tokens.some((token) => token.id === t.id)) {
        existingAccount.tokens.push({
          id: t.id,
          name: t.name,
          isDefault: !!t.isDefault,
        });
      }
    }
  }

  for (const row of accountAvailability) {
    const m = row.model_availability;
    const a = row.accounts;
    const s = row.sites;
    if (!m.available || a.status !== 'active' || s.status !== 'active')
      continue;

    if (!modelMap[m.modelName]) {
      modelMap[m.modelName] = {
        name: m.modelName,
        accountsById: new Map(),
      };
    }

    const existingAccount = modelMap[m.modelName].accountsById.get(a.id);
    if (!existingAccount) {
      modelMap[m.modelName].accountsById.set(a.id, {
        id: a.id,
        site: s.name,
        username: a.username,
        latency: m.latencyMs,
        unitCost: a.unitCost,
        balance: a.balance || 0,
        tokens: [],
      });
      continue;
    }

    const nextLatency = (() => {
      if (existingAccount.latency == null) return m.latencyMs;
      if (m.latencyMs == null) return existingAccount.latency;
      return Math.min(existingAccount.latency, m.latencyMs);
    })();
    existingAccount.latency = nextLatency;
  }

  let upstreamDescriptionMap = new Map<string, string>();
  if (includePricing) {
    const hasMissingDescription = Object.keys(modelMap).some((modelName) => {
      const metadata = modelMetadataMap.get(modelName.toLowerCase());
      return !metadata?.description;
    });
    if (hasMissingDescription) {
      upstreamDescriptionMap = await getUpstreamModelDescriptionsCached();
    }
  }

  const models: MarketplaceModel[] = Object.values(modelMap).map((m) => {
    const logStats = modelLogStats[m.name];
    const accounts = Array.from(m.accountsById.values());
    const avgLatency =
      accounts.reduce((sum, a) => sum + (a.latency || 0), 0) /
      (accounts.length || 1);
    const metadata = modelMetadataMap.get(m.name.toLowerCase());
    const fallbackDescription = metadata?.description
      ? null
      : upstreamDescriptionMap.get(m.name.toLowerCase()) || null;
    return {
      name: m.name,
      accountCount: accounts.length,
      tokenCount: accounts.reduce(
        (sum, account) => sum + account.tokens.length,
        0,
      ),
      avgLatency: Math.round(avgLatency),
      successRate: logStats
        ? Math.round((logStats.success / logStats.total) * 1000) / 10
        : null,
      description: metadata?.description || fallbackDescription,
      tags: metadata
        ? Array.from(metadata.tags).sort((a, b) => a.localeCompare(b))
        : [],
      supportedEndpointTypes: metadata
        ? Array.from(metadata.supportedEndpointTypes).sort((a, b) =>
            a.localeCompare(b),
          )
        : [],
      pricingSources: metadata?.pricingSources || [],
      accounts,
    };
  });

  models.sort((a, b) => b.accountCount - a.accountCount);
  return models;
}
