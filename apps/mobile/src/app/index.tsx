import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/typography';
import { ASK_BAR_HEIGHT, AskBar, DayTabs, Hand, Mark, Paper, RouteMap, Say, Stamp, StampCluster, StampSlot } from '@/components/journal';
import { Button, Card, Icon } from '@/components/ui';
import { font, fonts, radius, space, useColors } from '@/constants/theme';
import { useAuth } from '@/lib/auth';
import { dayPhotos, dayRange, daysUntil, earnedStamps, homeTrip, localDate, stampDate, todayIndex, tripCities, tripPhase } from '@/lib/journal';
import { useTrips } from '@/lib/trip-store';
import type { Trip } from '@/lib/trips';

const seenKey = (account: string) => `kora.stamps.seen.v1.${encodeURIComponent(account)}`;

function nextStop(trip: Trip, index: number, now: Date) {
  const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return [...trip.days[index].stops].sort((a, b) => a.time.localeCompare(b.time)).find(stop => stop.time >= clock);
}

export default function Home() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { customer } = useAuth();
  const { trips, accountId } = useTrips();
  const [now, setNow] = useState(() => new Date());
  useFocusEffect(useCallback(() => setNow(new Date()), []));
  const today = localDate(now);
  const trip = useMemo(() => homeTrip(trips, today), [trips, today]);
  const phase = trip ? tripPhase(trip, today) : null;
  const current = trip ? todayIndex(trip, today) : -1;
  const [day, setDay] = useState(Math.max(current, 0));
  const dayKey = `${trip?.id}:${current}`, [shownKey, setShownKey] = useState(dayKey);
  if (dayKey !== shownKey) { setShownKey(dayKey); setDay(Math.max(current, 0)); }

  // Arriving in a new city opens its stamp once. Older stamps are marked seen quietly.
  useEffect(() => {
    if (!trip || phase !== 'during') return;
    const stamps = earnedStamps([trip], today);
    let live = true;
    void AsyncStorage.getItem(seenKey(accountId)).then(raw => {
      const seen = new Set<string>(raw ? JSON.parse(raw) : []);
      const fresh = stamps.filter(s => !seen.has(`${s.tripId}:${s.city}`));
      if (!live || !fresh.length) return;
      stamps.forEach(s => seen.add(`${s.tripId}:${s.city}`));
      void AsyncStorage.setItem(seenKey(accountId), JSON.stringify([...seen]));
      const latest = fresh[fresh.length - 1];
      router.push({ pathname: '/stamp', params: { trip: trip.id, city: latest.city } });
    }).catch(() => {});
    return () => { live = false; };
  }, [trip, phase, today, accountId, router]);

  const open = (pathname: string, params?: Record<string, string>) => router.push({ pathname: pathname as never, params });
  const initial = (customer?.name ?? customer?.email ?? 'R').trim()[0]?.toUpperCase() ?? 'R';
  const cities = trip ? tripCities(trip) : [];
  const stamped = trip ? earnedStamps([trip], today).length : 0;

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + space.sm, paddingHorizontal: space.md, paddingBottom: ASK_BAR_HEIGHT + insets.bottom + space.lg, gap: space.md }}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Your passport and journeys" onPress={() => open('/passport')} style={[styles.avatar, { backgroundColor: c.text }]}>
            <Text style={{ color: c.background, fontWeight: '700' }}>{initial}</Text>
          </Pressable>
          <View style={{ flex: 1 }}>
            {trip ? <>
              <Text numberOfLines={1} style={[font.headline, { color: c.text }]}>{trip.title}</Text>
              <Text numberOfLines={1} style={[font.caption, { color: c.muted }]}>{phase === 'during' ? `${trip.days[current].destination?.split(',')[0] ?? trip.destination} · Day ${current + 1} of ${trip.days.length}` : phase === 'before' ? `${trip.days.length} ${trip.days.length === 1 ? 'day' : 'days'} · starts ${stampDate(trip.startDate)}` : 'Home again'}</Text>
            </> : <Text style={[font.headline, { color: c.text }]}>Kora</Text>}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Emergency help" onPress={() => open('/sos')} style={[styles.sos, { backgroundColor: c.dangerSoft }]}>
            <Icon name="phone.fill" size={13} color={c.danger} /><Text style={{ color: c.danger, fontWeight: '700', fontSize: 13 }}>SOS</Text>
          </Pressable>
        </View>

        {!trip ? <Empty onStart={() => open('/trips', { new: '1' })} /> : null}

        {trip && phase === 'during' ? <>
          {(() => {
            const next = day === current ? nextStop(trip, day, now) : undefined;
            return <Say>{next ? <>Next: <Mark>{next.title}</Mark> at {next.time}.</> : <>Day {day + 1} in <Mark>{trip.days[day].destination?.split(',')[0] ?? trip.destination}</Mark>.</>}</Say>;
          })()}
          <DayTabs count={trip.days.length} selected={day} today={current} onSelect={setDay} />
          <DayStops trip={trip} index={day} onPlan={() => open('/trips', { trip: trip.id })} />
          <TodayPage trip={trip} index={day} onAdd={() => open('/quick-add', { trip: trip.id, day: String(day) })} />
          <Pressable accessibilityRole="button" accessibilityLabel="See the whole route" onPress={() => open('/route', { trip: trip.id })}>
            <RouteMap cities={cities.map(city => ({ name: city.name, days: dayRange(city), coords: city.coords }))} reached={cities.findIndex(city => current >= city.first && current <= city.last)} height={170} />
          </Pressable>
        </> : null}

        {trip && phase === 'before' ? <>
          <Say>{cities[0]?.name ?? trip.destination} in <Mark>{daysUntil(trip, today)} {daysUntil(trip, today) === 1 ? 'day' : 'days'}</Mark>.</Say>
          <Pressable accessibilityRole="button" accessibilityLabel="See the whole route" onPress={() => open('/route', { trip: trip.id })}>
            <RouteMap cities={cities.map(city => ({ name: city.name, days: dayRange(city), coords: city.coords }))} reached={-1} />
          </Pressable>
          <View style={{ flexDirection: 'row', gap: space.sm, justifyContent: 'center' }}>{cities.map(city => <StampSlot key={city.name} city={city.name} size={52} />)}</View>
          <Hand style={{ textAlign: 'center' }}>{cities.length} {cities.length === 1 ? 'stamp' : 'stamps'} to collect</Hand>
          <Button label="Open the plan and packing list" icon="calendar" onPress={() => open('/trips', { trip: trip.id })} />
        </> : null}

        {trip && phase === 'after' ? <>
          {trip.photos.length ? <Say>{trip.days.length} {trip.days.length === 1 ? 'day' : 'days'}, {cities.length} {cities.length === 1 ? 'city' : 'cities'}, <Mark>{trip.photos.length} {trip.photos.length === 1 ? 'photo' : 'photos'}</Mark> worth keeping.</Say> : <Say>{trip.days.length} {trip.days.length === 1 ? 'day' : 'days'}, <Mark>{cities.length} {cities.length === 1 ? 'city' : 'cities'}</Mark> to remember.</Say>}
          <Paper style={{ minHeight: 200, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
            {cities.map(city => <Stamp key={city.name} city={city.label} date={stampDate(trip.days[city.first].date)} size={84} />)}
          </Paper>
          <Polaroids trip={trip} />
          <Button label="Open the memory book" icon="book.closed.fill" onPress={() => open('/memory', { trip: trip.id })} />
          <Button label="See your passport" kind="secondary" onPress={() => open('/passport')} />
          <Hand style={{ textAlign: 'center' }}>{stamped} {stamped === 1 ? 'stamp' : 'stamps'} from this trip</Hand>
        </> : null}

        {trips.length ? <Pressable accessibilityRole="button" accessibilityLabel="All your journeys" onPress={() => open('/trips')} style={({ pressed }) => [styles.link, { opacity: pressed ? 0.6 : 1 }]}>
          <Icon name="book.closed.fill" size={16} color={c.accent} /><Text style={{ color: c.accent, fontWeight: '600' }}>All your journeys</Text>
        </Pressable> : null}
      </ScrollView>
      <AskBar bottom={insets.bottom}
        actions={[
          { label: 'Translate', icon: 'character.bubble.fill', onPress: () => open('/talk') },
          { label: 'Add expense', icon: 'banknote.fill', onPress: () => open('/wallet') },
          { label: 'Food nearby', icon: 'fork.knife', onPress: () => open('/nearby') },
          ...(trip ? [{ label: 'Passport', icon: 'checkmark.seal.fill' as const, onPress: () => open('/passport') }] : []),
        ]}
        onAsk={() => open('/ask', trip ? { trip: trip.id } : undefined)} onMic={() => open('/talk')} />
    </View>
  );
}

