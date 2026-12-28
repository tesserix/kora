import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { trackEvent } from './analytics';
import { AppState } from 'react-native';
import { getRemoteWallet, isConflict, mergeWallet, putRemoteWallet, type WalletMeta } from './journey-sync';

export type Diet = 'none' | 'vegetarian' | 'vegan' | 'jain' | 'pescatarian' | 'halal' | 'kosher';

export type Profile = {
  language: string;
  homeCurrency: string;
  budgetMinor: number;
  diet: Diet;
};

export type Expense = {
  id: string;
  amountMinor: number;
  currency: string;
  homeMinor: number;
  category: string;
  note: string;
  at: string;
};


type State = {
  profile: Profile | null;
  expenses: Expense[];
  talkPartner: string | null;
  talkLanguage: string | null;
  talkPair: { mine: string; partner: string } | null;
};

type Store = State & {
  ready: boolean;
  error: string | null;
  retry: () => void;
  saveProfile: (p: Profile) => void;
  addExpense: (e: Omit<Expense, 'id' | 'at'> & { at?: string }) => void;
  removeExpense: (id: string) => void;
  setTalkPartner: (lang: string | null) => void;
  setTalkLanguage: (lang: string | null) => void;
  setTalkPair: (pair: State['talkPair']) => void;
  clearAll: () => Promise<void>;
};

