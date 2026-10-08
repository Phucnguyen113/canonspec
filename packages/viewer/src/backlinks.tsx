import { useContext } from 'preact/hooks';
import { backlinksFor, locPick } from './refs';
import { RefsContext } from './refs-context';

export function Backlinks({ refKey }: { refKey: string }) {
  const ctx = useContext(RefsContext);
  if (!ctx) return null;
  const list = backlinksFor(ctx.bundle, refKey);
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
