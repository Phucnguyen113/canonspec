import 'server-only';
import { prisma } from '@/lib/prisma';
import { flowPosition, type FlowPosition, type LocMap } from '@screen-spec/shared';

export interface ScreenFlowStep {
  id: string;
  screenId: string | null;
  title: LocMap | null;
  targetLabel: string | null;
  screenName: string | null;
  screenCode: string | null;
}

export interface ScreenFlowEntry {
  flowId: string;
  code: string;
  name: LocMap;
  status: string;
  position: FlowPosition<ScreenFlowStep>;
}

/** Every flow a screen takes part in, with where it sits. `focus` (from `?flow=&step=` on the
 * screen view) picks the flow the reader arrived through, and which occurrence when the screen
 * appears twice; a focus naming a flow without this screen yields no focus. Membership is a
 * screen step only: an off-screen step never counts, whatever ids it carries. */
export async function loadScreenFlows(
  screenId: string,
  focus: { flowId?: string; stepId?: string } = {},
): Promise<{ entries: ScreenFlowEntry[]; focused: ScreenFlowEntry | null }> {
  const flows = await prisma.flow.findMany({
    where: { steps: { some: { screenId } } },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
    include: {
      steps: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        include: { screen: { select: { screenId: true, name: true } } },
      },
    },
  });
  const entries: ScreenFlowEntry[] = [];
  let focused: ScreenFlowEntry | null = null;
  for (const flow of flows) {
    const steps: ScreenFlowStep[] = flow.steps.map((s) => ({
      id: s.id,
      screenId: s.screenId,
      title: s.title && typeof s.title === 'object' ? (s.title as LocMap) : null,
      targetLabel: s.targetLabel,
      screenName: s.screen?.name ?? null,
      screenCode: s.screen?.screenId ?? null,
    }));
    const isFocus = focus.flowId === flow.id;
    // flowPosition only ever matches screen-kind steps, so an off-screen step is never a hit.
    const position = flowPosition(steps, screenId, isFocus ? focus.stepId : undefined);
    if (!position) continue;
    const entry: ScreenFlowEntry = {
      flowId: flow.id,
      code: flow.code,
      name: flow.name && typeof flow.name === 'object' ? (flow.name as LocMap) : {},
      status: flow.status,
      position,
    };
    entries.push(entry);
    if (isFocus) focused = entry;
  }
  return { entries, focused };
}
