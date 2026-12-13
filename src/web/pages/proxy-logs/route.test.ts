import { describe, expect, it } from 'vitest';
import { buildProxyLogsRouteSearch, readProxyLogsRouteState, toApiTimeBoundary } from './route.js';

describe('proxy log URL contract', () => {
  it('omits defaults, empty filters and unsupported values without changing other keys', () => {
    const query = '?page=-1&pageSize=10&status=other&q=+&client=other&siteId=0&from=bad&to=no&mode=a&mode=b';
    const state = readProxyLogsRouteState(query);
    expect(state).toEqual({
      page: 1, pageSize: 50, status: 'all', search: '', client: '', siteId: null, from: '', to: '',
    });
    expect(buildProxyLogsRouteSearch(state, query)).toBe('?mode=a&mode=b');
  });

  it('keeps a canonical URL stable, including local time boundaries and encoded search text', () => {
    const query = '?client=app%3Atest&q=+tag+%2B+model+&from=2026-03-09T15%3A20&to=2026-03-10T15%3A20&pageSize=20&page=3';
    const state = readProxyLogsRouteState(query);
    expect(state.search).toBe('tag + model');
    expect(state.client).toBe('app:test');
    expect(toApiTimeBoundary(state.from)).toBe(new Date(2026, 2, 9, 15, 20).toISOString());
    const normalized = buildProxyLogsRouteSearch(state, query);
    expect(readProxyLogsRouteState(normalized)).toEqual(state);
    expect(buildProxyLogsRouteSearch(state, normalized)).toBe(normalized);
  });
});