function Empty({ onStart }: { onStart: () => void }) {
  const c = useColors();
  return <View style={{ gap: space.lg, paddingTop: space.lg }}>
    <StampCluster />
    <Text accessibilityRole="header" style={[font.largeTitle, { color: c.text, fontSize: 34, lineHeight: 40 }]}>Every trip becomes a <Mark>journey</Mark>.</Text>
    <Text style={[font.body, { color: c.muted }]}>Collect a stamp in every city, keep photos and notes day by day, and get help with words and money on the way.</Text>
    <Button label="Start your first trip" onPress={onStart} />
  </View>;
}

function DayStops({ trip, index, onPlan }: { trip: Trip; index: number; onPlan: () => void }) {
  const c = useColors();
  const stops = [...trip.days[index].stops].sort((a, b) => a.time.localeCompare(b.time));
  if (!stops.length) return <Card style={{ alignItems: 'flex-start', gap: space.sm }}>
    <Text style={[font.body, { color: c.muted }]}>Nothing planned for Day {index + 1}. That&apos;s allowed.</Text>
    <Button label="Add a stop" kind="secondary" icon="plus" onPress={onPlan} />
  </Card>;
  return <Card style={{ gap: 0, paddingVertical: space.sm }}>
    {stops.map((stop, i) => <View key={stop.id} style={{ flexDirection: 'row', gap: 12, paddingVertical: 8 }}>
      <Text style={{ width: 44, fontFamily: fonts.serif, fontSize: 13, color: c.muted, paddingTop: 2 }}>{stop.time}</Text>
      <View style={{ alignItems: 'center', width: 12 }}>
        <View style={{ width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: c.accent, backgroundColor: c.surface, marginTop: 4 }} />
        {i < stops.length - 1 ? <View style={{ flex: 1, width: 2, backgroundColor: c.border, marginTop: 2 }} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[font.headline, { color: c.text, fontSize: 16 }]}>{stop.title}</Text>
        {stop.note ? <Text numberOfLines={2} style={[font.caption, { color: c.muted }]}>{stop.note}</Text> : null}
      </View>
    </View>)}
  </Card>;
}

