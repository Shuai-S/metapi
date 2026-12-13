import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('account token group ownership', () => {
  it('keeps the snapshot independent of page composition and model refresh', () => {
    const snapshot = readFileSync(resolve('src/server/services/accountTokenGroupSnapshot.ts'), 'utf8');
    const models = readFileSync(resolve('src/server/services/accountGroupModelService.ts'), 'utf8');
    const page = readFileSync(resolve('src/server/services/accountTokenGroupService.ts'), 'utf8');
    expect(page).toContain("from '../shared/accountTokenGroups.js'");
    expect(snapshot).not.toMatch(/['"][^'"]*(accountTokenGroupService|accountGroupModelService)\b/);
    expect(models).not.toMatch(/['"][^'"]*accountTokenGroupService\b/);
    for (const consumer of [models, page]) {
      expect(consumer).toContain("from './accountTokenGroupSnapshot.js'");
      expect(consumer).not.toContain('getAccountTokenGroupsFromExtraConfig');
    }
  });
});
