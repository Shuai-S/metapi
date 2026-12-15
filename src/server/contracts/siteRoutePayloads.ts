import { z } from 'zod';
import { createPayloadParser } from './payloadParser.js';
import { batchActionPayloadSchema, modelsPayloadSchema } from './sharedPayloadSchemas.js';

const requiredTrimmedString = z.string().trim().min(1);
const unknownField = z.unknown().optional();
// 设计稿 D11：站点分两类——upstream = 接入的上游站点（现有 UI 默认视角），own = 自营站点。
// 非法 role 直接 400（不静默回落 upstream），避免前端拼错字段时建出错误作用域的站点。
const siteRoleSchema = z.enum(['upstream', 'own']);

const siteCreatePayloadSchema = z.object({
  name: requiredTrimmedString,
  url: requiredTrimmedString,
  platform: z.string().trim().optional(),
  role: siteRoleSchema.optional(),
  initializationPresetId: z.union([z.string(), z.null()]).optional(),
  proxyUrl: unknownField,
  useSystemProxy: unknownField,
  customHeaders: unknownField,
  customHeadersOverrideRequestHeaders: unknownField,
  externalCheckinUrl: unknownField,
  remark: z.union([z.string(), z.null()]).optional(),
  checkinPreset: unknownField,
  status: unknownField,
  isPinned: unknownField,
  sortOrder: unknownField,
  globalWeight: unknownField,
  maxConcurrency: unknownField,
}).passthrough();

const siteUpdatePayloadSchema = z.object({
  name: requiredTrimmedString.optional(),
  url: requiredTrimmedString.optional(),
  platform: requiredTrimmedString.optional(),
  role: siteRoleSchema.optional(),
  proxyUrl: unknownField,
  useSystemProxy: unknownField,
  customHeaders: unknownField,
  customHeadersOverrideRequestHeaders: unknownField,
  externalCheckinUrl: unknownField,
  remark: z.union([z.string(), z.null()]).optional(),
  checkinPreset: unknownField,
  status: unknownField,
  isPinned: unknownField,
  sortOrder: unknownField,
  globalWeight: unknownField,
  maxConcurrency: unknownField,
}).passthrough();

const siteDetectPayloadSchema = z.object({
  url: requiredTrimmedString,
  proxyUrl: unknownField,
  useSystemProxy: unknownField,
}).passthrough();

export type SiteBatchPayload = z.output<typeof batchActionPayloadSchema>;
export type SiteCreatePayload = z.output<typeof siteCreatePayloadSchema>;
export type SiteDetectPayload = z.output<typeof siteDetectPayloadSchema>;
export type SiteDisabledModelsPayload = z.output<typeof modelsPayloadSchema>;
export type SiteUpdatePayload = z.output<typeof siteUpdatePayloadSchema>;

function normalizeSitePayloadInput(input: unknown): unknown {
  if (input === undefined) return {};
  if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  return null;
}

function formatSitePayloadError(error: z.ZodError): string {
  const [firstPath] = error.issues[0].path;
  if (firstPath === 'name') {
    return 'Invalid name. Expected non-empty string.';
  }
  if (firstPath === 'url') {
    return 'Invalid url. Expected non-empty string.';
  }
  if (firstPath === 'platform') {
    return 'Invalid platform. Expected string.';
  }
  if (firstPath === 'role') {
    return 'Invalid role. Expected upstream or own.';
  }
  if (firstPath === 'remark') {
    return 'Invalid remark. Expected string or null.';
  }
  if (firstPath === 'ids') {
    return 'Invalid ids. Expected number[].';
  }
  if (firstPath === 'action') {
    return 'Invalid action. Expected string.';
  }
  if (firstPath === 'models') {
    return 'Invalid models. Expected string[].';
  }
  return 'Invalid site payload.';
}

const parserOptions = { formatError: formatSitePayloadError, normalizeInput: normalizeSitePayloadInput };

export const parseSiteCreatePayload = createPayloadParser(siteCreatePayloadSchema, parserOptions);
export const parseSiteUpdatePayload = createPayloadParser(siteUpdatePayloadSchema, parserOptions);
export const parseSiteBatchPayload = createPayloadParser(batchActionPayloadSchema, parserOptions);
export const parseSiteDisabledModelsPayload = createPayloadParser(modelsPayloadSchema, parserOptions);
export const parseSiteDetectPayload = createPayloadParser(siteDetectPayloadSchema, parserOptions);
