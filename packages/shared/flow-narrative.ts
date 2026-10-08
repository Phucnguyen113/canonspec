// Pure rules for project overviews and business flows (2026-10-07-project-flows-overview). Kept
// here, not in apps/web, for the same reason completeness.ts is: the authoring UI, the export and
// the MCP tools must agree on what "complete", "broken" and "next step" mean.
import { locHasText, type LocMap } from './loc-access';
import type { SubmitVerdict } from './review-readiness';
import type { LanguageCoverage, TranslationCoverage } from './translation-coverage';

export type FlowStepKind = 'screen' | 'external' | 'broken';

export interface FlowStepShape {
  id: string;
  screenId: string | null;
  title: LocMap | null;
  /** The product users acting in this step (0..n), each once. */
  actorIds: string[];
  note: LocMap;
}

/** Derived, never stored: a title makes a step external; otherwise a screen id makes it a
 * screen step; a step with neither lost its screen to a delete and is broken. */
export function flowStepKind(step: Pick<FlowStepShape, 'screenId' | 'title'>): FlowStepKind {
  if (step.title != null) return 'external';
  return step.screenId != null ? 'screen' : 'broken';
}

export interface FlowShape {
  name: LocMap;
  purpose: LocMap;
  steps: FlowStepShape[];
}

/** Every text that must be written for a flow to be complete, in display order. */
export function flowTexts(flow: FlowShape): LocMap[] {
  const texts: LocMap[] = [flow.name, flow.purpose];
  for (const step of flow.steps) {
    if (step.title != null) texts.push(step.title);
    texts.push(step.note);
  }
  return texts;
}

export interface OverviewShape {
  body: LocMap;
  actors: { name: LocMap }[];
}

/** Actor descriptions are optional, so they are not here. */
export function overviewTexts(overview: OverviewShape): LocMap[] {
  return [overview.body, ...overview.actors.map((a) => a.name)];
}

export interface NarrativeCompleteness {
  total: number;
  written: number;
  isComplete: boolean;
}

export function narrativeCompleteness(texts: LocMap[], primaryLanguage: string): NarrativeCompleteness {
  const written = texts.filter((t) => locHasText(t, primaryLanguage)).length;
  return { total: texts.length, written, isComplete: written === texts.length };
}

/** Same contract as translationCoverage for screens: the denominator is what is already written
 * in the primary language, and the primary language itself is left out of `languages`. */
export function narrativeTranslationCoverage(texts: LocMap[], languages: readonly string[], primaryLanguage: string): TranslationCoverage {
  const translatableTexts = texts.filter((t) => locHasText(t, primaryLanguage));
  const translatable = translatableTexts.length;
  const coverage: LanguageCoverage[] = languages
    .filter((language) => language !== primaryLanguage)
    .map((language) => {
      const translated = translatableTexts.filter((t) => locHasText(t, language)).length;
      return { language, translatable, translated, percent: translatable === 0 ? 0 : Math.round((translated / translatable) * 100) };
    });
  return { notWritten: texts.length - translatable, translatable, languages: coverage };
}

export interface FlowSubmitReadiness {
  verdict: SubmitVerdict;
  stepCount: number;
  missingTexts: number;
  brokenSteps: number;
  unapprovedScreens: number;
}

export function assessFlowSubmitReadiness(input: {
  flow: FlowShape;
  primaryLanguage: string;
  screenStatusById: ReadonlyMap<string, string>;
}): FlowSubmitReadiness {
  const { flow, primaryLanguage, screenStatusById } = input;
  const completeness = narrativeCompleteness(flowTexts(flow), primaryLanguage);
  const brokenSteps = flow.steps.filter((s) => flowStepKind(s) === 'broken').length;
  const screenIds = new Set(flow.steps.filter((s) => flowStepKind(s) === 'screen').map((s) => s.screenId as string));
  const unapprovedScreens = [...screenIds].filter((id) => screenStatusById.get(id) !== 'approved').length;
  const missingTexts = completeness.total - completeness.written;
  const verdict: SubmitVerdict =
    flow.steps.length === 0 || !completeness.isComplete ? 'blocked' : brokenSteps > 0 || unapprovedScreens > 0 ? 'needs-ack' : 'ready';
  return { verdict, stepCount: flow.steps.length, missingTexts, brokenSteps, unapprovedScreens };
}

export function assessOverviewSubmitReadiness(input: { overview: OverviewShape; primaryLanguage: string }): { verdict: SubmitVerdict; missingTexts: number } {
  const c = narrativeCompleteness(overviewTexts(input.overview), input.primaryLanguage);
  return { verdict: c.isComplete ? 'ready' : 'blocked', missingTexts: c.total - c.written };
}

/** A flow's actors are whoever acts in its steps -- flattened across steps, first appearance
 * first, never listed twice. */
export function flowActorIds(steps: Pick<FlowStepShape, 'actorIds'>[]): string[] {
  const seen = new Set<string>();
  for (const s of steps) for (const id of s.actorIds) seen.add(id);
  return [...seen];
}

export function screensWithoutFlow(screenIds: readonly string[], steps: Pick<FlowStepShape, 'screenId'>[]): string[] {
  const used = new Set(steps.map((s) => s.screenId).filter((id): id is string => id != null));
  return screenIds.filter((id) => !used.has(id));
}

export const FLOW_CODE_PATTERN = /^FL-(\d+)$/;

/** max + 1, never filling gaps -- the CS-xx rule (ADR 0001), and the same known limit: deleting
 * the highest code lowers the ceiling and that code is handed out again. */
export function nextFlowCode(existingCodes: readonly string[]): string {
  let highest = 0;
  for (const code of existingCodes) {
    const m = FLOW_CODE_PATTERN.exec(code);
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  return `FL-${String(highest + 1).padStart(2, '0')}`;
}

export interface FlowPosition<S> {
  index: number;
  total: number;
  step: S;
  prev: S | null;
  next: S | null;
  prevScreen: S | null;
  nextScreen: S | null;
}

/** Where a screen sits in an ordered flow. `stepId` picks one occurrence when the screen appears
 * more than once; a stepId that is not this screen's is ignored rather than trusted. */
export function flowPosition<S extends Pick<FlowStepShape, 'id' | 'screenId' | 'title'>>(
  orderedSteps: readonly S[],
  screenId: string,
  stepId?: string,
): FlowPosition<S> | null {
  const isThisScreen = (s: S) => flowStepKind(s) === 'screen' && s.screenId === screenId;
  let index = stepId ? orderedSteps.findIndex((s) => s.id === stepId && isThisScreen(s)) : -1;
  if (index < 0) index = orderedSteps.findIndex(isThisScreen);
  if (index < 0) return null;
  const isScreen = (s: S) => flowStepKind(s) === 'screen';
  let prevScreen: S | null = null;
  for (let i = index - 1; i >= 0; i--) if (isScreen(orderedSteps[i])) { prevScreen = orderedSteps[i]; break; }
  let nextScreen: S | null = null;
  for (let i = index + 1; i < orderedSteps.length; i++) if (isScreen(orderedSteps[i])) { nextScreen = orderedSteps[i]; break; }
  return {
    index,
    total: orderedSteps.length,
    step: orderedSteps[index],
    prev: orderedSteps[index - 1] ?? null,
    next: orderedSteps[index + 1] ?? null,
    prevScreen,
    nextScreen,
  };
}
