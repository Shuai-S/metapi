import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateTestDb } from '../test-fixtures/tempDb.js';

type DbModule = typeof import('../db/index.js');
type LinkModule = typeof import('./siteChannelLinkService.js');

let database: DbModule;
let linkService: LinkModule;

beforeAll(async () => {
  database = await migrateTestDb();
  linkService = await import('./siteChannelLinkService.js');
});

beforeEach(async () => {
  const { db, schema } = database;
  await db.delete(schema.siteChannelGroupLinks).run();
  await db.delete(schema.siteChannels).run();
  await db.delete(schema.accountGroupModels).run();
  await db.delete(schema.accountTokenGroups).run();
  await db.delete(schema.accounts).run();
  await db.delete(schema.sites).run();
});

async function seedSite(name: string, role: 'own' | 'upstream', platform = 'new-api') {
  const { db, schema } = database;
  return db
    .insert(schema.sites)
    .values({ name, url: 'https://' + name + '.example.com', platform, role, status: 'active' })
    .returning()
    .get();
}

async function seedAccount(siteId: number) {
  const { db, schema } = database;
  return db
    .insert(schema.accounts)
    .values({ siteId, username: 'user-' + siteId, accessToken: 'session-token' })
    .returning()
    .get();
}

async function seedGroup(input: {
  siteId: number;
  accountId: number;
  groupValue: string;
  name: string;
  models: string[];
  status?: string;
  rateMultiplier?: number;
}) {
  const { db, schema } = database;
  const group = await db
    .insert(schema.accountTokenGroups)
    .values({
      accountId: input.accountId,
      siteId: input.siteId,
      groupValue: input.groupValue,
      name: input.name,
      status: input.status ?? 'active',
      rateMultiplier: input.rateMultiplier ?? 1,
    })
    .returning()
    .get();
  await db
    .insert(schema.accountGroupModels)
    .values({
      accountId: input.accountId,
      siteId: input.siteId,
      groupValue: input.groupValue,
      models: JSON.stringify(input.models),
      modelCount: input.models.length,
    })
    .run();
  return group;
}

async function seedChannel(input: {
  siteId: number;
  externalId: string;
  name: string;
  models: string[];
  pricing?: unknown[];
  entityKind?: 'channel' | 'account';
}) {
  const { db, schema } = database;
  return db
    .insert(schema.siteChannels)
    .values({
      siteId: input.siteId,
      externalId: input.externalId,
      entityKind: input.entityKind ?? 'channel',
      name: input.name,
      status: 'enabled',
      groups: JSON.stringify(['default']),
      models: JSON.stringify(input.models),
      modelCount: input.models.length,
      pricing: input.pricing ? JSON.stringify(input.pricing) : null,
      syncState: 'present',
    })
    .returning()
    .get();
}

async function linkRows() {
  const { db, schema } = database;
  return db.select().from(schema.siteChannelGroupLinks).all();
}

