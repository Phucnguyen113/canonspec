// Stable per-user presence colour. Pure TypeScript, no imports (used by the Node realtime process and client code).
// Mid-tone hues: at least 3:1 contrast on both `surface` values (#ffffff light, #131320 dark).
export const USER_COLORS = [
  '#d9480f', // orange
  '#c2255c', // pink
  '#9c36b5', // purple
  '#7048e8', // violet
  '#3b5bdb', // indigo
  '#1c7ed6', // blue
  '#0c8599', // cyan
  '#099268', // teal
  '#2f9e44', // green
  '#5c940d', // lime
  '#b57e0a', // amber
  '#c92a2a', // red
] as const;

/** FNV-1a 32-bit hash mod palette size. */
export function userColor(userId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return USER_COLORS[h % USER_COLORS.length];
}
