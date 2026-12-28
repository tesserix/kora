import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';

export type JournalNote = { id: string; text: string; at: number };
type Notes = Record<string, JournalNote[]>;

const key = (account: string) => `roamie.journal.notes.v1.${encodeURIComponent(account)}`;
const page = (tripId: string, day: number) => `${tripId}:${day}`;
export const NOTE_LIMIT = 500;

function parse(raw: string | null): Notes {
  const data: unknown = raw ? JSON.parse(raw) : {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid saved notes');
  return data as Notes;
}

/** Notes written on a trip day's journal page, kept on this phone only. */
export function useDayNotes(account: string, tripId: string, day: number) {
  const [notes, setNotes] = useState<JournalNote[]>([]);
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(key(account)).then(raw => { if (live) setNotes(parse(raw)[page(tripId, day)] ?? []); }).catch(() => {});
    return () => { live = false; };
  }, [account, tripId, day]);
  const add = useCallback(async (text: string) => {
    const clean = text.trim();
    if (!clean) throw new Error('Write something first.');
    if (clean.length > NOTE_LIMIT) throw new Error(`Keep a note under ${NOTE_LIMIT} characters.`);
    const all = parse(await AsyncStorage.getItem(key(account)));
    const next = [...(all[page(tripId, day)] ?? []), { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, text: clean, at: Date.now() }];
    await AsyncStorage.setItem(key(account), JSON.stringify({ ...all, [page(tripId, day)]: next }));
    setNotes(next);
  }, [account, tripId, day]);
  return { notes, add };
}

/** Every note in a trip, by day index. */
export function useTripNotes(account: string, tripId: string) {
  const [notes, setNotes] = useState<Record<number, JournalNote[]>>({});
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(key(account)).then(raw => {
      if (!live) return;
      const all = parse(raw), out: Record<number, JournalNote[]> = {};
      for (const [k, v] of Object.entries(all)) if (k.startsWith(`${tripId}:`)) out[Number(k.slice(tripId.length + 1))] = v;
      setNotes(out);
    }).catch(() => {});
    return () => { live = false; };
  }, [account, tripId]);
  return notes;
}
