import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('account and settings route ownership', () => {
  it('delegates account writes to services', () => {
    const source = readFileSync(new URL('./accounts.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\.(?:insert|delete|update)\s*\(\s*schema\.accounts\b/);
  });

  it.each(['settings', 'auth'])('delegates event writes from %s to the shared service', (name) => {
    const source = readFileSync(new URL(`./${name}.ts`, import.meta.url), 'utf8');
    expect(source).not.toMatch(/\.insert\s*\(\s*schema\.events\b/);
  });
});
