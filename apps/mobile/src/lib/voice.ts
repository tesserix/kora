import { getLocales } from 'expo-localization';
import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync, setIsAudioActiveAsync } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import { synthesizeSpeech, type VoiceGender, type PreparedSpeech } from './api';
import type { VoicePreference } from './accessibility';
import { publicVoice } from './public-voice';
import { isOnline } from './offline-translation';
import { speakOffline, stopOfflineSpeech } from './offline-speech';

// Speech slightly under normal pace is far easier to follow in a second language.
const RATE = 0.92;

// expo-speech exposes no gender, so known Apple voice names stand in; unknown voices still play.
const FEMALE = new Set(['samantha', 'ava', 'allison', 'susan', 'zoe', 'nicky', 'serena', 'kate', 'stephanie', 'martha', 'karen', 'catherine', 'moira', 'tessa', 'fiona', 'veena', 'isha', 'kanya', 'narisa', 'kyoko', 'tingting', 'meijia', 'sinji', 'lili', 'yuna', 'amelie', 'audrey', 'aurelie', 'marie', 'anna', 'petra', 'helena', 'monica', 'paulina', 'marisol', 'alice', 'federica', 'paola', 'luciana', 'joana', 'catarina', 'lekha', 'kiyara', 'damayanti', 'linh', 'milena', 'katya', 'yelda', 'claire', 'ellen', 'alva', 'klara', 'zosia', 'ewa', 'carmit', 'melina', 'amira', 'sara', 'nora', 'satu', 'mariska', 'ioana', 'zuzana', 'laura', 'lana']);
const MALE = new Set(['daniel', 'oliver', 'arthur', 'jamie', 'evan', 'tom', 'alex', 'aaron', 'nathan', 'fred', 'lee', 'gordon', 'rishi', 'otoya', 'hattori', 'minsu', 'thomas', 'nicolas', 'markus', 'yannick', 'martin', 'jorge', 'juan', 'diego', 'carlos', 'luca', 'felipe', 'yuri', 'maged', 'cem', 'xander', 'oskar', 'krzysztof', 'nikos', 'reed']);

export const playbackVoice = (preference: VoicePreference, heard?: VoiceGender) => preference === 'match' ? heard : preference;

function genderOf(v: Speech.Voice): VoiceGender | undefined {
  const id = v.identifier.toLowerCase();
  if (/(^|[._-])female([._-]|$)/.test(id)) return 'female';
  if (/(^|[._-])male([._-]|$)/.test(id)) return 'male';
  const name = (id.split('.').pop() ?? '').normalize('NFD').replace(/[^a-z]/g, '');
  return FEMALE.has(name) ? 'female' : MALE.has(name) ? 'male' : undefined;
}

function score(v: Speech.Voice, region?: string, gender?: VoiceGender) {
  const id = v.identifier.toLowerCase();
  if (id.includes('eloquence')) return 0;
  // Keep a regional preference within the enhanced and premium tiers.
  const quality = id.includes('premium') ? 4 : v.quality === Speech.VoiceQuality.Enhanced ? 3 : 1;
  return quality + (region && v.language.toUpperCase().endsWith(`-${region}`) ? 1.5 : 0) + (gender && genderOf(v) === gender ? 10 : 0);
}

export function pickVoice(voices: Speech.Voice[], lang: string, region?: string, gender?: VoiceGender): string | undefined {
  let best: Speech.Voice | undefined;
  for (const v of voices) {
    if (v.language.toLowerCase().split(/[-_]/)[0] !== lang) continue;
    if (!best || score(v, region, gender) > score(best, region, gender)) best = v;
  }
  return best?.identifier;
}

let voices: Promise<Speech.Voice[]> | null = null;
let current: string | null = null;
const listeners = new Set<() => void>();

function setCurrent(key: string | null) {
  current = key;
  listeners.forEach((l) => l());
}

let speechRevision = 0;
let finishSpeech: ((completed: boolean) => void) | null = null;

