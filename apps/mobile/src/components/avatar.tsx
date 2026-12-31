import { useSyncExternalStore } from 'react';
import { Image } from 'react-native';
import { session } from '@/lib/auth-client';
import { avatarFor } from '@/lib/avatar';

export function Avatar({ size = 40 }: { size?: number }) {
  const customer = useSyncExternalStore(session.subscribe, session.current);
  return <Image testID="avatar" source={avatarFor(customer).image} accessible={false} style={{ width: size, height: size, borderRadius: size / 2 }} />;
}
