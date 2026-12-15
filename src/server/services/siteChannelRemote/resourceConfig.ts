import { safeSiteResourceUrl, stripTrailingSlashes } from '../../../shared/urlNormalization.js';
import { asNonEmptyString, isRecord, parseRecordOrEmpty } from '../../shared/values.js';

export { safeSiteResourceUrl };

/** 仅投影公开字段，绝不透传 credentials、请求头、备注或原始响应。 */
export type SiteResourceConfig = {
  base_url: string | null;
  base_url_redacted?: true;
  model_mapping: Record<string, string>;
  is_multi_key: boolean;
  group_ids?: number[];
  api_base_urls?: Record<string, string>;
  type?: number;
  weight?: number;
  created_time?: number;
  created_at?: string;
};

export function resourceAddress(raw: unknown): Pick<SiteResourceConfig, 'base_url' | 'base_url_redacted'> {
  const base_url = safeSiteResourceUrl(raw);
  const original = asNonEmptyString(raw);
  return original && stripTrailingSlashes(original) !== base_url
    ? { base_url, base_url_redacted: true }
    : { base_url };
}

/** 仅允许适配器明确支持的协议名；输入可能来自旧版未裁剪的快照。 */
export function resourceProtocolUrls(raw: unknown): Record<string, string> {
  const urls: Record<string, string> = {};
  if (!isRecord(raw)) return urls;
  for (const protocol of ['chat_completions', 'responses', 'anthropic']) {
    const value = safeSiteResourceUrl(raw[protocol]);
    if (value) urls[protocol] = value;
  }
  return urls;
}

export function resourceLabel(raw: unknown): string | null {
  const text = asNonEmptyString(raw);
  if (!text || text.length > 512 || /[\x00-\x1f\x7f]|:\/\//.test(text)) return null;
  if (/(?:^|[^a-z0-9])(?:sk-|gh[pousr]_|Bearer\s|AIza|(?:api[_-]?key|token|secret|password)\s*[:=])/i.test(text)) return null;
  return text;
}

export function modelMapping(raw: unknown): Record<string, string> {
  const mapping = parseRecordOrEmpty(typeof raw === 'string' || isRecord(raw) ? raw : null);
  const entries: [string, string][] = [];
  for (const [alias, target] of Object.entries(mapping)) {
    if (['__proto__', 'prototype', 'constructor'].includes(alias)) continue;
    if (resourceLabel(alias) === alias && typeof target === 'string' && resourceLabel(target) === target) {
      entries.push([alias, target]);
    }
  }
  return Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right)));
}

export function resourceTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return null;
  return Number.isFinite(Date.parse(raw)) ? raw : null;
}
