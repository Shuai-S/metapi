import { and, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { nowIso } from '../shared/dateTime.js';
import { errorMessage } from '../shared/errors.js';
import { maskSecret } from '../shared/values.js';
import { decryptSecret, encryptSecret } from './accountCredentialService.js';
import {
  EMPTY_SITE_CREDENTIAL_CAPABILITIES,
  SiteChannelError,
  SiteChannelUpstreamError,
  parseSiteCredentialCapabilities,
  resolveSiteChannelAdminAdapter,
  type SiteChannelAdminAdapter,
  type SiteChannelAdminSite,
  type SiteCredentialCapabilities,
} from './siteChannelAdminAdapter.js';

export type SiteChannelCredentialStatus = 'verified' | 'unverified' | 'invalid';

export type SiteChannelCredentialView = {
  authKind: string;
  secretMasked: string;
  scopes: string | null;
  capabilities: SiteCredentialCapabilities;
  capabilityCheckedAt: string | null;
  status: SiteChannelCredentialStatus;
  lastVerifiedAt: string | null;
  lastError: string | null;
};

export type SiteChannelAdminSession = {
  site: SiteChannelAdminSite;
  adapter: SiteChannelAdminAdapter;
  authKind: string;
  secret: string;
};

type OwnSiteRow = typeof schema.sites.$inferSelect;
type CredentialRow = typeof schema.siteAdminCredentials.$inferSelect;

function normalizeAuthKind(authKind: string): string {
  return String(authKind ?? '').trim();
}

/** 自营站点：role 必须是 own，否则一律 SITE_NOT_OWN（不泄露其它站点是否存在）。 */
export async function getOwnSiteOrThrow(siteId: number): Promise<OwnSiteRow> {
  const site = await db
    .select()
    .from(schema.sites)
    .where(and(eq(schema.sites.id, siteId), eq(schema.sites.role, 'own')))
    .get();
  if (!site) {
    throw new SiteChannelError('SITE_NOT_OWN', '该站点不是自营站点，无法管理渠道', 400);
  }
  return site;
}

export function toSiteChannelAdminSite(site: OwnSiteRow): SiteChannelAdminSite {
  return {
    id: Number(site.id),
    name: String(site.name ?? ''),
    url: String(site.url ?? ''),
    platform: site.platform ? String(site.platform) : null,
    proxyUrl: site.proxyUrl ?? null,
    useSystemProxy: site.useSystemProxy ?? false,
    customHeaders: site.customHeaders ?? null,
    customHeadersOverrideRequestHeaders: site.customHeadersOverrideRequestHeaders ?? false,
  };
}

function toCredentialView(row: CredentialRow): SiteChannelCredentialView {
  return {
    authKind: String(row.authKind),
    secretMasked: String(row.secretMasked),
    scopes: row.scopes ?? null,
    capabilities: row.capabilities
      ? parseSiteCredentialCapabilities(row.capabilities)
      : { ...EMPTY_SITE_CREDENTIAL_CAPABILITIES },
    capabilityCheckedAt: row.capabilityCheckedAt ?? null,
    status: (row.status as SiteChannelCredentialStatus) ?? 'unverified',
    lastVerifiedAt: row.lastVerifiedAt ?? null,
    lastError: row.lastError ?? null,
  };
}

export async function getSiteCredentialRow(siteId: number): Promise<CredentialRow | null> {
  const row = await db
    .select()
    .from(schema.siteAdminCredentials)
    .where(eq(schema.siteAdminCredentials.siteId, siteId))
    .get();
  return row ?? null;
}

export async function getSiteCredentialView(siteId: number): Promise<SiteChannelCredentialView | null> {
  const row = await getSiteCredentialRow(siteId);
  return row ? toCredentialView(row) : null;
}

async function writeCredentialRow(input: {
  siteId: number;
  authKind: string;
  secretCipher: string;
  secretMasked: string;
  scopes: string | null;
}): Promise<CredentialRow> {
  const stamp = nowIso();
  const existing = await getSiteCredentialRow(input.siteId);
  if (existing) {
    await db
      .update(schema.siteAdminCredentials)
      .set({
        authKind: input.authKind,
        secretCipher: input.secretCipher,
        secretMasked: input.secretMasked,
        scopes: input.scopes,
        status: 'unverified',
        lastVerifiedAt: null,
        lastError: null,
        updatedAt: stamp,
      })
      .where(eq(schema.siteAdminCredentials.siteId, input.siteId))
      .run();
  } else {
    await db
      .insert(schema.siteAdminCredentials)
      .values({
        siteId: input.siteId,
        authKind: input.authKind,
        secretCipher: input.secretCipher,
        secretMasked: input.secretMasked,
        scopes: input.scopes,
        status: 'unverified',
        createdAt: stamp,
        updatedAt: stamp,
      })
      .run();
  }
  const row = await getSiteCredentialRow(input.siteId);
  if (!row) throw new SiteChannelError('CREDENTIAL_MISSING', '凭据保存后未能读回', 500);
  return row;
}

async function updateCredentialState(
  siteId: number,
  input: {
    status: SiteChannelCredentialStatus;
    lastError: string | null;
    verifiedAt?: string | null;
    capabilities?: SiteCredentialCapabilities | null;
    capabilityCheckedAt?: string | null;
  },
): Promise<void> {
  await db
    .update(schema.siteAdminCredentials)
    .set({
      status: input.status,
      lastError: input.lastError,
      ...(input.verifiedAt !== undefined ? { lastVerifiedAt: input.verifiedAt } : {}),
      ...(input.capabilities !== undefined
        ? { capabilities: input.capabilities ? JSON.stringify(input.capabilities) : null }
        : {}),
      ...(input.capabilityCheckedAt !== undefined
        ? { capabilityCheckedAt: input.capabilityCheckedAt }
        : {}),
      updatedAt: nowIso(),
    })
    .where(eq(schema.siteAdminCredentials.siteId, siteId))
    .run();
}

/** 用已存凭据跑一次只读校验：401 标 invalid；403 只记能力 false；网络失败不降级已 verified 的凭据。 */
export async function verifySiteCredential(siteId: number): Promise<SiteChannelCredentialView> {
  const session = await requireSiteChannelAdminSession(siteId);
  let capabilities: SiteCredentialCapabilities | null = null;
  try {
    const context = {
      site: session.site,
      authKind: session.authKind,
      secret: session.secret,
    };
    if (session.adapter.probeCapabilities) {
      capabilities = await session.adapter.probeCapabilities(context);
    } else {
      await session.adapter.verifyCredential(context);
    }
  } catch (error) {
    const message = errorMessage(error, '凭据校验失败');
    const isUnauthorized = error instanceof SiteChannelUpstreamError && error.kind === 'unauthorized';
    const current = await getSiteCredentialRow(siteId);
    const downgrade = isUnauthorized || current?.status !== 'verified';
    await updateCredentialState(siteId, {
      status: isUnauthorized ? 'invalid' : (downgrade ? 'unverified' : 'verified'),
      lastError: message,
      ...(capabilities ? { capabilities } : {}),
      capabilityCheckedAt: nowIso(),
    });
    if (isUnauthorized) {
      throw new SiteChannelError('CREDENTIAL_INVALID', message, 409);
    }
    const row = await getSiteCredentialRow(siteId);
    if (!row) throw new SiteChannelError('CREDENTIAL_MISSING', '站点尚未配置管理凭据', 409);
    return toCredentialView(row);
  }
  const anyCapabilityAllowed = capabilities
    ? Object.values(capabilities).some((value) => value === true)
    : true;
  await updateCredentialState(siteId, {
    status: anyCapabilityAllowed ? 'verified' : 'unverified',
    lastError: anyCapabilityAllowed
      ? null
      : '凭据可用，但未探测到任何已授权的只读能力（accounts/users/channels 均被拒绝）',
    verifiedAt: anyCapabilityAllowed ? nowIso() : undefined,
    capabilities,
    capabilityCheckedAt: nowIso(),
  });
  const row = await getSiteCredentialRow(siteId);
  if (!row) throw new SiteChannelError('CREDENTIAL_MISSING', '站点尚未配置管理凭据', 409);
  return toCredentialView(row);
}

/** 写入/轮换凭据：密文入库，随后立即做一次只读校验。 */
export async function saveSiteCredential(
  siteId: number,
  payload: { authKind: string; secret: string },
): Promise<SiteChannelCredentialView> {
  const site = await getOwnSiteOrThrow(siteId);
  const adapter = resolveSiteChannelAdminAdapter(site.platform);
  if (!adapter) {
    throw new SiteChannelError(
      'CAPABILITY_UNSUPPORTED',
      '该站点平台（' + String(site.platform ?? '未知') + '）暂不支持管理凭据',
      400,
    );
  }
  const authKind = normalizeAuthKind(payload.authKind);
  const secret = String(payload.secret ?? '').trim();
  if (!secret) {
    throw new SiteChannelError('CREDENTIAL_MISSING', '凭据内容不能为空', 400);
  }
  const expectedKind = adapter.platform === 'new-api' ? 'new-api-pat' : 'sub2api-admin-key';
  if (authKind !== expectedKind) {
    throw new SiteChannelError(
      'CAPABILITY_UNSUPPORTED',
      '站点平台 ' + adapter.platform + ' 需要 ' + expectedKind + ' 类型的凭据',
      400,
    );
  }
  // 不再按平台写死 full-access：权限以 probeCapabilities 实测结果为准（D22）。
  const scopes = null;
  let secretCipher = '';
  try {
    secretCipher = encryptSecret(secret);
  } catch (error) {
    throw new SiteChannelError('CREDENTIAL_ENCRYPT_FAILED', '凭据加密失败：' + errorMessage(error, '未知错误'), 500);
  }
  await writeCredentialRow({
    siteId,
    authKind,
    secretCipher,
    secretMasked: maskSecret(secret, 4),
    scopes,
  });
  return verifySiteCredential(siteId);
}

export async function deleteSiteCredential(siteId: number): Promise<{ deleted: boolean }> {
  await getOwnSiteOrThrow(siteId);
  const existing = await getSiteCredentialRow(siteId);
  if (!existing) return { deleted: false };
  await db
    .delete(schema.siteAdminCredentials)
    .where(eq(schema.siteAdminCredentials.siteId, siteId))
    .run();
  return { deleted: true };
}

/** 同步链路入口：站点 + 适配器 + 明文密钥（只在内存里）。 */
export async function requireSiteChannelAdminSession(siteId: number): Promise<SiteChannelAdminSession> {
  const site = await getOwnSiteOrThrow(siteId);
  const adapter = resolveSiteChannelAdminAdapter(site.platform);
  if (!adapter) {
    throw new SiteChannelError(
      'CAPABILITY_UNSUPPORTED',
      '该站点平台（' + String(site.platform ?? '未知') + '）暂不支持只读渠道同步',
      400,
    );
  }
  const row = await getSiteCredentialRow(siteId);
  if (!row) {
    throw new SiteChannelError('CREDENTIAL_MISSING', '站点尚未配置管理凭据，请先填写凭据', 409);
  }
  const secret = decryptSecret(String(row.secretCipher));
  if (!secret) {
    await updateCredentialState(siteId, { status: 'invalid', lastError: '凭据解密失败，请重新填写' });
    throw new SiteChannelError('CREDENTIAL_INVALID', '凭据解密失败，请重新填写', 409);
  }
  return { site: toSiteChannelAdminSite(site), adapter, authKind: String(row.authKind), secret };
}

/** 同步成功后刷新凭据状态（只改时间戳，不碰密钥内容）。 */
export async function markSiteCredentialVerified(siteId: number): Promise<void> {
  const row = await getSiteCredentialRow(siteId);
  if (!row) return;
  await updateCredentialState(siteId, { status: 'verified', lastError: null, verifiedAt: nowIso() });
}

/** 上游明确 401/403 时把凭据标 invalid；网络失败不调用这个函数。 */
export async function markSiteCredentialInvalid(siteId: number, message: string): Promise<void> {
  const row = await getSiteCredentialRow(siteId);
  if (!row) return;
  await updateCredentialState(siteId, { status: 'invalid', lastError: message });
}
