import type { ComponentChildren, JSX } from 'preact';
import { createContext } from 'preact';
import { useContext, useState } from 'preact/hooks';
import type { Loc, ReadFilter, ReadingAc, ReadingCard, ReadingQuestion } from '@canonspec/shared';
import type { ViewerLabels } from './i18n';
import { cardAcs, cardMatchesSection, defaultOpen, otherTargets, relatedRules, type SectionKind } from './item-details';
import { logicCodeLabel } from './logic';
import { AcList, QuestionList } from './read-card';
import { CardSource, cardPieceIds } from './read-source';
import { locPick, peekTextFor, refTargetOf } from './refs';
import { RefsContext } from './refs-context';
import { SpecText } from './spec-text';

// The collapsed sections of an item -- ACs, questions, related rules, source -- shown the same way
// in Table's cards and rows and in Explore's callout. Each opens on its own; the content is
// mounted only while open, so a dense screen costs nothing until the reader asks.

export interface SectionsState {
  openAll: boolean;
  // Bumped when `Mở hết` or the filter changes: every section goes back to its default then.
  epoch: number;
  // The filter whose matches open: none once the reader used `Mở hết` / `Thu gọn hết` under it.
  filter: ReadFilter | null;
}

/** Everything closed, nothing filtered: Explore, whose reader looks at one item at a time. */
export const SECTIONS_AT_REST: SectionsState = { openAll: false, epoch: 0, filter: null };
export const SectionsContext = createContext<SectionsState>(SECTIONS_AT_REST);

interface Section {
  kind: SectionKind;
  label: string;
  matches: boolean;
  // Something inside is behind its source: said on the label, or a closed section would hide it.
  changed: boolean;
  waiting?: boolean;
  body: () => ComponentChildren;
}

const isChanged = (m: { state: string }) => m.state !== 'current';

function SectionGroup({ id, sections, t }: { id: string; sections: Section[]; t: ViewerLabels }) {
  const { openAll, filter } = useContext(SectionsContext);
  const [chosen, setChosen] = useState<Partial<Record<SectionKind, boolean>>>({});
  if (sections.length === 0) return null;
  const isOpen = (s: Section) => chosen[s.kind] ?? defaultOpen({ openAll, filter, matches: s.matches });
  // A click or key in here opens a section or follows a link; it never picks the card around it.
  const stop = (e: JSX.TargetedEvent<HTMLElement>) => e.stopPropagation();
  // Escape is the stage's: it closes the callout from anywhere.
  const stopKey = (e: JSX.TargetedKeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape') e.stopPropagation();
  };
  return (
    <div className="sv-item-sections" data-sv-sections={id} onClick={stop} onKeyDown={stopKey}>
      <div className="sv-section-row">
        {sections.map((s) => (
          <button
            key={s.kind}
            type="button"
            data-sv-section={s.kind}
            aria-expanded={isOpen(s)}
            title={s.changed ? t.sectionChanged : undefined}
            className={`sv-section-btn${s.changed ? ' is-changed' : ''}${s.waiting ? ' is-waiting' : ''}`}
            onClick={() => setChosen({ ...chosen, [s.kind]: !isOpen(s) })}
          >
            {s.label}
          </button>
        ))}
      </div>
      {sections.filter(isOpen).map((s) => (
        <div key={s.kind} className="sv-section-body" role="group" aria-label={s.label}>
          {s.body()}
        </div>
      ))}
    </div>
  );
}

function acSection(acs: ReadingAc[], filter: ReadFilter | null, card: ReadingCard | undefined, context: Loc | null, lang: string, t: ViewerLabels, alsoOn?: (ac: ReadingAc) => string[]): Section[] {
  if (acs.length === 0) return [];
  return [
    {
      kind: 'ac',
      label: t.sectionAc(acs.length),
      // The screen's own group is already cut down to what matches.
      matches: filter !== null && (!card || cardMatchesSection(card, acs, 'ac', filter)),
      changed: acs.some(isChanged),
      body: () => <AcList acs={acs} acContext={context} alsoOn={alsoOn} lang={lang} t={t} />,
    },
  ];
}

