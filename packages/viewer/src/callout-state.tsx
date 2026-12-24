import { useContext } from 'preact/hooks';
import type { ReadingCard } from '@canonspec/shared';
import type { ViewerLabels } from './i18n';
import { useMetaState } from './read-card';
import { RefsContext } from './refs-context';
import { cardMetaById } from './source-refs';

/** In Explore's callout: whether the item is behind its source, and what changed. */
export function CalloutState({ nodeId }: { nodeId: string }) {
  const ctx = useContext(RefsContext);
  const card = ctx && cardMetaById(ctx.bundle, nodeId);
  return card ? <CardState key={nodeId} card={card} t={ctx.t} /> : null;
}

function CardState({ card, t }: { card: ReadingCard; t: ViewerLabels }) {
  const state = useMetaState(card, t);
  const partly = card.state !== 'notRewritten' && card.unrewritten.length > 0;
  if (card.state === 'current' && !partly) return null;
  return (
    <div className="sv-callout-state">
      {state.badge}
      {partly && <span className="sv-read-badge is-not-rewritten">{t.readBadgeNotRewritten}</span>}
      {state.panel}
    </div>
  );
}