export const accountStorageKey = (accountId: string) => `roamie.v2.auth.tesserix.app.${encodeURIComponent(accountId)}`;
const EMPTY: State = { profile: null, expenses: [], talkPartner: null, talkLanguage: null, talkPair: null };
const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children, accountId, sync: syncEnabled = false }: { children: ReactNode; accountId: string; sync?: boolean }) {
  const key = accountStorageKey(accountId);
  const [state, setState] = useState<State>(EMPTY);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0), [saveAttempt, setSaveAttempt] = useState(0);
  const writes = useRef(Promise.resolve());
  const current = useRef<State>(EMPTY), meta = useRef<WalletMeta>({}), syncing = useRef<Promise<void> | null>(null);
  const [syncTick, setSyncTick] = useState(0);
  useEffect(() => { current.current = state; }, [state]);
  const metaKey = `${key}.sync`;
  const touch = useCallback((removed?: string) => {
    meta.current = { ...meta.current, dirty: true, removed: removed ? [...(meta.current.removed ?? []), removed].slice(-200) : meta.current.removed };
    AsyncStorage.setItem(metaKey, JSON.stringify(meta.current)).catch(() => {});
    setSyncTick(n => n + 1);
  }, [metaKey]);

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(metaKey).then(raw => { const m: unknown = raw ? JSON.parse(raw) : {}; if (m && typeof m === 'object' && !Array.isArray(m)) meta.current = m as WalletMeta; }).catch(() => {});
    AsyncStorage.getItem(key)
      .then(raw => {
        const saved: State = raw ? JSON.parse(raw) : EMPTY;
        if (!saved || !Array.isArray(saved.expenses) || saved.expenses.some(e => !e || typeof e.id !== 'string' || typeof e.note !== 'string') || (saved.profile !== null && (typeof saved.profile !== 'object' || !saved.profile || typeof saved.profile.homeCurrency !== 'string' || typeof saved.profile.language !== 'string' || !Number.isSafeInteger(saved.profile.budgetMinor) || saved.profile.budgetMinor < 0))) throw new Error('Invalid wallet');
        if ([saved.talkLanguage, saved.talkPartner].some(lang => lang != null && (typeof lang !== 'string' || !/^[a-z]{2,3}$/.test(lang)))) throw new Error('Invalid language');
        if (saved.talkPair != null && (typeof saved.talkPair !== 'object' || [saved.talkPair.mine, saved.talkPair.partner].some(lang => typeof lang !== 'string' || !/^[a-z]{2,3}$/.test(lang)) || saved.talkPair.mine === saved.talkPair.partner)) throw new Error('Invalid conversation languages');
        if (mounted) { setState({ ...EMPTY, ...saved }); setReady(true); }
      })
      .catch(() => { if (mounted) setError('We could not open your saved wallet. Your data has not been changed.'); });
    return () => { mounted = false; };
  }, [key, metaKey, attempt]);

  useEffect(() => {
    if (!ready) return;
    let mounted = true;
    const operation = writes.current.then(() => AsyncStorage.setItem(key, JSON.stringify(state)));
    writes.current = operation.catch(() => {});
    operation.then(() => { if (mounted) setError(null); }).catch(() => { if (mounted) setError('Your latest wallet changes have not been saved. Keep Roamie open and try again.'); });
    return () => { mounted = false; };
  }, [ready, state, key, saveAttempt]);

  // Profile and expenses sync with the server; conversation languages stay on this phone.
  const sync = useCallback(() => {
    if (syncing.current) return syncing.current;
    const run = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const remote = await getRemoteWallet();
        const mine = { profile: current.current.profile, expenses: current.current.expenses };
        if (remote && remote.revision === meta.current.revision && !meta.current.dirty) return;
        const theirs = (remote?.wallet ?? { profile: null, expenses: [] }) as typeof mine;
        const merged = remote ? mergeWallet(mine, { profile: theirs.profile ?? null, expenses: Array.isArray(theirs.expenses) ? theirs.expenses : [] }, meta.current, !!meta.current.dirty) : mine;
        if (JSON.stringify(merged) !== JSON.stringify(mine)) setState(s => ({ ...s, ...merged }));
        try {
          const saved = await putRemoteWallet(merged, remote?.revision);
          meta.current = { revision: saved.revision };
          await AsyncStorage.setItem(metaKey, JSON.stringify(meta.current));
          return;
        } catch (e) { if (!isConflict(e)) throw e; }
      }
    })().catch(() => {});
    syncing.current = run.finally(() => { syncing.current = null; });
    return syncing.current;
  }, [metaKey]);

  useEffect(() => {
    if (!ready || !syncEnabled) return;
    const timer = setTimeout(() => { void sync(); }, syncTick ? 1500 : 0);
    return () => clearTimeout(timer);
  }, [ready, sync, syncTick, syncEnabled]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', s => { if (s === 'active') setSyncTick(n => n + 1); });
    return () => listener.remove();
  }, []);

  const retry = useCallback(() => {
    setError(null);
    if (ready) setSaveAttempt(value => value + 1);
    else setAttempt(value => value + 1);
  }, [ready]);

  const saveProfile = useCallback((profile: Profile) => { setState((s) => ({ ...s, profile })); touch(); }, [touch]);
  const addExpense = useCallback(
    (e: Omit<Expense, 'id' | 'at'> & { at?: string }) => {
      trackEvent('expense_added', { category: e.category, currency: e.currency });
      setState((s) => ({
        ...s,
        expenses: [{ ...e, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: e.at ?? new Date().toISOString() }, ...s.expenses],
      }));
      touch();
    },
    [touch],
  );
  const removeExpense = useCallback(
    (id: string) => { setState((s) => ({ ...s, expenses: s.expenses.filter((e) => e.id !== id) })); touch(id); },
    [touch],
  );
  const setTalkPartner = useCallback((talkPartner: string | null) => setState((s) => ({ ...s, talkPartner })), []);
  const setTalkLanguage = useCallback((talkLanguage: string | null) => setState((s) => ({ ...s, talkLanguage })), []);
  const setTalkPair = useCallback((talkPair: State['talkPair']) => setState((s) => ({ ...s, talkPair })), []);
  const clearAll = useCallback(async () => {
    await writes.current;
    await AsyncStorage.removeItem(key);
    await AsyncStorage.removeItem(metaKey);
    meta.current = {};
    setState(EMPTY);
  }, [key, metaKey]);

  const value = useMemo(
    () => ({ ...state, ready, error, retry, saveProfile, addExpense, removeExpense, setTalkPartner, setTalkLanguage, setTalkPair, clearAll }),
    [state, ready, error, retry, saveProfile, addExpense, removeExpense, setTalkPartner, setTalkLanguage, setTalkPair, clearAll],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const store = useContext(Ctx);
  if (!store) throw new Error('useStore outside StoreProvider');
  return store;
}
