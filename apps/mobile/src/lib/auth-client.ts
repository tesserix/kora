import { productionLogin } from './production-auth';
import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';

export type Provider = 'google' | 'apple';
export type NativePlatform = 'ios' | 'android';
export type Customer = { sub: string; email: string; name: string; picture?: string; avatar?: string };
export type AuthConfig = {
  provider: 'cognito';
  authorizationEndpoint: string;
  tokenEndpoint: string;
  issuer: string;
  clientIds: Record<NativePlatform, string>;
  providers: Partial<Record<Provider, string>>;
};
type Tokens = { accessToken: string; refreshToken?: string; expiresIn?: number; issuedAt?: number };
type SavedSession = { refreshToken: string; customer: Customer; config: AuthConfig; platform: NativePlatform };
type Session = SavedSession & { accessToken: string; expiresAt: number };

export const API_BASE = process.env.EXPO_PUBLIC_API_URL ?? 'https://roamie-api.tesserix.app';
export function developmentAuthDisabled(): boolean {
  if (!__DEV__ || process.env.EXPO_PUBLIC_AUTH_ENABLED !== 'false') return false;
  const url = new URL(API_BASE);
  if (!['localhost', '127.0.0.1', '10.0.2.2', '[::1]'].includes(url.hostname)) {
    throw new Error('Login can only be disabled with a local development API.');
  }
  return true;
}
const DEVELOPMENT_CUSTOMER: Customer = { sub: 'local-development', email: 'developer@kora.invalid', name: 'Local traveller' };
const STORAGE_KEY = 'kora.auth.v1';
const SIGN_IN = 'Sign in to continue.';
const listeners = new Set<() => void>();
let active: Session | null = null;
let revision = 0;
let refreshing: Promise<string> | null = null;
let storageWrites: Promise<void> = Promise.resolve();

export function providersFor(platform: string): Provider[] {
  return platform === 'ios' ? ['google', 'apple'] : platform === 'android' ? ['google'] : [];
}

function queueStorage(write: () => Promise<void>): Promise<void> {
  const next = storageWrites.then(write, write);
  storageWrites = next.catch(() => {});
  return next;
}

function persist(value: Session, expected: number): Promise<void> {
  const saved: SavedSession = { refreshToken: value.refreshToken, customer: value.customer, config: value.config, platform: value.platform };
  return queueStorage(async () => {
    if (expected !== revision) throw new Error(SIGN_IN);
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(saved), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  });
}

function notify() { listeners.forEach(listener => listener()); }

const PENDING_KEY = 'kora.auth.pending.v1';
const PENDING_TTL_MS = 30 * 60_000;
type PendingSignIn = { state: string; codeVerifier: string; clientId: string; expiresAt: number };

