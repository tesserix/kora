export type LatLng = { latitude: number; longitude: number };
/** Land outlines from Natural Earth: [minLon, minLat, maxLon, maxLat, lon0, lat0, dLon, dLat, ...] in hundredths of a degree. */
export type LandRing = number[];

/** A flat map view that fits the points with margin, at least `minSpan` degrees across so one city still shows its region. */
export function fitView(points: LatLng[], width: number, height: number, minSpan = 5) {
  const lats = points.map(p => p.latitude), lngs = points.map(p => p.longitude);
  const centre = { latitude: (Math.max(...lats) + Math.min(...lats)) / 2, longitude: (Math.max(...lngs) + Math.min(...lngs)) / 2 };
  const squash = Math.cos((centre.latitude * Math.PI) / 180); // shortcut: equirectangular around the centre, fine for trip-sized areas
  const spanX = Math.max((Math.max(...lngs) - Math.min(...lngs)) * squash, minSpan * squash);
  const spanY = Math.max(Math.max(...lats) - Math.min(...lats), minSpan * 0.6);
  const perPx = Math.max(spanX / width, spanY / height) * 1.5; // degrees per pixel, with room for labels
  const project = (p: LatLng) => ({ x: width / 2 + ((p.longitude - centre.longitude) * squash) / perPx, y: height / 2 - (p.latitude - centre.latitude) / perPx });
  const bounds = { west: centre.longitude - (width / 2) * perPx / squash, east: centre.longitude + (width / 2) * perPx / squash, south: centre.latitude - (height / 2) * perPx, north: centre.latitude + (height / 2) * perPx };
  return { project, bounds };
}

/** SVG path data for the outlines inside the view: closed land rings, or open lines such as borders. */
export function landPath(rings: LandRing[], view: ReturnType<typeof fitView>, closed = true) {
  const { bounds: b, project } = view;
  let d = '';
  for (const r of rings) {
    if (r[2] / 100 < b.west || r[0] / 100 > b.east || r[3] / 100 < b.south || r[1] / 100 > b.north) continue;
    let lon = r[4], lat = r[5];
    for (let i = 4; i < r.length; i += 2) {
      if (i > 4) { lon += r[i]; lat += r[i + 1]; }
      const { x, y } = project({ longitude: lon / 100, latitude: lat / 100 });
      d += `${i === 4 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    if (closed) d += 'Z';
  }
  return d;
}

type Box = { left: number; top: number };
/** Places a label beside each pin: to the right, else left, else below, else above, avoiding earlier labels and pins and staying in frame. */
export function placeLabels(pins: { x: number; y: number }[], width: number, height: number, w = 96, h = 40, pin = 12): Box[] {
  const placed: Box[] = [];
  const hits = (a: Box) => placed.some(b => a.left < b.left + w && b.left < a.left + w && a.top < b.top + h && b.top < a.top + h)
    || pins.some(p => p.x + pin > a.left && p.x - pin < a.left + w && p.y + pin > a.top && p.y - pin < a.top + h);
  const clamp = (b: Box) => ({ left: Math.min(Math.max(b.left, 6), width - w - 6), top: Math.min(Math.max(b.top, 6), height - h - 6) });
  for (const p of pins) {
    const tries = [{ left: p.x + pin + 4, top: p.y - h / 2 }, { left: p.x - pin - 4 - w, top: p.y - h / 2 }, { left: p.x - w / 2, top: p.y + pin + 4 }, { left: p.x - w / 2, top: p.y - pin - 4 - h }].map(clamp);
    placed.push(tries.find(b => !hits(b)) ?? tries[0]);
  }
  return placed;
}

type Pt = { x: number; y: number };
/** Pushes pins closer than `gap` apart so each stays visible; the true spot is kept for a leader line. */
export function spreadPins(pins: Pt[], gap = 26): Pt[] {
  const out = pins.map(p => ({ ...p }));
  for (let pass = 0; pass < 20; pass++) {
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      const dx = out[j].x - out[i].x, dy = out[j].y - out[i].y, d = Math.hypot(dx, dy);
      if (d >= gap) continue;
      const [ux, uy] = d ? [dx / d, dy / d] : [1, 0], push = (gap - d) / 2;
      out[i].x -= ux * push; out[i].y -= uy * push; out[j].x += ux * push; out[j].y += uy * push;
    }
  }
  return out;
}
