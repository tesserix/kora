import type { AuthConfig } from './auth-client';

const origin = 'https://login-roamie.tesserix.app';
const developmentPool = 'ap-south-1_VLy4QDVv9';

export function trustedProductionLogin(config: AuthConfig, pinnedIssuer: string | undefined): boolean {
  return !!pinnedIssuer
    && /^https:\/\/cognito-idp\.ap-south-1\.amazonaws\.com\/ap-south-1_[A-Za-z0-9]+$/.test(pinnedIssuer)
    && !pinnedIssuer.endsWith('/' + developmentPool)
    && config.provider === 'cognito'
    && config.issuer === pinnedIssuer
    && config.authorizationEndpoint === origin + '/oauth2/authorize'
    && config.tokenEndpoint === origin + '/oauth2/token'
    && config.providers?.google === 'Google'
    && config.providers.apple === 'SignInWithApple'
    && !!config.clientIds?.ios && !!config.clientIds.android
    && config.clientIds.ios !== config.clientIds.android;
}

export function productionLogin(): AuthConfig {
  const issuer = process.env.EXPO_PUBLIC_COGNITO_ISSUER;
  const config: AuthConfig = {
    issuer: issuer ?? '',
    provider: 'cognito',
    authorizationEndpoint: origin + '/oauth2/authorize',
    tokenEndpoint: origin + '/oauth2/token',
    clientIds: {
      ios: process.env.EXPO_PUBLIC_COGNITO_IOS_CLIENT_ID ?? '',
      android: process.env.EXPO_PUBLIC_COGNITO_ANDROID_CLIENT_ID ?? '',
    },
    providers: { google: 'Google', apple: 'SignInWithApple' },
  };
  if (!trustedProductionLogin(config, issuer)) {
    throw new Error('Sign-in is not configured yet. Please try again later.');
  }
  return config;
}