function TodayPage({ trip, index, onAdd }: { trip: Trip; index: number; onAdd: () => void }) {
  const c = useColors();
  const photos = dayPhotos(trip, index);
  const city = trip.days[index].destination ?? trip.destination;
  const stamped = tripCities(trip).some(x => x.first === index);
  return <Pressable accessibilityRole="button" accessibilityLabel={`Add to Day ${index + 1}`} onPress={onAdd} style={({ pressed }) => [styles.page, { backgroundColor: c.paper, opacity: pressed ? 0.85 : 1 }]}>
    {photos.slice(0, 2).map((photo, i) => <View key={photo.id} style={[styles.mini, { transform: [{ rotate: i ? '4deg' : '-5deg' }] }]}><Image source={{ uri: photo.uri }} style={{ flex: 1 }} contentFit="cover" /></View>)}
    {stamped ? <Stamp city={city} size={44} /> : null}
    <View style={{ flex: 1 }}>
      <Text style={[font.headline, { color: c.text }]}>{index === todayIndex(trip, localDate()) ? "Today's page" : `Day ${index + 1} page`}</Text>
      <Text style={[font.caption, { color: c.muted }]}>{photos.length ? `${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}` : 'Add a photo or a note'}{stamped ? ' · 1 stamp' : ''}</Text>
    </View>
    <View style={[styles.add, { backgroundColor: c.accent }]}><Icon name="plus" size={18} color={c.onAccent} /></View>
  </Pressable>;
}

function Polaroids({ trip }: { trip: Trip }) {
  if (!trip.photos.length) return null;
  return <View style={{ flexDirection: 'row', justifyContent: 'center', gap: space.md, paddingVertical: space.sm }}>
    {trip.photos.slice(0, 2).map((photo, i) => <View key={photo.id} style={[styles.polaroid, { transform: [{ rotate: i ? '5deg' : '-4deg' }] }]}>
      <View style={[styles.tape, { backgroundColor: i ? 'rgba(198,166,214,0.85)' : 'rgba(229,242,99,0.8)' }]} />
      <Image source={{ uri: photo.uri }} style={{ width: 130, height: 130 }} contentFit="cover" />
      <Hand size={16} style={{ textAlign: 'center', marginTop: 4 }}>{photo.caption || trip.days.find(d => d.date === localDate(new Date(photo.creationTime)))?.destination?.split(',')[0] || trip.destination}</Hand>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 48 },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  sos: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 36, paddingHorizontal: 12, borderRadius: radius.pill },
  page: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: radius.md },
  mini: { width: 42, height: 48, backgroundColor: '#FFFFFF', padding: 3, paddingBottom: 8, shadowColor: '#2B1433', shadowOpacity: 0.18, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
  add: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  polaroid: { backgroundColor: '#FFFFFF', padding: 6, paddingBottom: 10, shadowColor: '#2B1433', shadowOpacity: 0.18, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3 },
  tape: { position: 'absolute', top: -8, alignSelf: 'center', left: 50, width: 54, height: 16, zIndex: 1, transform: [{ rotate: '-4deg' }] },
  link: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 48 },
});
