import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Text, TextInput } from '@/components/typography';
import { Button, Chip, Message, Screen } from '@/components/ui';
import { font, radius, space, useColors } from '@/constants/theme';
import { routeAsk } from '@/lib/ask';

const SUGGESTIONS = ['Where should I eat tonight?', 'How do I get there by train?', 'What can I do on a rainy day?', 'Where can I buy souvenirs?'];

export default function Ask() {
  const c = useColors();
  const router = useRouter();
  const { trip } = useLocalSearchParams<{ trip?: string }>();
  const [question, setQuestion] = useState('');
  const [needsTrip, setNeedsTrip] = useState(false);

  function send(text = question) {
    const prompt = text.trim();
    if (!prompt) return;
    const route = routeAsk(prompt);
    if ('path' in route) return router.replace(route.path as never);
    if (!trip) return setNeedsTrip(true);
    router.replace({ pathname: '/trips' as never, params: { trip, ask: prompt, specialist: route.specialist } });
  }

  return (
    <Screen title="Ask Kora" subtitle="About your trip, in your words">
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ padding: space.md, gap: space.md }} keyboardShouldPersistTaps="handled">
          <TextInput
            accessibilityLabel="Your question"
            placeholder="Ask about food, getting around, things to do…"
            placeholderTextColor={c.muted}
            value={question}
            onChangeText={text => { setQuestion(text); setNeedsTrip(false); }}
            onSubmitEditing={() => send()}
            returnKeyType="send"
            autoFocus
            multiline
            style={[font.body, { color: c.text, minHeight: 96, borderRadius: radius.md, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, padding: space.md, textAlignVertical: 'top' }]}
          />
          <Button label="Ask" disabled={!question.trim()} onPress={() => send()} />
          {needsTrip ? <Message icon="map" title="Add a trip first" body="Kora answers with places and plans for your destination."
            action={<Button label="Plan a trip" onPress={() => router.replace({ pathname: '/trips' as never, params: { new: '1' } })} />} /> : null}
          <Text style={[font.caption, { color: c.muted }]}>Try asking</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {SUGGESTIONS.map(text => <Chip key={text} label={text} onPress={() => send(text)} />)}
          </View>
          <Text style={[font.caption, { color: c.muted }]}>Translation, expenses, nearby essentials and emergencies open their own screens.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
