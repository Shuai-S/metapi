import { getOAuthProviderDefinition } from './providers.js';

export type OAuthLoopbackCallbackServerState = {
  provider: string;
  attempted: boolean;
  ready: boolean;
  host?: string;
  port: number;
  path: string;
  origin: string;
  redirectUri: string;
  error?: string;
};

const states = new Map<string, OAuthLoopbackCallbackServerState>();

export function normalizeOrigin(host: string | undefined, port: number): string {
  if (!host || host === '::' || host === '0.0.0.0') {
    return `http://localhost:${port}`;
  }
  if (host.includes(':') && !host.startsWith('[')) {
    return `http://[${host}]:${port}`;
  }
  return `http://${host}:${port}`;
}

function createDefaultState(provider: string): OAuthLoopbackCallbackServerState {
  const definition = getOAuthProviderDefinition(provider);
  if (!definition) {
    throw new Error(`unsupported oauth provider: ${provider}`);
  }
  return {
    provider,
    attempted: false,
    ready: false,
    host: definition.loopback.host,
    port: definition.loopback.port,
    path: definition.loopback.path,
    origin: normalizeOrigin(definition.loopback.host, definition.loopback.port),
    redirectUri: definition.loopback.redirectUri,
  };
}

export function getOAuthLoopbackCallbackServerState(provider: string): OAuthLoopbackCallbackServerState {
  return { ...(states.get(provider) || createDefaultState(provider)) };
}

export function recordOAuthLoopbackCallbackServerState(state: OAuthLoopbackCallbackServerState) {
  states.set(state.provider, state);
}

export function clearOAuthLoopbackCallbackServerStates() {
  states.clear();
}

export function resetOAuthLoopbackCallbackServerState(provider: string) {
  states.set(provider, createDefaultState(provider));
}
