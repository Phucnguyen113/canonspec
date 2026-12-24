import type { ComponentChildren, JSX } from 'preact';
import { useContext, useState } from 'preact/hooks';
import type { Loc, ReadingAc, ReadingCard, ReadingMeta, ReadingQuestion, SpecBundleLanguage } from '@canonspec/shared';
import { buildConstraintChips } from './constraint-chips';
import type { ViewerLabels } from './i18n';
import { IssueView } from './read-issue';
import { CopyLinkButton } from './copy-link-button';
import { ChangesPanel, OwnSource, ReadContext, StateBadge, hasChanges } from './read-source';
import { waitShown } from './read-model';
import { SourceLinks } from './source-links';
import { SpecText } from './spec-text';

// One card of Table, and the AC / question lists its sections hold. At rest a card shows what the
// spec says about the item (code + name, item type, description, constraints and facts, spec gap);
// ACs, questions, rules and source are its collapsed sections (item-sections.tsx). Author text goes
// through SpecText. Each element (card, AC, question) carries its source state: a badge in its
// heading whose before/after panel opens below the heading.

interface ReadTextProps {
  lang: string;
  t: ViewerLabels;
}

function text(loc: Loc, lang: string): string {
  return (loc[lang] ?? '').trim();
}

/** An element's badge, its source links, and the before/after panel the badge opens below the heading. */
export function useMetaState(meta: ReadingMeta, t: ViewerLabels) {
  const { pieces } = useContext(ReadContext);
  const [open, setOpen] = useState(false);
  const shown = open && hasChanges(meta);
  return {
    badge: <StateBadge meta={meta} t={t} open={shown} onToggle={() => setOpen(!open)} />,
    links: <SourceLinks meta={meta} pieces={pieces} t={t} />,
    panel: shown ? <ChangesPanel meta={meta} t={t} /> : null,
  };
}

const GWT = ['given', 'when', 'then'] as const;
const GWT_LABEL = { given: 'Given', when: 'When', then: 'Then' };

function AcView({ ac, alsoOn, t }: { ac: ReadingAc; alsoOn: string[] } & ReadTextProps) {
  const state = useMetaState(ac, t);
  return (
    <li className="sv-read-ac" data-sv-ac={ac.id}>
      <p className="sv-read-ac-head">
        {ac.key && <span className="sv-read-code">{ac.key}</span>}
        {ac.title && <span className="sv-read-ac-title">{ac.title}</span>}
        {ac.suggested && <span className="sv-read-wait">{t.acSuggested}</span>}
        {waitShown(ac) && <span className="sv-read-wait">{t.readWait(ac.wait!.key)}</span>}
        {state.badge}
        {state.links}
      </p>
      {state.panel}
      {/* When may be empty for a display-only AC: an empty step is left out, not shown blank. */}
      {GWT.filter((step) => ac[step].trim() !== '').map((step) => (
        <div key={step} className="sv-read-gwt">
          <span className="sv-read-gwt-label">{GWT_LABEL[step]}</span>
          <SpecText className="sv-read-gwt-text" text={ac[step]} />
        </div>
      ))}
      {alsoOn.length > 0 && <p className="sv-read-also">{t.alsoOn(alsoOn)}</p>}
      <OwnSource meta={ac} t={t} />
    </li>
  );
}

/** An AC list, headed by the screen's AC context, collapsed. */
export function AcList({
  acs,
  acContext,
  alsoOn,
  lang,
  t,
}: { acs: ReadingAc[]; acContext: Loc | null; alsoOn?: (ac: ReadingAc) => string[] } & ReadTextProps) {
  if (acs.length === 0) return null;
  const context = acContext ? text(acContext, lang) : '';
  return (
    <div className="sv-read-acs">
      {context && (
        <details className="sv-read-ac-context">
          <summary>{t.readAcContext}</summary>
          <SpecText text={context} />
        </details>
      )}
      <ul className="sv-read-ac-list" role="list">
        {acs.map((ac) => (
          <AcView key={ac.id} ac={ac} alsoOn={alsoOn?.(ac) ?? []} lang={lang} t={t} />
        ))}
      </ul>
    </div>
  );
}

function QuestionView({ q, lang, t }: { q: ReadingQuestion } & ReadTextProps) {
  const body = text(q.body, lang);
  const answer = text(q.answer, lang);
  const state = useMetaState(q, t);
  return (
    <li className={`sv-read-question is-${q.status}`} data-sv-question={q.id}>
      <p className="sv-read-q-head">
        <span className="sv-read-code">{q.key}</span>
        <span className="sv-read-q-status">{t.questionStatus(q.status)}</span>
        {state.badge}
        {state.links}
      </p>
      {state.panel}
      {/* With an issue, the body is its last part: the question for the BrSE. */}
      {q.issue ? (
        <IssueView issue={q.issue} body={body} t={t} />
      ) : (
        body && <SpecText className="sv-read-q-body" text={body} />
      )}
      {answer && (
        <div className="sv-read-q-answer">
          <span className="sv-read-label">{t.readAnswer}</span>
          <SpecText text={answer} />
        </div>
      )}
      <OwnSource meta={q} t={t} />
    </li>
  );
}

