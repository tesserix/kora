import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { fitView, landPath, placeLabels, spreadPins, type LandRing, type LatLng } from '@/lib/route-map';
import Svg, { Circle, G, Path, Text as SvgText } from 'react-native-svg';
import { useAppColorScheme } from '@/lib/accessibility';
import { STAMP_BASES, STAMP_COUNTRIES, STAMP_LANDMARKS } from '@/constants/stamp-art';
import type { SFSymbol } from 'expo-symbols';
import { Text } from '@/components/typography';
import { Icon } from '@/components/ui';
import { font, fonts, radius, space, useColors } from '@/constants/theme';

// Stamp ink colours; each city keeps the same one.
const INKS = ['#6A2F7A', '#C0462F', '#2E7D55', '#2F6690', '#B7791F', '#B0457A'] as const;
const STAMP_INK = '#4A2350';

export function cityHash(name: string): number {
  let h = 0;
  for (const ch of name.trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

const mix = (x: number) => { const y = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0; return (y ^ (y >>> 16)) >>> 0; };
export const cityName = (label: string) => label.split(',')[0].trim();
export const cityInk = (city: string) => INKS[mix(cityHash(cityName(city))) % INKS.length];

// Postage-stamp outline: a square with perforation bites along every edge (clockwise, so sweep 0 bites inward).
const PERFORATED = (() => {
  const a = 4, b = 96, n = 8, r = 2.6;
  const corners = [[a, a], [b, a], [b, b], [a, b]];
  let d = `M${a} ${a}`;
  for (let e = 0; e < 4; e++) {
    const [sx, sy] = corners[e], [ex, ey] = corners[(e + 1) % 4];
    const dx = (ex - sx) / n, dy = (ey - sy) / n, ux = Math.sign(dx), uy = Math.sign(dy);
    for (let i = 1; i < n; i++) {
      const cx = sx + dx * i, cy = sy + dy * i;
      d += ` L${cx - ux * r} ${cy - uy * r} A${r} ${r} 0 0 0 ${cx + ux * r} ${cy + uy * r}`;
    }
    d += ` L${ex} ${ey}`;
  }
  return `${d}Z`;
})();

/** The landmark for a "City, Country" label: the city's own art, else its country's, else none. */
export function stampLandmark(label: string) {
  const country = label.includes(',') ? label.slice(label.lastIndexOf(',') + 1).trim().toLowerCase() : '';
  return STAMP_LANDMARKS[cityName(label).toLowerCase()] ?? STAMP_LANDMARKS[STAMP_COUNTRIES[country] ?? ''];
}

const BASE_ORDER = ['day', 'sunset', 'mint', 'night'] as const;

/** A city's passport stamp: illustrated base + the city's landmark on the hill (or its country's, from a "City, Country" label), with its name on a tag. Base, tilt and art come from the name, so a city always gets the same stamp; cities without landmark art get the scene alone. */
export function Stamp({ city, date, size = 72, faded }: { city: string; date?: string; size?: number; color?: string; faded?: boolean }) {
  const name = cityName(city);
  const h = mix(cityHash(name));
  const tilt = (cityHash(name) % 11) - 5;
  const base = STAMP_BASES[BASE_ORDER[h % BASE_ORDER.length]];
  const mark = stampLandmark(city);
  const label = name.length > 12 ? `${name.slice(0, 11)}…` : name;
  const small = size < 64;
  return (
    <View accessible accessibilityLabel={`${name} stamp`} style={{ width: size, height: size, transform: [{ rotate: `${tilt}deg` }], opacity: faded ? 0.35 : 1 }}>
      <Image source={base} style={StyleSheet.absoluteFill} contentFit="contain" accessible={false} />
      {mark ? <Image source={mark.source} accessible={false} contentFit="contain"
        style={{ position: 'absolute', width: size * mark.w, height: size * mark.h, left: size * (0.5 - mark.w / 2), top: size * (0.82 - mark.h) }} /> : null}
      {small ? null : (
        <View style={[styles.stampTag, { bottom: size * 0.035, paddingHorizontal: size * 0.06, paddingVertical: size * 0.012, borderRadius: size * 0.08 }]}>
          <Text numberOfLines={1} style={{ fontFamily: fonts.serif, fontSize: Math.max(9, size * 0.1), color: STAMP_INK }}>{label}</Text>
        </View>
      )}
      {date && !small ? (
        <Svg width={size * 0.42} height={size * 0.42} viewBox="0 0 100 100" style={{ position: 'absolute', right: -size * 0.04, top: -size * 0.04, transform: [{ rotate: '14deg' }] }}>
          <Circle cx={50} cy={50} r={44} stroke={STAMP_INK} strokeOpacity={0.75} strokeWidth={4} fill="#FFFDF9" fillOpacity={0.55} />
          <Circle cx={50} cy={50} r={35} stroke={STAMP_INK} strokeOpacity={0.5} strokeWidth={2} strokeDasharray="4 4" fill="none" />
          <SvgText x={50} y={57} fill={STAMP_INK} fillOpacity={0.85} fontSize={19} fontWeight="700" textAnchor="middle">{date}</SvgText>
        </Svg>
      ) : null}
    </View>
  );
}

/** A city not stamped yet: an empty perforated outline with the name pencilled in. */
export function StampSlot({ city, size = 44 }: { city: string; size?: number }) {
  const c = useColors();
  return (
    <View accessible accessibilityLabel={`${cityName(city)}, not stamped yet`} style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        <Path d={PERFORATED} fill="none" stroke={c.muted} strokeOpacity={0.55} strokeWidth={2.4} strokeDasharray="5 4" />
      </Svg>
      <Text numberOfLines={1} style={{ fontFamily: fonts.hand, fontSize: Math.max(11, size / 4), color: c.muted }}>{cityName(city).slice(0, 7)}</Text>
    </View>
  );
}

/** Three sample stamps scattered on the page: the welcome and empty-state hero. */
export function StampCluster({ height = 190 }: { height?: number }) {
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ height }}>
      <View style={{ position: 'absolute', left: '4%', top: height * 0.16 }}><Stamp city="Kyoto" date="5 APR" size={height * 0.58} /></View>
      <View style={{ position: 'absolute', right: '8%', top: 0 }}><Stamp city="Paris" date="2 JUN" size={height * 0.5} /></View>
      <View style={{ position: 'absolute', left: '38%', top: height * 0.5 }}><Stamp city="Mumbai" date="8 NOV" size={height * 0.44} /></View>
    </View>
  );
}

