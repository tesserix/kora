import '../../../test/development-auth';
import { afterEach, expect, jest, test } from '@jest/globals';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import * as AuthSession from 'expo-auth-session';
import SignIn from '../../components/sign-in';
import { AuthProvider } from '../auth';
import { session } from '../auth-client';
jest.mock('@react-native-async-storage/async-storage',()=>({getItem:jest.fn(async()=>null),setItem:jest.fn(async()=>{})}));
jest.mock('expo-secure-store',()=>({getItemAsync:jest.fn(async()=>null),deleteItemAsync:jest.fn(async()=>{}),setItemAsync:jest.fn(async()=>{})}));
jest.mock('expo-web-browser',()=>({maybeCompleteAuthSession:jest.fn()}));
jest.mock('expo-auth-session',()=>({fetchDiscoveryAsync:jest.fn(async()=>({})),AuthRequest:jest.fn(()=>({state:'state',codeVerifier:'verifier',makeAuthUrlAsync:jest.fn(async()=>'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize'),promptAsync:jest.fn(async()=>({type:'cancel'}))})),ResponseType:{Code:'code'},Prompt:{Login:'login'}}));
jest.mock('expo-router',()=>({useIsFocused:()=>false}));
jest.mock('react-native-safe-area-context',()=>({useSafeAreaInsets:()=>({top:0,bottom:0,left:0,right:0})}));
jest.mock('@expo/vector-icons/FontAwesome',()=>({__esModule:true,default:()=>null}));
test.each<typeof Platform.OS>(['ios', 'android'])('%s shows only supported social providers',async(platform)=>{
 jest.replaceProperty(Platform,'OS',platform);
 await session.clear();
 global.fetch=jest.fn<typeof fetch>().mockResolvedValue({ok:true,json:async()=>({provider: 'cognito', issuer: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_ziaXoE5Ax', authorizationEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize', tokenEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token',clientIds:{ios:'ios',android:'android'},providers:{google:'Google',apple:'SignInWithApple',facebook:'f'}})} as Response);
 await render(<AuthProvider><SignIn/></AuthProvider>);
 const google=await screen.findByRole('button',{name:'Continue with Google'});
 expect(google.props.accessibilityState.disabled).not.toBe(true);
 expect(screen.queryByRole('button',{name:'Continue with Facebook'})).toBeNull();
 expect(screen.queryByText(/Facebook/)).toBeNull();
 expect(screen.getByText('Google')).toBeTruthy();
 if (platform === 'ios') expect(screen.getByRole('button',{name:'Continue with Apple'})).toBeTruthy();
 else expect(screen.queryByRole('button',{name:'Continue with Apple'})).toBeNull();
 await fireEvent.press(screen.getByRole('button',{name:'Emergency help'}));
 expect(await screen.findByRole('button', {name: 'Back to sign-in'})).toBeTruthy();
});

afterEach(() => { jest.restoreAllMocks(); });
test('offline translator remains reachable when sign-in cannot connect', async () => {
 await session.clear();
 global.fetch = jest.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
 await render(<AuthProvider><SignIn /></AuthProvider>);
 expect(screen.getByRole('button', { name: 'Offline translator' })).toBeTruthy();
});
test.each<typeof Platform.OS>(['ios', 'android'])('%s keeps account privacy actions out of sign-in', async platform => {
 jest.replaceProperty(Platform, 'OS', platform);
 await session.clear();
 global.fetch = jest.fn<typeof fetch>().mockResolvedValue({ok:true,json:async()=>({provider: 'cognito', issuer: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_ziaXoE5Ax', authorizationEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize', tokenEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token',clientIds:{ios:'ios',android:'android'},providers:{google:'Google',apple:'SignInWithApple'}})} as Response);
 await render(<AuthProvider><SignIn /></AuthProvider>);
 await screen.findByRole('button', {name:'Continue with email'});
 expect(screen.queryByRole('link', {name:'Privacy policy'})).toBeNull();
 expect(screen.queryByRole('link', {name:'Delete my account'})).toBeNull();
});
test.each<[typeof Platform.OS, string, string]>([
 ['ios','google','Google'], ['ios','apple','SignInWithApple'], ['android','google','Google'],
])('%s %s selects the provider directly with PKCE and the registered callback',async(platform,provider,id)=>{
 jest.replaceProperty(Platform,'OS',platform);
 await session.clear();
 global.fetch=jest.fn<typeof fetch>().mockResolvedValue({ok:true,json:async()=>({provider: 'cognito', issuer: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_ziaXoE5Ax', authorizationEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize', tokenEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token',clientIds:{ios:'ios',android:'android'},providers:{google:'Google',apple:'SignInWithApple',facebook:'f'}})} as Response);
 await render(<AuthProvider><SignIn/></AuthProvider>);
 await fireEvent.press(await screen.findByRole('button',{name:'Continue with '+provider[0].toUpperCase()+provider.slice(1)}));
 const request=jest.mocked(AuthSession.AuthRequest).mock.results.at(-1)?.value as {promptAsync:ReturnType<typeof jest.fn>};
 expect(request.promptAsync).toHaveBeenCalledWith(expect.objectContaining({authorizationEndpoint:'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize',tokenEndpoint:'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token'}),{url:'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize'});
 expect(AuthSession.AuthRequest).toHaveBeenCalledWith(expect.objectContaining({clientId:platform,usePKCE:true,redirectUri:'kora:/auth/callback',responseType:'code',scopes:['openid','email','profile'],extraParams:{identity_provider:id}}));
 const options=jest.mocked(AuthSession.AuthRequest).mock.calls.at(-1)?.[0];
 expect(options?.prompt).toBeUndefined();
});

test('offline communication cards remain available when sign-in cannot connect', async () => {
 await session.clear();
 global.fetch = jest.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
 await render(<AuthProvider><SignIn/></AuthProvider>);
 await fireEvent.press(await screen.findByRole('button', {name:'Communication cards'}));
 await fireEvent.press(screen.getByRole('button', {name:'Please write your reply'}));
 expect(screen.getByLabelText('Card message in English')).toBeTruthy();
 expect(screen.getByRole('button', {name:'Show message'})).toBeTruthy();
});

test.each<typeof Platform.OS>(['ios', 'android'])('%s supports hosted email and password sign-in with PKCE', async platform => {
 jest.replaceProperty(Platform, 'OS', platform);
 await session.clear();
 global.fetch = jest.fn<typeof fetch>().mockResolvedValue({ok:true,json:async()=>({provider: 'cognito', issuer: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_ziaXoE5Ax', authorizationEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/authorize', tokenEndpoint: 'https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/token',clientIds:{ios:'ios',android:'android'},providers:{google:'Google',apple:'SignInWithApple'}})} as Response);
 await render(<AuthProvider><SignIn/></AuthProvider>);
 const email = await screen.findByRole('button', {name:'Continue with email'});
 await waitFor(() => expect(email.props.accessibilityState?.disabled).not.toBe(true));
 await fireEvent.press(email);
 const options = jest.mocked(AuthSession.AuthRequest).mock.calls.at(-1)?.[0];
 expect(options).toMatchObject({clientId:platform,usePKCE:true,redirectUri:'kora:/auth/callback',responseType:'code'});
 expect(options?.scopes).toEqual(['openid','email','profile']);
 expect(options?.extraParams).toBeUndefined();
 expect(options?.prompt).toBe('login');
});