export function QuestionList({
  questions,
  closed = 0,
  lang,
  t,
}: { questions: ReadingQuestion[]; closed?: number } & ReadTextProps) {
  if (questions.length === 0 && closed === 0) return null;
  return (
    <div className="sv-read-questions">
      {questions.length > 0 && (
        <ul className="sv-read-q-list" role="list">
          {questions.map((q) => (
            <QuestionView key={q.id} q={q} lang={lang} t={t} />
          ))}
        </ul>
      )}
      {closed > 0 && <p className="sv-read-closed">{t.readClosedQuestions(closed)}</p>}
    </div>
  );
}

export interface ReadCardProps extends ReadTextProps {
  card: ReadingCard;
  // The other language's name beside the card name (the `Chữ Nhật` switch), or null when off.
  otherLang: SpecBundleLanguage | null;
  active: boolean;
  // Present only for a card whose item has a box on the design.
  onSelect?: () => void;
  // Whether the screen has a design at all: with none, "not on the design" is true of every card
  // and says nothing.
  hasDesign: boolean;
  // Whether the item has a link of its own to share (the bundle holds it as an item or rule).
  linkable: boolean;
  // The design it sits on, where the screen has several.
  designLabel?: string;
  // The sections, and for a rule where it is mentioned.
  children: ComponentChildren;
}

export function ReadCard({ card, lang, t, otherLang, active, onSelect, hasDesign, linkable, designLabel, children }: ReadCardProps) {
  const noBox = hasDesign && !card.nodeId;
  const name = text(card.name, lang);
  const other = otherLang ? text(card.name, otherLang.code) : '';
  const description = text(card.description, lang);
  const facts = text(card.facts, lang);
  const gaps = text(card.gaps, lang);
  // The type is shown on its own line above; chips here are the constraints only.
  const state = useMetaState(card, t);
  const chips =
    card.itemType && card.detail ? buildConstraintChips(card.itemType, card.detail, t).filter((c) => c.key !== 'type') : [];

  // Nothing written about it, as Table without a block says; a card shown only verbatim has its own badge.
  const unspecified =
    !card.detail && !description && !facts && !gaps && card.state !== 'notRewritten' && card.unrewritten.length === 0;

  function select(e: JSX.TargetedEvent<HTMLElement>) {
    // A link, a <summary>, a button or source text (selected to copy) inside the card is not a pick.
    if ((e.target as Element).closest('a, button, summary, input, pre')) return;
    onSelect?.();
  }

  return (
    <article
      className={`sv-read-card${active ? ' active' : ''}${card.kind === 'part' ? ' is-part' : ''}${card.nodeId ? '' : ' no-box'}`}
      data-sv-card={card.id}
      data-sv-item={card.nodeId ?? undefined}
      data-sv-row={card.nodeId ?? undefined}
      tabIndex={onSelect ? 0 : undefined}
      aria-current={active ? 'true' : undefined}
      onClick={onSelect ? select : undefined}
      onKeyDown={
        onSelect
          ? (e) => {
              if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
              e.preventDefault();
              onSelect();
            }
          : undefined
      }
    >
      <h3 className="sv-read-card-head">
        {card.key && <span className="sv-read-code">{card.key}</span>}
        <span className="sv-read-name">{name}</span>
        {other && (
          <span className="sv-read-other" lang={otherLang!.code}>
            {other}
          </span>
        )}
        {designLabel && (
          <span className="sv-design-tag" title={designLabel}>
            {designLabel}
          </span>
        )}
        {state.badge}
        {/* A rewritten card can still hold a piece shown only verbatim: said here, its text is in the source section. */}
        {card.state !== 'notRewritten' && card.unrewritten.length > 0 && (
          <span className="sv-read-badge is-not-rewritten">{t.readBadgeNotRewritten}</span>
        )}
        {state.links}
      </h3>
      {linkable && <CopyLinkButton nodeId={card.id} />}
      {state.panel}
      {(card.itemType || noBox) && card.kind === 'item' && (
        <p className="sv-read-type">
          {card.itemType && <span className="sv-chip">{card.itemType}</span>}
          {noBox && (
            <span className="sv-read-nobox" title={card.noBoxReason ?? undefined}>
              {card.unconfirmed ? t.unconfirmedPlace : t.readNoBox}
              {!card.unconfirmed && card.noBoxReason ? `: ${card.noBoxReason}` : ''}
            </span>
          )}
        </p>
      )}
      {unspecified && <p className="sv-unspecified">{card.kind === 'item' ? t.unspecified : t.logicNoText}</p>}
      {description && <SpecText className="sv-read-desc" text={description} />}
      {(chips.length > 0 || facts) && (
        <div className="sv-read-facts">
          {chips.length > 0 && (
            <p className="sv-chips">
              {chips.map((chip) => (
                <span key={chip.key} className={`sv-chip${chip.emphasis ? ' on' : ''}`}>
                  {chip.text}
                </span>
              ))}
            </p>
          )}
          {facts && <SpecText text={facts} />}
        </div>
      )}
      {gaps && (
        <div className="sv-read-gaps">
          <p className="sv-read-label">{t.readGaps}</p>
          <SpecText text={gaps} />
        </div>
      )}
      {children}
    </article>
  );
}