function questionSection(questions: ReadingQuestion[], closed: number, filter: ReadFilter | null, card: ReadingCard | undefined, lang: string, t: ViewerLabels): Section[] {
  if (questions.length === 0 && closed === 0) return [];
  return [
    {
      kind: 'question',
      label: t.sectionQuestion(questions.length + closed),
      matches: filter !== null && (!card || cardMatchesSection(card, [], 'question', filter)),
      changed: questions.some(isChanged),
      waiting: questions.some((q) => q.status === 'open'),
      body: () => <QuestionList questions={questions} closed={closed} lang={lang} t={t} />,
    },
  ];
}

/** The sections of an item or rule; nothing when it has none. */
export function ItemSections({ nodeId, lang, t }: { nodeId: string; lang: string; t: ViewerLabels }) {
  const ctx = useContext(RefsContext);
  const { epoch, filter } = useContext(SectionsContext);
  if (!ctx) return null;
  const { reading } = ctx.bundle;
  const card = reading?.cards.find((c) => c.id === nodeId);
  const rules = relatedRules(ctx.bundle, nodeId);
  const sections: Section[] = [];
  if (reading && card) {
    sections.push(
      ...acSection(cardAcs(reading, nodeId), filter, card, reading.acContext, lang, t, (ac) => otherTargets(reading, ac, nodeId).map((c) => c.key ?? locPick(c.name, lang))),
      ...questionSection(card.questions, card.closedQuestions, filter, card, lang, t),
    );
  }
  if (rules.length > 0) {
    sections.push({ kind: 'rule', label: t.sectionRule(rules.length), matches: false, changed: false, body: () => <RuleList keys={rules} lang={lang} t={t} /> });
  }
  if (card) {
    const pieces = cardPieceIds(card).length;
    if (pieces > 0 || card.added || card.acks.length > 0) {
      sections.push({
        kind: 'source',
        label: t.sectionSource(pieces),
        matches: filter !== null && cardMatchesSection(card, [], 'source', filter),
        // The card's own state is a badge in its heading.
        changed: false,
        body: () => <CardSource card={card} t={t} />,
      });
    }
  }
  return <SectionGroup key={`${nodeId}:${epoch}`} id={nodeId} sections={sections} t={t} />;
}

/** The same sections for what belongs to no item: the `Màn hình` group. */
export function ScreenSections({ acs, questions, acContext, lang, t }: { acs: ReadingAc[]; questions: ReadingQuestion[]; acContext: Loc | null; lang: string; t: ViewerLabels }) {
  const { epoch, filter } = useContext(SectionsContext);
  const sections = [...acSection(acs, filter, undefined, acContext, lang, t), ...questionSection(questions, 0, filter, undefined, lang, t)];
  return <SectionGroup key={epoch} id="screen" sections={sections} t={t} />;
}

function RuleList({ keys, lang, t }: { keys: string[]; lang: string; t: ViewerLabels }) {
  const ctx = useContext(RefsContext)!;
  return (
    <ul className="sv-section-rules" role="list">
      {keys.map((key) => {
        const id = key.slice('node:'.length);
        const target = refTargetOf(ctx.bundle, 'node', id);
        const card = ctx.bundle.reading?.cards.find((c) => c.id === id);
        const published = ctx.bundle.logic?.find((r) => r.id === id);
        const code = card?.key ?? (published ? logicCodeLabel(published) : target?.code);
        const name = locPick(card?.name ?? published?.name ?? target?.name ?? target?.label ?? {}, lang) || (code ?? '');
        // With a block, a rule without a card (the AC context) has no place of its own to go to.
        const reachable = card !== undefined || (published !== undefined && !ctx.bundle.reading);
        const body = locPick(card?.description ?? peekTextFor(ctx.bundle, target, id) ?? {}, lang);
        return (
          <li key={key} className="sv-section-rule">
            <p className="sv-section-rule-head">
              {ctx.showCodes && code && <span className="sv-read-code">{code}</span>}
              {reachable ? (
                <button type="button" className="sv-ref" title={t.openFull} onClick={() => ctx.followFromPeek(id)}>
                  {name}
                </button>
              ) : target?.href ? (
                <a className="sv-ref" href={target.href}>
                  {name}
                </a>
              ) : (
                <span className="sv-read-ac-title">{name}</span>
              )}
            </p>
            {body && <SpecText text={body} />}
          </li>
        );
      })}
    </ul>
  );
}
