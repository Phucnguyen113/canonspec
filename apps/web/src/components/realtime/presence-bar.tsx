'use client';

import { useTranslations } from 'next-intl';
import { initialOf } from '@/components/ui/person';
import { groupMembersByUser, type MemberGroup } from '@/lib/realtime/client-logic';
import { ConnectionDot } from './connection-dot';
import { useRealtime } from './realtime-provider';

const MAX_AVATARS = 5;

/** Everyone else on this screen (one avatar per person), next to the title. Realtime off renders nothing. */
export function PresenceBar() {
  const t = useTranslations('Realtime');
  const acT = useTranslations('AcceptanceCriteria');
  const { status, members, selfUserId, describeNode } = useRealtime();
  if (status === 'off') return null;

  const people = groupMembersByUser(members, selfUserId);
  const shown = people.slice(0, MAX_AVATARS);
  const rest = people.slice(MAX_AVATARS);
  const nameOf = (p: MemberGroup) => p.name || t('someone');
  // Name, then where they are: the tab, and on the board the item they have selected.
  const describe = (p: MemberGroup) => {
    const state = p.connections.find((c) => c.state)?.state;
    if (!state) return nameOf(p);
    const item = state.selectedNodeId ? describeNode(state.selectedNodeId) : null;
    return [nameOf(p), state.tab === 'ac' ? acT('tabAc') : acT('tabBoard'), item].filter(Boolean).join(' · ');
  };

  return (
    <div className="flex shrink-0 items-center gap-2">
      <ConnectionDot status={status} />
      {people.length > 0 && (
        <ul aria-label={t('presenceLabel')} className="flex items-center -space-x-1.5">
          {shown.map((p) => (
            <li key={p.userId} title={describe(p)} aria-label={describe(p)}>
              {/* Ring in the person's colour on a neutral tile: the palette is tuned for 3:1 on
                  surfaces, not for white text on top of it. */}
              <span
                aria-hidden
                className="grid h-7 w-7 place-items-center rounded-full border-2 bg-surface text-xs font-semibold text-ink"
                style={{ borderColor: p.color }}
              >
                {initialOf(nameOf(p))}
              </span>
            </li>
          ))}
          {rest.length > 0 && (
            <li title={rest.map(describe).join('\n')} aria-label={rest.map(nameOf).join(', ')}>
              <span aria-hidden className="grid h-7 min-w-7 place-items-center rounded-full border-2 border-line-strong bg-surface-2 px-1 text-xs font-semibold text-ink-muted">
                +{rest.length}
              </span>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
