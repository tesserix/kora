import { expect, test } from '@jest/globals';
import { fitView, landPath, placeLabels, spreadPins } from '../route-map';

const tokyo = { latitude: 35.68, longitude: 139.65 }, osaka = { latitude: 34.69, longitude: 135.5 };

test('the view keeps every city inside the frame, west to the left and north up', () => {
  const view = fitView([tokyo, osaka], 360, 200);
  for (const p of [tokyo, osaka]) {
    const { x, y } = view.project(p);
    expect(x).toBeGreaterThan(0); expect(x).toBeLessThan(360);
    expect(y).toBeGreaterThan(0); expect(y).toBeLessThan(200);
  }
  expect(view.project(osaka).x).toBeLessThan(view.project(tokyo).x);
  expect(view.project(osaka).y).toBeGreaterThan(view.project(tokyo).y);
});

test('one city still gets a region around it', () => {
  const { bounds } = fitView([tokyo], 360, 200);
  expect(bounds.east - bounds.west).toBeGreaterThan(5);
});

test('land outside the view is skipped and deltas decode to absolute points', () => {
  const view = fitView([tokyo, osaka], 360, 200);
  const near = [13500, 3400, 13600, 3500, 13500, 3400, 100, 0, 0, 100];
  const far = [-1000, -1000, -900, -900, -1000, -1000, 100, 0];
  const d = landPath([near, far], view);
  expect(d.match(/M/g)).toHaveLength(1);
  const last = view.project({ longitude: 136, latitude: 35 });
  expect(d).toContain(`L${last.x.toFixed(1)} ${last.y.toFixed(1)}Z`);
});

test('borders stay open lines', () => {
  const view = fitView([tokyo, osaka], 360, 200);
  expect(landPath([[13500, 3400, 13600, 3500, 13500, 3400, 100, 100]], view, false)).not.toContain('Z');
});

test('labels for close cities do not overlap', () => {
  const [a, b] = placeLabels([{ x: 100, y: 100 }, { x: 110, y: 108 }], 360, 200);
  const overlap = a.left < b.left + 96 && b.left < a.left + 96 && a.top < b.top + 40 && b.top < a.top + 40;
  expect(overlap).toBe(false);
});

test('pins for nearby cities are spread so none hides another', () => {
  const out = spreadPins([{ x: 100, y: 100 }, { x: 104, y: 103 }, { x: 300, y: 50 }]);
  expect(Math.hypot(out[1].x - out[0].x, out[1].y - out[0].y)).toBeGreaterThanOrEqual(25.9);
  expect(out[2]).toEqual({ x: 300, y: 50 });
});
