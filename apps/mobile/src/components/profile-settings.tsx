import { useState, useSyncExternalStore } from 'react';
import { Image, Modal, Pressable, ScrollView, Switch, View } from 'react-native';
import { Text } from '@/components/typography';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { useAccessibility } from '@/lib/accessibility';
import { font, radius, space, useColors } from '@/constants/theme';
import { CommunicationCards } from './communication-cards';
import { signalFeedback } from '@/lib/feedback';
import { stopSpeaking } from '@/lib/voice';
import { session } from '@/lib/auth-client';
import { PrivacyLinks } from './privacy-links';
import { DisplaySettings } from './display-settings';
import { signOut } from '@/lib/sign-out';
import { ReminderSettings } from './reminder-settings';
import { OfflineLanguages } from './offline-languages';
import { Avatar } from './avatar';
import { avatarFor, chooseAvatar } from '@/lib/avatar';
import { AVATARS, type AvatarId } from '@/constants/avatar-art';

function AvatarPicker() {
  const c = useColors(), customer = useSyncExternalStore(session.subscribe, session.current);
  const [open, setOpen] = useState(false), [saving, setSaving] = useState<AvatarId | null>(null), [error, setError] = useState('');
  const current = avatarFor(customer).id;
  const pick = async (id: AvatarId) => {
    setSaving(id); setError('');
    try { await chooseAvatar(id); setOpen(false); }
    catch { setError('Your avatar could not be saved. Check your connection and try again.'); }
    finally { setSaving(null); }
  };
  return <View style={{ gap: space.sm }}>
    <View style={{ backgroundColor: c.accent, borderRadius: radius.lg, padding: space.md, gap: space.md }}>
      {/* Dashed inner edge, like a passport page. */}
      <View pointerEvents="none" style={{ position: 'absolute', top: 8, left: 8, right: 8, bottom: 8, borderRadius: radius.lg - 6, borderWidth: 2, borderStyle: 'dashed', borderColor: 'rgba(255,255,255,0.35)' }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Change avatar" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={({ pressed }) => ({ borderRadius: 40, borderWidth: 4, borderColor: c.mark, opacity: pressed ? 0.7 : 1 })}>
          <Avatar size={64} />
        </Pressable>
        <View style={{ flex: 1, gap: 2 }}>
          <Text accessibilityRole="header" style={[font.hand, { color: c.mark }]}>Your Kora passport</Text>
          {!!customer?.name && <Text numberOfLines={1} style={[font.title, { color: c.onAccent }]}>{customer.name}</Text>}
          <Text numberOfLines={1} style={[font.caption, { color: c.onAccent, opacity: 0.85 }]}>{customer?.email}</Text>
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={open ? 'Close avatars' : 'Choose an avatar'} onPress={() => setOpen(!open)} style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 40, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: 'rgba(255,255,255,0.16)', opacity: pressed ? 0.7 : 1 })}>
        <Text style={[font.headline, { color: c.onAccent }]}>{open ? 'Close avatars' : 'Choose an avatar'}</Text>
      </Pressable>
    </View>
    {open && <View accessibilityRole="radiogroup" accessibilityLabel="Avatars" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {AVATARS.map(avatar => {
        const checked = avatar.id === current;
        return <Pressable key={avatar.id} accessibilityRole="radio" accessibilityLabel={avatar.label} accessibilityState={{ checked, busy: saving === avatar.id, disabled: !!saving }} disabled={!!saving} onPress={() => void pick(avatar.id)} style={({ pressed }) => ({ padding: 3, borderRadius: 32, borderWidth: 3, borderColor: checked ? c.accent : 'transparent', opacity: pressed || saving === avatar.id ? 0.6 : 1 })}>
          <Image source={avatar.image} accessible={false} style={{ width: 52, height: 52, borderRadius: 26 }} />
        </Pressable>;
      })}
    </View>}
    {!!error && <Text accessibilityRole="alert" style={[font.body, { color: c.danger }]}>{error}</Text>}
  </View>;
}

