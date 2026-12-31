import { expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AVATARS } from '@/constants/avatar-art';
import { avatarFor } from '../avatar';

test('a traveller keeps the same avatar until they choose one', () => {
  expect(avatarFor({ sub: 'abc' })).toBe(avatarFor({ sub: 'abc' }));
  expect(new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(sub => avatarFor({ sub }).id)).size).toBeGreaterThan(1);
  expect(avatarFor({ sub: 'abc', avatar: 'owl' }).id).toBe('owl');
  expect(avatarFor({ sub: 'abc', avatar: 'dragon' })).toBe(avatarFor({ sub: 'abc' }));
});

test('the app and the API offer the same avatars', () => {
  const rust = readFileSync(join(__dirname, '../../../../../services/api/src/accounts.rs'), 'utf8');
  const list = /pub const AVATARS: \[&str; \d+\] = \[([^\]]+)\]/.exec(rust)?.[1] ?? '';
  expect([...list.matchAll(/"([a-z-]+)"/g)].map(m => m[1])).toEqual(AVATARS.map(a => a.id));
});
