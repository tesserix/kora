import { useRouter } from 'expo-router';
import { useRef } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import { Text } from '@/components/typography';
import { Hand, Mark, Paper, Stamp } from '@/components/journal';
import { Button, Card, Icon } from '@/components/ui';
import { font, space, useColors } from '@/constants/theme';
import { useAuth } from '@/lib/auth';
import { earnedStamps, localDate, stampDate } from '@/lib/journal';
import { useTrips } from '@/lib/trip-store';

const MILESTONES = [5, 10, 25, 50];

export default function Passport() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const page = useRef<View>(null);
  const { customer } = useAuth();
  const { trips } = useTrips();
  const stamps = earnedStamps(trips, localDate());
  const cities = new Set(stamps.map(s => s.city.toLowerCase())).size;
  const countries = new Set(trips.flatMap(t => (t.stays ?? []).filter(s => stamps.some(x => x.tripId === t.id && s.destination.label.startsWith(x.city))).map(s => s.destination.countryCode))).size;
  const next = MILESTONES.find(m => m > cities);
  const name = customer?.name?.split(' ')[0];

  async function share() {
    try {
      const uri = await captureRef(page, { format: 'png', quality: 1 });
      await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: 'My Roamie passport' });
    } catch { /* sharing cancelled or unavailable */ }
  }

  return (
    <ScrollView style={{ backgroundColor: c.background }} contentContainerStyle={{ paddingTop: insets.top + 56, paddingBottom: insets.bottom + space.xl, paddingHorizontal: space.md, gap: space.md }}>
      <View ref={page} collapsable={false} style={{ backgroundColor: c.background, gap: space.sm }}>
        <Hand size={22}>{name ? `${name}'s passport` : 'Your passport'}</Hand>
        <Text accessibilityRole="header" style={[font.largeTitle, { color: c.text }]}>{cities} {cities === 1 ? 'city' : 'cities'}{countries ? <>, <Mark>{countries} {countries === 1 ? 'country' : 'countries'}</Mark></> : null}</Text>
        <Paper style={{ minHeight: 260, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-around', alignItems: 'center', gap: space.md, paddingVertical: space.lg }}>
          {stamps.length ? stamps.map(s => (
            <Pressable key={`${s.tripId}:${s.city}`} accessibilityRole="button" accessibilityLabel={`${s.city} stamp, ${stampDate(s.date)}`} onPress={() => router.push({ pathname: '/stamp', params: { trip: s.tripId, city: s.city } })}>
              <Stamp city={s.label} date={stampDate(s.date)} size={92} />
            </Pressable>
          )) : <View style={{ alignItems: 'center', gap: space.sm, padding: space.lg }}>
            <Hand size={22}>Your first stamp lands on day one.</Hand>
            <Text style={[font.body, { color: c.muted, textAlign: 'center' }]}>Each city you visit on a trip gets its own stamp here.</Text>
          </View>}
        </Paper>
      </View>
      {next ? <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Icon name="checkmark.seal.fill" size={24} color={c.accent} />
        <View style={{ flex: 1 }}>
          <Text style={[font.headline, { color: c.text }]}>{next - cities} {next - cities === 1 ? 'city' : 'cities'} to your next milestone</Text>
          <Text style={[font.caption, { color: c.muted }]}>{next} cities earns a gold border</Text>
        </View>
      </Card> : null}
      {stamps.length ? <Button label="Share your passport" icon="square.and.arrow.up" onPress={() => { void share(); }} /> : null}
      <Button label="All your journeys" kind="secondary" icon="book.closed.fill" onPress={() => router.push('/trips')} />
    </ScrollView>
  );
}
