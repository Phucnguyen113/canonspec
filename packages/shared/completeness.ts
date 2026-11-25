// The authoring axis: has this spec item been written, and does it carry what the export needs?
//
// It answers about ONE language -- the project's primary. Translations are the other axis and
// live in translation-coverage.ts, deliberately in a separate function so a caller cannot pick
// up both from one return value and average them back into a single number. That averaging is
// how the old figure came to be: five conditions of two different kinds, collapsed into one
// percentage that neither the author nor the translator could move to 100 on their own. See
// docs/adr/0002-hoan-thanh-bien-soan-tach-khoi-do-phu-dich.md.
import { locHasText, type LocMap } from './loc-access';

export interface CompletenessNodeInput {
  id: string;
  itemName: LocMap;
  sectionId: string | null;
  // Node.anchorStatus -- 'none' | 'suggested' | 'confirmed' | 'stale'. Carried through verbatim
  // (not narrowed to a literal union) since this module has no reason to know the app's exact
  // anchorStatus vocabulary beyond the one value ('confirmed') that counts as done.
  anchorStatus: string;
  // Node.specScope -- 'node' | 'screen'. Same string-not-union posture as anchorStatus. 'screen'
  // means the item is a business rule with nothing on the design to point at, so neither an
  // anchor nor a section can be required of it.
  specScope: string;
}

export interface CompletenessSpecInput {
  logic: LocMap;
}

/**
 * Whether an item holds text in one language -- both halves of it, name and logic.
 *
 * The shared definition of "there is something here", used by this module for the primary
 * language and by translation-coverage.ts for every other one, so the two axes cannot disagree
 * about which items exist to be counted.
 */
export function isWrittenIn(
  node: Pick<CompletenessNodeInput, 'itemName'>,
  spec: CompletenessSpecInput | null | undefined,
  language: string,
): boolean {
  return spec != null && locHasText(node.itemName, language) && locHasText(spec.logic, language);
}

export interface ItemCompleteness {
  // The single answer to "is there anything here yet". Every surface that used to OR the three
  // fields below back together reads this instead -- three booleans reassembled at each call
  // site is three chances to assemble them differently.
  isWritten: boolean;
  missingSpec: boolean;
  // Both are false when there is no spec at all -- "nothing written" and "written but not in the
  // primary language" are different states, and reporting them together would double-count the
  // same item in two chips.
  missingPrimaryName: boolean;
  missingPrimaryLogic: boolean;
  unassignedSection: boolean;
  anchorStatus: string;
  isComplete: boolean;
}

/**
 * Complete = has a spec, has name and logic in the primary language, and -- for an item anchored
 * to a design -- a section and a confirmed anchor.
 *
 * There is no parameter for the project's other languages, on purpose: this is the gate a screen
 * is reviewed against, and a signature that cannot receive them cannot be made to enforce them.
 *
 * A screen-scoped item is exempt from the section and the anchor: it has no design node to
 * anchor to, and no surface groups it by section, so demanding either would be permanent debt
 * nobody could clear. Its content is not relaxed.
 */
/** `anchorsRequired: false` for a screen with no design at all (a code-first screen): nothing
 * exists to anchor to, so an anchor cannot be part of "finished" there. It becomes required again
 * the moment the screen gets its first design. Default true. */
export interface CompletenessOptions {
  anchorsRequired?: boolean;
}

export function itemCompleteness(
  node: CompletenessNodeInput,
  spec: CompletenessSpecInput | null | undefined,
  primaryLanguage: string,
  options: CompletenessOptions = {},
): ItemCompleteness {
  const anchorsRequired = options.anchorsRequired ?? true;
  const missingSpec = spec == null;
  const missingPrimaryName = !missingSpec && !locHasText(node.itemName, primaryLanguage);
  const missingPrimaryLogic = !missingSpec && !locHasText(spec.logic, primaryLanguage);
  const unassignedSection = node.sectionId == null;
  const screenScoped = node.specScope === 'screen';

  return {
    isWritten: isWrittenIn(node, spec, primaryLanguage),
    missingSpec,
    missingPrimaryName,
    missingPrimaryLogic,
    unassignedSection,
    anchorStatus: node.anchorStatus,
    isComplete:
      isWrittenIn(node, spec, primaryLanguage) &&
      (screenScoped || !unassignedSection) &&
      (screenScoped || !anchorsRequired || node.anchorStatus === 'confirmed'),
  };
}

