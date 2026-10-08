'use client';

import { SessionProvider } from 'next-auth/react';

// next-auth/react's client runtime derives its own API base path from NEXTAUTH_URL, which is
// not NEXT_PUBLIC_-prefixed and so is unavailable in the browser bundle -- without this prop
// it silently falls back to `/api/auth`, breaking useSession()/signIn()/signOut() under a
// basePath deployment even though next.config.ts's basePath is set correctly.
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const basePath = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/api/auth`;
  return <SessionProvider basePath={basePath}>{children}</SessionProvider>;
}
