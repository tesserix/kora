import { apiRequest, ApiError } from './trip-api';
import type { Trip } from './trips';

/** The server's copy of a trip, notes and wallet. The phone keeps working offline and syncs when it can. */
export type RemoteTrip = { tripId: string; revision: string; deleted: boolean; updatedAt: string; trip: Trip | null };
export type RemoteNote = { id: string; day: number; text: string; writtenAt: string; deleted: boolean };
export type RemoteWallet = { revision: string; updatedAt: string; wallet: unknown };

const TIMEOUT = 20000;
const json = <T,>(res: Response) => res.json() as Promise<T>;
const enc = encodeURIComponent;

export const listRemoteTrips = (signal?: AbortSignal) =>
  apiRequest<{ trips: RemoteTrip[] }>('/v1/journeys/trips', undefined, json, TIMEOUT, signal, 'GET').then(r => r.trips);
export const putRemoteTrip = (trip: Trip, expectedRevision?: string, signal?: AbortSignal) =>
  apiRequest<RemoteTrip>(`/v1/journeys/trips/${enc(trip.id)}`, { expectedRevision: expectedRevision ?? null, trip }, json, TIMEOUT, signal, 'PUT');
export const deleteRemoteTrip = (id: string, revision: string, signal?: AbortSignal) =>
  apiRequest<RemoteTrip>(`/v1/journeys/trips/${enc(id)}?revision=${enc(revision)}`, undefined, json, TIMEOUT, signal, 'DELETE');

export const listRemoteNotes = (tripId: string, signal?: AbortSignal) =>
  apiRequest<{ notes: RemoteNote[] }>(`/v1/journeys/trips/${enc(tripId)}/notes`, undefined, json, TIMEOUT, signal, 'GET').then(r => r.notes);
export const putRemoteNote = (tripId: string, note: { id: string; day: number; text: string; writtenAt: string }, signal?: AbortSignal) =>
  apiRequest<RemoteNote>(`/v1/journeys/trips/${enc(tripId)}/notes/${enc(note.id)}`, { day: note.day, text: note.text, writtenAt: note.writtenAt }, json, TIMEOUT, signal, 'PUT');

export async function getRemoteWallet(signal?: AbortSignal): Promise<RemoteWallet | null> {
  try { return await apiRequest<RemoteWallet>('/v1/journeys/wallet', undefined, json, TIMEOUT, signal, 'GET'); }
  catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
}
export const putRemoteWallet = (wallet: unknown, expectedRevision?: string, signal?: AbortSignal) =>
  apiRequest<RemoteWallet>('/v1/journeys/wallet', { expectedRevision: expectedRevision ?? null, wallet }, json, TIMEOUT, signal, 'PUT');

export const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409;

/** Random v4-style id for notes; uniqueness, not secrecy, is what matters here. */
export function newSyncId(): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  hex[12] = '4'; hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
export const isSyncId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

// ---------- Trip merge ----------

/** What the phone remembers about each trip's server copy. */
export type TripMeta = Record<string, { revision?: string; dirty?: boolean; deleted?: boolean }>;
export type TripPlan = { trips: Trip[]; meta: TripMeta; push: { trip: Trip; expected?: string }[]; remove: { id: string; revision: string }[] };

const time = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/**
 * Merge the server's trips into the phone's. Unchanged local trips follow the
 * server; trips edited on this phone are pushed. When both changed, the newer
 * edit wins. A delete on either side removes the trip everywhere.
 */
export function planTripSync(local: Trip[], meta: TripMeta, remote: RemoteTrip[]): TripPlan {
  const trips = new Map(local.map(t => [t.id, t]));
  const next: TripMeta = { ...meta };
  const push: TripPlan['push'] = [], remove: TripPlan['remove'] = [];
  const seen = new Set<string>();
  for (const r of remote) {
    seen.add(r.tripId);
    const m = meta[r.tripId], mine = trips.get(r.tripId);
    if (m?.deleted) {
      // Deleted here: delete on the server unless it is already gone.
      if (r.deleted) delete next[r.tripId]; else remove.push({ id: r.tripId, revision: r.revision });
      continue;
    }
    if (r.deleted) { trips.delete(r.tripId); delete next[r.tripId]; continue; }
    if (m?.dirty && mine) {
      if (m.revision === r.revision || time(mine.updatedAt) >= time(r.updatedAt)) push.push({ trip: mine, expected: r.revision });
      else { trips.set(r.tripId, r.trip!); next[r.tripId] = { revision: r.revision }; }
      continue;
    }
    if (r.trip) trips.set(r.tripId, r.trip);
    next[r.tripId] = { revision: r.revision };
  }
  for (const t of trips.values()) {
    if (seen.has(t.id)) continue;
    const m = meta[t.id];
    // Known to the server before but gone now (another phone's history was reset): offer it again.
    push.push({ trip: t, expected: undefined });
    next[t.id] = { ...m, revision: undefined, dirty: true };
  }
  for (const [id, m] of Object.entries(meta)) if (m.deleted && !seen.has(id)) delete next[id];
  const order = new Map(local.map((t, i) => [t.id, i]));
  const merged = [...trips.values()].sort((a, b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1) || time(b.updatedAt) - time(a.updatedAt));
  return { trips: merged, meta: next, push, remove };
}

// ---------- Wallet merge ----------

export type WalletDoc<P, E extends { id: string }> = { profile: P | null; expenses: E[] };
export type WalletMeta = { revision?: string; dirty?: boolean; removed?: string[] };

/** Combine two wallets: the phone's profile if it changed it, every expense from both, minus ones removed here. */
export function mergeWallet<P, E extends { id: string; at: string }>(mine: WalletDoc<P, E>, theirs: WalletDoc<P, E>, meta: WalletMeta, mineChanged: boolean): WalletDoc<P, E> {
  const removed = new Set(meta.removed ?? []);
  const byId = new Map<string, E>();
  for (const e of [...(theirs.expenses ?? []), ...mine.expenses]) if (!removed.has(e.id)) byId.set(e.id, e);
  return {
    profile: mineChanged ? mine.profile ?? theirs.profile : theirs.profile ?? mine.profile,
    expenses: [...byId.values()].sort((a, b) => b.at.localeCompare(a.at)),
  };
}
