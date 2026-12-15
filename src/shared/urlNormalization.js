/** Scan once from the end so long slash runs cannot trigger regex backtracking. */
export function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

/** 只允许这些已知的 API 基础路径；其余路径可能携带密钥，仅保留主机。 */
const BASE_PATH_SEGMENT = /^(?:api|openai|openrouter|anthropic|claude|gemini|compat(?:ible)?|compatible-mode|gateway|proxy|relay|v[0-9]{1,2}(?:beta[0-9]?)?)$/i;

export function safeSiteResourceUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !/^https?:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    const path = stripTrailingSlashes(url.pathname);
    return path && path.slice(1).split('/').every((part) => BASE_PATH_SEGMENT.test(part))
      ? url.origin + path
      : url.origin;
  } catch {
    return null;
  }
}
