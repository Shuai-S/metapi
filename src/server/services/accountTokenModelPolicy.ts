export function normalizeAccountTokenModelAllowlist(models: readonly string[] | null): string[] | null {
  if (models === null) return null;
  const normalized = [...new Set(models.map((model) => model.trim()).filter(Boolean))];
  return normalized.length > 0 ? normalized : null;
}

export function serializeAccountTokenModelAllowlist(models: readonly string[] | null): string | null {
  const normalized = normalizeAccountTokenModelAllowlist(models);
  return normalized === null ? null : JSON.stringify(normalized);
}

const DEFAULT_ACCOUNT_TOKEN_GROUP = 'default';

export type AccountTokenModelAllowlistPolicy = {
  /** null means unrestricted; an empty list denies every model. */
  models: string[] | null;
  /** true only when the persisted raw value cannot be parsed as a string array. */
  invalid: boolean;
};

/** Parses a persisted allowlist once, reporting whether the stored JSON is unusable. */
export function parseAccountTokenModelAllowlist(value: string | null | undefined): AccountTokenModelAllowlistPolicy {
  if (value == null) return { models: null, invalid: false };
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || !parsed.every((model): model is string => typeof model === 'string')) {
      return { models: [], invalid: true };
    }
    return { models: [...new Set(parsed.map((model) => model.trim()).filter(Boolean))], invalid: false };
  } catch {
    return { models: [], invalid: true };
  }
}

/** Invalid persisted policy denies every model; only null means unrestricted. */
export function readAccountTokenModelAllowlist(value: string | null | undefined): string[] | null {
  return parseAccountTokenModelAllowlist(value).models;
}

export function isAccountTokenModelAllowed(policy: string | null | undefined, resolvedUpstreamModel: string): boolean {
  const models = readAccountTokenModelAllowlist(policy);
  return models === null || models.includes(resolvedUpstreamModel.trim());
}

export type AccountTokenPricingModel = {
  modelName: string;
  enableGroups?: readonly string[];
};

/**
 * Models a group can reach: pricing-catalog models whose enableGroups contain any
 * of the group identifiers. Used both for a token's available models (with an
 * allowlist) and for the persisted per-group model snapshot (without one).
 */
export function listAccountTokenGroupModels(input: {
  groupValue?: string | null;
  groupAliases?: readonly (string | null | undefined)[];
  models: readonly AccountTokenPricingModel[];
}): string[] {
  const groupValue = (input.groupValue ?? '').trim() || DEFAULT_ACCOUNT_TOKEN_GROUP;
  const groupCandidates = new Set<string>([groupValue]);
  for (const alias of input.groupAliases ?? []) {
    const value = (alias ?? '').trim();
    if (value) groupCandidates.add(value);
  }
  const matched: string[] = [];
  for (const model of input.models) {
    const groups = model.enableGroups && model.enableGroups.length > 0 ? model.enableGroups : [DEFAULT_ACCOUNT_TOKEN_GROUP];
    if (groups.some((group) => groupCandidates.has(group))) matched.push(model.modelName);
  }
  return matched;
}

/**
 * Resolves the models a token can actually reach: pricing-catalog models whose
 * enableGroups contain the token group, narrowed by the persisted allowlist.
 * The allowlist comparison mirrors isAccountTokenModelAllowed exactly.
 */
export function resolveAccountTokenAvailableModels(input: {
  allowlist: string | null | undefined;
  groupValue?: string | null;
  /** Extra group identifiers for the same token group (display name, stored value); matched by exact equality. */
  groupAliases?: readonly (string | null | undefined)[];
  models: readonly AccountTokenPricingModel[] | null | undefined;
}): string[] {
  if (!input.models || input.models.length === 0) return [];
  const allowlist = readAccountTokenModelAllowlist(input.allowlist);
  return listAccountTokenGroupModels({
    groupValue: input.groupValue,
    groupAliases: input.groupAliases,
    models: input.models,
  }).filter((modelName) => allowlist === null || allowlist.includes(modelName.trim()));
}

export function isAccountTokenCurrentIdentity(
  token: { accountId: number; accountIdentityRevision?: number; identityStatus?: string },
  account: { id: number; identityRevision?: number },
): boolean {
  if (token.accountId !== account.id || token.identityStatus === 'quarantined') return false;
  return (token.accountIdentityRevision ?? 1) === (account.identityRevision ?? 1);
}
