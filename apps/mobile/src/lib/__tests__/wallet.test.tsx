import { expect, jest, test } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import Wallet from '../../app/wallet';
import { accountStorageKey, StoreProvider, useStore } from '../store';

import { trackEvent } from '../analytics';
jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(), setItem: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({}) }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: false })),
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock('../api', () => ({ ApiError: class extends Error {}, fxRates: async () => { throw Error('Offline'); } }));
jest.mock('../trip-store', () => ({ useTrips: () => ({ trips: [], accountId: 'traveller' }) }));
jest.mock('../../components/group-budget', () => ({ GroupBudget: () => null }));
jest.mock('../sign-out', () => ({}));
jest.mock('../../components/profile-settings', () => ({ ProfileSettings: () => null }));
jest.mock('../budget-nudge', () => ({}));
jest.mock('../analytics', () => ({ trackEvent: jest.fn() }));

function LoadedWallet() {
  return useStore().ready ? <Wallet /> : null;
}

test('Budget keeps previous purchases and saves manual expenses offline without offering automatic capture', async () => {
  const key = accountStorageKey('traveller');
  const legacy = { id: 'card:1', note: 'Hotel', amountMinor: 1000, homeMinor: 1000, currency: 'AUD', category: 'stay', at: '2026-10-01T12:00:00Z' };
  let data = JSON.stringify({ profile: { homeCurrency: 'AUD', budgetMinor: 100000, language: 'en' }, cardPaymentIds: ['1'], expenses: [legacy] });
  jest.mocked(AsyncStorage.getItem).mockImplementation(async k => k === key ? data : null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (k, value) => { if (k === key) data = value; });
  const app = <StoreProvider accountId="traveller"><LoadedWallet /></StoreProvider>;
  const view = await render(app);
  expect(await screen.findByText(/Hotel/)).toBeTruthy();
  expect(screen.queryByText(/Apple Pay/i)).toBeNull();
   expect(screen.getByText('Scan receipt')).toBeTruthy();
  expect(screen.getByText('Import card')).toBeTruthy();
  await fireEvent.press(screen.getByText('Add expense'));
  const save = () => fireEvent.press(screen.getAllByText('Add expense').at(-1)!);
  await save();
  expect(screen.getByText(/Enter an amount/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Amount'), '12.50');
  await fireEvent.changeText(screen.getByLabelText('Note'), 'Train');
  await save();
  await waitFor(() => expect(JSON.parse(data).expenses).toEqual([
    expect.objectContaining({ note: 'Train', homeMinor: 1250, currency: 'AUD' }), legacy,
  ]));
  expect(jest.mocked(trackEvent).mock.calls).toEqual([['expense_added', { category: 'food', currency: 'AUD' }]]);
  await view.unmount();
  await render(app);
  expect(await screen.findByText(/Train/)).toBeTruthy();
  expect(screen.getByText(/Hotel/)).toBeTruthy();
});

test('when camera access is denied and the library fails, manual entry stays available without retrying the picker', async () => {
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockRejectedValue(new Error('Unavailable'));
  jest.mocked(AsyncStorage.getItem).mockResolvedValue(JSON.stringify({
    profile: { homeCurrency: 'AUD', budgetMinor: 0, language: 'en' }, expenses: [],
  }));
  jest.mocked(AsyncStorage.setItem).mockResolvedValue();
  await render(<StoreProvider accountId="offline"><LoadedWallet /></StoreProvider>);
  await fireEvent.press(await screen.findByText('Scan receipt'));
  expect(await screen.findByText(/enter the expense manually/i)).toBeTruthy();
  expect(screen.getByLabelText('Amount')).toBeTruthy();
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
});
