import { expect, test } from '@jest/globals';
import { stampLandmark } from '@/components/journal';
import { STAMP_LANDMARKS } from '@/constants/stamp-art';

test('a city uses its own landmark, else its country\'s, else none', () => {
  expect(stampLandmark('Kyoto, Japan')).toBe(STAMP_LANDMARKS.kyoto);
  expect(stampLandmark('Hakodate, Hokkaido, Japan')).toBe(STAMP_LANDMARKS.hakone);
  expect(stampLandmark('Lyon, France')).toBe(STAMP_LANDMARKS.paris);
  expect(stampLandmark('Boston, United States')).toBe(STAMP_LANDMARKS['new york']);
  expect(stampLandmark('Kyoto')).toBe(STAMP_LANDMARKS.kyoto);
  expect(stampLandmark('Lima, Peru')).toBeUndefined();
});