export interface ScreenCompletenessCounts {
  totalItems: number; // include=true items only -- excluded items never enter this module
  completeItems: number;
  percentComplete: number; // 0-100 integer; 0 (not NaN) when totalItems is 0
  // Items with nothing written yet: no spec row at all, plus specs whose primary language is
  // blank. Reported as the total AND as its two parts, because they are two states but one
  // thing to do about them -- and because a caller adding the parts up itself is a caller that
  // can add them up wrongly.
  notWritten: number;
  missingSpec: number;
  // Has a spec, but the primary language side of it is blank.
  missingPrimaryText: number;
  // Node-scoped items only, for the same reason as notAnchorConfirmed: the section requirement is
  // relaxed for screen-scoped items, so counting them here would render an amber "n items with no
  // section" chip on a screen already reporting 100% -- a contradiction no author could clear.
  unassignedSection: number;
  // anchorStatus 'suggested' | 'stale' | 'none' combined, node-scoped items only; 0 when anchors
  // are not required (a screen with no design).
  notAnchorConfirmed: number;
}

export function screenCompleteness(
  items: { node: CompletenessNodeInput; spec: CompletenessSpecInput | null | undefined }[],
  primaryLanguage: string,
  options: CompletenessOptions = {},
): ScreenCompletenessCounts {
  const counts: ScreenCompletenessCounts = {
    totalItems: items.length,
    completeItems: 0,
    percentComplete: 0,
    notWritten: 0,
    missingSpec: 0,
    missingPrimaryText: 0,
    unassignedSection: 0,
    notAnchorConfirmed: 0,
  };

  for (const { node, spec } of items) {
    const ic = itemCompleteness(node, spec, primaryLanguage, options);
    if (ic.isComplete) counts.completeItems++;
    if (!ic.isWritten) counts.notWritten++;
    if (ic.missingSpec) counts.missingSpec++;
    else if (ic.missingPrimaryName || ic.missingPrimaryLogic) counts.missingPrimaryText++;
    if (node.specScope !== 'screen' && ic.unassignedSection) counts.unassignedSection++;
    if (node.specScope !== 'screen' && (options.anchorsRequired ?? true) && ic.anchorStatus !== 'confirmed') counts.notAnchorConfirmed++;
  }

  counts.percentComplete = counts.totalItems === 0 ? 0 : Math.round((counts.completeItems / counts.totalItems) * 100);
  return counts;
}

/** Adds per-screen counts into one rollup (each screen computed with its own options). */
export function sumCompleteness(counts: ScreenCompletenessCounts[]): ScreenCompletenessCounts {
  const total: ScreenCompletenessCounts = {
    totalItems: 0,
    completeItems: 0,
    percentComplete: 0,
    notWritten: 0,
    missingSpec: 0,
    missingPrimaryText: 0,
    unassignedSection: 0,
    notAnchorConfirmed: 0,
  };
  for (const c of counts) {
    total.totalItems += c.totalItems;
    total.completeItems += c.completeItems;
    total.notWritten += c.notWritten;
    total.missingSpec += c.missingSpec;
    total.missingPrimaryText += c.missingPrimaryText;
    total.unassignedSection += c.unassignedSection;
    total.notAnchorConfirmed += c.notAnchorConfirmed;
  }
  total.percentComplete = total.totalItems === 0 ? 0 : Math.round((total.completeItems / total.totalItems) * 100);
  return total;
}
