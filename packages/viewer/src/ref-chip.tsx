import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SpecRefKind } from '@canonspec/shared';
import { actionAtDepth, locPick, peekTextFor, refAction, refChipParts, refTargetOf, type FollowAction } from './refs';
import { RefsContext, type RefsContextValue } from './refs-context';
import { SpecText } from './spec-text';
import { floatTablePeek } from './table-peek';

export function RefChip({ kind, id, label }: { kind: SpecRefKind; id: string; label: string }) {
  const ctx = useContext(RefsContext);
  const [open, setOpen] = useState(false);
  // The hover popover's body is mounted only while the chip is hovered or holds focus -- never
  // rendered hidden for every chip on the page.
  const [peeking, setPeeking] = useState(false);
  const peekRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => (peekRef.current ? floatTablePeek(peekRef.current) : undefined), [peeking, open]);
  if (!ctx) return <span className="sv-ref">@{label}</span>;
  const target = refTargetOf(ctx.bundle, kind, id);
  const parts = refChipParts(target, label, ctx.lang, ctx.showCodes, ctx.t.sharedRuleLabel);
  const text = (
    <>
      {parts.name}
      {parts.tail && <span className="sv-ref-code"> {parts.tail}</span>}
    </>
  );
  // Inside a peek body the chip is plain (actionAtDepth): no popover, no expansion, so a
  // self-reference or a cycle cannot render peeks inside peeks.
  const peek = peekTextFor(ctx.bundle, target, id);
  const action = actionAtDepth(refAction(target, id, ctx.bundle.screen.id, peek), ctx.peekDepth);
  const inPeek = ctx.peekDepth > 0;

  if (target?.broken) {
    return (
      <span className="sv-ref sv-ref-broken">
        {text} <span className="sv-ref-note">({ctx.t.refDeleted})</span>
      </span>
    );
  }
  if (action.type === 'peek') {
    const follow = action.follow;
    const body = locPick(peek ?? {}, ctx.lang);
    const openFull = follow.type === 'none' ? null : (
      <FollowButton follow={follow} label={ctx.t.openFull} onSelect={(nodeId) => ctx.followFromPeek(nodeId)} />
    );
    return (
      <span
        className={`sv-ref-wrap${open ? ' is-open' : ''}`}
        onMouseEnter={() => setPeeking(true)}
        onMouseLeave={() => setPeeking(false)}
        onFocusIn={() => setPeeking(true)}
        onFocusOut={(e) => {
          if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setPeeking(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setOpen(false);
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>('button.sv-ref')?.focus();
          }
        }}
      >
        <button type="button" className="sv-ref" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {text}
        </button>
        {!open && peeking && (
          <span ref={peekRef} className="sv-ref-peek" role="note">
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
      <button type="button" className="sv-ref" onClick={() => (inPeek ? ctx.followFromPeek(action.nodeId) : ctx.openItem(action.nodeId))}>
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

// Peek text is rendered one level deeper: its chips are plain (see MAX_PEEK_DEPTH in refs.ts).
function PeekBody({ ctx, body }: { ctx: RefsContextValue; body: string }) {
  return (
    <RefsContext.Provider value={{ ...ctx, peekDepth: ctx.peekDepth + 1 }}>
      <SpecText text={body} />
    </RefsContext.Provider>
  );
}
