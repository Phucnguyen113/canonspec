import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { ReadFilter, SpecBundle, SpecBundleReading } from '@canonspec/shared';
import type { ViewerLabels } from './i18n';
import { ChangesPanel, OwnSource, StateBadge, hasChanges, shortCommit } from './read-source';
import { SpecText } from './spec-text';

// The top of Table's cards (design 2026-12-22 §5.9): the screen, the sync it was read from,
// the counts the server computed, the check warnings, then the switches. A screen with no source has no sync and no source counts. The stale and
// not-rewritten counts, when not zero, set the read filter -- the same filter the deep link
// (`?filter=`) sets.

export interface ReadHeaderProps {
  bundle: SpecBundle;
  reading: SpecBundleReading;
  t: ViewerLabels;
  filter: ReadFilter | null;
  onFilter: (filter: ReadFilter) => void;
  // The AC context, when no element of the screen has an AC to head (it would show nowhere else).
  acContextAlone: string;
  children: ComponentChildren;
}

function Count({ text, quiet }: { text: string; quiet: boolean }) {
  return <span className={`sv-read-count${quiet ? ' is-zero' : ''}`}>{text}</span>;
}

export function ReadHeader({ bundle, reading, t, filter, onFilter, acContextAlone, children }: ReadHeaderProps) {
  const [changesOpen, setChangesOpen] = useState(false);
  const { counts, source, warnings, screenMeta } = reading;
  const code = typeof bundle.screen.meta.screenId === 'string' ? bundle.screen.meta.screenId : '';

  function filterCount(kind: ReadFilter, n: number, text: string) {
    if (n === 0) return <Count text={text} quiet />;
    return (
      <button
        type="button"
        className={`sv-btn sv-read-count is-${kind}${filter === kind ? ' active' : ''}`}
        aria-pressed={filter === kind}
        onClick={() => onFilter(kind)}
      >
        {text}
      </button>
    );
  }

  return (
    <div className="sv-read-header">
      <p className="sv-read-screen">
        {code && <span className="sv-read-code">{code}</span>}
        <span className="sv-read-screen-name">{bundle.screen.name}</span>
        <StateBadge
          meta={screenMeta}
          t={t}
          open={changesOpen && hasChanges(screenMeta)}
          onToggle={() => setChangesOpen(!changesOpen)}
        />
      </p>
      {changesOpen && hasChanges(screenMeta) && <ChangesPanel meta={screenMeta} t={t} />}
      {source && (
        <p className="sv-read-sync">
          <span className="sv-read-sync-ref">{t.readSyncedFrom(source.ref, shortCommit(source.commit))}</span>
          {/* The sync's date as written (ISO): the export is read in other time zones. */}
          <time dateTime={source.syncedAt}>{source.syncedAt.slice(0, 10)}</time>
        </p>
      )}
      <div className="sv-read-counts">
        <span className="sv-read-count is-main">{t.readTestableNow(counts.acsTestableNow, counts.acs)}</span>
        <Count text={t.readCountOpenQuestions(counts.openQuestions)} quiet={counts.openQuestions === 0} />
        {source && (
          <>
            {filterCount('stale', counts.stale, t.readCountStale(counts.stale))}
            {filterCount('notRewritten', counts.notRewritten, t.readCountNotRewritten(counts.notRewritten))}
            <Count text={t.readCountNotShown(counts.notShown)} quiet={counts.notShown === 0} />
            <Count text={t.readCountAcks(counts.acksWaitingReview)} quiet={counts.acksWaitingReview === 0} />
          </>
        )}
        {warnings.length > 0 && (
          <details className="sv-read-warnings">
            <summary className="sv-btn">{t.readWarnings(warnings.length)}</summary>
            <ul role="list">
              {warnings.map((w, i) => (
                <li key={i}>
                  <code>{w.check}</code> <span className="sv-read-code">{w.key}</span>: {w.message}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <OwnSource meta={screenMeta} t={t} />
      {acContextAlone && (
        <details className="sv-read-ac-context">
          <summary>{t.readAcContext}</summary>
          <SpecText text={acContextAlone} />
        </details>
      )}
      <div className="sv-read-switches">{children}</div>
    </div>
  );
}
