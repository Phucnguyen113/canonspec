// Fingerprint of a screen's SPEC content only (2026-11-20 screen versions). Unlike the
// whole-view `contentFingerprint` in build-input.ts, this leaves out everything that is not
// spec: screen status, designs, anchors/bboxes, Figma ids. Moving an anchor or approving a
// screen therefore never looks like a spec edit. Works on stored jsonb `data` and on fresh
// `snapshotContentOf(buildAgentSpecInput(...))` alike.
import { createHash } from 'node:crypto';
import { canonicalizeAgentSpecInput, type AgentSpecContent, type AgentSpecInput } from '@canonspec/shared';
import { stableStringify } from './build-input';

export function specContentFingerprint(content: AgentSpecContent): string {
  const canon = canonicalizeAgentSpecInput(content as AgentSpecInput);
  const picked = {
    screen: { screenCode: canon.screen.screenCode, name: canon.screen.name, description: canon.screen.description },
    sections: canon.sections.map((s) => ({ id: s.id, code: s.code, name: s.name, order: s.order })),
    items: canon.items.map((i) => ({
      id: i.id,
      badge: i.badge,
      ruleNumber: i.ruleNumber,
      itemType: i.itemType,
      name: i.name,
      sectionId: i.sectionId,
      status: i.status,
      specScope: i.specScope,
      sharedSpecId: i.sharedSpecId,
      sharedSpecCode: i.sharedSpecCode,
      spec: i.spec,
    })),
  };
  // JSON round trip drops undefined keys, so a fresh object and its jsonb copy hash alike.
  const stable = stableStringify(JSON.parse(JSON.stringify(picked)));
  return createHash('sha256').update(stable, 'utf8').digest('hex').slice(0, 16);
}
