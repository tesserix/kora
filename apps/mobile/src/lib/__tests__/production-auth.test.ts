import { loadAuthConfig } from '../auth-client';
import { expect, test } from '@jest/globals';
import { trustedProductionLogin } from '../production-auth';

const issuer = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_Example01';
const hostedOrigin = 'https://login-roamie.tesserix.app';
const config = {
  issuer,
  provider: 'cognito' as const,
  authorizationEndpoint: hostedOrigin + '/oauth2/authorize',
  tokenEndpoint: hostedOrigin + '/oauth2/token',
  clientIds: { ios: 'ios', android: 'android' },
  providers: { google: 'Google', apple: 'SignInWithApple' },
};

test('production sign-in binds both native clients and providers to the pinned Mumbai pool', () => {
  expect(trustedProductionLogin(config, issuer)).toBe(true);
  expect(trustedProductionLogin(config, undefined)).toBe(false);
  for (const invalid of [
    { ...config, providers: { google: 'Google' } },
    { ...config, tokenEndpoint: 'https://wrong.example/oauth2/token' },
    { ...config, clientIds: { ios: 'ios', android: 'ios' } },
    { ...config, issuer: issuer.replace('Example01','VLy4QDVv9') },
    { ...config, issuer: issuer.replaceAll('ap-south-1','ap-southeast-2') },
  ]) expect(trustedProductionLogin(invalid, invalid.issuer)).toBe(false);
});

test('production sign-in keeps Apple enabled even with a stale Google preview flag', async () => {
  const original = global.fetch;
  const names = ['EXPO_PUBLIC_COGNITO_ISSUER', 'EXPO_PUBLIC_COGNITO_IOS_CLIENT_ID', 'EXPO_PUBLIC_COGNITO_ANDROID_CLIENT_ID', 'EXPO_PUBLIC_GOOGLE_PREVIEW'];
  const originalValues = names.map(name => process.env[name]);
  try {
    global.fetch = async () => { throw new Error('No anonymous API requests'); };
    Object.assign(process.env, { EXPO_PUBLIC_COGNITO_ISSUER: issuer,
      EXPO_PUBLIC_COGNITO_IOS_CLIENT_ID: 'ios', EXPO_PUBLIC_COGNITO_ANDROID_CLIENT_ID: 'android',
      EXPO_PUBLIC_GOOGLE_PREVIEW: 'true' });
    await expect(loadAuthConfig()).resolves.toEqual(config);
    delete process.env.EXPO_PUBLIC_GOOGLE_PREVIEW;
    await expect(loadAuthConfig()).resolves.toEqual(config);
    delete process.env.EXPO_PUBLIC_COGNITO_ISSUER;
    await expect(loadAuthConfig()).rejects.toThrow('Sign-in is not configured');
  } finally {
    global.fetch = original;
    names.forEach((name, i) => {
      if (originalValues[i] === undefined) delete process.env[name];
      else process.env[name] = originalValues[i];
    });
  }
});
