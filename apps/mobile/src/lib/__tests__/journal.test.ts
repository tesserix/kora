import { expect, test } from '@jest/globals';
import { createTrip, type Trip } from '../trips';
import { daysUntil, earnedStamps, homeTrip, stampDate, todayIndex, tripCities, tripPhase } from '../journal';

const place = (label: string, code = 'JP') => ({ placeId: label, name: label, label: `${label}, Japan`, countryCode: code, country: 'Japan' });
const japan = (): Trip => createTrip({ title: 'Japan', destination: 'Tokyo', startDate: '2027-04-02', endDate: '2027-04-07', currency: 'JPY', budgetMinor: 0, travellers: 3, diet: 'none', interests: '',
  stays: [{ destination: place('Tokyo'), days: 3 }, { destination: place('Kyoto'), days: 2 }, { destination: place('Osaka'), days: 1 }] });

test('cities keep visiting order and day ranges', () => {
  expect(tripCities(japan())).toEqual([{ name: 'Tokyo', label: 'Tokyo, Japan', first: 0, last: 2 }, { name: 'Kyoto', label: 'Kyoto, Japan', first: 3, last: 4 }, { name: 'Osaka', label: 'Osaka, Japan', first: 5, last: 5 }]);
});

test('phase, today and countdown follow the calendar', () => {
  const trip = japan();
  expect(tripPhase(trip, '2027-04-01')).toBe('before');
  expect(daysUntil(trip, '2027-03-21')).toBe(12);
  expect(tripPhase(trip, '2027-04-05')).toBe('during');
  expect(todayIndex(trip, '2027-04-05')).toBe(3);
  expect(tripPhase(trip, '2027-04-08')).toBe('after');
});

test('a city is stamped once its first day starts, once per trip', () => {
  const trip = japan();
  expect(earnedStamps([trip], '2027-04-01')).toEqual([]);
  expect(earnedStamps([trip], '2027-04-05').map(s => s.city)).toEqual(['Tokyo', 'Kyoto']);
  expect(stampDate('2027-04-05')).toBe('5 APR');
});

test('home shows the current trip, else the next, else the latest finished', () => {
  const now = japan(), later = { ...japan(), id: 'later', startDate: '2027-06-01', endDate: '2027-06-06' }, old = { ...japan(), id: 'old', startDate: '2026-01-01', endDate: '2026-01-06' };
  expect(homeTrip([later, now, old], '2027-04-03')?.id).toBe(now.id);
  expect(homeTrip([later, old], '2027-04-03')?.id).toBe('later');
  expect(homeTrip([old], '2027-04-03')?.id).toBe('old');
  expect(homeTrip([], '2027-04-03')).toBeUndefined();
});

test('cities carry their stay coordinates when the place has them', () => {
  const trip = japan();
  trip.stays![1].destination.latitude = 35.01; trip.stays![1].destination.longitude = 135.77;
  const cities = tripCities(trip);
  expect(cities[1].coords).toEqual({ latitude: 35.01, longitude: 135.77 });
  expect(cities[0].coords).toBeUndefined();
});
