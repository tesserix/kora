import React from 'react';
import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Trips from '../../app/trips';
import { TripManager } from '../../components/trip-manager';
import { StoreProvider } from '../store';
import { TripsProvider } from '../trip-store';
import { createTrip, reviseTrip, stopCount, tripStorageKey, updateStop, type Trip } from '../trips';
import { initialPreferences, loadTravelProfile } from '../trip-manager';
import { loadPlanningJob, resumePlanning } from '../planning-jobs';

jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn() }));
jest.mock('expo-media-library', () => ({}));
jest.mock('expo-file-system', () => ({ Paths: { document: 'file:///test' }, Directory: class { uri = 'file:///test'; }, File: class {} }));
jest.mock('expo-video', () => ({ useVideoPlayer: jest.fn(), VideoView: () => null }));
jest.mock('../auth-client', () => ({ API_BASE: 'https://kora.test', session: { subscribe: () => () => {}, current: () => null } }));
jest.mock('../planning-jobs', () => ({ startPlanning: jest.fn(), loadPlanningJob: jest.fn(async () => null), resumePlanning: jest.fn(), cancelPlanning: jest.fn() }));
jest.mock('../trip-manager', () => ({ ...jest.requireActual<typeof import('../trip-manager')>('../trip-manager'), loadTravelProfile: jest.fn() }));

const place = (id: string, name: string) => ({ placeId: id, name, label: `${name}, Odisha, India`, countryCode: 'IN', country: 'India' });
const puri = place('puri', 'Puri'), konark = place('konark', 'Konark');
const year = new Date().getFullYear() + 1;
const request = (stays: { destination: typeof puri; days: number }[], start = `${year}-03-01`) => {
  const total = stays.reduce((sum, stay) => sum + stay.days, 0);
  const end = new Date(Date.parse(`${start}T12:00:00Z`) + (total - 1) * 86400000).toISOString().slice(0, 10);
  return { title: 'Odisha', destination: stays[0].destination.label, startDate: start, endDate: end, currency: 'INR', budgetMinor: 500000, travellers: 2, diet: 'none', interests: '', stays };
};
const stop = (title: string) => ({ id: title, time: '09:00', minutes: 60, kind: 'sight', title, note: '', costMinor: 0, place: null, transport: [] });
const planned = () => {
  let trip = createTrip(request([{ destination: puri, days: 2 }, { destination: konark, days: 1 }]));
  trip = updateStop(trip, 0, stop('Beach'));
  trip = updateStop(trip, 1, stop('Temple'));
  return updateStop(trip, 2, stop('Sun Temple'));
};
const titles = (trip: Trip) => trip.days.map(day => day.stops.map(s => s.title).join());

test('new dates keep the trip identity and every stop on its destination day', () => {
  const original = planned();
  const revised = reviseTrip(original, request([{ destination: puri, days: 2 }, { destination: konark, days: 1 }], `${year}-04-10`));
  expect(revised.id).toBe(original.id);
  expect(revised.days.map(day => day.date)).toEqual([`${year}-04-10`, `${year}-04-11`, `${year}-04-12`]);
  expect(titles(revised)).toEqual(['Beach', 'Temple', 'Sun Temple']);
});

test('stops follow reordered destinations and drop only with the days that are removed', () => {
  const original = planned();
  const revised = reviseTrip(original, request([{ destination: konark, days: 1 }, { destination: puri, days: 1 }]));
  expect(titles(revised)).toEqual(['Sun Temple', 'Beach']);
  expect(stopCount(original) - stopCount(revised)).toBe(1);
});

async function open(trip: Trip) {
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => key === tripStorageKey('traveller') ? JSON.stringify([trip]) : null);
  await render(<StoreProvider accountId="traveller"><TripsProvider accountId="traveller"><Trips /></TripsProvider></StoreProvider>);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open Odisha' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Edit trip details' }));
}

test('traveller corrects the days of a saved trip after confirming what is removed', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => buttons?.at(-1)?.onPress?.());
  await open(planned());
  expect(screen.getByLabelText('Trip name').props.value).toBe('Odisha');
  expect(screen.getByLabelText('Days at destination 1').props.value).toBe('2');
  expect(screen.getByLabelText('Trip budget (optional) · INR').props.value).toBe('5000');
  await fireEvent.changeText(screen.getByLabelText('Days at destination 1'), '1');
  await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
  expect(alert).toHaveBeenCalledWith('Remove 1 planned stop?', expect.any(String), expect.any(Array), { cancelable: false });
  expect(await screen.findByRole('header', { name: 'Odisha' })).toBeTruthy();
  expect(screen.getAllByRole('button', { name: /^Day \d/ })).toHaveLength(2);
  alert.mockRestore();
});

test('cancelling an edit leaves the saved trip alone', async () => {
  await open(planned());
  jest.mocked(AsyncStorage.setItem).mockClear();
  await fireEvent.changeText(screen.getByLabelText('Trip name'), 'Changed');
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('header', { name: 'Odisha' })).toBeTruthy();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
});

test('the planner uses edited trip dates and ignores a job for the old ones', async () => {
  const before = planned();
  const after = reviseTrip(before, request([{ destination: puri, days: 2 }, { destination: konark, days: 1 }], `${year}-04-10`));
  jest.mocked(loadTravelProfile).mockResolvedValueOnce({ trip_id: before.id, revision: 'r1', preferences: { ...initialPreferences(before, 'en'), allergies: ['Peanuts'] } });
  jest.mocked(loadPlanningJob).mockResolvedValueOnce({ id: 'old', profile_revision: 'r1', status: 'completed', attempts: 1, result: null, error_code: null, input: { request: { prompt: 'Old', plan_options: true } } });
  await render(<TripManager trip={after} language="en" choose={async () => {}} />);
  expect(await screen.findByLabelText('Allergies (comma separated)')).toBeTruthy();
  expect(screen.getByLabelText('Allergies (comma separated)').props.value).toBe('Peanuts');
  expect(screen.getByLabelText('Trip spending limit (INR)').props.value).toBe('5000');
  expect(resumePlanning).not.toHaveBeenCalled();
});

test('a currency change never relabels stop costs as the new currency', () => {
  const original = updateStop(planned(), 0, { ...stop('Beach'), costMinor: 25000 });
  const same = reviseTrip(original, request([{ destination: puri, days: 2 }, { destination: konark, days: 1 }]));
  expect(same.days[0].stops[0].costMinor).toBe(25000);
  const revised = reviseTrip(original, { ...request([{ destination: puri, days: 2 }, { destination: konark, days: 1 }]), currency: 'AUD' });
  expect(revised.days[0].stops[0]).toMatchObject({ title: 'Beach', costMinor: 0, costUnknown: true, transport: [] });
});

test('a single destination shows its state on the trip list and the trip', async () => {
  const trip = createTrip(request([{ destination: puri, days: 2 }]));
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => key === tripStorageKey('traveller') ? JSON.stringify([trip]) : null);
  await render(<StoreProvider accountId="traveller"><TripsProvider accountId="traveller"><Trips /></TripsProvider></StoreProvider>);
  expect(await screen.findByText('Puri, Odisha, India')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Open Odisha' }));
  expect(screen.getByText('Puri, Odisha, India')).toBeTruthy();
});
