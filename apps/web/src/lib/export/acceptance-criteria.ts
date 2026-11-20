import { acCode, itemCodeLabel, refKey, type BundleRefsOptions } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { customerRefLabel } from './customer-ref-label';
import { specMarkdownToHtml } from './render-flow-html';
import type { ExportAcSection } from './render-html';

/** Wording of the AC block; the route owns it (ExportNav messages), the renderer escapes it. */
export interface ExportAcLabels {
  heading: string;
  given: string;
  when: string;
  then: string;
  verify: string;
  targets: string;
}

/** Reads the ExportNav messages the routes already load. */
export function exportAcLabels(t: (key: string) => string): ExportAcLabels {
  return { heading: t('acHeading'), given: t('acGiven'), when: t('acWhen'), then: t('acThen'), verify: t('acVerify'), targets: t('acTargets') };
}

/** The AC section of a screen's customer export, or undefined when it has none. Given/when/then
 * are spec Markdown: they go through the overview's customer rendering, so a ref to a shared spec
 * reads CUSTOMER_SHARED_REF_LABEL and never its code or name. */
export async function loadExportAcSection(
  screenId: string,
  refs: BundleRefsOptions,
  lang: string,
  labels: ExportAcLabels,
): Promise<ExportAcSection | undefined> {
  const acs = await prisma.acceptanceCriterion.findMany({
    where: { screenId, status: 'confirmed' },
    include: { targets: { include: { node: { select: { specScope: true, badgeNumber: true, ruleNumber: true } } } } },
    orderBy: [{ order: 'asc' }, { number: 'asc' }],
  });
  if (acs.length === 0) return undefined;
  const language = refs.languages.includes(lang) ? lang : (refs.languages[0] ?? lang);
  const labelFor = customerRefLabel(refs.graph, language);
  const html = (markdown: string) =>
    specMarkdownToHtml(
      markdown,
      (kind, id) => {
        const target = refs.graph.describe(refKey(kind, id), language);
        return target ? refs.hrefFor?.(target) : undefined;
      },
      labelFor,
    );
  return {
    heading: labels.heading,
    labels: { given: labels.given, when: labels.when, then: labels.then, verify: labels.verify, targets: labels.targets },
    rows: acs.map((ac) => ({
      code: acCode(ac.number),
      givenHtml: html(ac.given),
      whenHtml: html(ac.when),
      thenHtml: html(ac.then),
      verify: ac.verify,
      targets: ac.targets.map((t) => itemCodeLabel({ specScope: t.node.specScope, badge: t.node.badgeNumber, ruleNumber: t.node.ruleNumber })),
    })),
  };
}
