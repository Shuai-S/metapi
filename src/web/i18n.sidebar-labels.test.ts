import { describe, expect, it } from 'vitest';
import { SIDEBAR_GROUPS, sidebarGroups } from './App.js';
import { translateText } from './i18n.js';

const labels = [
  ...sidebarGroups.flatMap((group) => [
    group.label,
    ...group.items.map((item) => item.label),
    ...group.items.flatMap((item) => (item.children ?? []).map((child) => child.label)),
  ]),
  '更多',
];

describe('侧栏与子菜单文案的英文翻译', () => {
  it('侧栏只有一个数据真源', () => {
    expect(sidebarGroups).toBe(SIDEBAR_GROUPS);
  });

  it.each([...new Set(labels)])('%s 有明确英文，不回退为 Untranslated', (label) => {
    const translated = translateText(label, 'en');
    expect(translated).not.toBe('Untranslated');
    expect(translated).not.toMatch(/[\u3400-\u9fff]/);
  });
});
