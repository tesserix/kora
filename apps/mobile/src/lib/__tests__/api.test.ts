import { gunzipSync } from "fflate";
import { beforeEach, expect, jest, test } from '@jest/globals';
import { fetch as mockExpoFetch } from 'expo/fetch';
import { session } from '../auth-client';
import { ApiError, talkTurn, translateText, synthesizeSpeech } from '../api';

jest.mock('@react-native-async-storage/async-storage', () => ({getItem:jest.fn(async (key: string)=>key.startsWith('kora.ai-consent.') ? 'allowed' : null),setItem:jest.fn(async()=>{})}));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('../auth-client', () => ({
  API_BASE: 'https://roamie-api.tesserix.app',
  authFetch: jest.fn((...args: Parameters<typeof mockExpoFetch>) => mockExpoFetch(...args)),
  session: { current: jest.fn(() => ({ sub: 'alice' })), revision: jest.fn(() => 1), accessToken: jest.fn(async () => 'token'), clear: jest.fn(async () => {}) },
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(session.current).mockReturnValue({ sub: 'alice' } as ReturnType<typeof session.current>);
  jest.mocked(session.revision).mockReturnValue(1);
});

test('a late unauthorized response cannot clear a renewed login for the same account', async () => {
  jest.mocked(mockExpoFetch).mockImplementationOnce(async () => {
    jest.mocked(session.revision).mockReturnValue(2);
    return { ok: false, status: 401, json: async () => ({}) } as Awaited<ReturnType<typeof mockExpoFetch>>;
  });
  await expect(translateText('Hello', 'fr')).rejects.toThrow();
  expect(session.clear).not.toHaveBeenCalled();
});

test('a late unauthorized response cannot sign out the next account', async () => {
  jest.mocked(mockExpoFetch).mockImplementationOnce(async () => {
    jest.mocked(session.current).mockReturnValue({ sub: 'bob' } as ReturnType<typeof session.current>);
    return { ok: false, status: 401, json: async () => ({}) } as Awaited<ReturnType<typeof mockExpoFetch>>;
  });
  await expect(translateText('Hello', 'fr')).rejects.toThrow();
  expect(session.clear).not.toHaveBeenCalled();
});

test('discards successful data from a previous account', async () => {
  jest.mocked(mockExpoFetch).mockImplementationOnce(async () => {
    jest.mocked(session.current).mockReturnValue({ sub: 'bob' } as ReturnType<typeof session.current>);
    return { ok: true, status: 200, json: async () => ({ translation: 'private translation' }) } as Awaited<ReturnType<typeof mockExpoFetch>>;
  });
  await expect(translateText('Hello', 'fr')).rejects.toThrow('account changed');
});

test('a translation gateway timeout gives a relevant retry message', async () => {
  jest.mocked(mockExpoFetch).mockResolvedValueOnce({ ok: false, status: 504, json: async () => JSON.parse('<html>Gateway timeout</html>') } as Awaited<ReturnType<typeof mockExpoFetch>>);
  await expect(translateText('Hello', 'fr')).rejects.toThrow('This request took too long. Please try again.');
  expect(session.clear).not.toHaveBeenCalled();
});

test('AI translation remains available beyond the old fifteen-second timeout', async () => {
  jest.useFakeTimers();
  try {
    let finish!: (response: Awaited<ReturnType<typeof mockExpoFetch>>) => void;
    jest.mocked(mockExpoFetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = translateText('Hello', 'fr');
    await jest.advanceTimersByTimeAsync(45000);
    const signal = jest.mocked(mockExpoFetch).mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    finish({ ok: true, status: 200, json: async () => ({ translation: 'Bonjour' }) } as Awaited<ReturnType<typeof mockExpoFetch>>);
    await expect(pending).resolves.toEqual({ translation: 'Bonjour' });
  } finally { jest.useRealTimers(); }
});

test('speech errors preserve their machine-readable code so unclear speech can recover', async () => {
  jest.mocked(mockExpoFetch).mockResolvedValueOnce({ ok: false, status: 422, json: async () => ({ error: 'no_speech', message: "Didn't catch that." }) } as Awaited<ReturnType<typeof mockExpoFetch>>);
  await expect(talkTurn({ mine: 'en', partner: 'ja', text: 'Hello', history: [] })).rejects.toMatchObject({ status: 422, code: 'no_speech' });
  expect(mockExpoFetch).toHaveBeenCalledTimes(1);
});

test('audio requests exclude earlier utterances from recognition input while typed translation retains context', async () => {
  const history = [{ original: 'Please bring water and a receipt.', translation: '水と領収書をお願いします。' }];
  jest.mocked(mockExpoFetch).mockResolvedValue({ ok: true, status: 200, json: async () => ({ transcript: 'Hello', translation: 'こんにちは' }) } as Awaited<ReturnType<typeof mockExpoFetch>>);
  await talkTurn({ mine: 'en', partner: 'ja', audio: { data: 'YXVkaW8=', mimeType: 'audio/mp4' }, history });
  expect(JSON.parse(jest.mocked(mockExpoFetch).mock.calls[0][1]?.body as string)).toMatchObject({ audio: { data: 'YXVkaW8=' }, history: [] });
  await talkTurn({ mine: 'en', partner: 'ja', text: 'And another, please.', history });
  expect(JSON.parse(jest.mocked(mockExpoFetch).mock.calls[1][1]?.body as string)).toMatchObject({ text: 'And another, please.', history });
  expect(history).toEqual([{ original: 'Please bring water and a receipt.', translation: '水と領収書をお願いします。' }]);
});

test('a temporary translation outage retries once without duplicating the completed turn', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(mockExpoFetch).mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'unavailable', message: 'Try again.' }) } as Awaited<ReturnType<typeof mockExpoFetch>>)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ translation: 'こんにちは' }) } as Awaited<ReturnType<typeof mockExpoFetch>>);
    const onRetry = jest.fn();
    const pending = talkTurn({ mine: 'en', partner: 'ja', text: 'Hello', history: [] }, undefined, onRetry);
    await jest.advanceTimersByTimeAsync(1500);
    await expect(pending).resolves.toEqual({ translation: 'こんにちは' });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(mockExpoFetch).toHaveBeenCalledTimes(2);
  } finally { jest.useRealTimers(); }
});

