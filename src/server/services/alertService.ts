import { db, schema } from '../db/index.js';
import { and, eq } from 'drizzle-orm';
import { config } from '../config.js';
import { sendNotification } from './notifyService.js';
import { setAccountRuntimeHealth } from './accountHealthService.js';
import { appendSessionTokenRebindHint } from './alertRules.js';
import { formatUtcSqlDateTime } from './localTimeService.js';
import { autoReloginAccountWithStoredPasswordSingleflight } from './accountSessionReloginService.js';
import { getCurrentRequestLifecycle, runOutsideLogicalRequest } from '../proxy-core/logicalRequestLifecycle.js';

export async function reportTokenExpired(params: {
  accountId: number;
  expectedIdentityRevision?: number;
  username?: string | null;
  siteName?: string | null;
  detail?: string;
  attemptPasswordRelogin?: boolean;
}) {
  let autoReloginFailure = '';
  if (params.attemptPasswordRelogin !== false) {
    const relogin = await autoReloginAccountWithStoredPasswordSingleflight(params.accountId);
    if (relogin.success) {
      return { recovered: true as const, account: relogin.account };
    }
    if (relogin.reason !== 'credentials_unavailable') {
      autoReloginFailure = relogin.message;
    }
  }

  const account = await db.select({ identityRevision: schema.accounts.identityRevision }).from(schema.accounts).where(eq(schema.accounts.id, params.accountId)).get();
  if (!account) return;
  const revision = params.expectedIdentityRevision ?? account.identityRevision;
  if (revision !== account.identityRevision) return;
  const saved = await db.update(schema.accounts).set({ status: 'expired', updatedAt: new Date().toISOString() })
    .where(and(eq(schema.accounts.id, params.accountId), eq(schema.accounts.identityRevision, revision), eq(schema.accounts.status, 'active'))).run();
  if (saved.changes !== 1) return;
  const accountLabel = params.username || `ID:${params.accountId}`;
  const siteLabel = params.siteName || 'unknown-site';
  const rawDetail = [
    params.detail,
    autoReloginFailure ? `账号密码自动重登录失败: ${autoReloginFailure}` : '',
  ].filter(Boolean).join('; ');
  const detailText = rawDetail ? appendSessionTokenRebindHint(rawDetail) : '';
  const detail = detailText ? ` (${detailText})` : '';
  const createdAt = formatUtcSqlDateTime(new Date());

  await db.insert(schema.events).values({
    type: 'token',
    title: 'Token 已失效',
    message: `${accountLabel} @ ${siteLabel} 的 Token 无效或已过期${detail}`,
    level: 'error',
    relatedId: params.accountId,
    relatedType: 'account',
    createdAt,
  }).run();

  await setAccountRuntimeHealth(params.accountId, {
    expectedIdentityRevision: revision,
    state: 'unhealthy',
    reason: detailText ? `访问令牌失效：${detailText}` : '访问令牌失效',
    source: 'auth',
  });

  await sendNotification(
    'Token 已失效',
    `${accountLabel} @ ${siteLabel} 的 Token 无效或已过期${detail}`,
    'error',
  );

  return { recovered: false as const };
}

export async function reportProxyAllFailed(params: { model: string; reason: string }) {
  const lifecycle = getCurrentRequestLifecycle();
  if (lifecycle && !lifecycle.claimFailureAlert()) return;
  const createdAt = formatUtcSqlDateTime(new Date());
  await db.insert(schema.events).values({
    type: 'proxy',
    title: '代理全部失败',
    message: `模型=${params.model}, 原因=${params.reason}`,
    level: 'error',
    relatedType: 'route',
    createdAt,
  }).run();

  if (!config.notifyErrors) return;
  await runOutsideLogicalRequest(() => sendNotification(
    '代理全部失败',
    `模型=${params.model}, 原因=${params.reason}`,
    'error',
  ));
}
