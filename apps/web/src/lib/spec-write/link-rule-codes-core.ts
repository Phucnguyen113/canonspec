// Author-triggered conversion of hand-typed `BR-n` codes into rule refs
// (2026-10-16-business-rules-readable-refs, section 4). Never runs implicitly: only the editor's
// "convert" button reaches it. Saves through saveSpecDetailCore so the approved-screen lock,
// revision history and shared-spec guard all apply exactly as for a normal edit.
import 'server-only';
import { prisma } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { formatRefTargetLabel, itemCodeLabel, linkPlainRuleCodes, type LocMap } from '@screen-spec/shared';
import { classifySpecWriteError } from './errors';
import type { ActionResult } from './action-result';
import { saveSpecDetailCore, scanPlainRuleCodes, type SaveSpecDetailCoreData } from './spec-detail-core';

export async function linkPlainRuleCodesCore(actor: SessionUser, nodeId: string): Promise<ActionResult<SaveSpecDetailCoreData>> {
  let hits;
  try {
    // Never a self-reference (the scan drops those too; kept here so the rewrite cannot depend on it).
    hits = (await scanPlainRuleCodes(nodeId)).filter((h) => h.match && h.match.id !== nodeId);
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'linkPlainRuleCodesCore') };
  }
  if (hits.length === 0) return { success: false, error: 'No hand-typed rule codes to link' };

  let node;
  try {
    node = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { screen: { select: { screenId: true, project: { select: { languages: true } } } }, spec: { select: { logic: true } } },
    });
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'linkPlainRuleCodesCore') };
  }
  if (!node?.spec) return { success: false, error: 'No hand-typed rule codes to link' };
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
  if (Object.keys(next).length === 0) return { success: false, error: 'No hand-typed rule codes to link' };
  return saveSpecDetailCore(actor, nodeId, { spec: { logic: next } });
}
