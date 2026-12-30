import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/typography';
import { Hand, Mark, Paper, RouteMap, Stamp, StampSlot } from '@/components/journal';
import { Button } from '@/components/ui';
import { font, fonts, space, useColors } from '@/constants/theme';
import { dayPhotos, dayRange, earnedStamps, localDate, stampDate, tripCities } from '@/lib/journal';
import { useTripNotes } from '@/lib/journal-notes';
import { exportTrip, shareFile } from '@/lib/trip-media';
import { useTrips } from '@/lib/trip-store';

const longDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

/** The trip as a book: a cover with its stamps, then one page per day with photos, notes and stops. */
export default function MemoryBook() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { trip: tripId } = useLocalSearchParams<{ trip: string }>();
  const { trips, accountId } = useTrips();
  const trip = trips.find(t => t.id === tripId);
  const notes = useTripNotes(accountId, tripId ?? '');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  if (!trip) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  const today = localDate();
  const cities = tripCities(trip);
  const stamped = new Set(earnedStamps([trip], today).map(s => s.city));

  async function savePdf() {
    if (!trip) return;
    setBusy(true); setError('');
    try { await shareFile(await exportTrip(accountId, trip, 'album'), 'application/pdf'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not make the PDF. Try again.'); }
    finally { setBusy(false); }
  }

  return (
    <ScrollView style={{ backgroundColor: c.background }} contentContainerStyle={{ paddingTop: insets.top + 56, paddingBottom: insets.bottom + space.xl, paddingHorizontal: space.md, gap: space.lg }}>
      <Paper style={{ padding: space.lg, gap: space.md, alignItems: 'center' }}>
        <Hand>Memory book</Hand>
        <Text accessibilityRole="header" style={[font.largeTitle, { color: c.text, textAlign: 'center' }]}>{trip.title}</Text>
        <Text style={[font.body, { color: c.muted }]}>{stampDate(trip.startDate)} – {stampDate(trip.endDate)} · {trip.days.length} {trip.days.length === 1 ? 'day' : 'days'}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm, paddingVertical: space.sm }}>
          {cities.map(x => stamped.has(x.name) ? <Stamp key={x.name} city={x.label} size={88} /> : <StampSlot key={x.name} city={x.name} size={80} />)}
        </View>
      </Paper>

      <Paper style={{ padding: space.lg, gap: space.md }}>
        <Text accessibilityRole="header" style={[font.title, { color: c.text }]}>The route</Text>
        <RouteMap cities={cities.map(x => ({ name: x.name, days: dayRange(x), coords: x.coords }))} reached={cities.length - 1} height={220} />
      </Paper>

      {trip.days.map((day, i) => {
        const photos = dayPhotos(trip, i).slice(0, 4);
        const written = notes[i] ?? [];
        const city = cities.find(x => i >= x.first && i <= x.last)?.name ?? trip.destination;
        if (!photos.length && !written.length && !day.stops.length) return null;
        return (
          <Paper key={day.date} style={{ padding: space.lg, gap: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.sm }}>
              <Text accessibilityRole="header" style={[font.title, { color: c.text }]}>Day {i + 1} · {city}</Text>
              <Text style={[font.caption, { color: c.muted }]}>{longDate(day.date)}</Text>
            </View>
            {photos.length ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md, justifyContent: 'center' }}>
                {photos.map((p, n) => (
                  <View key={p.id} style={[styles.polaroid, { transform: [{ rotate: `${n % 2 ? 3 : -3}deg` }] }]}>
                    <Image source={{ uri: p.uri }} style={{ width: 128, height: 128 }} contentFit="cover" accessibilityLabel={p.caption || `Photo from day ${i + 1}`} />
                    {p.caption ? <Text numberOfLines={1} style={{ fontFamily: fonts.hand, fontSize: 15, color: '#2B1433', maxWidth: 128 }}>{p.caption}</Text> : null}
                  </View>
                ))}
              </View>
            ) : null}
            {written.map(n => <Hand key={n.id} size={21} color={c.text}>{n.text}</Hand>)}
            {day.stops.length ? (
              <View style={{ gap: 4 }}>
                {day.stops.map(s => <Text key={s.id} style={[font.body, { color: c.muted }]}>{s.time}  {s.title}</Text>)}
              </View>
            ) : null}
          </Paper>
        );
      })}

      <View style={{ gap: space.sm }}>
        <Text style={[font.body, { color: c.muted }]}>Photos and notes you add to a <Mark>day’s page</Mark> land here.</Text>
        <Button label="Save as PDF" icon="square.and.arrow.up" busy={busy} onPress={() => { void savePdf(); }} />
        <Button label="See it as a printed book" kind="secondary" icon="printer.fill" onPress={() => router.push({ pathname: '/print', params: { trip: trip.id } })} />
        {error ? <Text accessibilityRole="alert" style={[font.body, { color: c.danger }]}>{error}</Text> : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  polaroid: { backgroundColor: '#FFFFFF', padding: 6, paddingBottom: 8, gap: 4, shadowColor: '#2B1433', shadowOpacity: 0.16, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3 },
});
