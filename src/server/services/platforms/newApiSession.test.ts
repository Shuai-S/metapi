import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchMock } from '../../test-fixtures/undiciMock.js';
import { ManagedSessionUnsupportedError } from './base.js';
import {
  NEW_API_MANAGED_SESSION_KIND,
  NEW_API_REFRESH_COOKIE,
  buildNewApiManagedSession,
  parseNewApiAccessExpiresAt,
  readNewApiRefreshCookie,
  refreshNewApiSession,
  revokeOtherNewApiSessions,
} from './newApiSession.js';

vi.mock('../siteProxy.js', () => ({
  withSiteProxyRequestInit: (_url: string, init: RequestInit) => init,
}));

const SID = '3f2b8c1e-9d4a-4f6b-8c2d-1a2b3c4d5e6f';
const REFRESH = `${SID}.secret-one`;
const ROTATED = `${SID}.secret-two`;

function jsonResponse(body: unknown, init?: { status?: number; setCookie?: string[] }): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const cookie of init?.setCookie || []) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status: init?.status ?? 200, headers });
}

afterEach(() => {
  fetchMock.mockReset();
});

describe('new-api managed session', () => {
  it('reads the refresh cookie from a Cookie header or a Set-Cookie block', () => {
    expect(readNewApiRefreshCookie(`session=abc; ${NEW_API_REFRESH_COOKIE}=${REFRESH}; theme=dark`)).toBe(REFRESH);
    expect(readNewApiRefreshCookie(`other=1\n${NEW_API_REFRESH_COOKIE}=${ROTATED}; Path=/api/user/auth; HttpOnly`)).toBe(ROTATED);
    expect(readNewApiRefreshCookie('session=abc')).toBe('');
  });

  it('derives the session id and expiry when building a stored credential', () => {
    expect(buildNewApiManagedSession(` ${REFRESH} `, 1_700_000_000_000)).toEqual({
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: REFRESH,
      sessionId: SID,
      tokenExpiresAt: 1_700_000_000_000,
    });
    expect(buildNewApiManagedSession('opaque-token')).toEqual({
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: 'opaque-token',
    });
    expect(parseNewApiAccessExpiresAt(1_700_000_000)).toBe(1_700_000_000_000);
    expect(parseNewApiAccessExpiresAt(0)).toBeUndefined();
  });

  it('exchanges the refresh cookie and returns the rotated credential', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      success: true,
      data: {
        access_token: 'access-token-2',
        access_expires_at: 1_700_000_900,
        session: { sid: SID },
      },
    }, { setCookie: [`${NEW_API_REFRESH_COOKIE}=${ROTATED}; Path=/api/user/auth; HttpOnly`] }));

    const result = await refreshNewApiSession('https://site.example/', {
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: REFRESH,
      sessionId: SID,
    });

    expect(result.accessToken).toBe('access-token-2');
    expect(result.tokenExpiresAt).toBe(1_700_000_900_000);
    expect(result.session).toEqual({
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: ROTATED,
      sessionId: SID,
      tokenExpiresAt: 1_700_000_900_000,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://site.example/api/user/auth/refresh');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Cookie).toBe(`${NEW_API_REFRESH_COOKIE}=${REFRESH}`);
    expect(headers.Origin).toBe('https://site.example');
    expect(headers['X-Auth-Session']).toBe(SID);
  });

  it('rejects with the site message when the refresh cookie is invalid', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      success: false,
      code: 'AUTH_REFRESH_INVALID',
      message: 'refresh token is invalid',
    }, { status: 401 }));

    await expect(refreshNewApiSession('https://site.example', {
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: REFRESH,
    })).rejects.toThrow('refresh token is invalid (AUTH_REFRESH_INVALID)');
  });

  it('fails closed when a successful refresh omits the rotated cookie', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      success: true,
      data: {
        access_token: 'access-token-2',
        access_expires_at: 1_700_000_900,
        session: { sid: SID },
      },
    }));

    await expect(refreshNewApiSession('https://site.example', {
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: REFRESH,
      sessionId: SID,
    })).rejects.toThrow('rotated refresh cookie missing');
  });

  it('reports unsupported sites so callers can fall back to a password login', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not found', { status: 404 }));
    await expect(refreshNewApiSession('https://old.example', {
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: REFRESH,
    })).rejects.toBeInstanceOf(ManagedSessionUnsupportedError);
  });

  it('revokes other sessions and reports how many were closed', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: { revoked_count: 4 } }));
    await expect(revokeOtherNewApiSessions('https://site.example', 'access-token')).resolves.toBe(4);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://site.example/api/user/sessions/revoke-others');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer access-token');

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    await expect(revokeOtherNewApiSessions('https://site.example', 'access-token')).resolves.toBeNull();
  });
});
