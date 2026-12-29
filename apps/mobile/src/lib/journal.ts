import type { MemoryPhoto, Trip } from './trips';

export type Phase = 'before' | 'during' | 'after';
/** `label` is the place label of the city's first day ("Kyoto, Japan"), kept for its country. */
export type City = { name: string; label: string; first: number; last: number; coords?: { latitude: number; longitude: number } };
export type EarnedStamp = { city: string; label: string; date: string; tripId: string };

const cityOf = (label: string) => label.split(',')[0].trim();

export const localDate = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

export function tripPhase(trip: Trip, today: string): Phase {
  if (today < trip.startDate) return 'before';
  return today > trip.endDate ? 'after' : 'during';
}

/** Index of today in the trip, or -1 when today is outside it. */
export const todayIndex = (trip: Trip, today: string) => trip.days.findIndex(day => day.date === today);

export function daysUntil(trip: Trip, today: string): number {
  return Math.round((Date.parse(`${trip.startDate}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
}

/** Cities in visiting order, with the day range spent in each. */
export function tripCities(trip: Trip): City[] {
  const cities: City[] = [];
  trip.days.forEach((day, i) => {
    const label = day.destination ?? trip.destination;
    const name = cityOf(label);
    const last = cities[cities.length - 1];
    if (last && last.name === name) last.last = i;
    else {
      const place = trip.stays?.find(stay => stay.destination.label === label)?.destination;
      const coords = typeof place?.latitude === 'number' && typeof place.longitude === 'number' ? { latitude: place.latitude, longitude: place.longitude } : undefined;
      cities.push(coords ? { name, label, first: i, last: i, coords } : { name, label, first: i, last: i });
    }
  });
  return cities;
}

export const dayRange = (city: City) => city.first === city.last ? `Day ${city.first + 1}` : `Day ${city.first + 1}–${city.last + 1}`;

/** A city is stamped once its first day has begun. One stamp per city per trip. */
export function earnedStamps(trips: Trip[], today: string): EarnedStamp[] {
  return trips.flatMap(trip => tripCities(trip)
    .filter(city => trip.days[city.first].date <= today)
    .map(city => ({ city: city.name, label: city.label, date: trip.days[city.first].date, tripId: trip.id })));
}

/** The trip to show at home: the one happening now, else the next one, else the latest finished one. */
export function homeTrip(trips: Trip[], today: string): Trip | undefined {
  const by = (phase: Phase) => trips.filter(trip => tripPhase(trip, today) === phase);
  const during = by('during'), before = by('before'), after = by('after');
  return during[0]
    ?? before.sort((a, b) => a.startDate.localeCompare(b.startDate))[0]
    ?? after.sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
}

export function dayPhotos(trip: Trip, index: number): MemoryPhoto[] {
  const date = trip.days[index]?.date;
  return date ? trip.photos.filter(photo => localDate(new Date(photo.creationTime)) === date) : [];
}

export const stampDate = (date: string) => {
  const [, m, d] = date.split('-').map(Number);
  return `${d} ${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][m - 1]}`;
};

