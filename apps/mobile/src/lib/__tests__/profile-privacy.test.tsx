import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { ProfileSettings } from '../../components/profile-settings';
import { AccessibilityProvider } from '../accessibility';
import { session, type AuthConfig } from '../auth-client';
import { AVATARS } from '@/constants/avatar-art';

jest.mock('@react-native-async-storage/async-storage', () => ({getItem:jest.fn(async()=>null),setItem:jest.fn(async()=>{})}));
jest.mock('expo-secure-store', () => ({getItemAsync:jest.fn(async()=>null),setItemAsync:jest.fn(async()=>{}),deleteItemAsync:jest.fn(async()=>{})}));
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets:()=>({top:0,bottom:0,left:0,right:0})}));
jest.mock('../store', () => ({useStore:()=>({clearAll:jest.fn()})}));
jest.mock('expo/fetch', () => ({ fetch: (...args: Parameters<typeof global.fetch>) => global.fetch(...args) }));
jest.mock('expo-notifications', () => ({cancelAllScheduledNotificationsAsync:jest.fn(async()=>{})}));

const config: AuthConfig = {provider: 'cognito', issuer: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_VLy4QDVv9', authorizationEndpoint: 'https://kora-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize', tokenEndpoint: 'https://kora-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token',clientIds:{ios:'ios',android:'android'},providers:{google:'Google',apple:'SignInWithApple'}};
const previousAuth = process.env.EXPO_PUBLIC_AUTH_ENABLED;
const originalFetch = global.fetch;

beforeEach(async () => {
  process.env.EXPO_PUBLIC_AUTH_ENABLED = 'true';
  await session.clear();
  jest.clearAllMocks();
  global.fetch = jest.fn<typeof fetch>().mockResolvedValue({ok:true} as Response);
});
afterEach(async () => {
  await session.clear();
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  if (previousAuth === undefined) delete process.env.EXPO_PUBLIC_AUTH_ENABLED;
  else process.env.EXPO_PUBLIC_AUTH_ENABLED = previousAuth;
});

test.each<typeof Platform.OS>(['ios', 'android'])('%s signs out from the profile and revokes the saved session', async platform => {
  jest.replaceProperty(Platform, 'OS', platform);
  await session.accept({accessToken:'access',refreshToken:'refresh',expiresIn:600}, {sub:'traveller',email:'traveller@example.test',name:'Traveller'}, config, platform as 'ios' | 'android');
  await render(<AccessibilityProvider><ProfileSettings /></AccessibilityProvider>);
  expect(screen.queryByRole('button', {name:'Sign out'})).toBeNull();
  await fireEvent.press(screen.getByRole('button', {name:'Profile settings'}));
  expect(screen.getByRole('header', {name:'Your Kora passport'})).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', {name:'Sign out'}));
  await waitFor(() => expect(session.current()).toBeNull());
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('kora.auth.v1');
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('kora.auth.pending.v1');
  expect(Notifications.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
  expect(global.fetch).toHaveBeenCalledWith('https://kora-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/revoke', expect.objectContaining({
    method:'POST', body:expect.stringContaining(`client_id=${platform}`),
  }));
  expect(screen.queryByRole('button', {name:'Done'})).toBeNull();
});

test.each<typeof Platform.OS>(['ios', 'android'])('%s shows privacy actions only inside the signed-in profile', async platform => {
  jest.replaceProperty(Platform, 'OS', platform);
  await session.accept({accessToken:'access',refreshToken:'refresh',expiresIn:600}, {sub:'traveller',email:'traveller@example.test',name:'Traveller'}, config, platform as 'ios' | 'android');
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined).mockClear();
  await render(<AccessibilityProvider><ProfileSettings /></AccessibilityProvider>);
  expect(screen.queryByRole('link', {name:'Privacy policy'})).toBeNull();
  expect(screen.queryByRole('button', {name:'Delete my account'})).toBeNull();
  await fireEvent.press(screen.getByRole('button', {name:'Profile settings'}));
  await fireEvent.press(screen.getByRole('link', {name:'Privacy policy'}));
  expect(open).toHaveBeenLastCalledWith('https://roamie-api.tesserix.app/privacy');
  await fireEvent.press(screen.getByRole('button', {name:'Delete my account'}));
  expect(screen.getByText('Delete your Kora account?')).toBeTruthy();
  expect(open).toHaveBeenCalledTimes(1);
  await act(async () => { await session.clear(); });
  await waitFor(() => expect(screen.queryByRole('link', {name:'Privacy policy'})).toBeNull());
  expect(screen.queryByRole('button', {name:'Delete my account'})).toBeNull();
});

test.each<typeof Platform.OS>(['ios', 'android'])('%s hides account privacy actions from signed-out settings', async platform => {
  jest.replaceProperty(Platform, 'OS', platform);
  await render(<AccessibilityProvider><ProfileSettings /></AccessibilityProvider>);
  await fireEvent.press(screen.getByRole('button', {name:'Profile settings'}));
  expect(screen.queryByRole('button', {name:'Sign out'})).toBeNull();
  expect(screen.queryByRole('header', {name:'Your Kora passport'})).toBeNull();
  expect(screen.queryByRole('link', {name:'Privacy policy'})).toBeNull();
  expect(screen.queryByRole('button', {name:'Delete my account'})).toBeNull();
});

test('profile shows the traveller avatar and saves a new choice to the account', async () => {
  await session.accept({accessToken:'access',refreshToken:'refresh',expiresIn:600}, {sub:'traveller',email:'traveller@example.test',name:'Traveller',picture:'https://lh3.googleusercontent.com/a/photo'}, config, 'ios');
  await render(<AccessibilityProvider><ProfileSettings /></AccessibilityProvider>);
  expect(screen.getByTestId('avatar').props.source).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', {name:'Profile settings'}));
  await fireEvent.press(screen.getByRole('button', {name:'Change avatar'}));
  for (const {label} of AVATARS) expect(screen.getByRole('radio', {name:label})).toBeTruthy();
  await fireEvent.press(screen.getByRole('radio', {name:'Red panda'}));
  await waitFor(() => expect(session.current()?.avatar).toBe('red-panda'));
  const [url, init] = (global.fetch as jest.Mock).mock.calls.at(-1) as [string, RequestInit];
  expect(url).toMatch(/\/v1\/auth\/avatar$/);
  expect(init.method).toBe('PUT');
  expect(JSON.parse(String(init.body))).toEqual({avatar:'red-panda'});
});
