import { useContext, useState } from 'preact/hooks';
import type { SpecRefKind } from '@screen-spec/shared';
import { locPick, refAction, refChipParts, refTargetOf } from './refs';
import { RefsContext } from './refs-context';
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
  if (action.type === 'href') {
    return (
      <a className="sv-ref" href={action.href}>
        {text}
      </a>
    );
  }
  if (action.type === 'select') {
    return (
      <button type="button" className="sv-ref" onClick={() => ctx.openItem(action.nodeId)}>
        {text}
      </button>
    );
  }
  if (action.type === 'popover' && target?.sharedLogic) {
    const body = locPick(target.sharedLogic, ctx.lang);
    return (
      <span className="sv-ref-wrap">
        <button type="button" className="sv-ref" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {text}
        </button>
        {open && (
          <span className="sv-ref-pop" role="note">
            <SpecText text={body} />
          </span>
        )}
      </span>
    );
  }
  return <span className="sv-ref">{text}</span>;
}
