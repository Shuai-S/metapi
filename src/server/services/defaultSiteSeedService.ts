import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import { SITE_ROLE_UPSTREAM } from './siteScope.js';

export const DEFAULT_SITE_SEED_SETTING_KEY = 'default_site_seed_v1';

const DEFAULT_SITE_ROWS: Array<typeof schema.sites.$inferInsert> = [
  {
    name: 'OpenAI 官方',
    url: 'https://api.openai.com',
    platform: 'openai',
    status: 'active',
    useSystemProxy: false,
    isPinned: false,
    globalWeight: 1,
    // 设计稿 D11：内置种子站点都是接入的上游站点。
    role: SITE_ROLE_UPSTREAM,
    sortOrder: 0,
  },
  {
    name: 'Claude 官方',
    url: 'https://api.anthropic.com',
    platform: 'claude',
    status: 'active',
    useSystemProxy: false,
    isPinned: false,
    globalWeight: 1,
    // 设计稿 D11：内置种子站点都是接入的上游站点。
    role: SITE_ROLE_UPSTREAM,
    sortOrder: 1,
  },
  {
    name: 'Gemini 官方',
    url: 'https://generativelanguage.googleapis.com',
    platform: 'gemini',
    status: 'active',
    useSystemProxy: false,
    isPinned: false,
    globalWeight: 1,
    // 设计稿 D11：内置种子站点都是接入的上游站点。
    role: SITE_ROLE_UPSTREAM,
    sortOrder: 2,
  },
  {
    name: 'CLIProxyAPI',
    url: 'http://127.0.0.1:8317',
    platform: 'cliproxyapi',
    status: 'active',
    useSystemProxy: false,
    isPinned: false,
    globalWeight: 1,
    // 设计稿 D11：内置种子站点都是接入的上游站点。
    role: SITE_ROLE_UPSTREAM,
    sortOrder: 3,
  },
];

type SeedSummary = {
  seeded: number;
  alreadyMarked: boolean;
  hadExistingSites: boolean;
};

async function writeSeedMarker(tx: typeof db) {
  await upsertSetting(DEFAULT_SITE_SEED_SETTING_KEY, true, tx);
}

export async function ensureDefaultSitesSeeded(): Promise<SeedSummary> {
  return db.transaction(async (tx) => {
    const marker = await tx.select({ key: schema.settings.key })
      .from(schema.settings)
      .where(eq(schema.settings.key, DEFAULT_SITE_SEED_SETTING_KEY))
      .get();

    if (marker) {
      return {
        seeded: 0,
        alreadyMarked: true,
        hadExistingSites: false,
      };
    }

    const existingSite = await tx.select({ id: schema.sites.id })
      .from(schema.sites)
      .limit(1)
      .get();

    if (existingSite) {
      await writeSeedMarker(tx);
      return {
        seeded: 0,
        alreadyMarked: false,
        hadExistingSites: true,
      };
    }

    await tx.insert(schema.sites).values(DEFAULT_SITE_ROWS).run();
    await writeSeedMarker(tx);
    return {
      seeded: DEFAULT_SITE_ROWS.length,
      alreadyMarked: false,
      hadExistingSites: false,
    };
  });
}
