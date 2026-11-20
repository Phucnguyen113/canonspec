import { changeRequestAnnotation, type ChangeRequestAnnotation } from '@/lib/change-request/read';
import { prisma } from '@/lib/prisma';
import { formatMessage } from '@/lib/format-message';

/** The banner for a screen held by an open change request, or undefined. A `planned` hold
 * (proposed CR, or a member still waiting) reopened nothing: the exported content is still the
 * approved one, so there is nothing to warn about. Shows the code only: CR titles are written for
 * the team and may quote internal remarks, so they never reach the customer export. Raw text -- the renderer escapes it. */
export function changeRequestBannerText(annotation: ChangeRequestAnnotation | undefined, template: string): string | undefined {
  if (!annotation || annotation.planned) return undefined;
  return formatMessage(template, { code: annotation.code });
}

export async function screenChangeRequestBanner(screenId: string, template: string): Promise<string | undefined> {
  return changeRequestBannerText(await changeRequestAnnotation(prisma, { kind: 'screen', targetId: screenId }), template);
}
