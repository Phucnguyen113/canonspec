import type {
  Loc,
  ReadFilter,
  ReadingAc,
  ReadingCard,
  ReadingMeta,
  ReadingQuestion,
  SpecBundle,
  SpecBundleLanguage,
  SpecBundleReading,
  SpecSection,
} from '@canonspec/shared';

// The pure model of Table over a reading block: grouping the server's cards into area tabs and filtering them. The
// server already put the cards in display order and decided every state; nothing here sorts a
// group or judges staleness (design 2026-12-22 §5.9).

export type ViewMode = 'explore' | 'table';

/** One area tab and its group. `label` is a section name, or which fixed group this is. */
export type ReadTab = {
  id: string;
  label: Loc | 'none' | 'parts' | 'screen';
  cards: ReadingCard[];
  screen?: { acs: ReadingAc[]; questions: ReadingQuestion[] };
};

/** `initialMode`, else the bundle's mode, else Explore. With no design there is only a table to read. */
export function startMode(bundle: SpecBundle, initialMode: 'table' | undefined): ViewMode {
  if (bundle.designs.length === 0 && bundle.reading) return 'table';
  return initialMode ?? bundle.mode ?? 'explore';
}

export function metaMatches(m: ReadingMeta, filter: ReadFilter): boolean {
  return filter === 'stale' ? m.state === 'stale' || m.state === 'removed' : m.state === 'notRewritten';
}

// The same rules as the server's header counts (Task 3 ruling): a card stays when it, one of its
// ACs or one of its questions matches; `notRewritten` also keeps a card with unrewritten pieces.
export function cardMatches(card: ReadingCard, filter: ReadFilter): boolean {
  if (metaMatches(card, filter)) return true;
  if (card.acs.some((a) => metaMatches(a, filter)) || card.questions.some((q) => metaMatches(q, filter))) return true;
  return filter === 'notRewritten' && card.unrewritten.length > 0;
}

export function readTabs(reading: SpecBundleReading, sections: SpecSection[], filter: ReadFilter | null): ReadTab[] {
  const sorted = sections.slice().sort((a, b) => a.order - b.order);
  const bySection = new Map<string, ReadingCard[]>(sorted.map((s) => [s.id, []]));
  const none: ReadingCard[] = [];
  const parts: ReadingCard[] = [];
  for (const card of reading.cards) {
    if (filter && !cardMatches(card, filter)) continue;
    if (card.kind === 'part') {
      parts.push(card);
      continue;
    }
    // An item whose section is not in the bundle still shows -- nothing of the screen disappears.
    const bucket = card.sectionId ? bySection.get(card.sectionId) : undefined;
    (bucket ?? none).push(card);
  }
  const tabs: ReadTab[] = [];
  for (const s of sorted) {
    const cards = bySection.get(s.id)!;
    if (cards.length > 0) tabs.push({ id: s.id, label: s.name, cards });
  }
  if (none.length > 0) tabs.push({ id: 'none', label: 'none', cards: none });
  if (parts.length > 0) tabs.push({ id: 'parts', label: 'parts', cards: parts });
  const acs = filter ? reading.screenGroup.acs.filter((a) => metaMatches(a, filter)) : reading.screenGroup.acs;
  const questions = filter
    ? reading.screenGroup.questions.filter((q) => metaMatches(q, filter))
    : reading.screenGroup.questions;
  if (acs.length > 0 || questions.length > 0) tabs.push({ id: 'screen', label: 'screen', cards: [], screen: { acs, questions } });
  return tabs;
}

/** The language the `Chữ Nhật` switch adds beside each name: the first other language a card name is written in. */
export function otherNameLang(bundle: SpecBundle, lang: string): SpecBundleLanguage | null {
  const cards = bundle.reading?.cards ?? [];
  return (
    bundle.languages.find((l) => l.code !== lang && cards.some((c) => (c.name[l.code] ?? '').trim() !== '')) ?? null
  );
}

/**
 * An AC shows `Chờ Qn` only while that question is open: once it is answered or closed the header
 * counts the AC as testable now, and the chip would say otherwise.
 */
export function waitShown(ac: ReadingAc): boolean {
  return ac.wait?.status === 'open';
}

const hasText = (loc: Loc, code: string) => Boolean((loc as Record<string, string | undefined>)[code]?.trim());

/**
 * Only languages this export actually holds text for. A button leading to a blank screen is a
 * product fault in a customer's hands, and the viewer deliberately does not fall back -- a gap
 * stays a gap -- so an untranslated language would show nothing at all behind its own button.
 * Reading cards count: a screen may have its text only there.
 */
export function availableLanguages(bundle: SpecBundle): SpecBundleLanguage[] {
  const cards = bundle.reading?.cards ?? [];
  return bundle.languages.filter(
    ({ code }) =>
      bundle.nodes.some((node) => hasText(node.name, code)) ||
      Object.values(bundle.specs).some((spec) => hasText(spec.logic, code)) ||
      (bundle.logic ?? []).some((item) => hasText(item.logic, code)) ||
      cards.some((c) => hasText(c.name, code) || hasText(c.description, code) || hasText(c.facts, code) || hasText(c.gaps, code)),
  );
}
