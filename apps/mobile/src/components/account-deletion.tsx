import { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Text } from '@/components/typography';
import { font, useColors } from '@/constants/theme';
import { appleDeletionCode } from '@/lib/apple-revocation';
import { deletionDate } from '@/lib/deletion-date';
import { signOut } from '@/lib/sign-out';
import { useStore } from '@/lib/store';
import { apiRequest } from '@/lib/trip-api';

const consequences = [
  'You are signed out and your account is locked straight away.',
  'Changed your mind? Sign in again within 30 days to restore everything.',
  'After 30 days your account, trips, preferences and postcards are permanently deleted. This cannot be undone.',
  'In shared trips, others keep the expenses and you appear as “Former traveller”.',
  'Once deleted, you can sign up again, but you start with an empty account.',
  'Backup copies expire on their normal schedule. Files you exported or shared stay where they are.',
];

type Result = { deleted?: boolean; eraseAfter?: string; appleRevoked?: boolean };

export function AccountDeletion({ scheduled = false }: { scheduled?: boolean }) {
  const c = useColors(), { clearAll } = useStore();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');

  async function erase(afterGracePeriod: boolean) {
    setBusy(true); setError('');
    try {
      const appleAuthorizationCode = await appleDeletionCode();
      const result = await apiRequest<Result>('/v1/auth/account', { appleAuthorizationCode, afterGracePeriod }, res => res.json(), 30000, undefined, 'DELETE');
      if (!result.deleted && !result.eraseAfter) throw new Error('Could not confirm deletion. Please retry.');
      // The phone's copy is kept while the account can still be restored.
      if (result.deleted) await clearAll();
      const apple = result.appleRevoked === false ? ' To end Sign in with Apple too, remove Kora in Settings → your name → Sign in with Apple.' : '';
      if (result.deleted) Alert.alert('Account deleted', `Your Kora account and data have been deleted. You can sign up again any time, starting with an empty account.${apple}`);
      else Alert.alert('Deletion scheduled', `Your account will be permanently deleted on ${deletionDate(result.eraseAfter!)}. Sign in before then to restore it.${apple}`);
      await signOut();
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not delete your account. Please retry.'); }
    finally { setBusy(false); }
  }

  const confirm = (afterGracePeriod: boolean) => Alert.alert(
    afterGracePeriod ? 'Delete your account?' : 'Delete everything now?',
    afterGracePeriod ? 'It is locked now and permanently deleted after 30 days.' : 'This happens immediately. You cannot restore it.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { void erase(afterGracePeriod); } },
    ],
  );

  const button = (label: string, action: () => void, danger = false) => <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={action} style={({ pressed }) => ({ minHeight: 48, justifyContent: 'center', opacity: pressed || busy ? 0.6 : 1 })}>
    <Text style={[font.body, { color: danger ? c.danger : c.accent }]}>{label}</Text>
  </Pressable>;

  return <View style={{ gap: 8 }}>
    {scheduled ? button('Delete immediately', () => confirm(false), true) : open ? <>
      <Text accessibilityRole="header" style={[font.headline, { color: c.text }]}>Delete your Kora account?</Text>
      <Text style={[font.body, { color: c.text }]}>What happens next</Text>
      {consequences.map(line => <Text key={line} style={[font.body, { color: c.muted }]}>• {line}</Text>)}
      {button('Delete in 30 days', () => confirm(true), true)}
      {button('Delete immediately', () => confirm(false), true)}
      {button('Keep my account', () => { setOpen(false); setError(''); })}
    </> : button('Delete my account', () => setOpen(true), true)}
    {busy ? <Text accessibilityLiveRegion="polite" style={[font.body, { color: c.muted }]}>Deleting…</Text> : null}
    {error ? <Text accessibilityRole="alert" style={[font.body, { color: c.danger }]}>{error}</Text> : null}
  </View>;
}
