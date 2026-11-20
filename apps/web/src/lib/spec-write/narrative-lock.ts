// Approved-lock for flows and the project overview (2026-10-07-project-flows-overview). Same
// contract as screen-editable.ts: call it as the FIRST statement inside the write transaction,
// it takes the row lock, and review transitions serialize against it through their own
// conditional updateMany. Extends BusinessError so classifySpecWriteError passes the message on.
import 'server-only';
import type { PrismaTx } from '@/lib/prisma';
import { BusinessError, NOT_FOUND_ERROR } from './errors';

// The app shows this one; the person reading it can reopen the flow or overview right there.
export const NARRATIVE_LOCKED_MESSAGE = 'This is approved -- reopen it to make changes.';

/** What an MCP client sees instead (mcp/write-tools.ts mapCoreError): no tool reopens a flow or
 * the project overview, so "reopen it" must not read as an instruction to the agent. */
export const NARRATIVE_LOCKED_MCP_MESSAGE = 'This is approved. Ask the person first; to change it, put it in a change request (`create_change_request`), or a person reopens it in the app.';

export class NarrativeLockedError extends BusinessError {
  constructor() {
    super(NARRATIVE_LOCKED_MESSAGE);
    this.name = 'NarrativeLockedError';
  }
}

export async function assertFlowEditable(tx: PrismaTx, flowId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Flow" WHERE id = ${flowId} FOR UPDATE`;
  if (!rows[0]) throw new BusinessError(NOT_FOUND_ERROR);
  if (rows[0].status === 'approved') throw new NarrativeLockedError();
}

export async function assertOverviewEditable(tx: PrismaTx, overviewId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "ProjectOverview" WHERE id = ${overviewId} FOR UPDATE`;
  if (!rows[0]) throw new BusinessError(NOT_FOUND_ERROR);
  if (rows[0].status === 'approved') throw new NarrativeLockedError();
}
