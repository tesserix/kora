export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  try {
    const url = new URL(path, 'kora:/');
    return url.protocol === 'kora:' && url.pathname === '/auth/callback' ? '/' : path;
  } catch { return '/'; }
}
