import { beforeEach, expect, jest, test } from '@jest/globals';
import { renderHook } from '@testing-library/react-native';
import * as mockReact from 'react';

const mockClient = { capture: jest.fn(), identify: jest.fn(), screen: jest.fn(), reset: jest.fn() };
const mockCtor = jest.fn();
jest.mock('posthog-react-native', () => ({
  PostHog: jest.fn((...args: unknown[]) => { mockCtor(...args); return mockClient; }),
}));

function load(env: { key?: string } = {}) {
  jest.resetModules();
  // A fresh module registry must still share the renderer's React.
  jest.doMock('react', () => mockReact);
  if (env.key) process.env.EXPO_PUBLIC_POSTHOG_KEY = env.key; else delete process.env.EXPO_PUBLIC_POSTHOG_KEY;
  return require('../analytics') as typeof import('../analytics');
}

beforeEach(() => { jest.clearAllMocks(); });

test('a build without a key sends nothing', () => {
  const a = load();
  a.trackEvent('sign_in_completed', { method: 'google' });
  a.identifyAccount('sub-1');
  expect(mockCtor).not.toHaveBeenCalled();
});

const tagged = (event: string) => mockCtor.mock.calls[0][1] && (mockCtor.mock.calls[0][1] as { before_send: (e: object) => { properties: object } })
  .before_send({ event, properties: { kept: 1 } }).properties;

test('every event is tagged, including ones the SDK raises itself', () => {
  const a = load({ key: 'phc_x' });
  a.trackEvent('sign_in_completed', { method: 'google' });
  expect(mockCtor).toHaveBeenCalledWith('phc_x', expect.objectContaining({ host: 'https://eu.i.posthog.com', enableSessionReplay: false }));
  expect(tagged('Application Opened')).toEqual(expect.objectContaining({ kept: 1, environment: 'production', app: 'mobile' }));
  expect(mockClient.capture).toHaveBeenCalledWith('sign_in_completed', { method: 'google' });
});

test('the client starts at launch, identifies by id and resets on sign-out', async () => {
  const a = load({ key: 'phc_x' });
  const view = await renderHook((subject?: string) => a.useAnalyticsAccount(subject), { initialProps: undefined });
  expect(mockCtor).toHaveBeenCalledTimes(1);
  await view.rerender('sub-1');
  expect(mockClient.identify).toHaveBeenCalledWith('sub-1');
  await view.rerender(undefined);
  expect(mockClient.reset).toHaveBeenCalledTimes(1);
});

test.each([
  ['/v1/talk/turn', 'POST', { audio: {}, mine: 'English', partner: 'Japanese' }, 'translation_completed', { mode: 'voice', from: 'English', to: 'Japanese' }],
  ['/v1/talk/turn', 'POST', { text: 'secret words', mine: 'English', partner: 'Hindi' }, 'translation_completed', { mode: 'conversation', from: 'English', to: 'Hindi' }],
  ['/v1/translate/text', 'POST', { text: 'secret words', to: 'French' }, 'translation_completed', { mode: 'text', to: 'French' }],
  ['/v1/signs/translate', 'POST', { data: 'image', to: 'English' }, 'translation_completed', { mode: 'photo', to: 'English' }],
  ['/v1/receipts/extract', 'POST', { data: 'image' }, 'receipt_scanned', {}],
  ['/v1/statements/extract', 'POST', { data: 'file' }, 'statement_scanned', {}],
  ['/v1/trips/plan', 'POST', { destination: 'private' }, 'trip_planned', {}],
  ['/v1/memories/render', 'POST', { title: 'private', durationSeconds: 60 }, 'memory_video_created', { seconds: 60 }],
  ['/v1/nearby?lat=1&lng=2&kind=food&diet=', 'GET', undefined, 'nearby_searched', { kind: 'food' }],
  ['/v1/talk/speech', 'POST', { text: 'secret words', language: 'French' }, 'speech_generated', { language: 'French' }],
  ['/v1/destinations/search', 'POST', { query: 'private' }, 'destination_searched', {}],
  ['/v1/trip-manager', 'POST', { specialist: 'entry-guidance', request: { destination: 'private' } }, 'travel_advice_requested', { specialist: 'entry-guidance' }],
  ['/v1/trips/abc/planning', 'POST', { specialist: 'trip-planner', request: { destination: 'private' } }, 'travel_advice_requested', { specialist: 'trip-planner' }],
  ['/v1/trips/abc/profile', 'PUT', { preferences: { diet: 'private' } }, 'travel_profile_saved', {}],
  ['/v1/groups', 'POST', { title: 'private' }, 'group_created', {}],
  ['/v1/groups/abc/join', 'POST', {}, 'group_joined', {}],
  ['/v1/groups/abc/commands', 'POST', { change: { action: 'expense', description: 'private' } }, 'group_changed', { action: 'expense' }],
])('%s is recorded without any content', (path, method, payload, event, properties) => {
  load({ key: 'phc_x' }).trackRequest(path, method, payload);
  expect(mockClient.capture.mock.calls).toEqual([[event, properties]]);
});

test('a failed request records the feature and error code only', () => {
  load({ key: 'phc_x' }).trackRequest('/v1/translate/text', 'POST', { text: 'secret' }, { code: 'quota', status: 429 });
  expect(mockClient.capture.mock.calls).toEqual([['request_failed', { feature: 'translation_completed', code: 'quota', status: 429 }]]);
});

test('reads and unlisted routes record nothing', () => {
  const a = load({ key: 'phc_x' });
  a.trackRequest('/v1/groups', 'GET', undefined);
  a.trackRequest('/v1/fx?base=EUR', 'GET', undefined);
  expect(mockClient.capture).not.toHaveBeenCalled();
});

test('free text never passes as a language code', () => {
  load({ key: 'phc_x' }).trackRequest('/v1/translate/text', 'POST', { to: 'call me on 0400 000 000, please' });
  expect(mockClient.capture.mock.calls).toEqual([['translation_completed', { mode: 'text' }]]);
});

test('analytics failures never reach the caller', () => {
  mockClient.capture.mockImplementationOnce(() => { throw new Error('storage'); });
  expect(() => load({ key: 'phc_x' }).trackEvent('sign_in_completed')).not.toThrow();
});

test('launch links never leave the device', () => {
  load({ key: 'phc_x' }).trackEvent('sign_in_completed');
  const { before_send } = mockCtor.mock.calls[0][1] as { before_send: (e: object) => { properties: object } };
  const link = 'kora:/auth/callback?code=secret&state=secret';
  const sent = before_send({ event: 'Application Opened', properties: { url: link, $current_url: link, $referrer: link, $referring_domain: link, from_background: false } });
  expect(JSON.stringify(sent)).not.toContain('secret');
  expect(sent.properties).toEqual(expect.objectContaining({ from_background: false }));
});

test('turn timing records only numeric stages, excluding request data and headers',()=>{
  const a=load({key:'phc_x'});
  a.trackRequest('/v1/talk/turn','POST',{text:'private'},undefined,{headersMs:6500.4,totalMs:6570.1,server:'turn;dur=6200'});
  expect(mockClient.capture.mock.calls).toEqual([['translation_completed',{mode:'conversation',headers_ms:6500,request_ms:6570,server_ms:6200}]]);
});