export function ProfileSettings() {
  const [open, setOpen] = useState(false);
  const customer = useSyncExternalStore(session.subscribe, session.current);
  const settings = useAccessibility(), c = useColors(), insets = useSafeAreaInsets();
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="Profile settings" onPress={() => setOpen(true)} style={({ pressed }) => ({ minWidth: 48, minHeight: 48, borderRadius: 24, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}>
      <Avatar />
    </Pressable>
    <Modal visible={open} animationType={settings.reducedMotion ? 'none' : 'slide'} onRequestClose={() => setOpen(false)}>
      <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: c.background, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.md }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={1.35} style={[font.title, { color: c.text, flex: 1 }]}>Profile & settings</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Done" onPress={() => setOpen(false)} style={{ minHeight: 48, minWidth: 60, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: c.accent }}>
            <Text maxFontSizeMultiplier={1.35} style={[font.headline, { color: c.onAccent }]}>Done</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: space.lg, paddingTop: space.sm, paddingBottom: insets.bottom + space.lg, gap: space.lg }}>
          {customer && <AvatarPicker />}
          <DisplaySettings />
          <OfflineLanguages />
          <ReminderSettings />
          <Text accessibilityRole="header" style={[font.hand, { color: c.accent }]}>Sound & feedback</Text>
          <View style={{ borderRadius: radius.lg, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, overflow: 'hidden' }}>
            {([
              ['quiet', 'Quiet translation', 'Read replies. Play audio when you choose.'],
              ['vibration', 'Vibration feedback', 'A brief pulse when recording starts or a reply is ready, where supported.'],
            ] as const).map(([key, title, description], index) => <View key={key} style={{ padding: space.md, gap: 6, borderTopWidth: index ? 1 : 0, borderTopColor: c.border }}>
              <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
                <Text style={[font.headline, { color: c.text, flex: 1 }]}>{title}</Text>
                <Switch accessibilityLabel={title} accessibilityHint={description} value={settings[key]} disabled={!settings.ready} trackColor={{ false: c.faint, true: c.accent }} onValueChange={value => { settings.update({ [key]: value }); if (key === 'quiet' && value) stopSpeaking(); if (key === 'vibration') signalFeedback(value); }} />
              </View>
              <Text style={[font.body, { color: c.muted }]}>{description}</Text>
            </View>)}
          </View>
          <Text accessibilityRole="header" style={[font.hand, { color: c.accent }]}>Translation voice</Text>
          <View accessibilityRole="radiogroup" style={{ borderRadius: radius.lg, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, overflow: 'hidden' }}>
            {([
              ['match', 'Match speaker', 'A female voice when the speaker sounds higher, a male voice when lower.'],
              ['female', 'Female', 'Always a calm female voice.'],
              ['male', 'Male', 'Always a calm male voice.'],
            ] as const).map(([value, title, description], index) => {
              const checked = settings.voice === value;
              return <Pressable key={value} accessibilityRole="radio" accessibilityLabel={title} accessibilityHint={description} accessibilityState={{ checked, disabled: !settings.ready }} disabled={!settings.ready} onPress={() => settings.update({ voice: value })} style={({ pressed }) => ({ minHeight: 48, padding: space.md, flexDirection: 'row', gap: space.md, alignItems: 'center', borderTopWidth: index ? 1 : 0, borderTopColor: c.border, opacity: pressed ? 0.7 : 1 })}>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[font.headline, { color: c.text }]}>{title}</Text>
                  <Text style={[font.body, { color: c.muted }]}>{description}</Text>
                </View>
                {checked ? <FontAwesome name="check" size={18} color={c.accent} /> : null}
              </Pressable>;
            })}
          </View>
          <View style={{ gap: space.sm }}>
            <Text accessibilityRole="header" style={[font.hand, { color: c.accent }]}>Accessibility</Text>
            <Text style={[font.body, { color: c.muted }]}>Screen reader and reduced motion follow your phone’s settings. Choose Phone settings above to follow your phone’s text size too.</Text>
            <Text style={[font.body, { color: c.muted }]}>In Translate, you can type, read replies or show a large message. With a screen reader, double-tap to start recording and again to finish.</Text>
          </View>
          <CommunicationCards />
          {customer && <PrivacyLinks key={customer.sub} />}
          {customer && <Pressable accessibilityRole="button" accessibilityLabel="Sign out" onPress={() => { setOpen(false); void signOut(); }} style={({ pressed }) => ({ minHeight: 48, paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 2, borderColor: c.border, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}>
            <Text style={[font.headline, { color: c.danger }]}>Sign out</Text>
          </Pressable>}
          {settings.error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>{settings.error}</Text> : null}
        </ScrollView>
      </View>
    </Modal>
  </>;
}
