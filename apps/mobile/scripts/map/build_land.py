"""Turn Natural Earth 1:50m land (public domain, naturalearthdata.com) into a small JSON the app draws its maps from.

usage: build_land.py <ne_50m_land.geojson> <out.json> [<ne_50m_admin_0_boundary_lines_land.geojson> <borders_out.json>]
Borders are open lines in the same encoding.
Output: [[minLon, minLat, maxLon, maxLat, lon0, lat0, dLon1, dLat1, ...], ...] - one ring per entry, coordinates
in hundredths of a degree, delta-encoded after the first point, simplified to about 2 km.
"""
import json, sys

TOL = 0.02  # degrees


def simplify(pts, tol):
    """Douglas-Peucker on a ring (iterative, keeps first and last)."""
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = pts[a], pts[b]
        dx, dy = bx - ax, by - ay; norm = (dx * dx + dy * dy) ** 0.5 or 1e-12
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            d = abs(dy * (px - ax) - dx * (py - ay)) / norm if norm > 1e-12 else ((px - ax) ** 2 + (py - ay) ** 2) ** 0.5
            if d > best: best, idx = d, i
        if best > tol and idx > 0:
            keep[idx] = True; stack += [(a, idx), (idx, b)]
    return [p for p, k in zip(pts, keep) if k]


def encode(path, lines, file):
  rings = []
  for f in json.load(open(path))['features']:
    g = f['geometry']
    if lines: parts = g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]
    else: parts = [poly[0] for poly in (g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']])]  # outer rings only; lakes left out on purpose
    for part in parts:
        ring = simplify(part, TOL)
        if len(ring) < (2 if lines else 4): continue
        q = [(round(x * 100), round(y * 100)) for x, y in ring]
        xs, ys = [p[0] for p in q], [p[1] for p in q]
        if not lines and (max(xs) - min(xs)) * (max(ys) - min(ys)) < 4: continue  # drop specks under ~0.02° square
        out = [min(xs), min(ys), max(xs), max(ys), *q[0]]
        for (x0, y0), (x1, y1) in zip(q, q[1:]): out += [x1 - x0, y1 - y0]
        rings.append(out)
  json.dump(rings, open(file, 'w'), separators=(',', ':'))
  print(file, len(rings), 'parts', sum(len(r) for r in rings) // 2, 'points')


encode(sys.argv[1], False, sys.argv[2])
if len(sys.argv) > 4: encode(sys.argv[3], True, sys.argv[4])
