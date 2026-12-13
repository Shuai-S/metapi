import { describe, expect, it } from 'vitest';
import { ACCOUNT_SIDEBAR_CHILDREN, sidebarGroups } from './App.js';
import { translateText } from './i18n.js';

const labels = [
  ...sidebarGroups.flatMap((group) => [group.label, ...group.items.map((item) => item.label)]),
  ...ACCOUNT_SIDEBAR_CHILDREN.map((child) => child.label),
  '更多',
];

describe('侧栏与子菜单文案的英文翻译', () => {
  it.each([...new Set(labels)])('%s 有明确英文，不回退为 Untranslated', (label) => {
    const translated = translateText(label, 'en');
    expect(translated).not.toBe('Untranslated');
    expect(translated).not.toMatch(/[\u3400-\u9fff]/);
  });
});
