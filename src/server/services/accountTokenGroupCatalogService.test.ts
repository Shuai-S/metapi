import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { beforeAll, describe, expect, it } from 'vitest';

type DbModule = typeof import('../db/index.js');

describe('account token group catalog', { timeout: 20_000 }, () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let service: typeof import('./accountTokenGroupCatalogService.js');

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    service = await import('./accountTokenGroupCatalogService.js');
    await db.insert(schema.sites).values([
      { id: 1, name: 'catalog-site', url: 'https://catalog.example.com', platform: 'sub2api', status: 'active' },
    ]).run();
    await db.insert(schema.accounts).values([
      {
        id: 1,
        siteId: 1,
        username: 'catalog-account',
        accessToken: 'session',
        credentialMode: 'session',
        extraConfig: JSON.stringify({
          accountTokenGroups: {
            updatedAt: Date.now(),
            groups: [{ value: 'vip', name: 'VIP' }, { value: 'svip', name: 'SVIP' }],
          },
        }),
      },
    ]).run();
  });

  it('creates active rows on the first snapshot and keeps upstream casing', async () => {
    const rows = await service.syncAccountTokenGroupCatalog({
      accountId: 1,
      siteId: 1,
      groups: [{ value: 'Vip', name: 'VIP 组', rateMultiplier: 1.5 }, { value: 'vip', name: 'dup' }],
      now: Date.UTC(2026, 11, 14, 0, 0, 0),
    });
    expect(rows.map((row) => row.groupValue)).toEqual(['Vip']);
    expect(rows[0]).toMatchObject({ status: 'active', origin: 'upstream', missingRounds: 0, name: 'VIP 组' });
    expect(rows[0].firstSeenAt).toBe(rows[0].lastSeenAt);
  });

  it('marks absent groups missing, retires only after the threshold, and revives on return', async () => {
    await service.syncAccountTokenGroupCatalog({ accountId: 1, siteId: 1, groups: [{ value: 'vip', name: 'VIP' }] });
    const other = (await service.listAccountTokenGroupCatalog(1)).find((row) => row.groupValue === 'Vip');
    expect(other?.missingRounds).toBe(0);

    // 第二轮：上游只返回 svip，Vip 缺席一轮 → missing，并未删除。
    await service.syncAccountTokenGroupCatalog({ accountId: 1, siteId: 1, groups: [{ value: 'svip', name: 'SVIP' }] });
    let rows = await service.listAccountTokenGroupCatalog(1);
    const missing = rows.find((row) => row.groupValue === 'Vip');
    expect(missing).toMatchObject({ status: 'missing', missingRounds: 1 });

    await service.syncAccountTokenGroupCatalog({ accountId: 1, siteId: 1, groups: [{ value: 'svip', name: 'SVIP' }] });
    rows = await service.listAccountTokenGroupCatalog(1);
    const stillMissing = rows.find((row) => row.groupValue === 'Vip');
    expect(stillMissing).toMatchObject({ status: 'missing', missingRounds: 2 });

    await service.syncAccountTokenGroupCatalog({ accountId: 1, siteId: 1, groups: [{ value: 'svip', name: 'SVIP' }] });
    rows = await service.listAccountTokenGroupCatalog(1);
    expect(rows.find((row) => row.groupValue === 'Vip')).toMatchObject({
      status: 'retired',
      missingRounds: service.ACCOUNT_TOKEN_GROUP_RETIRE_MISSING_ROUNDS,
    });

    // 重新出现 → active 复活，计数清零，首次发现时间不变。
    const firstSeen = rows.find((row) => row.groupValue === 'Vip')?.firstSeenAt;
    await service.syncAccountTokenGroupCatalog({ accountId: 1, siteId: 1, groups: [{ value: 'vip', name: 'VIP 改名' }] });
    rows = await service.listAccountTokenGroupCatalog(1);
    const revived = rows.find((row) => row.groupValue === 'Vip');
    expect(revived).toMatchObject({ status: 'active', missingRounds: 0, name: 'VIP 改名' });
    expect(revived?.firstSeenAt).toBe(firstSeen);
  });

  it('treats an empty upstream list as no-op instead of wiping the catalog', async () => {
    const before = await service.listAccountTokenGroupCatalog(1);
    const after = await service.syncAccountTokenGroupCatalog({ accountId: 1, siteId: 1, groups: [] });
    expect(after.map((row) => [row.groupValue, row.status, row.missingRounds]))
      .toEqual(before.map((row) => [row.groupValue, row.status, row.missingRounds]));
  });

  it('records declared fallback groups with origin=declared', async () => {
    await service.syncAccountTokenGroupCatalog({
      accountId: 1,
      siteId: 1,
      groups: [{ value: 'default', name: 'default' }],
      origin: 'declared',
    });
    const row = (await service.listAccountTokenGroupCatalog(1)).find((item) => item.groupValue === 'default');
    expect(row?.origin).toBe('declared');
  });

  it('backfills only missing rows from the stored account snapshot and stays idempotent', async () => {
    await service.resetAccountTokenGroupCatalogBackfillState();
    const first = await service.backfillAccountTokenGroupCatalog();
    expect(first.accountsScanned).toBe(1);
    expect(first).toEqual({ accountsScanned: 1, rowsInserted: 0 });
    const rows = await service.listAccountTokenGroupCatalog(1);
    expect(rows.length).toBeGreaterThanOrEqual(2);

    // 删掉一行模拟升级前的历史快照，回填应把它补回来且不动已有行。
    expect(rows.some((row) => row.groupValue.toLowerCase() === 'vip')).toBe(true);
    await db.delete(schema.accountTokenGroups).run();
    await service.resetAccountTokenGroupCatalogBackfillState();
    const second = await service.backfillAccountTokenGroupCatalog();
    expect(second.rowsInserted).toBe(2);
    expect((await service.listAccountTokenGroupCatalog(1)).map((row) => row.groupValue).sort()).toEqual(['svip', 'vip']);
  });
});
