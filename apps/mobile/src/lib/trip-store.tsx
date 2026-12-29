import { trackEvent } from './analytics';
import { restoreChosenPlan } from './trip-manager';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { tripStorageKey, createTrip, updateStop, type Trip } from './trips';
import { deleteRemoteTrip, isConflict, listRemoteTrips, planTripSync, putRemoteTrip, type TripMeta } from './journey-sync';

export const TRIP_LIMIT = 50;
export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline';
type TripStore = { trips: Trip[]; ready: boolean; error: string | null; save: (trip: Trip) => Promise<void>; remove: (id: string) => Promise<void>; reload: () => void; accountId: string; sync: () => Promise<void>; syncStatus: SyncStatus };
const Context = createContext<TripStore | null>(null);
export const tripSyncKey = (accountId: string) => `roamie.trips.sync.v1.${encodeURIComponent(accountId)}`;

function check(data: unknown): Trip[] {
  if (!Array.isArray(data) || data.length > TRIP_LIMIT || data.some(t => !t || typeof t.id !== 'string' || !Array.isArray(t.days) || !Array.isArray(t.photos))) throw new Error('Invalid saved trips');
  for (const trip of data) {
    const blank = createTrip(trip);
    if (trip.managerPlan) trip.managerPlan = restoreChosenPlan(trip.managerPlan, trip);
    if (typeof trip.notice !== 'string' || typeof trip.updatedAt !== 'string' || trip.days.length !== blank.days.length || trip.photos.length > 15) throw new Error('Invalid saved trip');
    for (const [index, day] of trip.days.entries()) {
      if (day.date !== blank.days[index].date || !Array.isArray(day.stops)) throw new Error('Invalid saved day');
      let checked = blank;
      for (const stop of day.stops) {
        if (typeof stop.id !== 'string' || !Array.isArray(stop.transport) || !['sight', 'lunch', 'dinner'].includes(stop.kind)) throw new Error('Invalid saved stop');
        checked = updateStop(checked, index, stop);
      }
    }
    if (trip.photos.some((photo: Trip['photos'][number]) => !photo || typeof photo.id !== 'string' || typeof photo.uri !== 'string' || typeof photo.caption !== 'string' || !Number.isFinite(photo.creationTime) || !(photo.width > 0 && photo.height > 0))) throw new Error('Invalid saved photo');
  }
  return data;
}

/** Drops server trips this phone cannot read, so one bad copy never blocks the rest. */
function readable(trips: Trip[]): Trip[] {
  return trips.filter(t => { try { check([t]); return true; } catch { return false; } });
}

export function TripsProvider({ children, accountId, sync: syncEnabled = false }: { children: ReactNode; accountId: string; sync?: boolean }) {
  const [trips, setTrips] = useState<Trip[]>([]), [ready, setReady] = useState(false), [error, setError] = useState<string | null>(null), [attempt, setAttempt] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');
  const current = useRef<Trip[]>([]), meta = useRef<TripMeta>({}), writes = useRef(Promise.resolve()), loaded = useRef(false), syncing = useRef<Promise<void> | null>(null);
  const key = tripStorageKey(accountId), metaKey = tripSyncKey(accountId);
  useEffect(() => {
    let live = true;
    Promise.all([AsyncStorage.getItem(key), AsyncStorage.getItem(metaKey)]).then(([raw, rawMeta]) => {
      const data = check(raw ? JSON.parse(raw) : []);
      const saved: unknown = rawMeta ? JSON.parse(rawMeta) : {};
      if (live) { current.current = data; meta.current = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as TripMeta : {}; loaded.current = true; setTrips(data); setReady(true); setError(null); }
    }).catch(() => { if (live) setError('We could not open your saved trips. Retry without changing them.'); });
    return () => { live = false; loaded.current = false; };
  }, [key, metaKey, attempt]);

  function change(update: (items: Trip[], m: TripMeta) => [Trip[], TripMeta]) {
    const operation = writes.current.then(async () => {
      if (!loaded.current) throw new Error('Wait for your trips to load.');
      const [next, nextMeta] = update(current.current, meta.current);
      if (next.length > TRIP_LIMIT) throw new Error(`You can keep ${TRIP_LIMIT} trips.`);
      await AsyncStorage.setItem(key, JSON.stringify(next));
      await AsyncStorage.setItem(metaKey, JSON.stringify(nextMeta));
      current.current = next; meta.current = nextMeta; setTrips(next);
    });
    writes.current = operation.catch(() => {});
    return operation;
  }

  const sync = useCallback(() => {
    if (syncing.current) return syncing.current;
    const run = (async () => {
      if (!loaded.current) return;
      setSyncStatus('syncing');
      try {
        const remote = (await listRemoteTrips())
          .map(r => (r.trip ? { ...r, trip: readable([r.trip])[0] ?? null } : r))
          .filter(r => r.deleted || r.trip);
        // Plan inside the write queue, so edits made while the list loaded are kept.
        let plan = planTripSync([], {}, []);
        await change((items, m) => { plan = planTripSync(items, m, remote); return [plan.trips, plan.meta]; });
        for (const { trip, expected } of plan.push) {
          try {
            const saved = await putRemoteTrip(trip, expected);
            await change((items, m) => [items, { ...m, [trip.id]: { revision: saved.revision, dirty: items.find(t => t.id === trip.id)?.updatedAt !== trip.updatedAt } }]);
          } catch (e) { if (!isConflict(e)) throw e; }
        }
        for (const { id, revision } of plan.remove) {
          try { await deleteRemoteTrip(id, revision); } catch (e) { if (!isConflict(e)) throw e; }
          await change((items, m) => { const next = { ...m }; delete next[id]; return [items, next]; });
        }
        setSyncStatus('synced');
      } catch { setSyncStatus('offline'); }
    })();
    syncing.current = run.finally(() => { syncing.current = null; });
    return syncing.current;
  }, [key, metaKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync when the trips open and whenever the app comes back to the front.
  useEffect(() => {
    if (!ready || !syncEnabled) return;
    void sync();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') void sync(); });
    return () => listener.remove();
  }, [ready, sync, syncEnabled]);

  async function save(trip: Trip) {
    const created = !current.current.some(t => t.id === trip.id);
    await change((items, m) => [[trip, ...items.filter(t => t.id !== trip.id)], { ...m, [trip.id]: { ...m[trip.id], dirty: true } }]);
    if (created) trackEvent('trip_created');
    if (syncEnabled) void sync();
  }
  async function remove(id: string) {
    await change((items, m) => {
      const next = { ...m };
      if (m[id]?.revision) next[id] = { revision: m[id].revision, deleted: true, dirty: true }; else delete next[id];
      return [items.filter(t => t.id !== id), next];
    });
    if (syncEnabled) void sync();
  }
  return <Context.Provider value={{ trips, ready, error, accountId, reload: () => setAttempt(n => n + 1), save, remove, sync, syncStatus }}>{children}</Context.Provider>;
}
export function useTrips() { const value = useContext(Context); if (!value) throw new Error('TripsProvider is required'); return value; }
