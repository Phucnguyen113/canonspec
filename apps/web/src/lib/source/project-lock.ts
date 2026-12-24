// One lock for the project parts' source links (design 2026-12-22-spec-rewrite §5.3, §5.4): the
// project import reads the links and hashes of the shared specs, the overview and the actors, then
// writes them; `write_reading_project` and a project `ack_source_change` write the same links. Each
// takes this lock first, so an import never writes back over a rewrite or an ack made while it ran.
// Released when the caller's transaction ends.
import 'server-only';
import type { PrismaTx } from '@/lib/prisma';

/** Waits for, then holds until the transaction ends, the project's source lock. Take it before any screen lock. */
export async function lockProjectSource(tx: PrismaTx, projectId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`source-project:${projectId}`}))`;
}
