import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { Alert } from 'react-native';
import { session, type AuthConfig } from '../auth-client';
import { signOut } from '../sign-out';

jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('expo-auth-session', () => ({ revokeAsync: jest.fn(), TokenTypeHint: { RefreshToken: 'refresh_token' } }));
jest.mock('expo-notifications', () => ({ cancelAllScheduledNotificationsAsync: jest.fn() }));

const originalFetch = global.fetch;
beforeEach(async () => { jest.clearAllMocks(); await session.clear(); global.fetch = jest.fn<typeof global.fetch>().mockResolvedValue({ ok: true, status: 200 } as Response); });
afterEach(() => { global.fetch = originalFetch; });

test('notification failure cannot prevent clearing the customer and stored credentials', async () => {
  const config: AuthConfig = { provider: 'cognito', issuer: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_1IHGnbfVY', authorizationEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize', tokenEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token', clientIds: { ios: 'ios', android: 'android' }, providers:{google:'Google',apple:'SignInWithApple' } };
  await session.accept({ accessToken: 'access', refreshToken: 'refresh', expiresIn: 600 }, { sub: 'a', email: 'a@example.com', name: 'A' }, config, 'ios');
  jest.mocked(Notifications.cancelAllScheduledNotificationsAsync).mockRejectedValue(new Error('unavailable'));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    jest.mocked(SecureStore.deleteItemAsync).mockClear();
    await signOut();
    expect(session.current()).toBeNull();
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('kora.auth.v1');
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('kora.auth.pending.v1');
    expect(alert).toHaveBeenCalled();
  } finally { alert.mockRestore(); }
});