/** Citron marker behind a few words. Nest inside a Text. */
export function Mark({ children }: { children: ReactNode }) {
  const c = useColors();
  return <Text style={{ backgroundColor: c.mark, color: '#2B1433' }}>{children}</Text>;
}

export function Hand({ children, size = 20, color, style }: { children: ReactNode; size?: number; color?: string; style?: object }) {
  const c = useColors();
  return <Text style={[{ fontFamily: fonts.hand, fontSize: size, lineHeight: size * 1.2, color: color ?? c.accent }, style]}>{children}</Text>;
}

/** Roamie's one sentence, set in the serif. */
export function Say({ children }: { children: ReactNode }) {
  const c = useColors();
  return <Text accessibilityRole="header" style={[font.title, { color: c.text, fontSize: 24, lineHeight: 31 }]}>{children}</Text>;
}

/** Lined lavender paper. */
export function Paper({ children, style, lines = true }: { children: ReactNode; style?: ViewStyle; lines?: boolean }) {
  const c = useColors();
  return (
    <View style={[styles.paper, { backgroundColor: c.paper }, style]}>
      {lines ? <View pointerEvents="none" style={StyleSheet.absoluteFill}>{Array.from({ length: 40 }, (_, i) => <View key={i} style={{ position: 'absolute', left: 0, right: 0, top: 31 + i * 32, height: 1, backgroundColor: c.paperLine }} />)}</View> : null}
      {children}
    </View>
  );
}

