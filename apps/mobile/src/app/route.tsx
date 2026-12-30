import { useLocalSearchParams } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/typography';
import { RouteMap, Stamp, StampSlot } from '@/components/journal';
import { Card } from '@/components/ui';
import { font, space, useColors } from '@/constants/theme';
import { dayRange, earnedStamps, localDate, todayIndex, tripCities } from '@/lib/journal';
import { format } from '@/lib/money';
import { useTrips } from '@/lib/trip-store';

/** The whole trip at a glance: the path fills in as you go and each city's stamp sits on its stop. */
export default function Route() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { trip: tripId } = useLocalSearchParams<{ trip: string }>();
  const trip = useTrips().trips.find(t => t.id === tripId);
  if (!trip) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  const today = localDate();
  const cities = tripCities(trip);
  const now = todayIndex(trip, today);
  const reached = now < 0 ? (today > trip.endDate ? cities.length - 1 : -1) : cities.findIndex(x => now >= x.first && now <= x.last);
  const stamped = earnedStamps([trip], today).length;
  const spentMinor = trip.days.flatMap(d => d.stops).reduce((sum, s) => sum + s.costMinor, 0);
  return (
    <ScrollView style={{ backgroundColor: c.background }} contentContainerStyle={{ paddingTop: insets.top + 56, paddingBottom: insets.bottom + space.xl, paddingHorizontal: space.md, gap: space.md }}>
      <Text accessibilityRole="header" style={[font.largeTitle, { color: c.text }]}>{trip.title}</Text>
      <RouteMap cities={cities.map(x => ({ name: x.name, days: dayRange(x), coords: x.coords }))} reached={reached} height={340} />
      <Text style={[font.body, { color: c.muted }]}>{stamped} of {cities.length} stamps · {trip.days.length} {trip.days.length === 1 ? 'day' : 'days'}{spentMinor ? ` · ${format(spentMinor, trip.currency)} planned` : ''}</Text>
      {cities.map(x => (
        <Card key={x.name} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          {trip.days[x.first].date <= today ? <Stamp city={x.label} size={52} /> : <StampSlot city={x.name} size={52} />}
          <View style={{ flex: 1 }}>
            <Text style={[font.title, { color: c.text, fontSize: 19 }]}>{x.name}</Text>
            <Text style={[font.caption, { color: c.muted }]}>{dayRange(x)} · {stopCount(trip.days.slice(x.first, x.last + 1).reduce((n, d) => n + d.stops.length, 0))}</Text>
          </View>
        </Card>
      ))}
    </ScrollView>
  );
}

const stopCount = (n: number) => (n === 0 ? 'Nothing planned yet' : n === 1 ? '1 stop' : `${n} stops`);
