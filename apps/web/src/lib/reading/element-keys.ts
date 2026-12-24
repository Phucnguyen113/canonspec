// Reading elements named the way the tools name them (design 2026-12-22-spec-rewrite §5.6): a kind
// and a key, as `get_source` lists stale elements and `write_reading_screen` writes them. Resolved
// to their rows for ack_source_change and revert_to_verbatim. Runs inside the caller's transaction.
import 'server-only';
import { z } from 'zod';
import type { PrismaTx } from '@/lib/prisma';
import type { ElementRef } from '@/lib/source/links';
import { BusinessError } from '@/lib/spec-write/errors';

export const ELEMENT_KINDS = ['item', 'rule', 'part', 'ac', 'question', 'section', 'screen', 'shared', 'overview', 'actor', 'flow'] as const;
export type ElementKeyKind = (typeof ELEMENT_KINDS)[number];
/** `rule` and `part` both name a `specScope: 'screen'` node; a question is `Q13` / `I-2` (of `screen`) or `<screenId>/Q13`. */
export type ElementKey = { kind: ElementKeyKind; key: string };

export const elementKeySchema = z.strictObject({
  kind: z.enum(ELEMENT_KINDS),
  key: z.string().trim().min(1).max(200),
});

const SCREEN_KINDS: ReadonlySet<ElementKeyKind> = new Set(['item', 'rule', 'part', 'ac', 'question', 'section', 'screen']);

export type ResolvedElement = {
  /** As the call gave them. */
  kind: ElementKeyKind;
  key: string;
  ref: ElementRef;
  /** The screen the element belongs to (its screen id), null for a project element. */
  screenId: string | null;
  screenDbId: string | null;
  /**
   * The key a `SourceAck` stores: `<screenId>/<key>` for a screen's element (a question's own
   * external key), the screen id for the screen's fields, the key itself for a project element.
   */
  storedKey: string;
};

/** The project's screen by its screen id; refused when there is none. */
export async function screenOf(tx: PrismaTx, projectId: string, screenId: string): Promise<{ id: string; screenId: string }> {
  const row = await tx.screen.findUnique({ where: { projectId_screenId: { projectId, screenId } }, select: { id: true, screenId: true } });
  if (!row) throw new BusinessError(`unknown screen "${screenId}" in this project: use a screenCode from list_screens`);
  return row;
}

/** One element by kind and key; refused when it is not there. */
export async function resolveElement(
  tx: PrismaTx,
  projectId: string,
  screen: { id: string; screenId: string } | null,
  el: ElementKey,
): Promise<ResolvedElement> {
  const { kind, key } = el;
  const fullQuestionKey = kind === 'question' && key.includes('/');
  if (SCREEN_KINDS.has(kind) && kind !== 'screen' && !fullQuestionKey && !screen) throw new BusinessError(`${kind} ${key}: give the screen`);
  const missing = () => new BusinessError(screen && SCREEN_KINDS.has(kind) && kind !== 'screen' ? `no ${kind} "${key}" on screen ${screen.screenId}` : `no ${kind} "${key}" in this project`);
  const onScreen = (s: { id: string; screenId: string }, ref: ElementRef, storedKey = `${s.screenId}/${key}`): ResolvedElement => ({
    kind,
    key,
    ref,
    screenId: s.screenId,
    screenDbId: s.id,
    storedKey,
  });
  const inProject = (ref: ElementRef): ResolvedElement => ({ kind, key, ref, screenId: null, screenDbId: null, storedKey: key });

  switch (kind) {
    case 'item':
    case 'rule':
    case 'part': {
      const row = await tx.node.findFirst({ where: { screenId: screen!.id, externalKey: key, specScope: kind === 'item' ? 'node' : 'screen' }, select: { id: true } });
      if (!row) throw missing();
      return onScreen(screen!, { kind: 'node', id: row.id });
    }
    case 'ac': {
      const row = await tx.acceptanceCriterion.findFirst({ where: { screenId: screen!.id, externalKey: key }, select: { id: true } });
      if (!row) throw missing();
      return onScreen(screen!, { kind: 'ac', id: row.id });
    }
    case 'section': {
      const row = await tx.section.findFirst({ where: { screenId: screen!.id, code: key }, select: { id: true } });
      if (!row) throw missing();
      return onScreen(screen!, { kind: 'section', id: row.id });
    }
    case 'question': {
      const externalKey = fullQuestionKey ? key : `${screen!.screenId}/${key}`;
      const row = await tx.question.findFirst({ where: { projectId, externalKey }, select: { id: true, screen: { select: { id: true, screenId: true } } } });
      if (!row || (screen && row.screen?.id !== screen.id)) throw missing();
      const s = row.screen;
      return s ? onScreen(s, { kind: 'question', id: row.id }, externalKey) : { ...inProject({ kind: 'question', id: row.id }), storedKey: externalKey };
    }
    case 'screen': {
      if (screen && key !== screen.screenId) throw new BusinessError(`screen ${key}: the call is about screen ${screen.screenId}`);
      const s = screen ?? (await tx.screen.findUnique({ where: { projectId_screenId: { projectId, screenId: key } }, select: { id: true, screenId: true } }));
      if (!s) throw missing();
      return onScreen(s, { kind: 'screen', id: s.id }, s.screenId);
    }
    case 'shared': {
      const row = await tx.sharedSpec.findFirst({ where: { projectId, externalKey: key }, select: { id: true } });
      if (!row) throw missing();
      return inProject({ kind: 'shared', id: row.id });
    }
    case 'overview': {
      const row = await tx.projectOverview.findUnique({ where: { projectId }, select: { id: true } });
      if (!row) throw missing();
      return inProject({ kind: 'overview', id: row.id });
    }
    case 'actor': {
      const row = await tx.actor.findFirst({ where: { overview: { projectId }, externalKey: key }, select: { id: true } });
      if (!row) throw missing();
      return inProject({ kind: 'actor', id: row.id });
    }
    case 'flow': {
      const row = await tx.flow.findFirst({ where: { projectId, externalKey: key }, select: { id: true } });
      if (!row) throw missing();
      return inProject({ kind: 'flow', id: row.id });
    }
  }
}

/** Every element of the call, each once (a repeat is refused). */
export async function resolveElements(
  tx: PrismaTx,
  projectId: string,
  screen: { id: string; screenId: string } | null,
  elements: ElementKey[],
): Promise<ResolvedElement[]> {
  const out: ResolvedElement[] = [];
  for (const el of elements) {
    const r = await resolveElement(tx, projectId, screen, el);
    if (out.some((o) => o.ref.kind === r.ref.kind && o.ref.id === r.ref.id)) throw new BusinessError(`${el.kind} ${el.key} is listed twice`);
    out.push(r);
  }
  return out;
}

/**
 * The `SourceAck` rows of one screen: its elements' (`<screenId>/…`, the dropped pieces of its
 * scope too) and its fields' (the screen id).
 */
export function screenAckWhere(screenId: string) {
  return {
    OR: [
      { elementKind: 'screen', elementKey: screenId },
      { elementKind: { in: ['item', 'rule', 'part', 'ac', 'question', 'section', 'dropped'] }, elementKey: { startsWith: `${screenId}/` } },
    ],
  };
}
