import { describe, expect, it } from 'vitest';
import { resolveAccountTokenAvailableModels } from './accountTokenModelPolicy.js';

const models = [
  { modelName: 'claude-3', enableGroups: ['default'] },
  { modelName: 'gemini-pro', enableGroups: ['ccmax0'] },
  { modelName: 'gpt-4o', enableGroups: ['default', 'vip'] },
];

describe('resolveAccountTokenAvailableModels', () => {
  it('matches models by the token group value', () => {
    expect(resolveAccountTokenAvailableModels({ allowlist: null, groupValue: 'vip', models }))
      .toEqual(['gpt-4o']);
  });

  it('matches a group alias so display names still resolve models', () => {
    // 站点侧分组值可能是 ccmax0，令牌存的是分组显示名，别名要能命中。
    expect(resolveAccountTokenAvailableModels({
      allowlist: null,
      groupValue: 'ccmax0注入分组',
      groupAliases: ['ccmax0'],
      models,
    })).toEqual(['gemini-pro']);
  });

  it('falls back to the default group when a model declares none', () => {
    const defaultOnly = [{ modelName: 'legacy-model' }];
    expect(resolveAccountTokenAvailableModels({ allowlist: null, groupValue: null, models: defaultOnly }))
      .toEqual(['legacy-model']);
    expect(resolveAccountTokenAvailableModels({ allowlist: null, groupValue: 'vip', models: defaultOnly }))
      .toEqual([]);
  });

  it('narrows the group models by the allowlist', () => {
    expect(resolveAccountTokenAvailableModels({
      allowlist: JSON.stringify(['gpt-4o']),
      groupValue: 'default',
      models,
    })).toEqual(['gpt-4o']);
  });

  it('returns nothing when the catalog is empty', () => {
    expect(resolveAccountTokenAvailableModels({ allowlist: null, groupValue: 'default', models: [] }))
      .toEqual([]);
    expect(resolveAccountTokenAvailableModels({ allowlist: null, groupValue: 'default', models: null }))
      .toEqual([]);
  });
});