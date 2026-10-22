'use client';

import type { PresenceMember } from '@/lib/realtime/protocol';

const MAX_DOTS = 3;

export type NodePresence = { selecting: PresenceMember[]; editing: PresenceMember[] };

/** Outline for an item others are on: editing wins (thick), else selecting (thin), in the first person's colour. */
export function presenceOutline(p: NodePresence): { color: string; thick: boolean } | null {
  if (p.editing.length > 0) return { color: p.editing[0].color, thick: true };
  if (p.selecting.length > 0) return { color: p.selecting[0].color, thick: false };
  return null;
}

/**
 * Up to three coloured dots (editing people first) and `+n`. `canvas` sits on a design
 * screenshot next to the badge chip, so it takes the chip's unthemed black pill.
 */
export function PresenceDots({ presence, tone, someone }: { presence: NodePresence; tone: 'canvas' | 'list'; someone: string }) {
  const people = [...presence.editing, ...presence.selecting];
  if (people.length === 0) return null;
  const shown = people.slice(0, MAX_DOTS);
  const extra = people.length - shown.length;
  const names = people.map((m) => m.name || someone).join(', ');
  return (
    <span
      title={names}
      aria-label={names}
      className={`inline-flex shrink-0 items-center gap-0.5 ${tone === 'canvas' ? 'rounded-full bg-black/70 px-1 py-0.5' : ''}`}
    >
      {shown.map((m) => (
        <span
          key={m.userId}
          aria-hidden
          className={`h-2.5 w-2.5 rounded-full ${tone === 'canvas' ? 'ring-1 ring-white' : 'ring-1 ring-surface'}`}
          style={{ backgroundColor: m.color }}
        />
      ))}
      {extra > 0 && (
        <span aria-hidden className={`text-[10px] leading-none font-semibold ${tone === 'canvas' ? 'text-white' : 'text-ink-muted'}`}>
          +{extra}
        </span>
      )}
    </span>
  );
}
