import { describe, expect, it } from 'vitest';
import {
  isBlankTokenGroup,
  isTokenGroupBindingUsable,
  normalizeTokenGroupValue,
  resolveCatalogGroupDisplayName,
  resolveTokenGroupBinding,
  toCatalogBindingRows,
  toTokenBindingColumns,
  uniqueGroupValues,
} from './tokenGroupBinding.js';

const catalog = [
  { id: 11, groupValue: 'VIP', status: 'active' },
  { id: 12, groupValue: 'svip', status: 'retired' },
  { id: 13, groupValue: 'pro', status: 'missing' },
];

describe('token group binding', () => {
  it('normalizes values for comparison only', () => {
    expect(normalizeTokenGroupValue('  VIP ')).toBe('vip');
    expect(normalizeTokenGroupValue(null)).toBe('');
    expect(isBlankTokenGroup('   ')).toBe(true);
    expect(isBlankTokenGroup('default')).toBe(false);
  });

  it('binds case-insensitively to an active catalog row', () => {
    const resolution = resolveTokenGroupBinding(' vip ', catalog);
    expect(resolution).toMatchObject({ groupRefId: 11, bindingStatus: 'bound' });
    expect(resolution.row?.groupValue).toBe('VIP');
    expect(isTokenGroupBindingUsable(resolution.bindingStatus)).toBe(true);
  });

  it('keeps retired and missing rows as retired bindings instead of dropping them', () => {
    expect(resolveTokenGroupBinding('svip', catalog)).toMatchObject({ groupRefId: 12, bindingStatus: 'retired' });
    expect(resolveTokenGroupBinding('pro', catalog)).toMatchObject({ groupRefId: 13, bindingStatus: 'retired' });
    expect(isTokenGroupBindingUsable('retired')).toBe(false);
  });

  it('marks unknown groups orphan and never invents a catalog row', () => {
    const resolution = resolveTokenGroupBinding('legacy', catalog);
    expect(resolution).toMatchObject({ groupRefId: null, bindingStatus: 'orphan', row: null });
  });

  it('treats a blank group value as unbound', () => {
    expect(resolveTokenGroupBinding('', catalog)).toEqual({ groupRefId: null, bindingStatus: 'unbound', row: null });
  });

  it('returns column shapes ready for account_tokens writes', () => {
    expect(toTokenBindingColumns(resolveTokenGroupBinding('vip', catalog))).toEqual({
      groupRefId: 11,
      bindingStatus: 'bound',
    });
    expect(toCatalogBindingRows(catalog)).toEqual(catalog);
  });

  it('cleans upstream groups once and falls back to group_value for display names', () => {
    expect(uniqueGroupValues([{ value: ' vip ', name: 'VIP' }, { value: 'VIP', name: 'dup' }, { value: '' }]))
      .toEqual(['vip']);
    expect(resolveCatalogGroupDisplayName({ name: '  ', groupValue: 'pro' })).toBe('pro');
    expect(resolveCatalogGroupDisplayName({ name: 'Pro 组', groupValue: 'pro' })).toBe('Pro 组');
  });
});
