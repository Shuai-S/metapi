import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

type DbModule = typeof import('../../db/index.js');

// 设计稿 D11：站点写接口的 role 语义——POST /api/sites 可选 role（缺省 upstream），
// PUT /api/sites/:id 可改 role，撞 (role, platform, url) 唯一索引时转成可读 409。
describe('sites api role scope', () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    const routesModule = await import('./sites.js');
    app = await createRouteApp(routesModule.sitesRoutes);
  });

  beforeEach(async () => {
    await db.delete(schema.accounts).run();
    await db.delete(schema.siteApiEndpoints).run();
    await db.delete(schema.sites).run();
  });

  async function readSiteRole(id: number): Promise<string | undefined> {
    const row = await db.select({ role: schema.sites.role }).from(schema.sites).where(eq(schema.sites.id, id)).get();
    return row?.role;
  }

  it('creates an upstream site by default when role is omitted', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'default-role-site', url: 'https://default-role.example.com', platform: 'new-api' },
    });

    expect(response.statusCode).toBe(200);
    const payload = response.json() as { id: number; role?: string };
    expect(payload.role).toBe('upstream');
    expect(await readSiteRole(payload.id)).toBe('upstream');
  });

  it('creates an own site when role is explicitly own', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'own-site', url: 'https://own.example.com', platform: 'new-api', role: 'own' },
    });

    expect(response.statusCode).toBe(200);
    const payload = response.json() as { id: number; role?: string };
    expect(payload.role).toBe('own');
    expect(await readSiteRole(payload.id)).toBe('own');
  });

  it('rejects an unknown role with a readable 400', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'bad-role-site', url: 'https://bad-role.example.com', platform: 'new-api', role: 'partner' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'Invalid role. Expected upstream or own.' });
    expect(await db.select({ id: schema.sites.id }).from(schema.sites).all()).toEqual([]);
  });

  it('keeps upstream and own sites with the same platform and url apart', async () => {
    const upstream = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'shared-url-upstream', url: 'https://shared.example.com', platform: 'new-api' },
    });
    const own = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'shared-url-own', url: 'https://shared.example.com', platform: 'new-api', role: 'own' },
    });

    expect(upstream.statusCode).toBe(200);
    expect(own.statusCode).toBe(200);

    const defaultList = await app.inject('/api/sites');
    expect((defaultList.json() as Array<{ name: string }>).map((site) => site.name)).toEqual(['shared-url-upstream']);
    const ownList = await app.inject('/api/sites?role=own');
    expect((ownList.json() as Array<{ name: string }>).map((site) => site.name)).toEqual(['shared-url-own']);
    const allList = await app.inject('/api/sites?role=all');
    expect((allList.json() as Array<{ name: string }>).map((site) => site.name)).toEqual(['shared-url-upstream', 'shared-url-own']);
  });

  it('switches the role of an existing site on update', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'switch-role-site', url: 'https://switch.example.com', platform: 'new-api' },
    });
    const { id } = created.json() as { id: number };

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/sites/${id}`,
      payload: { role: 'own' },
    });

    expect(updated.statusCode).toBe(200);
    expect((updated.json() as { role?: string }).role).toBe('own');
    expect(await readSiteRole(id)).toBe('own');
  });

  it('turns a role collision on update into a readable conflict', async () => {
    const ownCreated = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'occupied-own', url: 'https://collision.example.com', platform: 'new-api', role: 'own' },
    });
    expect(ownCreated.statusCode).toBe(200);
    const upstreamCreated = await app.inject({
      method: 'POST',
      url: '/api/sites',
      payload: { name: 'collision-upstream', url: 'https://collision.example.com', platform: 'new-api' },
    });
    expect(upstreamCreated.statusCode).toBe(200);
    const { id } = upstreamCreated.json() as { id: number };

    const conflicting = await app.inject({
      method: 'PUT',
      url: `/api/sites/${id}`,
      payload: { role: 'own' },
    });

    expect(conflicting.statusCode).toBe(409);
    expect(conflicting.json()).toEqual({
      error: 'A new-api site with URL https://collision.example.com already exists in own sites.',
    });
    expect(await readSiteRole(id)).toBe('upstream');
  });
});
