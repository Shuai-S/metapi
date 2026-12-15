import { z } from 'zod';

/** 自营站点渠道管理凭据类型：P2 只读同步仅支持 new-api PAT 与 sub2api admin key。 */
export const SITE_CHANNEL_AUTH_KINDS = ['new-api-pat', 'sub2api-admin-key'] as const;
export type SiteChannelAuthKind = (typeof SITE_CHANNEL_AUTH_KINDS)[number];

/** 渠道列表可筛的状态：渠道自身状态与快照状态共用同一个查询参数。 */
export const SITE_CHANNEL_STATUS_FILTERS = [
  'enabled',
  'disabled',
  'auto-disabled',
  'error',
  'expired',
  'present',
  'missing',
] as const;

const credentialPayloadSchema = z.object({
  authKind: z.enum(SITE_CHANNEL_AUTH_KINDS),
  secret: z.string().trim().min(1).max(4096),
}).strict();

const linkCreatePayloadSchema = z.object({
  siteChannelId: z.number().int().positive(),
  tokenGroupId: z.number().int().positive(),
  note: z.string().trim().max(500).optional(),
}).strict();

const linkPatchPayloadSchema = z.object({
  status: z.enum(['active', 'rejected']),
}).strict();

const channelListQuerySchema = z.object({
  status: z.enum(SITE_CHANNEL_STATUS_FILTERS).optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
}).strict();

const reconcileQuerySchema = z.object({
  siteId: z.coerce.number().int().positive().optional(),
}).strict();

export type SiteChannelCredentialPayload = z.output<typeof credentialPayloadSchema>;
export type SiteChannelLinkCreatePayload = z.output<typeof linkCreatePayloadSchema>;
export type SiteChannelLinkPatchPayload = z.output<typeof linkPatchPayloadSchema>;
export type SiteChannelListQuery = z.output<typeof channelListQuerySchema>;
export type SiteChannelReconcileQuery = z.output<typeof reconcileQuerySchema>;

export type ParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };

const FIELD_MESSAGES: Record<string, string> = {
  authKind: '凭据类型只支持 new-api-pat 或 sub2api-admin-key',
  secret: '凭据内容不能为空，且最长 4096 个字符',
  siteChannelId: '本站渠道 ID 必须是正整数',
  tokenGroupId: '上游分组 ID 必须是正整数',
  note: '备注最长 500 个字符',
  status: '状态只支持 enabled / disabled / auto-disabled / error / expired / present / missing（关联行只支持 active / rejected）',
  q: '搜索关键词最长 200 个字符',
  page: '页码必须是 1 到 10000 的整数',
  pageSize: '每页条数必须是 1 到 200 的整数',
  siteId: '站点 ID 必须是正整数',
  body: '请求体必须是对象',
};

function formatError(error: z.ZodError): string {
  const issue = error.issues[0];
  const field = String(issue?.path[0] || 'body');
  return FIELD_MESSAGES[field] || '请求参数格式无效';
}

function parse<T>(schema: z.ZodType<T>, input: unknown): ParseResult<T> {
  const result = schema.safeParse(input);
  if (!result.success) return { success: false, error: formatError(result.error) };
  return { success: true, data: result.data };
}

export function parseSiteChannelCredentialPayload(input: unknown): ParseResult<SiteChannelCredentialPayload> {
  return parse(credentialPayloadSchema, input);
}

export function parseSiteChannelLinkCreatePayload(input: unknown): ParseResult<SiteChannelLinkCreatePayload> {
  return parse(linkCreatePayloadSchema, input);
}

export function parseSiteChannelLinkPatchPayload(input: unknown): ParseResult<SiteChannelLinkPatchPayload> {
  return parse(linkPatchPayloadSchema, input);
}

export function parseSiteChannelListQuery(input: unknown): ParseResult<SiteChannelListQuery> {
  return parse(channelListQuerySchema, input ?? {});
}

export function parseSiteChannelReconcileQuery(input: unknown): ParseResult<SiteChannelReconcileQuery> {
  return parse(reconcileQuerySchema, input ?? {});
}

/** 路由路径参数里的 ID：字符串形态，非法值直接给中文错误。 */
export function parseSiteChannelIdParam(input: unknown, label: string): ParseResult<number> {
  const raw = typeof input === 'string' ? Number(input.trim()) : Number(input);
  if (!Number.isInteger(raw) || raw <= 0) {
    return { success: false, error: label + '必须是正整数' };
  }
  return { success: true, data: raw };
}
