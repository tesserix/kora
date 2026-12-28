import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { SFSymbol } from 'expo-symbols';
import { Text, TextInput } from '@/components/typography';
import { Button, Icon } from '@/components/ui';
import { font, radius, space, useColors } from '@/constants/theme';
import { NOTE_LIMIT, useDayNotes } from '@/lib/journal-notes';
import { choosePhotos, deletePhotos } from '@/lib/trip-media';
import { useTrips } from '@/lib/trip-store';

/** Add to a trip day's page: a photo, a note, or a receipt (which becomes an expense). */
export default function QuickAdd() {
  const c = useColors();
  const router = useRouter();
  const { trip: tripId, day: dayParam } = useLocalSearchParams<{ trip: string; day: string }>();
  const store = useTrips();
  const trip = store.trips.find(t => t.id === tripId);
  const day = Math.max(0, Number(dayParam) || 0);
  const { add } = useDayNotes(store.accountId, tripId ?? '', day);
  const [writing, setWriting] = useState(false), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  if (!trip || !trip.days[day]) return null;
  const date = trip.days[day].date;
  const city = trip.days[day].destination?.split(',')[0] ?? trip.destination;

  async function photos() {
    if (!trip) return;
    setBusy(true); setError(null);
    try {
      const added = await choosePhotos(store.accountId, trip);
      if (!added) return;
      if (added.length + trip.photos.length > 15) { deletePhotos(store.accountId, trip.id, added); throw new Error('Keep up to 15 photos per trip. Remove some in the memory book first.'); }
      // Photos join this day's page; ones taken on another date are filed under this day.
      const noon = new Date(`${date}T12:00:00`).getTime();
      const dated = added.map(p => new Date(p.creationTime).toDateString() === new Date(noon).toDateString() ? p : { ...p, creationTime: noon });
      await store.save({ ...trip, photos: [...dated, ...trip.photos], updatedAt: new Date().toISOString() });
      router.back();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add those photos.'); }
    finally { setBusy(false); }
  }

  async function saveNote() {
    setBusy(true); setError(null);
    try { await add(note); router.back(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save the note.'); }
    finally { setBusy(false); }
  }

  const actions: { label: string; icon: SFSymbol; onPress: () => void }[] = [
    { label: 'Photo', icon: 'camera.fill', onPress: () => { void photos(); } },
    { label: 'Note', icon: 'note.text', onPress: () => setWriting(true) },
    { label: 'Receipt', icon: 'doc.text.viewfinder', onPress: () => router.replace('/wallet') },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: c.surface, padding: space.md, paddingTop: space.lg, gap: space.md }}>
      <View>
        <Text accessibilityRole="header" style={[font.title, { color: c.text }]}>Add to Day {day + 1}</Text>
        <Text style={[font.caption, { color: c.muted }]}>{city} · {new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</Text>
      </View>
      {writing ? <>
        <TextInput accessibilityLabel="Note" autoFocus multiline maxLength={NOTE_LIMIT} value={note} onChangeText={setNote} placeholder="What happened today?" placeholderTextColor={c.faint}
          style={[font.body, styles.note, { color: c.text, backgroundColor: c.paper }]} />
        <Button label="Save note" busy={busy} onPress={() => { void saveNote(); }} />
      </> : <View style={{ flexDirection: 'row', justifyContent: 'space-around' }}>
        {actions.map(a => <Pressable key={a.label} accessibilityRole="button" accessibilityLabel={a.label} disabled={busy} onPress={a.onPress} style={({ pressed }) => ({ alignItems: 'center', gap: 6, opacity: pressed || busy ? 0.6 : 1 })}>
          <View style={[styles.tile, { backgroundColor: c.paper }]}><Icon name={a.icon} size={26} color={c.accent} /></View>
          <Text style={{ fontSize: 13, fontWeight: '600', color: c.text }}>{a.label}</Text>
        </Pressable>)}
      </View>}
      {error ? <Text accessibilityRole="alert" style={[font.caption, { color: c.danger }]}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { width: 64, height: 64, borderRadius: radius.md + 4, alignItems: 'center', justifyContent: 'center' },
  note: { minHeight: 120, borderRadius: radius.md, padding: space.md, textAlignVertical: 'top' },
});
