import { Stack, useRootNavigationState, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import * as Notifications from 'expo-notifications';
import { useTrips } from '@/lib/trip-store';
import { useReminders } from '@/lib/reminder-provider';
import { reminderTripTarget, reminderGroupTarget } from '@/lib/reminder-target';

import { useColors } from '@/constants/theme';
import { StackHeader } from '@/components/stack-header';

export default function AppTabs() {
  const c = useColors();
  const router = useRouter();
  const navigation = useRootNavigationState();
  const landed = useRef(false), handledResponse = useRef<string | null>(null);
  const reminders = useReminders();
  const response = Notifications.useLastNotificationResponse();
  const {trips, ready: tripsReady, accountId} = useTrips();
  useEffect(() => {
    if (!navigation?.key || !tripsReady) return;
    if (response?.notification.request.content.data?.kind === 'group-reminder' && reminders && !reminders.ready) return;
    const responseKey = response ? `${response.notification.request.identifier}:${response.actionIdentifier}:${response.notification.date}` : null;
    const fresh = response && responseKey !== handledResponse.current;
    const data = fresh ? response.notification.request.content.data : null;
    const target = reminderTripTarget(data, accountId, trips);
    const group = reminderGroupTarget(data, accountId, reminders?.groupIds ?? []);
    if (target) {
      landed.current = true;
      router.replace({pathname:'/trips',params:{reminderTrip:target}});
    } else if (group) {
      landed.current = true;
      router.replace({pathname:'/wallet',params:{reminderGroup:group}});
    } else if (!landed.current) {
      landed.current = true;
      router.replace('/');
    }
    if (fresh) { handledResponse.current = responseKey; void Notifications.clearLastNotificationResponseAsync().catch(() => {}); }
  }, [navigation?.key, router, response, trips, tripsReady, accountId, reminders]);
  // No tab bar: home is the trip, everything else opens on a stack with a native back button.
  return (
    <StackHeader.Provider value>
    <Stack screenOptions={{ headerTransparent: true, headerTitle: '', headerShadowVisible: false, headerBackButtonDisplayMode: 'minimal', headerTintColor: c.accent, contentStyle: { backgroundColor: c.background } }}>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="quick-add" options={{ presentation: 'formSheet', headerShown: false, sheetAllowedDetents: [0.45, 0.8], sheetGrabberVisible: true, contentStyle: { backgroundColor: c.surface } }} />
    </Stack>
    </StackHeader.Provider>
  );
}