// Android may kill the app while the sign-in browser is open; the redirect then cold-starts it.
export const pendingSignIn = {
  save: (state: string, codeVerifier: string, clientId: string) => SecureStore.setItemAsync(PENDING_KEY,
    JSON.stringify({ state, codeVerifier, clientId, expiresAt: Date.now() + PENDING_TTL_MS }), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  clear: () => SecureStore.deleteItemAsync(PENDING_KEY),
  async take(): Promise<PendingSignIn | null> {
    const raw = await SecureStore.getItemAsync(PENDING_KEY);
    if (!raw) return null;
    await SecureStore.deleteItemAsync(PENDING_KEY);
    try {
      const pending = JSON.parse(raw) as PendingSignIn;
      return pending.expiresAt > Date.now() ? pending : null;
    } catch { return null; }
  },
};

export async function authDeadline<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Sign-in service timed out. Please try again.')), 15_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function authFetch(path: string, init?: RequestInit): Promise<Response> {
  if (!__DEV__ && !API_BASE.startsWith('https://')) throw new Error('Kora requires a secure connection.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try { return await fetch(`${API_BASE}${path}`, { ...init, signal: controller.signal }); }
  finally { clearTimeout(timeout); }
}

// Cognito's names for its federated providers, sent as `identity_provider`.
export const COGNITO_IDENTITY_PROVIDERS: Record<Provider, string> = { google: 'Google', apple: 'SignInWithApple' };

// The pool each build trusts is fixed at build time, so the API cannot redirect sign-in elsewhere.
// Production requires an explicit issuer. The development defaults are for local builds.
export const COGNITO = {
  issuer: process.env.EXPO_PUBLIC_COGNITO_ISSUER ?? 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_VLy4QDVv9',
  hostedOrigin: process.env.EXPO_PUBLIC_COGNITO_HOSTED_ORIGIN ?? 'https://kora-development-737498657979.auth.ap-south-1.amazoncognito.com',
};

export function authEndpoints(config: AuthConfig) {
  return {authorizationEndpoint: config.authorizationEndpoint, tokenEndpoint: config.tokenEndpoint};
}

export const AUTH_SCOPES = ['openid', 'email', 'profile'];

export async function loadAuthConfig(): Promise<AuthConfig> {
  if (API_BASE === 'https://roamie-api.tesserix.app') return productionLogin();
  const response = await authFetch('/v1/auth/config');
  if (!response.ok) throw new Error('Sign-in is temporarily unavailable. Please try again.');
  const config = await response.json() as AuthConfig;
  const trusted = config.provider === 'cognito'
    && config.issuer === COGNITO.issuer
    && config.authorizationEndpoint === `${COGNITO.hostedOrigin}/oauth2/authorize` && config.tokenEndpoint === `${COGNITO.hostedOrigin}/oauth2/token`
    && config.providers?.google === COGNITO_IDENTITY_PROVIDERS.google
    && (config.providers.apple === undefined || config.providers.apple === COGNITO_IDENTITY_PROVIDERS.apple);
  if (!trusted || !config.clientIds?.ios || !config.clientIds.android) {
    throw new Error('Sign-in is not configured yet. Please try again later.');
  }
  return config;
}

export class AccountVerificationError extends Error {
  constructor() {
    super('This account could not be verified for Kora. Try another account or contact support.');
  }
}

export async function fetchCustomer(accessToken: string): Promise<Customer> {
  const response = await authFetch('/v1/auth/me', { headers: { Authorization: `Bearer ${accessToken}` } });
  if (response.status === 403) throw new AccountVerificationError();
  if (!response.ok) throw new Error('We could not verify your sign-in. Please try again.');
  const customer = await response.json() as Customer;
  if (!customer.sub || !customer.email) throw new Error('We could not verify your account.');
  return customer;
}

export const session = {
  current: () => developmentAuthDisabled() ? DEVELOPMENT_CUSTOMER : active?.customer ?? null,
  revision: () => revision,
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },

  async accept(tokens: Tokens, customer: Customer, config: AuthConfig, platform: NativePlatform, expected = revision) {
    if (expected !== revision) throw new Error(SIGN_IN);
    if (!tokens.accessToken || !tokens.refreshToken || !tokens.expiresIn) throw new Error('Sign-in did not provide a renewable session. Please try again.');
    const value: Session = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: (tokens.issuedAt ?? Date.now() / 1000) + tokens.expiresIn, customer, config, platform };
    await persist(value, expected);
    if (expected !== revision) throw new Error(SIGN_IN);
    active = value;
    notify();
  },

  async setAvatar(avatar: string) {
    if (!active) return;
    const expected = revision, value = { ...active, customer: { ...active.customer, avatar } };
    await persist(value, expected);
    if (expected !== revision) return;
    active = value;
    notify();
  },
  async clear() {
    if (developmentAuthDisabled()) { notify(); return; }
    revision += 1;
    active = null;
    refreshing = null;
    notify();
    await queueStorage(() => SecureStore.deleteItemAsync(STORAGE_KEY));
  },

  accessToken(): Promise<string> {
    if (developmentAuthDisabled()) return Promise.resolve('local-development');
    if (!active) return Promise.reject(new Error(SIGN_IN));
    if (active.expiresAt > Date.now() / 1000 + 60) return Promise.resolve(active.accessToken);
    if (refreshing) return refreshing;
    const previous = active;
    const expected = revision;
    const request = (async () => {
      try {
        const tokens = await authDeadline(AuthSession.refreshAsync({ clientId: previous.config.clientIds[previous.platform], refreshToken: previous.refreshToken }, authEndpoints(previous.config)));
        if (expected !== revision) throw new Error(SIGN_IN);
        await session.accept({ ...tokens, refreshToken: tokens.refreshToken ?? previous.refreshToken }, previous.customer, previous.config, previous.platform, expected);
        return tokens.accessToken;
      } catch (error) {
        if (expected === revision && error instanceof Error && 'code' in error && error.code === 'invalid_grant') await session.clear();
        throw error;
      } finally { if (expected === revision) refreshing = null; }
    })();
    refreshing = request;
    return request;
  },

  async restore(config: AuthConfig, platform: NativePlatform) {
    const expected = revision;
    const raw = await SecureStore.getItemAsync(STORAGE_KEY);
    if (!raw || expected !== revision) return;
    let saved: SavedSession;
    try { saved = JSON.parse(raw) as SavedSession; } catch { await session.clear(); return; }
    if (!saved.refreshToken || !saved.customer?.sub || saved.platform !== platform || saved.config?.issuer !== config.issuer || saved.config?.clientIds?.[platform] !== config.clientIds[platform] || saved.config.tokenEndpoint !== config.tokenEndpoint) {
      await session.clear(); return;
    }
    try {
      const tokens = await authDeadline(AuthSession.refreshAsync({ clientId: config.clientIds[platform], refreshToken: saved.refreshToken }, authEndpoints(config)));
      if (expected !== revision) return;
      const renewed = { ...tokens, refreshToken: tokens.refreshToken ?? saved.refreshToken };
      await persist({ ...saved, config, ...renewed, expiresAt: 0 }, expected);
      const customer = await fetchCustomer(tokens.accessToken);
      if (expected !== revision) return;
      if (customer.sub !== saved.customer.sub) { await session.clear(); throw new Error(SIGN_IN); }
      await session.accept(renewed, customer, config, platform, expected);
    } catch (error) {
      if (expected === revision && error instanceof Error && 'code' in error && error.code === 'invalid_grant') {
        await session.clear();
        return;
      }
      if (expected === revision) { active = null; notify(); }
      throw error;
    }
  },

  async logout(): Promise<boolean> {
    const previous = active;
    await session.clear();
    await pendingSignIn.clear();
    if (!previous) return true;
    const controller = new AbortController();
    try {
      const response = await authDeadline(fetch(`${new URL(previous.config.tokenEndpoint).origin}/oauth2/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: previous.config.clientIds[previous.platform], token: previous.refreshToken, token_type_hint: 'refresh_token' }).toString(),
        signal: controller.signal,
      }));
      return response.ok;
    } catch { return false; }
    finally { controller.abort(); }
  },
};
