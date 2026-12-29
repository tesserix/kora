import { expect, jest, test, beforeEach } from '@jest/globals';
import { Alert, Linking } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { PrivacyLinks } from '../../components/privacy-links';
import { fetch } from 'expo/fetch';

jest.mock('@react-native-async-storage/async-storage', () => ({getItem:jest.fn(async()=>null),setItem:jest.fn(async()=>{})}));
jest.mock('expo/fetch', () => ({fetch:jest.fn()}));
jest.mock('../auth-client', () => ({API_BASE:'https://roamie-api.tesserix.app',session:{current:()=>({sub:'alice'}),revision:()=>1,accessToken:async()=>'token'}}));

const mockClearAll = jest.fn(async () => {}), mockSignOut = jest.fn(async () => {});
jest.mock('../store', () => ({useStore:()=>({clearAll:mockClearAll})}));
jest.mock('../sign-out', () => ({signOut:()=>mockSignOut()}));

const mockAppleCode = jest.fn(async (): Promise<string | undefined> => undefined);
jest.mock('../apple-revocation', () => ({appleDeletionCode:()=>mockAppleCode()}));

beforeEach(() => { mockClearAll.mockClear(); mockSignOut.mockClear();  jest.restoreAllMocks(); jest.mocked(fetch).mockReset(); });
const deleted = () => ({ok:true,status:200,json:async()=>({deleted:true})}) as Awaited<ReturnType<typeof fetch>>;
const scheduled = () => ({ok:true,status:200,json:async()=>({deleted:false,eraseAfter:'2027-01-24T10:00:00Z'})}) as Awaited<ReturnType<typeof fetch>>;
// Presses the confirming button of the next system dialog.
const agree = () => jest.spyOn(Alert, 'alert').mockImplementation((_title, _body, buttons) => { buttons?.find(b => b.style === 'destructive')?.onPress?.(); });
async function choose(option: 'Delete in 30 days' | 'Delete immediately') {
 await fireEvent.press(screen.getByRole('button',{name:'Delete my account'}));
 await fireEvent.press(screen.getByRole('button',{name:option}));
}
test('the consequences and the way back are explained before anything happens', async () => {
 await render(<PrivacyLinks />);
 await fireEvent.press(screen.getByRole('button',{name:'Delete my account'}));
 expect(screen.getByText(/sign in again within 30 days/i)).toBeTruthy();
 expect(screen.getByText(/permanently deleted/i)).toBeTruthy();
 expect(screen.getByText(/sign up again/i)).toBeTruthy();
 expect(fetch).not.toHaveBeenCalled();
});
test('nothing is sent when the final confirmation is cancelled', async () => {
 const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
 await render(<PrivacyLinks />);
 await choose('Delete in 30 days');
 expect(alert).toHaveBeenCalledWith('Delete your account?', expect.stringContaining('30 days'), expect.any(Array));
 expect(fetch).not.toHaveBeenCalled();
});
test('waiting 30 days signs out, names the date and keeps this phone’s trips', async () => {
 const alert = agree();
 jest.mocked(fetch).mockResolvedValue(scheduled());
 await render(<PrivacyLinks />);
 await choose('Delete in 30 days');
 await waitFor(()=>expect(mockSignOut).toHaveBeenCalled());
 expect(mockClearAll).not.toHaveBeenCalled();
 expect(fetch).toHaveBeenCalledWith('https://roamie-api.tesserix.app/v1/auth/account',expect.objectContaining({method:'DELETE',body:JSON.stringify({afterGracePeriod:true}),headers:expect.objectContaining({Authorization:'Bearer token'})}));
 expect(alert).toHaveBeenLastCalledWith('Deletion scheduled', expect.stringContaining('January 2027'));
});
test('immediate deletion clears this phone and says joining again starts empty', async () => {
 const alert = agree();
 jest.mocked(fetch).mockResolvedValue(deleted());
 await render(<PrivacyLinks />);
 await choose('Delete immediately');
 await waitFor(()=>expect(mockSignOut).toHaveBeenCalled());
 expect(mockClearAll).toHaveBeenCalled();
 expect(fetch).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({body:JSON.stringify({afterGracePeriod:false})}));
 expect(alert).toHaveBeenLastCalledWith('Account deleted', expect.stringContaining('sign up again'));
});
test('an Apple code is sent and an unrevoked sign-in is explained', async () => {
 const alert = agree();
 mockAppleCode.mockResolvedValueOnce('one-time');
 jest.mocked(fetch).mockResolvedValue({ok:true,status:200,json:async()=>({deleted:true,appleRevoked:false})} as Awaited<ReturnType<typeof fetch>>);
 await render(<PrivacyLinks />);
 await choose('Delete immediately');
 await waitFor(()=>expect(mockSignOut).toHaveBeenCalled());
 expect(fetch).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({body:JSON.stringify({appleAuthorizationCode:'one-time',afterGracePeriod:false})}));
 expect(alert).toHaveBeenLastCalledWith('Account deleted',expect.stringContaining('Sign in with Apple'));
});
test('a failed link gives a usable support fallback without claiming a deletion happened', async () => {
 jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('unavailable'));
 await render(<PrivacyLinks />);
 await fireEvent.press(screen.getByRole('link', {name:'Privacy policy'}));
 await waitFor(() => expect(screen.getByRole('alert').props.children).toContain('sales@tesserix.app'));
 expect(screen.queryByText('Account deleted')).toBeNull();
});
test('a failed deletion stays retryable and keeps this phone signed in', async () => {
 agree();
 jest.mocked(fetch).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(scheduled());
 await render(<PrivacyLinks />);
 await choose('Delete in 30 days');
 await waitFor(()=>expect(screen.getByRole('alert').props.children).toContain('offline'));
 expect(mockClearAll).not.toHaveBeenCalled();
 expect(mockSignOut).not.toHaveBeenCalled();
 await fireEvent.press(screen.getByRole('button',{name:'Delete in 30 days'}));
 await waitFor(()=>expect(mockSignOut).toHaveBeenCalled());
});
test('keeping an account cancels the confirmation without a request', async () => {
 await render(<PrivacyLinks />);
 await fireEvent.press(screen.getByRole('button',{name:'Delete my account'}));
 await fireEvent.press(screen.getByRole('button',{name:'Keep my account'}));
 expect(screen.queryByText('Delete your Kora account?')).toBeNull();
 expect(fetch).not.toHaveBeenCalled();
});
