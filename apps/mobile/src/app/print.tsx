import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/typography';
import { Hand, Stamp, cityInk } from '@/components/journal';
import { Button, Card } from '@/components/ui';
import { font, fonts, radius, space, useColors } from '@/constants/theme';
import { earnedStamps, localDate, stampDate, tripCities } from '@/lib/journal';
import { exportTrip, shareFile } from '@/lib/trip-media';
import { useTrips } from '@/lib/trip-store';

/** What the trip would look like as a printed book. Ordering prints isn't available yet, so this shows the book and offers the PDF. */
export default function PrintPreview() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { trip: tripId } = useLocalSearchParams<{ trip: string }>();
  const { trips, accountId } = useTrips();
  const trip = trips.find(t => t.id === tripId);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  if (!trip) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  const stamps = earnedStamps([trip], localDate());
  const cities = tripCities(trip);
  const pages = 2 + trip.days.length * 2;

  async function savePdf() {
    if (!trip) return;
    setBusy(true); setError('');
    try { await shareFile(await exportTrip(accountId, trip, 'album'), 'application/pdf'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not make the PDF. Try again.'); }
    finally { setBusy(false); }
  }

  return (
    <ScrollView style={{ backgroundColor: c.background }} contentContainerStyle={{ paddingTop: insets.top + 56, paddingBottom: insets.bottom + space.xl, paddingHorizontal: space.md, gap: space.lg }}>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={[font.largeTitle, { color: c.text }]}>Your journey, printed</Text>
        <Text style={[font.body, { color: c.muted }]}>A preview of {trip.title} as a hardcover book.</Text>
      </View>

      <View accessible accessibilityLabel={`Book cover: ${trip.title}`} style={{ alignSelf: 'center', flexDirection: 'row', shadowColor: '#2B1433', shadowOpacity: 0.22, shadowRadius: 14, shadowOffset: { width: 4, height: 8 }, elevation: 6 }}>
        <View style={{ width: 18, backgroundColor: cityInk(cities[0]?.name ?? trip.destination), borderTopLeftRadius: 6, borderBottomLeftRadius: 6 }} />
        <View style={{ width: 240, height: 320, backgroundColor: c.paper, borderTopRightRadius: 10, borderBottomRightRadius: 10, padding: space.lg, justifyContent: 'space-between' }}>
          <View style={{ gap: 4 }}>
            <Hand size={18}>A Roamie journey</Hand>
            <Text style={{ fontFamily: fonts.serif, fontSize: 26, lineHeight: 31, color: c.text }}>{trip.title}</Text>
            <Text style={[font.caption, { color: c.muted }]}>{stampDate(trip.startDate)} – {stampDate(trip.endDate)}</Text>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {stamps.slice(0, 4).map(s => <Stamp key={s.city} city={s.label} size={62} />)}
          </View>
        </View>
      </View>

      <Card style={{ gap: space.sm }}>
        {[
          ['Format', 'A5 hardcover, lay-flat'],
          ['Pages', `About ${pages}: a cover, your route, and two pages a day`],
          ['Inside', `${count(stamps.length, 'stamp')}, ${count(trip.photos.length, 'photo')}, your notes`],
        ].map(([k, v]) => (
          <View key={k} style={{ flexDirection: 'row', gap: space.md }}>
            <Text style={[font.headline, { color: c.text, width: 72 }]}>{k}</Text>
            <Text style={[font.body, { color: c.muted, flex: 1 }]}>{v}</Text>
          </View>
        ))}
      </Card>

      <View style={{ padding: space.md, borderRadius: radius.lg, backgroundColor: c.accentSoft, gap: 6 }}>
        <Text style={[font.headline, { color: c.text }]}>Printing isn’t available yet</Text>
        <Text style={[font.body, { color: c.muted }]}>Ordering a printed copy is coming later. For now, save the journey as a PDF and print it anywhere.</Text>
      </View>
      <Button label="Save as PDF" icon="square.and.arrow.up" busy={busy} onPress={() => { void savePdf(); }} />
      {error ? <Text accessibilityRole="alert" style={[font.body, { color: c.danger }]}>{error}</Text> : null}
    </ScrollView>
  );
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