test('stopping during reconnect cancels the retry before another request is sent', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(mockExpoFetch).mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'unavailable', message: 'Try again.' }) } as Awaited<ReturnType<typeof mockExpoFetch>>);
    const controller = new AbortController();
    const pending = talkTurn({ mine: 'en', partner: 'ja', text: 'Hello', history: [] }, controller.signal);
    const rejected = expect(pending).rejects.toBeInstanceOf(ApiError);
    await jest.advanceTimersByTimeAsync(1);
    controller.abort();
    await jest.advanceTimersByTimeAsync(2000);
    await rejected;
    expect(mockExpoFetch).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});

test.each([[401, 'no_speech'], [403, 'network'], [429, 'timeout'], [422, 'no_speech']])('HTTP %s is never automatically retried', async (status, code) => {
  jest.mocked(mockExpoFetch).mockResolvedValueOnce({ ok: false, status, json: async () => ({ error: code, message: 'Unable to continue.' }) } as Awaited<ReturnType<typeof mockExpoFetch>>);
  await expect(talkTurn({ mine: 'en', partner: 'ja', text: 'Hello', history: [] })).rejects.toBeInstanceOf(ApiError);
  expect(mockExpoFetch).toHaveBeenCalledTimes(1);
});

test('persistent outages stop after two attempts within the total ninety-second budget', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(mockExpoFetch).mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    }));
    const pending = talkTurn({ mine: 'en', partner: 'ja', text: 'Hello', history: [] });
    const rejected = expect(pending).rejects.toMatchObject({ code: 'timeout' });
    await jest.advanceTimersByTimeAsync(90001);
    await rejected;
    expect(mockExpoFetch).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.mocked(mockExpoFetch).mockReset(); jest.useRealTimers(); }
});

test('native turns send a bounded binary recording without history or base64', async () => {
  const wav=new Uint8Array(64044);
  const view=new DataView(wav.buffer);
  view.setUint32(4,wav.length-8,true);
  view.setUint32(40,wav.length-44,true);
  wav.set([82,73,70,70]); wav.set([100,97,116,97],36);
  wav[32044]=123;
  jest.mocked(mockExpoFetch).mockResolvedValueOnce({ok:true,status:200,json:async()=>({translation:'bonjour'})} as Awaited<ReturnType<typeof mockExpoFetch>>);
  await talkTurn({mine:'en',partner:'fr',audio:{bytes:wav,mimeType:'audio/wav',trimMs:1000},history:[{original:'private',translation:'old'}],playback:'match'});
  const req=jest.mocked(mockExpoFetch).mock.calls[0][1]!;
  expect(req.headers).toMatchObject({'Content-Type':'application/octet-stream'});
  const packet=new Uint8Array(req.body as ArrayBuffer);
  const end=packet.indexOf(10);
  expect(JSON.parse(String.fromCharCode(...packet.slice(0,end)))).toEqual({mine:'en',partner:'fr',playback:'match',history:[]});
  const data=gunzipSync(packet.slice(end+1));
  expect(data.length).toBe(32044);
  expect(data[44]).toBe(123);
  expect(new DataView(data.buffer,data.byteOffset).getUint32(40,true)).toBe(32000);
});

test('live turn and follow-up speech share a trace header only', async () => {
  const traceId='01914673-814c-7123-9c4d-84189569fcde';
  const success={ok:true,json:async()=>({})} as Awaited<ReturnType<typeof mockExpoFetch>>;
  jest.mocked(mockExpoFetch).mockResolvedValueOnce(success).mockResolvedValueOnce(success);
  await talkTurn({mine:'en',partner:'hi',text:'hello',history:[],traceId});
  await synthesizeSpeech('hello','en','female',undefined,traceId);
  for(const [,init] of jest.mocked(mockExpoFetch).mock.calls){
    expect(init?.headers).toMatchObject({'x-roamie-trace':traceId});
    expect(init?.body).not.toContain(traceId);
  }
});
