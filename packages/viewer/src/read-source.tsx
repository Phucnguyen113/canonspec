import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { isHttpUrl, type ReadingCard, type ReadingMeta, type ReadingPiece, type SpecDesign } from '@canonspec/shared';
import type { ViewerLabels } from './i18n';
import { pieceLines } from './source-refs';

// What an element of the reading block says about its source (design 2026-12-22 §5.4): the state
// badge, the before/after text of a stale element, and the source itself, collapsed. Everything
// comes from the server's block; the viewer decides no state and never parses source text (it is
// shown as preformatted plain text).

export interface ReadContextValue {
  pieces: Record<string, ReadingPiece>;
  designs: SpecDesign[];
}

export const ReadContext = createContext<ReadContextValue>({ pieces: {}, designs: [] });

/** A commit as the reader sees it: 7 characters. */
export function shortCommit(commit: string | null | undefined): string | null {
  return commit ? commit.slice(0, 7) : null;
}

/** `path:Lstart–Lend`, linked when the server gave the piece a URL (http(s) repo, committed sync). */
function PieceWhere({ piece }: { piece: ReadingPiece }) {
  const where = `${piece.path}:${pieceLines(piece)}`;
  // http(s) only, whatever the file says: a `javascript:` href would run in the reader's page.
  return isHttpUrl(piece.url) ? (
    <a className="sv-read-where" href={piece.url} target="_blank" rel="noopener noreferrer">
      {where}
    </a>
  ) : (
    <span className="sv-read-where">{where}</span>
  );
}

/** Whether an element's badge opens a before/after panel. */
export function hasChanges(meta: ReadingMeta): boolean {
  return (meta.state === 'stale' || meta.state === 'removed') && meta.changes.length > 0;
}

/**
 * The state badge beside an element's heading: yellow `Nguồn đã đổi (old → new)`, red `Nguồn đã
 * bị xoá`, grey `Chưa viết lại`. A stale or removed badge with changes is a button that opens
 * the before/after text (`ChangesPanel`, placed by the caller outside the heading).
 */
export function StateBadge({
  meta,
  t,
  open,
  onToggle,
}: {
  meta: ReadingMeta;
  t: ViewerLabels;
  open: boolean;
  onToggle: () => void;
}) {
  if (meta.state === 'current') return null;
  if (meta.state === 'notRewritten') {
    return <span className="sv-read-badge is-not-rewritten">{t.readBadgeNotRewritten}</span>;
  }
  const label =
    meta.state === 'removed'
      ? t.readBadgeRemoved
      : t.readBadgeStale(
          shortCommit(meta.changes.find((c) => c.oldCommit)?.oldCommit),
          shortCommit(meta.changes.find((c) => c.newCommit)?.newCommit),
        );
  const cls = `sv-read-badge ${meta.state === 'removed' ? 'is-removed' : 'is-stale'}`;
  if (!hasChanges(meta)) return <span className={cls}>{label}</span>;
  return (
    <button type="button" className={cls} aria-expanded={open} onClick={onToggle}>
      {label}
    </button>
  );
}

/** The source text of each changed piece, before and after. */
export function ChangesPanel({ meta, t }: { meta: ReadingMeta; t: ViewerLabels }) {
  const { pieces } = useContext(ReadContext);
  return (
    <div className="sv-read-changes">
      {meta.changes.map((c, i) => {
        const piece = pieces[c.piece];
        return (
          <div key={`${c.piece}-${i}`} className="sv-read-change">
            <p className="sv-read-change-head">
              <span className="sv-read-piece-key">{piece?.key ?? c.piece}</span>
              {piece && <PieceWhere piece={piece} />}
            </p>
            <div className="sv-read-change-side">
              <p className="sv-read-change-label">
                <span className="sv-read-label">{t.readChangeBefore}</span>
                {c.oldCommit && <code className="sv-read-commit">{shortCommit(c.oldCommit)}</code>}
              </p>
              {c.oldText !== null ? <pre>{c.oldText}</pre> : <p className="sv-read-none">{t.readNoOldText}</p>}
            </div>
            <div className="sv-read-change-side">
              <p className="sv-read-change-label">
                <span className="sv-read-label">{t.readChangeAfter}</span>
                {c.newCommit && <code className="sv-read-commit">{shortCommit(c.newCommit)}</code>}
              </p>
              {c.removed || c.newText === null ? (
                <p className="sv-read-none">{t.readPieceGone}</p>
              ) : (
                <pre>{c.newText}</pre>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SourcePiece({ id, mode, unrewritten, t }: { id: string; mode: ReadingMeta['sources'][number]['mode']; unrewritten: boolean; t: ViewerLabels }) {
  const piece = useContext(ReadContext).pieces[id];
  return (
    <li className={`sv-read-source-piece${piece?.removed ? ' is-removed' : ''}`}>
      <span className="sv-read-piece-key">{piece?.key ?? id}</span>
      {mode !== 'verbatim' && <span className="sv-read-source-mode">{t.readSourceMode(mode)}</span>}
      {unrewritten && <span className="sv-read-badge is-not-rewritten">{t.readBadgeNotRewritten}</span>}
      {piece && <PieceWhere piece={piece} />}
      {piece && <pre>{piece.text}</pre>}
    </li>
  );
}

/**
 * What an element was written from: each piece's key (non-verbatim links marked), its
 * `path:lines` with the link at the commit and its verbatim text; the reason an `added` element
 * exists; the acks of its source changes.
 */
function SourceBody({ meta, unrewritten = [], t }: { meta: ReadingMeta; unrewritten?: string[]; t: ViewerLabels }) {
  const missing = unrewritten.filter((id) => !meta.sources.some((s) => s.piece === id));
  const pieces = [...meta.sources, ...missing.map((piece) => ({ piece, mode: 'verbatim' as const, current: true }))];
  return (
    <div className="sv-read-source">
      {pieces.length > 0 && (
        <ul className="sv-read-source-list" role="list">
          {pieces.map((s, i) => (
            <SourcePiece key={`${s.piece}-${i}`} id={s.piece} mode={s.mode} unrewritten={unrewritten.includes(s.piece)} t={t} />
          ))}
        </ul>
      )}
      {meta.added && <p className="sv-read-added">{t.readAdded(meta.added)}</p>}
      {meta.acks.map((a, i) => (
        <p key={i} className={`sv-read-ack${a.reviewed ? '' : ' is-waiting'}`} title={a.pieceKey}>
          {t.readAck(a.note, a.via, a.reviewed)}
        </p>
      ))}
    </div>
  );
}

/** The source pieces of a card, those still shown only verbatim included, each once. */
export function cardPieceIds(card: ReadingCard): string[] {
  return [...new Set([...card.sources.map((s) => s.piece), ...card.unrewritten])];
}

/** The `Nguồn` section of a card. */
export function CardSource({ card, t }: { card: ReadingCard; t: ViewerLabels }) {
  return <SourceBody meta={card} unrewritten={card.unrewritten} t={t} />;
}

/** The source of an AC, a question or the screen itself: one collapsed line where it stands. */
export function OwnSource({ meta, t }: { meta: ReadingMeta; t: ViewerLabels }) {
  const n = new Set(meta.sources.map((s) => s.piece)).size;
  if (n === 0 && !meta.added && meta.acks.length === 0) return null;
  return (
    <details className="sv-read-own-source">
      <summary>{t.sectionSource(n)}</summary>
      <SourceBody meta={meta} t={t} />
    </details>
  );
}