/** Bookmark tabs for trip days. */
export function DayTabs({ count, selected, today, onSelect }: { count: number; selected: number; today?: number; onSelect: (index: number) => void }) {
  const c = useColors();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 2 }} accessibilityRole="tablist">
      {Array.from({ length: count }, (_, i) => {
        const on = i === selected;
        const past = today !== undefined && i < today;
        return (
          <Pressable key={i} accessibilityRole="tab" accessibilityLabel={`Day ${i + 1}${i === today ? ', today' : ''}`} accessibilityState={{ selected: on }} onPress={() => onSelect(i)}
            style={[styles.bookmark, { backgroundColor: on ? c.accent : past ? c.accentSoft : c.card }]}>
            <Text style={{ fontSize: 10, fontWeight: '700', color: on ? c.onAccent : c.muted, opacity: on ? 0.8 : 1 }}>Day</Text>
            <Text style={{ fontFamily: fonts.serif, fontSize: 18, color: on ? c.onAccent : c.text }}>{i + 1}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

type RouteCity = { name: string; days: string; coords?: { latitude: number; longitude: number } };
const LAND = require('../../assets/map/land.json') as LandRing[];
const BORDERS = require('../../assets/map/borders.json') as LandRing[];

/** The trip's route. With coordinates for every city it's drawn on real coastlines in the journal style; otherwise a stylised path. */
export function RouteMap({ cities, reached, height = 200 }: { cities: RouteCity[]; reached: number; height?: number }) {
  const coords = cities.map(city => city.coords);
  if (coords.length && coords.every(Boolean)) return <CoastMap cities={cities} coords={coords as LatLng[]} reached={reached} height={height} />;
  return <StylisedRoute cities={cities} reached={reached} height={height} />;
}

function CoastMap({ cities, coords, reached, height }: { cities: RouteCity[]; coords: LatLng[]; reached: number; height: number }) {
  const c = useColors();
  // Land a step lighter than the sea in both themes.
  const landFill = useAppColorScheme() === 'dark' ? c.card : c.surface;
  const [width, setWidth] = useState(0);
  const view = useMemo(() => (width ? fitView(coords, width, height) : null), [coords, width, height]);
  const land = useMemo(() => (view ? landPath(LAND, view) : ''), [view]);
  const borders = useMemo(() => (view ? landPath(BORDERS, view, false) : ''), [view]);
  const spots = view ? coords.map(view.project) : [];
  const pins = spreadPins(spots);
  const labels = view ? placeLabels(pins, width, height, 96, 26) : [];
  return (
    <View accessible accessibilityLabel={`Map of the route: ${cities.map(city => city.name).join(', then ')}`} onLayout={e => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={{ height, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: c.paper }}>
      {view ? (
        <Svg width={width} height={height}>
          <Path d={land} fill={landFill} stroke={c.text} strokeOpacity={0.4} strokeWidth={1.2} strokeLinejoin="round" />
          <Path d={borders} fill="none" stroke={c.text} strokeOpacity={0.25} strokeWidth={1} strokeDasharray="4 3" />
          {pins.slice(1).map((p, i) => <Path key={i} d={`M${pins[i].x} ${pins[i].y}L${p.x} ${p.y}`} stroke={c.accent} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={i < reached ? undefined : '6 6'} />)}
          {pins.map((p, i) => (
            <G key={i}>
              {p.x !== spots[i].x || p.y !== spots[i].y ? <><Path d={`M${spots[i].x} ${spots[i].y}L${p.x} ${p.y}`} stroke={c.accent} strokeWidth={1} /><Circle cx={spots[i].x} cy={spots[i].y} r={2.5} fill={c.accent} /></> : null}
              <Circle cx={p.x} cy={p.y} r={11} fill={i <= reached ? c.accent : c.surface} stroke={c.accent} strokeWidth={2} />
              <SvgText x={p.x} y={p.y + 4.5} fontSize={12} fontWeight="700" textAnchor="middle" fill={i <= reached ? c.onAccent : c.accent}>{i + 1}</SvgText>
            </G>
          ))}
        </Svg>
      ) : null}
      {pins.map((_, i) => (
        <View key={i} style={{ position: 'absolute', left: labels[i].left, top: labels[i].top, width: 96, backgroundColor: c.surface, borderRadius: 10, borderWidth: 1.5, borderColor: i <= reached ? c.accent : c.border, paddingHorizontal: 8, paddingVertical: 3 }}>
          <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: '700', color: i <= reached ? c.accent : c.text }}>
            {cities[i].name} <Text style={{ fontSize: 11, fontWeight: '400', color: c.muted }}>{cities[i].days.replace(/^Days? /, '')}</Text>
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A stylised route through the trip's cities: pins in order, dashed where the trip hasn't reached yet. */
function StylisedRoute({ cities, reached, height }: { cities: RouteCity[]; reached: number; height: number }) {
  const c = useColors();
  const n = cities.length;
  const points = cities.map((_, i) => {
    const t = n === 1 ? 0.5 : i / (n - 1);
    return { x: 18 + t * 64, y: 78 - t * 56 + (i % 2 ? 10 : -6) };
  });
  const segment = (a: typeof points[number], b: typeof points[number]) => `M${a.x} ${a.y} Q${(a.x + b.x) / 2 + 8} ${(a.y + b.y) / 2 + 8} ${b.x} ${b.y}`;
  return (
    <View accessible accessibilityLabel={`Route: ${cities.map(city => city.name).join(', then ')}`} style={{ height, borderRadius: radius.lg, backgroundColor: c.paper, overflow: 'hidden' }}>
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        {points.slice(1).map((p, i) => <Path key={i} d={segment(points[i], p)} stroke={c.accent} strokeWidth={i < reached ? 1.4 : 1} strokeDasharray={i < reached ? undefined : '2.5 2'} fill="none" />)}
        {points.map((p, i) => <Circle key={i} cx={p.x} cy={p.y} r={2.6} fill={i <= reached ? c.accent : c.surface} stroke={c.accent} strokeWidth={1} />)}
      </Svg>
      {points.map((p, i) => (
        <View key={i} style={{ position: 'absolute', left: `${Math.min(p.x, 70)}%`, top: `${p.y + 4}%`, backgroundColor: c.surface, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 }}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: c.text }}>{cities[i].name}</Text>
          <Text style={{ fontSize: 11, color: c.muted }}>{cities[i].days}</Text>
        </View>
      ))}
    </View>
  );
}

export type AskAction = { label: string; icon: SFSymbol; onPress: () => void };

/** One bar for every tool: suggestion chips above, Ask field and mic below. */
export function AskBar({ actions, onAsk, onMic, onCamera, bottom }: { actions: AskAction[]; onAsk: () => void; onMic: () => void; onCamera?: () => void; bottom: number }) {
  const c = useColors();
  return (
    <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: bottom + space.sm, paddingTop: space.sm, backgroundColor: c.background }}>
      <View style={{ flexDirection: 'row', gap: space.sm, paddingHorizontal: space.md, paddingBottom: space.sm }}>
        {actions.map(a => (
          <Pressable key={a.label} accessibilityRole="button" accessibilityLabel={a.label} onPress={a.onPress} style={({ pressed }) => [styles.suggest, { backgroundColor: c.surface, borderColor: c.border, opacity: pressed ? 0.7 : 1 }]}>
            <Icon name={a.icon} size={18} color={c.accent} />
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={{ fontSize: 12, fontWeight: '600', color: c.text }}>{a.label}</Text>
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: space.sm, paddingHorizontal: space.md, alignItems: 'center' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Ask Roamie" onPress={onAsk} style={[styles.ask, { backgroundColor: c.surface, borderColor: c.border }]}>
          <Icon name="sparkles" size={18} color={c.accent} />
          <Text style={{ flex: 1, fontSize: 16, color: c.muted }}>Ask Roamie</Text>
          {onCamera ? <Pressable accessibilityRole="button" accessibilityLabel="Read a sign or menu" hitSlop={8} onPress={onCamera}><Icon name="camera.fill" size={20} color={c.text} /></Pressable> : null}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Talk" onPress={onMic} style={({ pressed }) => [styles.mic, { backgroundColor: c.accent, opacity: pressed ? 0.85 : 1 }]}>
          <Icon name="mic.fill" size={22} color={c.onAccent} />
        </Pressable>
      </View>
    </View>
  );
}

export const ASK_BAR_HEIGHT = 130;

const styles = StyleSheet.create({
  stampTag: { position: 'absolute', alignSelf: 'center', maxWidth: '86%', backgroundColor: '#FFFDF9', borderWidth: 1.5, borderColor: STAMP_INK },
  paper: { borderRadius: radius.md, padding: space.md, overflow: 'hidden' },
  bookmark: { width: 42, height: 54, borderTopLeftRadius: 9, borderTopRightRadius: 9, borderBottomLeftRadius: 4, borderBottomRightRadius: 4, alignItems: 'center', justifyContent: 'center' },
  suggest: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 52, paddingHorizontal: 4, borderRadius: radius.md, borderWidth: 1 },
  ask: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 52, borderRadius: radius.pill, borderWidth: 1, paddingHorizontal: space.md },
  mic: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
});
