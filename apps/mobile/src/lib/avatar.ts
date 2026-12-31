import { AVATARS, type AvatarId } from '@/constants/avatar-art';
import { session, type Customer } from './auth-client';
import { apiRequest } from './trip-api';

export type Avatar = (typeof AVATARS)[number];

/** The traveller's chosen avatar, or a stable one picked from their account id until they choose. */
export function avatarFor(customer?: Pick<Customer, 'sub' | 'avatar'> | null): Avatar {
  const chosen = AVATARS.find(avatar => avatar.id === customer?.avatar);
  if (chosen || !customer) return chosen ?? AVATARS[0];
  let hash = 0;
  for (const char of customer.sub) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATARS[hash % AVATARS.length];
}

export async function chooseAvatar(id: AvatarId): Promise<void> {
  await apiRequest('/v1/auth/avatar', { avatar: id }, async () => undefined, 12000, undefined, 'PUT');
  await session.setAvatar(id);
}
