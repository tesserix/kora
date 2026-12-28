import * as Location from 'expo-location';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

export type Here = {
  status: 'loading' | 'ready' | 'denied' | 'error';
  coords: { lat: number; lng: number } | null;
  country: string | null;
  checkedAt: number | null;
  canAskAgain?: boolean;
  servicesEnabled?: boolean;
  refresh: () => void;
};

/** `askOnOpen: false` waits for refresh() (a tap) before showing the permission prompt. */
export function useHere({ askOnOpen = true } = {}): Here {
  const [state, setState] = useState<Omit<Here, 'refresh'>>({
    status: 'loading', coords: null, country: null, checkedAt: null,
  });
  const [tick, setTick] = useState(0);
  const focused = useIsFocused();
  const [mayAsk, setMayAsk] = useState(askOnOpen);
  const recheck = useCallback(() => setTick((t) => t + 1), []);
  const refresh = useCallback(() => { setMayAsk(true); setTick((t) => t + 1); }, []);

  useEffect(() => {
    if (!focused) return;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') recheck();
    });
    return () => subscription.remove();
  }, [focused, recheck]);

  useEffect(() => {
    if (!focused) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const locate = async () => {
      setState({ status: 'loading', coords: null, country: null, checkedAt: null });
      let perm = await Location.getForegroundPermissionsAsync();
      if (!perm.granted && perm.canAskAgain && mayAsk) perm = await Location.requestForegroundPermissionsAsync();
      if (!live) return;
      if (!perm.granted) {
        setState({ status: 'denied', coords: null, country: null, checkedAt: null, canAskAgain: perm.canAskAgain });
        return;
      }
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      if (!live) return;
      if (!servicesEnabled) {
        setState({ status: 'denied', coords: null, country: null, checkedAt: null, servicesEnabled: false });
        return;
      }
      const position = async () => {
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const place = await Location.reverseGeocodeAsync(pos.coords).catch(() => []);
        return { status: 'ready' as const, coords, country: place[0]?.isoCountryCode?.toUpperCase() ?? null, checkedAt: Date.now() };
      };
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Location timed out')), 15000);
      });
      const next = await Promise.race([position(), timeout]);
      if (live) setState(next);
    };
    locate()
      .catch(() => { if (live) setState({ status: 'error', coords: null, country: null, checkedAt: null }); })
      .finally(() => clearTimeout(timer));
    return () => { live = false; clearTimeout(timer); };
  }, [focused, tick, mayAsk]);

  return { ...state, refresh };
}

// Country from location only if permission was already granted, so Talk never prompts on launch.
export function useQuietCountry(): string | null {
  const [country, setCountry] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const perm = await Location.getForegroundPermissionsAsync();
      if (!perm.granted) return;
      const pos =
        (await Location.getLastKnownPositionAsync()) ??
        (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }));
      if (!pos) return;
      const place = await Location.reverseGeocodeAsync(pos.coords).catch(() => []);
      if (live && place[0]?.isoCountryCode) setCountry(place[0].isoCountryCode);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return country;
}
