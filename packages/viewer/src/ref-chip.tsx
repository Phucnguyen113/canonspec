import { useContext, useState } from 'preact/hooks';
import type { SpecRefKind } from '@screen-spec/shared';
import { locPick, peekLoc, refAction, refChipParts, refTargetOf, type FollowAction } from './refs';
import { RefsContext, type RefsContextValue } from './refs-context';
import { SpecText } from './spec-text';

export function RefChip({ kind, id, label }: { kind: SpecRefKind; id: string; label: string }) {
  const ctx = useContext(RefsContext);
  const [open, setOpen] = useState(false);
  if (!ctx) return <span className="sv-ref">@{label}</span>;
  const target = refTargetOf(ctx.bundle, kind, id);
  const parts = refChipParts(target, label, ctx.lang, ctx.showCodes, ctx.t.sharedRuleLabel);
  const text = (
    <>
      {parts.name}
      {parts.tail && <span className="sv-ref-code"> {parts.tail}</span>}
    </>
  );
  const action = refAction(target, id, ctx.bundle.screen.id);

  if (target?.broken) {
    return (
      <span className="sv-ref sv-ref-broken">
        {text} <span className="sv-ref-note">({ctx.t.refDeleted})</span>
      </span>
    );
  }
  if (action.type === 'peek') {
    const follow = action.follow;
    const body = locPick(peekLoc(target) ?? {}, ctx.lang);
    // Inside an expanded block a click follows instead of nesting another block; the hover
    // popover is all a nested chip adds.
    const expandable = !ctx.nested;
    const openFull = follow.type === 'none' ? null : (
      <FollowButton follow={follow} label={ctx.t.openFull} onSelect={(nodeId) => ctx.followFromPeek(nodeId)} />
    );
    return (
      <span
        className={`sv-ref-wrap${open ? ' is-open' : ''}`}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setOpen(false);
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>('button.sv-ref')?.focus();
          }
        }}
      >
        <button
          type="button"
          className="sv-ref"
          aria-expanded={expandable ? open : undefined}
          onClick={() => {
            if (expandable) setOpen((v) => !v);
            else if (follow.type === 'select') ctx.followFromPeek(follow.nodeId);
            else if (follow.type === 'href') window.location.href = follow.href;
          }}
        >
          {text}
        </button>
        {!open && (
          <span className="sv-ref-peek" role="note">
            <PeekBody ctx={ctx} body={body} />
          </span>
        )}
        {open && (
          <span className="sv-ref-expand">
            <PeekBody ctx={ctx} body={body} />
            {openFull && <div>{openFull}</div>}
          </span>
        )}
      </span>
    );
  }
  if (action.type === 'href') {
    return (
      <a className="sv-ref" href={action.href}>
        {text}
      </a>
    );
  }
  if (action.type === 'select') {
    return (
      <button type="button" className="sv-ref" onClick={() => (ctx.nested ? ctx.followFromPeek(action.nodeId) : ctx.openItem(action.nodeId))}>
        {text}
      </button>
    );
  }
  return <span className="sv-ref">{text}</span>;
}

function FollowButton({ follow, label, onSelect }: { follow: FollowAction; label: string; onSelect(nodeId: string): void }) {
  if (follow.type === 'href') {
    return (
      <a className="sv-ref-open-full" href={follow.href}>
        {label}
      </a>
    );
  }
  if (follow.type === 'select') {
    return (
      <button type="button" className="sv-ref-open-full" onClick={() => onSelect(follow.nodeId)}>
        {label}
      </button>
    );
  }
  return null;
}

// Peek text is rendered with chips that only pop over on hover and never expand further.
function PeekBody({ ctx, body }: { ctx: RefsContextValue; body: string }) {
  return (
    <RefsContext.Provider value={{ ...ctx, nested: true }}>
      <SpecText text={body} />
    </RefsContext.Provider>
  );
}
