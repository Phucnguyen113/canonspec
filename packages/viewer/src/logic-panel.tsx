import { useContext, useState } from 'preact/hooks';
import type { UiLocale, SpecBundle } from '@canonspec/shared';
import { chromeFor } from './i18n';
import { logicCodeLabel, logicItemName, logicItemText, selectLogicItems } from './logic';
import { SpecText } from './spec-text';
import { RefsContext } from './refs-context';
import { Backlinks } from './backlinks';
import { CopyLinkButton } from './copy-link-button';
import { ItemSourceLinks } from './source-links';

export interface LogicPanelProps {
  bundle: SpecBundle;
  // A content language of the project's, from SpecBundle.languages -- not one of the app's own.
  lang: string;
  // The item a deep-link opened on; outlined so the reader sees which rule the link meant.
  highlightId?: string | null;
}

// Rendered once in App, above the mode content, so Explore and Table share one panel and
// neither mode file needs to know it exists. Markup only -- selection and labelling live in
// logic.ts, which is where the tests are (this package has no DOM harness on purpose).
//
// Open by default, unlike the hotspot reveal: hotspots are off at rest because a dense design
// carries 75 of them and showing all buries the image, whereas business logic is content the
// reader came for and appears nowhere else. Collapsing is still offered for a screen where the
// rules are long and the reader is working on the image.
export function LogicPanel({ bundle, lang, highlightId = null }: LogicPanelProps) {
  const items = selectLogicItems(bundle);
  const [open, setOpen] = useState(true);
  const t = chromeFor(lang, bundle.chrome);
  const showCodes = useContext(RefsContext)?.showCodes ?? true;

  if (items.length === 0) return null;

  return (
    <section className="sv-logic">
      <button type="button" className="sv-logic-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {t.logicPanelTitle(items.length)}
      </button>
      {open && (
        <div className="sv-logic-body">
          <p className="sv-logic-hint">{t.logicPanelHint}</p>
          <ul className="sv-logic-list" role="list">
            {items.map((item) => {
              const text = logicItemText(item, lang);
              return (
                <li key={item.id} data-sv-item={item.id} className={`sv-logic-item${item.id === highlightId ? ' active' : ''}`}>
                  <span className="sv-logic-badge">{showCodes ? logicCodeLabel(item) : '–'}</span>
                  <div className="sv-logic-content">
                    <p className="sv-logic-name">{logicItemName(item, lang)}</p>
                    <CopyLinkButton nodeId={item.id} />
                    <ItemSourceLinks nodeId={item.id} />
                    {text ? (
                      <SpecText className="sv-logic-text" text={text} />
                    ) : (
                      <p className="sv-logic-text sv-unspecified">{t.logicNoText}</p>
                    )}
                    <Backlinks refKey={`node:${item.id}`} />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
