// Author-triggered conversion of hand-typed `BR-n` codes into rule refs
// (2026-10-16-business-rules-readable-refs, section 4). Never runs implicitly: only the editor's
// "convert" button reaches it. Saves through saveSpecDetailCore so the approved-screen lock,
// revision history and shared-spec guard all apply exactly as for a normal edit.
import 'server-only';
import { prisma } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { formatRefTargetLabel, itemCodeLabel, linkPlainRuleCodes, type LocMap } from '@screen-spec/shared';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { StaleFingerprintError } from '@/lib/mcp/write-guards';
import { classifySpecWriteError } from './errors';
import type { ActionResult } from './action-result';
import { saveSpecDetailCore, scanPlainRuleCodes, type SaveSpecDetailCoreData } from './spec-detail-core';

const NOTHING_TO_LINK = 'No hand-typed rule codes to link';
const CHANGED_WHILE_CONVERTING = 'This screen changed while converting -- reopen the item and try again.';

export async function linkPlainRuleCodesCore(actor: SessionUser, nodeId: string): Promise<ActionResult<SaveSpecDetailCoreData>> {
  // The screen fingerprint is read BEFORE the logic, and the save is gated on it: an edit that
  // lands anywhere in between makes the save fail instead of overwriting that edit with a
  // rewrite built from the older text.
  let expectedFingerprint: string | undefined;
  let hits;
  let node;
  try {
    const owner = await prisma.node.findUnique({ where: { id: nodeId }, select: { screenId: true } });
    if (!owner) return { success: false, error: NOTHING_TO_LINK };
    expectedFingerprint = (await screenFingerprint(owner.screenId)) ?? undefined;
    // Never a self-reference (the scan drops those too; kept here so the rewrite cannot depend on it).
    hits = (await scanPlainRuleCodes(nodeId)).filter((h) => h.match && h.match.id !== nodeId);
    if (hits.length === 0) return { success: false, error: NOTHING_TO_LINK };
    node = await prisma.node.findUnique({
      where: { id: nodeId },
      select: { screen: { select: { screenId: true, project: { select: { languages: true } } } }, spec: { select: { logic: true } } },
    });
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'linkPlainRuleCodesCore') };
  }
  if (!node?.spec) return { success: false, error: NOTHING_TO_LINK };
  const { languages } = node.screen.project;
  const logic = node.spec.logic as unknown as LocMap;

  const next: LocMap = {};
  for (const [language, text] of Object.entries(logic)) {
    if (!text) continue;
    // Same label the mention picker inserts: name first, code after, in this language.
    const rewritten = linkPlainRuleCodes(text, hits, (hit) =>
      formatRefTargetLabel({ prefix: `${node.screen.screenId} · ${itemCodeLabel({ specScope: 'screen', badge: 0, ruleNumber: hit.ruleNumber })}`, name: hit.match!.name }, language, languages),
    );
    if (rewritten !== text) next[language] = rewritten;
  }
  if (Object.keys(next).length === 0) return { success: false, error: NOTHING_TO_LINK };
  const saved = await saveSpecDetailCore(actor, nodeId, { spec: { logic: next } }, { expectedFingerprint, via: 'ui' });
  if (!saved.success && saved.error === new StaleFingerprintError().message) return { success: false, error: CHANGED_WHILE_CONVERTING };
  return saved;
}
