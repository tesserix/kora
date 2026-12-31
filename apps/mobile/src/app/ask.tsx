import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text, TextInput } from '@/components/typography';
import { Button, Chip, IconButton, Screen, TAB_CLEARANCE } from '@/components/ui';
import { font, radius, space, useColors } from '@/constants/theme';
import { askKora, routeAsk, type AskRoute, type ChatMessage } from '@/lib/ask';
import { useTrips } from '@/lib/trip-store';
import { Avatar } from '@/components/avatar';
import { KoraMark } from '@/components/travel-brand';

const SUGGESTIONS = ['Where should I eat tonight?', 'How do I get around?', 'What can I do on a rainy day?', 'Where can I buy souvenirs?'];
const SCREENS = { '/talk': 'Open Translate', '/wallet': 'Open Budget', '/nearby': 'Open Explore', '/sos': 'Open SOS' } as const;

type Turn = ChatMessage & { action?: AskRoute };

export default function Ask() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { trip: tripId } = useLocalSearchParams<{ trip?: string }>();
  const trip = useTrips().trips.find(t => t.id === tripId);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const list = useRef<FlatList<Turn>>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboard(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  async function send(history: Turn[]) {
    const question = history[history.length - 1].text;
    const action = routeAsk(question);
    if ('path' in action && action.path === '/sos') router.push('/sos' as never); // emergencies don't wait for the model
    setTurns(history); setBusy(true); setFailed(null);
    controller.current?.abort();
    const signal = (controller.current = new AbortController()).signal;
    try {
      const reply = await askKora(history.map(({ role, text }) => ({ role, text })), trip, signal);
      setTurns([...history, { role: 'kora', text: reply, action }]);
    } catch (error) {
      if (signal.aborted) return;
      setFailed(error instanceof Error ? error.message : 'Kora could not answer. Try again.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function submit(text = draft) {
    const question = text.trim();
    if (!question || busy) return;
    setDraft('');
    void send([...turns, { role: 'traveller', text: question }]);
  }

  function open(action: AskRoute, question: string) {
    if ('path' in action) return router.push(action.path as never);
    if (trip) router.push({ pathname: '/trips' as never, params: { trip: trip.id, ask: question, specialist: action.specialist } });
  }

  return (
    <Screen title="Ask Kora" subtitle={trip ? `About ${trip.destination}` : 'Ask anything about travelling'}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={Platform.OS === 'android' ? insets.bottom + space.lg : 0}>
        <FlatList
          ref={list}
          data={turns}
          keyExtractor={(_, i) => String(i)}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
          contentContainerStyle={{ padding: space.md, gap: space.sm, flexGrow: 1 }}
          ListEmptyComponent={
            <View style={{ gap: space.sm }}>
              <Text style={[font.body, { color: c.muted }]}>Ask about food, getting around, things to do or local customs. Kora answers with your trip in mind.</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                {SUGGESTIONS.map(text => <Chip key={text} label={text} onPress={() => submit(text)} />)}
              </View>
            </View>
          }
          renderItem={({ item, index }) => {
            const mine = item.role === 'traveller';
            const action = item.action;
            const label = action && ('path' in action ? SCREENS[action.path] : trip ? 'Find places in your trip manager' : null);
            return (
              <View style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '92%', gap: space.xs }}>
                <View style={{ flexDirection: mine ? 'row-reverse' : 'row', alignItems: 'flex-end', gap: space.sm }}>
                  {mine ? <Avatar size={32} /> : <View style={{ width: 32, height: 32, borderRadius: 10, overflow: 'hidden' }}><KoraMark size={32} /></View>}
                  <View style={{ flexShrink: 1 }}>
                    {/* Sticker shadow: a solid offset copy of the bubble in citron (you) or lilac (Kora). */}
                    <View style={{ position: 'absolute', top: 3, left: 3, right: -3, bottom: -3, borderRadius: radius.md, backgroundColor: mine ? c.mark : c.paperLine }} />
                    <View accessible accessibilityLabel={`${mine ? 'You' : 'Kora'}: ${item.text}`}
                      style={{ backgroundColor: mine ? c.accent : c.surface, borderWidth: mine ? 0 : 2, borderColor: c.text, borderRadius: radius.md, borderBottomRightRadius: mine ? space.xs : radius.md, borderBottomLeftRadius: mine ? radius.md : space.xs, paddingVertical: space.sm, paddingHorizontal: space.md }}>
                      <Text selectable style={[font.body, { color: mine ? c.onAccent : c.text }]}>{item.text}</Text>
                    </View>
                  </View>
                </View>
                {action && label ? <View style={{ marginLeft: mine ? 0 : 40 }}><Chip label={label} onPress={() => open(action, turns[index - 1]?.text ?? '')} /></View> : null}
              </View>
            );
          }}
          ListFooterComponent={busy ? (
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center', paddingTop: space.sm }}>
              <ActivityIndicator color={c.accent} /><Text style={[font.caption, { color: c.muted }]}>Kora is thinking…</Text>
            </View>
          ) : failed ? (
            <View style={{ gap: space.sm, paddingTop: space.sm }}>
              <Text accessibilityRole="alert" style={[font.body, { color: c.text }]}>{failed}</Text>
              <Button label="Try again" kind="secondary" onPress={() => void send(turns)} />
            </View>
          ) : null}
        />
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: keyboard ? space.sm : insets.bottom + TAB_CLEARANCE, borderTopWidth: 1, borderColor: c.border, backgroundColor: c.background }}>
          <TextInput
            accessibilityLabel="Your question"
            placeholder="Ask Kora…"
            placeholderTextColor={c.muted}
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={() => submit()}
            submitBehavior="submit"
            returnKeyType="send"
            maxLength={1000}
            multiline
            autoFocus
            style={[font.body, { flex: 1, color: c.text, maxHeight: 120, borderRadius: radius.md, borderWidth: 2, borderColor: c.text, backgroundColor: c.surface, paddingHorizontal: space.md, paddingVertical: space.sm }]}
          />
          <IconButton icon="arrow.up" label="Send" tone="soft" onPress={() => submit()} />
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
