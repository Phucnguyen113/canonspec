import { useContext } from 'preact/hooks';
import { otherBacklinks } from './item-details';
import { backlinksFor, locPick } from './refs';
import { RefsContext } from './refs-context';

/** `withoutRules`: leave out the rules an item's `BR liên quan` section already lists (`refKey` is a node's). */
export function Backlinks({ refKey, withoutRules = false }: { refKey: string; withoutRules?: boolean }) {
  const ctx = useContext(RefsContext);
  if (!ctx) return null;
  const list = withoutRules ? otherBacklinks(ctx.bundle, refKey.slice('node:'.length)) : backlinksFor(ctx.bundle, refKey);
  if (list.length === 0) return null;
  return (
    <section className="sv-backlinks">
      <p className="sv-backlinks-title">{ctx.t.backlinksTitle(list.length)}</p>
      <ul role="list">
        {list.map((b) => {
          const label = locPick(b.label, ctx.lang);
          const sameScreen = b.screenId === ctx.bundle.screen.id;
          const nodeId = b.from.startsWith('node:') ? b.from.slice('node:'.length) : null;
          return (
            <li key={b.from}>
              {sameScreen && nodeId ? (
                <button type="button" className="sv-ref" onClick={() => ctx.openItem(nodeId)}>
                  {label}
                </button>
              ) : b.href ? (
                <a className="sv-ref" href={b.href}>
                  {label}
                </a>
              ) : (
                <span className="sv-ref">{label}</span>
              )}
              {locPick(b.context, ctx.lang) && <span className="sv-backlinks-context">“{locPick(b.context, ctx.lang)}”</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
