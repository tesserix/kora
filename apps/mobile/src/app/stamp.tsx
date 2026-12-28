import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import { Text } from '@/components/typography';
import { Hand, Mark, Paper, Stamp, StampSlot } from '@/components/journal';
import { Button } from '@/components/ui';
import { font, space, useColors } from '@/constants/theme';
import { earnedStamps, localDate, stampDate, tripCities } from '@/lib/journal';
import { useTrips } from '@/lib/trip-store';

/** The moment a city's stamp lands. Opened once from home on arrival, or from the passport. */
export default function StampEarned() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const card = useRef<View>(null);
  const { trip: tripId, city } = useLocalSearchParams<{ trip: string; city: string }>();
  const { trips } = useTrips();
  const trip = trips.find(t => t.id === tripId);
  const cities = trip ? tripCities(trip) : [];
  const here = cities.find(x => x.name === city);
  const total = earnedStamps(trips, localDate()).length;
  const onTrip = trip ? earnedStamps([trip], localDate()).length : 0;
  if (!trip || !here) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  const date = stampDate(trip.days[here.first].date);

  async function share() {
    try {
      const uri = await captureRef(card, { format: 'png', quality: 1 });
      await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: `${city} stamp` });
    } catch { /* sharing cancelled or unavailable */ }
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.background, paddingTop: insets.top + 56, paddingBottom: insets.bottom + space.md, paddingHorizontal: space.md, gap: space.md }}>
      <View ref={card} collapsable={false} style={{ flex: 1 }}>
        <Paper style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm }}>
          <Hand size={26}>Welcome to {city}</Hand>
          <Stamp city={here.label} date={date} size={180} />
          <Text accessibilityRole="header" style={[font.largeTitle, { color: c.text, textAlign: 'center' }]}>{city}, <Mark>stamped</Mark></Text>
          <Text style={[font.body, { color: c.muted, textAlign: 'center' }]}>Stamp {total} in your passport · {onTrip} of {cities.length} on this trip</Text>
          <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md }}>
            {cities.map(x => trip.days[x.first].date <= localDate() ? <Stamp key={x.name} city={x.label} size={44} /> : <StampSlot key={x.name} city={x.name} />)}
          </View>
        </Paper>
      </View>
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <Button label="Share" kind="secondary" icon="square.and.arrow.up" style={{ flex: 1 }} onPress={() => { void share(); }} />
        <Button label="See passport" style={{ flex: 1 }} onPress={() => router.replace('/passport')} />
      </View>
    </View>
  );
}