export function speak(text: string, lang: string, key = text, gender?: VoiceGender, studioVoice = false, prepared?: PreparedSpeech, traceId?:string): Promise<boolean> {
  stopSpeaking();
  const revision = speechRevision;
  return new Promise(resolve => {
    let finished = false;
    let startup: ReturnType<typeof setTimeout> | undefined;
    const activate = async () => {
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      if (!finished) await setIsAudioActiveAsync(true);
    };
    let cleanup = () => {};
    const done = (completed: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(startup);
      clearTimeout(timeout);
      try { cleanup(); } catch { completed = false; }
      if (revision === speechRevision) { finishSpeech = null; setCurrent(null); }
      resolve(completed);
    };
    let timeout = setTimeout(() => { stopSpeaking(); done(false); }, 60000);
    finishSpeech = done;
    let generated = false;
    const canSynthesize = [...text].length <= 1000;
    const preferStudio = studioVoice && canSynthesize;
    const first = preferStudio && prepared?.voice === (gender ?? 'female') &&
      prepared.text.length && text.startsWith(prepared.text) ? prepared : undefined;
    const replay = preferStudio && (!first || first.text === text) ? publicVoice(text, lang, gender) : undefined;
    let audible = false;
    const studioFailed = () => {
      if (finished || !generated) return;
      // Never repeat a partially spoken turn, or retry the first voice in a loop.
      if (!preferStudio || audible) { done(false); return; }
      generated = false;
      clearTimeout(startup);
      clearTimeout(timeout);
      try { cleanup(); } catch { done(false); return; }
      cleanup = () => {};
      timeout = setTimeout(() => stopSpeaking(), 60000);
      void playDevice().catch(() => done(false));
    };
    const playGenerated = async () => {
      if (finished || revision !== speechRevision || generated) return;
      generated = true;
      clearTimeout(startup);
      clearTimeout(timeout);
      timeout = setTimeout(() => { stopSpeaking(); done(false); }, 120000);
      const controller = new AbortController();
      cleanup = () => controller.abort();
      startup = setTimeout(studioFailed, 23000);
      // Accept only an exact partition of the verified translation. Older
      // servers provide no boundaries and still get one continuation.
      const rest = first ? text.slice(first.text.length) : '';
      const parts = first?.continuations;
      const queue = Array.isArray(parts) && parts.length <= 3 &&
        parts.every(part => typeof part === 'string' && part.trim()) && parts.join('') === rest
        ? parts.map(part => part.trim()) : rest.trim() ? [rest.trim()] : [];
      const initial = replay?.hit ? undefined : first?.audio ?? await synthesizeSpeech(text, lang, gender, controller.signal, ...(traceId ? [traceId] as const : []));
      if (finished || !generated || revision !== speechRevision) return;
      clearTimeout(startup);
      await activate();
      if (finished || !generated || revision !== speechRevision) return;

      // At most one lookahead request. A stopped turn never starts the next
      // clip, and failure after playback starts never replays the first part.
      const playClip = (audio: PreparedSpeech['audio'] | undefined, index: number) => {
        if (finished || !generated || revision !== speechRevision) return;
        const phrase = queue[index];
        const next = phrase ? synthesizeSpeech(phrase, lang, gender, controller.signal,
          ...(traceId ? [traceId] as const : [])).catch(() => null) : undefined;
        const cached = index === 0 ? replay?.hit : undefined;
        let retained = false;
        const file = cached ?? new File(Paths.cache, `kora-speech-${Date.now()}-${revision}-${index}.wav`);
        const remove = () => { if (!retained && file.exists) file.delete(); };
        cleanup = () => { controller.abort(); remove(); };
        if (audio) file.write(audio.data, { encoding: 'base64' });
        const player = createAudioPlayer(file.uri);
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          subscription.remove();
          player.pause();
          player.remove();
          if (retained && !cached) retained = Boolean(replay?.retain?.(file));
          remove();
        };
        const subscription = player.addListener('playbackStatusUpdate', status => {
          if (released || finished || !generated) return;
          if (status.error) { studioFailed(); return; }
          if (status.didJustFinish) {
            if (!next) { retained = index === 0 && Boolean(replay); done(true); return; }
            audible = true;
            clearTimeout(startup);
            release();

            startup = setTimeout(studioFailed, 23000);
            void next.then(clip => {
              clearTimeout(startup);
              if (!clip) studioFailed();
              else playClip(clip, index + 1);
            }).catch(studioFailed);
          } else if (status.playing) { audible = true; clearTimeout(startup); }
        });
        cleanup = () => { controller.abort(); release(); };
        startup = setTimeout(studioFailed, 4000);
        player.play();
      };
      playClip(initial, 0);
    };
    const play = async () => {
      const online = Boolean(replay?.hit) || first?.text === text || await isOnline();
      if (finished || revision !== speechRevision) return;
      if (!online) {
        await activate();
        if (finished) return;
        setCurrent(key);
        done(await speakOffline(text, lang));
        return;
      }
      setCurrent(key);
      if (preferStudio) await playGenerated().catch(studioFailed);
      else await playDevice();
    };
    const playDevice = async () => {
      voices ??= Speech.getAvailableVoicesAsync().catch(() => []);
      const region = lang === getLocales()[0]?.languageCode ? (getLocales()[0]?.regionCode ?? undefined) : undefined;
      const available = await voices;
      const voice = pickVoice(available, lang, region, gender);
      const locale = available.find(item => item.identifier === voice)?.language ?? lang;
      if (finished || revision !== speechRevision) return;
      if (!voice) {
        if (preferStudio || !canSynthesize) done(false);
        else await playGenerated().catch(studioFailed);
        return;
      }
      await activate();
      if (finished) return;
      let started = false;
      const fallback = () => {
        if (finished || generated) return;
        // Once the listener has heard speech, switching engines would repeat the passage.
        if (started || preferStudio || !canSynthesize) done(false);
        else void playGenerated().catch(studioFailed);
        void Promise.resolve(Speech.stop()).catch(() => {});
      };
      startup = setTimeout(fallback, 4000);
      try {
        Speech.speak(text, {
          language: locale, voice, rate: RATE, useApplicationAudioSession: true,
          onStart: () => { started = true; if (!generated) clearTimeout(startup); },
          onDone: () => { if (!generated) done(true); },
          onStopped: () => { if (!started) fallback(); else if (!generated) done(false); },
          onError: fallback,
        });
      } catch { fallback(); }
    };
    void play().catch(() => done(false));
  });
}

export function stopSpeaking() {
  speechRevision++;
  finishSpeech?.(false);
  finishSpeech = null;
  stopOfflineSpeech();
  void Promise.resolve(Speech.stop()).catch(() => {});
  setCurrent(null);
}

/** True while the utterance started with `key` is playing. */
export function useSpeaking(key: string) {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current === key,
  );
}
