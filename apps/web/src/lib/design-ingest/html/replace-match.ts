// Which existing html design each section of a new HTML file replaces (spec §3). Pure. In order:
//   1. `map` { section label: design id } — explicit, wins over everything below;
//   2. the one html design with the section's label;
//   3. one section and exactly one html design on the screen: the whole-page case, whose label
//      comes from <title> or the file name and so drifts.
// A section matching nothing creates a design. figma/image designs are never matched.

export type SectionMatch =
  | { ok: true; pairs: { sectionAt: number; designId: string | null }[]; untouched: { id: string; label: string }[] }
  | { ok: false; reason: 'duplicate_existing_label' | 'duplicate_section_label' | 'nothing_matches' | 'bad_map'; detail: string };

const quote = (labels: Iterable<string>) => [...labels].map((l) => `"${l}"`).join(', ');

export function matchSectionsToDesigns(
  sections: { label: string }[],
  existing: { id: string; label: string; source: string }[],
  map?: Record<string, string>,
): SectionMatch {
  const htmlDesigns = existing.filter((d) => d.source === 'html');
  const labels = sections.map((s) => s.label);

  const repeated = new Set(labels.filter((label, at) => labels.indexOf(label) !== at));
  if (repeated.size > 0) {
    return { ok: false, reason: 'duplicate_section_label', detail: `More than one section is labelled ${quote(repeated)}; give each section its own label.` };
  }

  const designIds: (string | null)[] = labels.map(() => null);
  const claimed = new Set<string>();
  for (const [label, designId] of Object.entries(map ?? {})) {
    const at = labels.indexOf(label);
    if (at === -1) return { ok: false, reason: 'bad_map', detail: `map names section "${label}", which the file does not have (it has ${quote(labels)}).` };
    const design = existing.find((d) => d.id === designId);
    if (!design) return { ok: false, reason: 'bad_map', detail: `map sends "${label}" to ${designId}, which is not a design of this screen.` };
    if (design.source !== 'html') {
      return { ok: false, reason: 'bad_map', detail: `map sends "${label}" to "${design.label}", a ${design.source} design; only HTML designs can be replaced.` };
    }
    if (claimed.has(designId)) return { ok: false, reason: 'bad_map', detail: `map sends two sections to "${design.label}".` };
    claimed.add(designId);
    designIds[at] = designId;
  }

  const unclaimed = htmlDesigns.filter((d) => !claimed.has(d.id));
  for (const [at, label] of labels.entries()) {
    if (designIds[at] !== null) continue;
    const same = unclaimed.filter((d) => d.label === label);
    if (same.length > 1) {
      return {
        ok: false,
        reason: 'duplicate_existing_label',
        detail: `${same.length} HTML designs on this screen are labelled "${label}"; rename them so each label is unique, or use map.`,
      };
    }
    if (same.length === 1) {
      designIds[at] = same[0].id;
      claimed.add(same[0].id);
    }
  }

  if (labels.length === 1 && htmlDesigns.length === 1 && designIds[0] === null) designIds[0] = htmlDesigns[0].id;

  if (designIds.every((id) => id === null)) {
    const existingLabels = htmlDesigns.length > 0 ? `its HTML designs are ${quote(htmlDesigns.map((d) => d.label))}` : 'it has no HTML design';
    return {
      ok: false,
      reason: 'nothing_matches',
      detail: `No section of the file matches an HTML design of this screen (${existingLabels}). Use the same labels, pass map, or create new designs instead.`,
    };
  }

  const used = new Set(designIds);
  return {
    ok: true,
    pairs: designIds.map((designId, sectionAt) => ({ sectionAt, designId })),
    untouched: htmlDesigns.filter((d) => !used.has(d.id)).map(({ id, label }) => ({ id, label })),
  };
}