describe('site channel auto link reconciliation', () => {
  it('activates the single best candidate when name and models both agree', async () => {
    const own = await seedSite('own', 'own');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    const group = await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet', 'claude-3-haiku'],
    });
    const channel = await seedChannel({
      siteId: own.id,
      externalId: '11',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet', 'claude-3-haiku'],
    });

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result.linked).toBe(1);
    expect(result.suggested).toBe(0);

    const rows = await linkRows();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.siteChannelId).toBe(channel.id);
    expect(row.tokenGroupId).toBe(group.id);
    expect(row.matchSource).toBe('auto');
    expect(row.status).toBe('active');
    expect(row.enabled).toBe(true);
    expect(row.confidence).toBeGreaterThanOrEqual(70);
    const evidence = JSON.parse(String(row.evidence)) as Record<string, unknown>;
    expect(evidence.score).toBe(row.confidence);
    expect(evidence.matchedBy).toContain('name');
    expect(evidence.matchedBy).toContain('models');
    expect(evidence.name).toBeTruthy();
    expect(evidence.models).toBeTruthy();
  });

  it('only suggests when the score lands between 40 and 69', async () => {
    const own = await seedSite('own', 'own');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'partial',
      name: 'claude-chat',
      models: ['claude-3-5-sonnet', 'claude-3-haiku'],
    });
    await seedChannel({
      siteId: own.id,
      externalId: '12',
      name: 'claude-chat',
      // 与上游分组模型完全不重叠：只剩名称 60 分，落在 40-69 建议区间。
      models: ['gpt-4o', 'gpt-4o-mini', 'deepseek-chat'],
    });

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result.linked).toBe(0);
    expect(result.suggested).toBe(1);
    const rows = await linkRows();
    expect(rows[0]!.status).toBe('suggested');
    expect(rows[0]!.enabled).toBe(false);
  });

  it('drops candidates scoring below 40 entirely', async () => {
    const own = await seedSite('own', 'own');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'other',
      name: 'other-group',
      models: ['unrelated-model'],
    });
    await seedChannel({
      siteId: own.id,
      externalId: '13',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result).toEqual({ linked: 0, suggested: 0, orphaned: 0 });
    expect(await linkRows()).toHaveLength(0);
  });

  it('persists every tied top candidate as suggested instead of guessing', async () => {
    const own = await seedSite('own', 'own');
    const first = await seedSite('up-one', 'upstream');
    const second = await seedSite('up-two', 'upstream');
    const firstAccount = await seedAccount(first.id);
    const secondAccount = await seedAccount(second.id);
    await seedGroup({
      siteId: first.id,
      accountId: firstAccount.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    await seedGroup({
      siteId: second.id,
      accountId: secondAccount.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    await seedChannel({
      siteId: own.id,
      externalId: '14',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result.linked).toBe(0);
    expect(result.suggested).toBe(2);
    const rows = await linkRows();
    expect(rows.map((row) => row.status)).toEqual(['suggested', 'suggested']);
  });

  it('keeps rejected pairs out of later runs and never deletes them', async () => {
    const own = await seedSite('own', 'own');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    await seedChannel({
      siteId: own.id,
      externalId: '15',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });

    await linkService.reconcileChannelLinks(own.id);
    const [row] = await linkRows();
    const { db, schema } = database;
    await db
      .update(schema.siteChannelGroupLinks)
      .set({ status: 'rejected', enabled: false })
      .where(eq(schema.siteChannelGroupLinks.id, row!.id))
      .run();

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result).toEqual({ linked: 0, suggested: 0, orphaned: 0 });
    const rows = await linkRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('rejected');
  });

  it('never overrides a manual link', async () => {
    const own = await seedSite('own', 'own');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    const group = await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    const channel = await seedChannel({
      siteId: own.id,
      externalId: '16',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    const { db, schema } = database;
    await db
      .insert(schema.siteChannelGroupLinks)
      .values({
        siteChannelId: channel.id,
        tokenGroupId: group.id,
        matchSource: 'manual',
        status: 'active',
        confidence: 100,
        matchedBy: 'manual',
      })
      .run();

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result).toEqual({ linked: 0, suggested: 0, orphaned: 0 });
    const rows = await linkRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchSource).toBe('manual');
    expect(rows[0]!.status).toBe('active');
  });

  it('marks links orphan when the upstream group disappears, without deleting rows', async () => {
    const own = await seedSite('own', 'own');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    const group = await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    await seedChannel({
      siteId: own.id,
      externalId: '17',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    await linkService.reconcileChannelLinks(own.id);

    const { db, schema } = database;
    await db
      .update(schema.accountTokenGroups)
      .set({ status: 'missing' })
      .where(eq(schema.accountTokenGroups.id, group.id))
      .run();

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result.orphaned).toBe(1);
    const rows = await linkRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('orphan');
    expect(rows[0]!.enabled).toBe(false);
  });

  it('auto links an upstream sub2api account by account name and models', async () => {
    const own = await seedSite('own', 'own', 'sub2api');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    const group = await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet', 'claude-3-haiku'],
    });
    const siteAccount = await seedChannel({
      siteId: own.id,
      externalId: '7',
      entityKind: 'account',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet', 'claude-3-haiku'],
    });

    const result = await linkService.reconcileChannelLinks(own.id);
    expect(result.linked).toBe(1);
    const rows = await linkRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.siteChannelId).toBe(siteAccount.id);
    expect(rows[0]!.tokenGroupId).toBe(group.id);
    expect(rows[0]!.status).toBe('active');
    const evidence = JSON.parse(String(rows[0]!.evidence)) as Record<string, unknown>;
    expect(evidence.matchedBy).toContain('name');
    expect(evidence.matchedBy).toContain('models');
  });

  it('is idempotent across repeated runs', async () => {
    const own = await seedSite('own', 'own');
    const upstream = await seedSite('up', 'upstream');
    const account = await seedAccount(upstream.id);
    await seedGroup({
      siteId: upstream.id,
      accountId: account.id,
      groupValue: 'claude',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });
    await seedChannel({
      siteId: own.id,
      externalId: '18',
      name: 'Claude 官方',
      models: ['claude-3-5-sonnet'],
    });

    const first = await linkService.reconcileChannelLinks(own.id);
    expect(first.linked).toBe(1);
    const before = await linkRows();
    const second = await linkService.reconcileChannelLinks(own.id);
    expect(second).toEqual({ linked: 0, suggested: 0, orphaned: 0 });
    const after = await linkRows();
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(before[0]!.id);
    expect(after[0]!.updatedAt).toBe(before[0]!.updatedAt);
    expect(after[0]!.evidence).toBe(before[0]!.evidence);
  });
});
