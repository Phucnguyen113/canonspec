import { notFound } from 'next/navigation';

// Any path no route matches. Without this, an unknown URL under a locale fell through to Next's
// built-in 404 -- black, English, no sidebar -- instead of [locale]/not-found.tsx.
export default function CatchAll() {
  notFound();
}
