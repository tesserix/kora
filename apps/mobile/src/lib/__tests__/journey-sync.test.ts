import { describe, expect, it } from '@jest/globals';
import { isSyncId, mergeWallet, newSyncId, planTripSync, type RemoteTrip } from '../journey-sync';
import { mergeNotes } from '../journal-notes';
import type { Trip } from '../trips';

const trip = (id: string, updatedAt: string, title = id) => ({ id, title, updatedAt, days: [], photos: [] }) as unknown as Trip;
const remote = (t: Trip, revision: string, deleted = false): RemoteTrip => ({ tripId: t.id, revision, deleted, updatedAt: t.updatedAt, trip: deleted ? null : t });

describe('planTripSync', () => {
  it('takes server trips, pushes new local ones and honours deletes on either side', () => {
    const plan = planTripSync(
      [trip('local', '2026-12-01T00:00:00Z'), trip('gone', '2026-12-01T00:00:00Z')],
      { gone: { revision: 'r1' } },
      [remote(trip('server', '2026-12-02T00:00:00Z'), 'r2'), remote(trip('gone', '2026-12-03T00:00:00Z'), 'r3', true)],
    );
    expect(plan.trips.map(t => t.id).sort()).toEqual(['local', 'server']);
    expect(plan.push.map(p => [p.trip.id, p.expected])).toEqual([['local', undefined]]);
    expect(plan.meta.server).toEqual({ revision: 'r2' });
  });

  it('lets the newer edit win when both sides changed', () => {
    const mine = trip('t', '2026-12-05T00:00:00Z', 'mine');
    const keep = planTripSync([mine], { t: { revision: 'old', dirty: true } }, [remote(trip('t', '2026-12-04T00:00:00Z', 'theirs'), 'new')]);
    expect(keep.push).toEqual([{ trip: mine, expected: 'new' }]);
    const lose = planTripSync([mine], { t: { revision: 'old', dirty: true } }, [remote(trip('t', '2026-12-06T00:00:00Z', 'theirs'), 'new')]);
    expect(lose.push).toEqual([]);
    expect(lose.trips[0].title).toBe('theirs');
  });

  it('sends a delete made on this phone', () => {
    const plan = planTripSync([], { t: { revision: 'r', deleted: true, dirty: true } }, [remote(trip('t', '2026-12-01T00:00:00Z'), 'r')]);
    expect(plan.remove).toEqual([{ id: 't', revision: 'r' }]);
    expect(plan.trips).toEqual([]);
  });
});

it('merges notes from the server with unsent ones and drops server deletes', () => {
  const merged = mergeNotes(
    { 'a:0': [{ id: 'x', text: 'unsent', at: 2, synced: false }, { id: 'y', text: 'deleted elsewhere', at: 1, synced: false }], 'b:0': [{ id: 'z', text: 'other trip', at: 1 }] },
    'a',
    [{ id: 's', day: 1, text: 'from server', writtenAt: '2026-12-01T00:00:00Z', deleted: false }, { id: 'y', day: 0, text: '', writtenAt: '2026-12-01T00:00:00Z', deleted: true }],
  );
  expect(merged['a:0'].map(n => n.id)).toEqual(['x']);
  expect(merged['a:1'][0]).toMatchObject({ id: 's', synced: true });
  expect(merged['b:0']).toHaveLength(1);
});

it('merges wallets without losing expenses or reviving removed ones', () => {
  const e = (id: string, at: string) => ({ id, at });
  const out = mergeWallet({ profile: 'mine', expenses: [e('1', 'b'), e('2', 'c')] }, { profile: 'theirs', expenses: [e('1', 'b'), e('3', 'a'), e('4', 'd')] }, { removed: ['4'] }, true);
  expect(out.profile).toBe('mine');
  expect(out.expenses.map(x => x.id)).toEqual(['2', '1', '3']);
});

it('makes ids the server accepts', () => {
  expect(isSyncId(newSyncId())).toBe(true);
  expect(isSyncId('mf3k2-abc')).toBe(false);
});
