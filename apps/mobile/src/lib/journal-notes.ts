import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';
import { isSyncId, listRemoteNotes, newSyncId, putRemoteNote, type RemoteNote } from './journey-sync';

/** `synced` is false until the server has the note. */
export type JournalNote = { id: string; text: string; at: number; synced?: boolean };
type Notes = Record<string, JournalNote[]>;

const key = (account: string) => `roamie.journal.notes.v1.${encodeURIComponent(account)}`;
const page = (tripId: string, day: number) => `${tripId}:${day}`;
export const NOTE_LIMIT = 500;

function parse(raw: string | null): Notes {
  const data: unknown = raw ? JSON.parse(raw) : {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid saved notes');
  return data as Notes;
}

// One write at a time, so a sync and a new note never overwrite each other.
let queue = Promise.resolve();
function update(account: string, change: (all: Notes) => Notes): Promise<Notes> {
  const run = queue.then(async () => {
    const next = change(parse(await AsyncStorage.getItem(key(account))));
    await AsyncStorage.setItem(key(account), JSON.stringify(next));
    return next;
  });
  queue = run.then(() => {}, () => {});
  return run;
}

/** The server's notes for a trip, laid out by page, plus any this phone hasn't sent yet. */
export function mergeNotes(all: Notes, tripId: string, remote: RemoteNote[]): Notes {
  const next: Notes = {};
  for (const [k, v] of Object.entries(all)) if (!k.startsWith(`${tripId}:`)) next[k] = v;
  const gone = new Set(remote.filter(n => n.deleted).map(n => n.id));
  for (const n of remote) if (!n.deleted) (next[page(tripId, n.day)] ??= []).push({ id: n.id, text: n.text, at: Date.parse(n.writtenAt), synced: true });
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(`${tripId}:`)) continue;
    for (const n of v) if (!n.synced && !gone.has(n.id) && !(next[k] ?? []).some(x => x.id === n.id)) (next[k] ??= []).push(n);
  }
  for (const k of Object.keys(next)) if (k.startsWith(`${tripId}:`)) next[k].sort((a, b) => a.at - b.at);
  return next;
}

/** Sends a trip's unsent notes, then takes the server's copy. Works offline: on failure the notes simply wait. */
export async function syncTripNotes(account: string, tripId: string): Promise<Notes> {
  const all = parse(await AsyncStorage.getItem(key(account)));
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(`${tripId}:`)) continue;
    const day = Number(k.slice(tripId.length + 1));
    for (const n of v) {
      if (n.synced) continue;
      // Notes from before sync had short local ids; give them a server id once.
      const id = isSyncId(n.id) ? n.id : newSyncId();
      if (id !== n.id) await update(account, a => ({ ...a, [k]: (a[k] ?? []).map(x => (x.id === n.id ? { ...x, id } : x)) }));
      await putRemoteNote(tripId, { id, day, text: n.text, writtenAt: new Date(n.at).toISOString() });
      await update(account, a => ({ ...a, [k]: (a[k] ?? []).map(x => (x.id === id ? { ...x, synced: true } : x)) }));
    }
  }
  const remote = await listRemoteNotes(tripId);
  return update(account, a => mergeNotes(a, tripId, remote));
}

/** Notes written on a trip day's journal page. Saved on the phone first, then synced. */
export function useDayNotes(account: string, tripId: string, day: number) {
  const [notes, setNotes] = useState<JournalNote[]>([]);
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(key(account)).then(raw => { if (live) setNotes(parse(raw)[page(tripId, day)] ?? []); }).catch(() => {});
    if (tripId) syncTripNotes(account, tripId).then(all => { if (live) setNotes(all[page(tripId, day)] ?? []); }).catch(() => {});
    return () => { live = false; };
  }, [account, tripId, day]);
  const add = useCallback(async (text: string) => {
    const clean = text.trim();
    if (!clean) throw new Error('Write something first.');
    if (clean.length > NOTE_LIMIT) throw new Error(`Keep a note under ${NOTE_LIMIT} characters.`);
    const all = await update(account, a => ({ ...a, [page(tripId, day)]: [...(a[page(tripId, day)] ?? []), { id: newSyncId(), text: clean, at: Date.now(), synced: false }] }));
    setNotes(all[page(tripId, day)]);
    syncTripNotes(account, tripId).then(synced => setNotes(synced[page(tripId, day)] ?? [])).catch(() => {});
  }, [account, tripId, day]);
  return { notes, add };
}

/** Every note in a trip, by day index. */
export function useTripNotes(account: string, tripId: string) {
  const [notes, setNotes] = useState<Record<number, JournalNote[]>>({});
  useEffect(() => {
    let live = true;
    const show = (all: Notes) => {
      if (!live) return;
      const out: Record<number, JournalNote[]> = {};
      for (const [k, v] of Object.entries(all)) if (k.startsWith(`${tripId}:`)) out[Number(k.slice(tripId.length + 1))] = v;
      setNotes(out);
    };
    AsyncStorage.getItem(key(account)).then(raw => show(parse(raw))).catch(() => {});
    if (tripId) syncTripNotes(account, tripId).then(show).catch(() => {});
    return () => { live = false; };
  }, [account, tripId]);
  return notes;
}
