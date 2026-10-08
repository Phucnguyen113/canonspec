import { PrismaClient } from '../generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { AsyncLocalStorage } from 'node:async_hooks';

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof buildClient> };

// Invariant hardening (2026-08-29-shared-spec-reuse, phase 4): Phase 3's guards are two
// hand-written checks in spec-detail-core.ts and excel/import.ts -- correct today, but "true
// because the write side is correct" is exactly the posture build-bundle.ts's own header
// rejects ("makes it structurally true rather than true-because-the-write-side-is-correct").
// This `$extends` query extension makes the invariant close to structural instead: ANY future
// write path to Spec that forgets this rule fails immediately, in dev and in tests, rather
// than silently drifting. Phase 1's spike confirmed `$extends` still intercepts
// create/update/updateMany/upsert from inside `$transaction` (round-tripped against a real DB,
// not assumed from docs) -- this guard would be a no-op otherwise.
//
// The rule, with its two exemptions:
//   Block a write that touches `logic` on a Spec row currently linked to a SharedSpec, UNLESS
//   (a) the SAME write also sets `sharedSpecId: null` -- self-evidently a deliberate unlink
//       (spec-detail-core.ts's `unlinkSharedSpec` path), safe by construction, no cooperation
//       needed from the caller; or
//   (b) the write runs inside `withSharedSpecCoreBypass` -- shared-spec-core.ts's OWN writes
//       that establish/refresh a link (`linkSpecToSharedCore`) or fan a SharedSpec's logic out
//       to its consumers while the link itself doesn't change (`updateSharedSpecCore`). This is
//       an AsyncLocalStorage flag, not a `data` field or exported symbol, specifically so it
//       can't leak into any core's public signature or be set by accident.
//
// The guard fires on a write that touches EITHER `logic` OR `sharedSpecId` -- not just
// `logic`. A write that sets `sharedSpecId` to a real id without also copying `logic` over is
// just as dangerous as one that rewrites `logic` on an already-linked row: either way, the row
// ends up linked with content that was never verified against the SharedSpec it now points to.
//
// `create`'s `sharedSpecId` has no "leave it as-is" meaning (there's no prior row) -- an
// explicit id there always means "link at creation time", so it's checked directly against
// the incoming data, no DB round trip. `update`/`upsert`(update branch)/`updateMany` are
// different: OMITTING `sharedSpecId` there means "leave whatever the row currently has" under
// Prisma's partial-update semantics -- exactly the silent-drift shape this phase exists to
// catch -- so those cases read the row's CURRENT persisted state via `base` (the UNEXTENDED
// client kept in this closure) before deciding. `base` is used not to dodge recursion (find*/
// count aren't hooked below at all, so recursion was never actually a risk) but because the
// hook closure has no reference to whatever specific connection/`tx` invoked it -- Prisma's
// extension API doesn't expose one. This does mean the read sees the last COMMITTED state, not
// any uncommitted write already made to the same row earlier in the SAME transaction -- a
// caller that writes `Spec.logic` on one row twice in one transaction (no core in this repo
// does, as of this phase) could see a stale link/unlink decision as a result.
//
// Known, accepted limits -- both verified as tests, not left as promises a future reader might
// mistake for "protected" (see tests/unit/shared-spec-invariant.test.ts):
//   - `$executeRaw`/`$queryRaw` bypass every query extension outright.
//   - A NESTED write through another model (e.g. `prisma.node.update({ data: { spec: { update:
//     { logic } } } })`) bypasses this guard too -- Prisma's query extensions only intercept
//     the top-level `model.operation()` call that was actually invoked, never a relation write
//     nested inside a different model's call. No caller in this codebase writes `Spec` this
//     way today.
//
// Deduped on `globalThis`, exactly like the `prisma` client singleton below -- and for the
// SAME underlying reason, discovered the hard way in phase 7 (MCP write tools): Next.js/
// Turbopack does not guarantee this module is evaluated only ONCE per running process. A
// route handler's module graph can end up as a SEPARATE instantiation of this exact file from
// whatever instantiation first ran `buildClient()` and got cached into `globalForPrisma.prisma`
// -- and since `prisma` (the actual client object, shared via that cache) closes over
// whichever `bypassStorage` existed in ITS OWN module instantiation, a second instantiation's
// own local `bypassStorage` (which `withSharedSpecCoreBypass`/`isBypassActive` would otherwise
// read/write) is never the one the live client's guard hooks actually check -- `run(true, ...)`
// on the wrong object silently does nothing from the guard's point of view, and every bypassed
// write gets rejected as if no bypass were active at all. Verified directly: instrumented both
// sides with a per-instantiation random tag and observed two DIFFERENT tags for the same
// request, one via MCP's link_shared_spec, one via the guard hook it should have bypassed.
// Unconditional (no `NODE_ENV !== 'production'` gate, unlike the client below) -- the
// duplication reproduced on a single fresh dev-server boot, not just across a hot-reload, so
// there's no environment where skipping this dedup is known to be safe.
const globalForBypass = globalThis as unknown as { sharedSpecBypassStorage?: AsyncLocalStorage<true> };
const bypassStorage = globalForBypass.sharedSpecBypassStorage ?? new AsyncLocalStorage<true>();
globalForBypass.sharedSpecBypassStorage = bypassStorage;

export function withSharedSpecCoreBypass<T>(fn: () => Promise<T>): Promise<T> {
  // MUST `await` inside `run()`, not just return `fn()`'s promise -- Prisma's query builder
  // returns a lazy "PrismaPromise" thenable that doesn't actually invoke this extension's
  // hooks until something calls `.then()`/awaits it. If that happens outside `run()`'s
  // synchronous frame (e.g. `await withSharedSpecCoreBypass(() => tx.spec.upsert(...))`, which
  // awaits the RETURNED promise back at the call site), the bypass context has already
  // unwound by the time the hook runs, and the guard fires as if there were no bypass at all.
  return bypassStorage.run(true, async () => await fn());
}

function isBypassActive(): boolean {
  return bypassStorage.getStore() === true;
}

type GuardedSpecWrite = { logic?: unknown; sharedSpecId?: string | null };

// Fires this guard's concern at all -- true if the write touches either field the invariant
// cares about. A write that touches neither (e.g. only `required`/`min`/`max`) is never this
// guard's business regardless of the row's current link state.
function touchesGuardedFields(data: unknown): data is GuardedSpecWrite {
  return typeof data === 'object' && data !== null && ('logic' in data || 'sharedSpecId' in data);
}

// `undefined` (key absent) is distinguished from `null` (key present, explicitly cleared) --
// callers must use `'sharedSpecId' in data`, not `data.sharedSpecId === undefined`, since both
// read the same on a plain object but mean opposite things one layer up.
function readSharedSpecId(data: GuardedSpecWrite): string | null | undefined {
  return 'sharedSpecId' in data ? data.sharedSpecId : undefined;
}

const GUARD_MESSAGE =
  'Refusing to write Spec.logic/sharedSpecId on a row linked to a SharedSpec outside shared-spec-core -- ' +
  'go through shared-spec-core.ts, or explicitly clear sharedSpecId in the same write.';

/**
 * Shared decision for update/upsert(update branch)/updateMany: should THIS write, touching
 * `logic` and/or `sharedSpecId`, be blocked? `checkCurrentlyLinked` is the one case that costs
 * a query -- only called when `sharedSpecId` is absent from the write (Prisma's "leave it as
 * whatever it is" semantics), which is the only shape where the current DB state actually
 * changes the answer.
 */
async function violatesLinkedRowGuard(data: unknown, checkCurrentlyLinked: () => Promise<boolean>): Promise<boolean> {
  if (!touchesGuardedFields(data)) return false;
  const sharedSpecId = readSharedSpecId(data);
  if (sharedSpecId === null) return false; // vế (a): explicit clear, safe by construction
  if (sharedSpecId) return true; // explicit non-null link outside the bypass -- always blocked
  return checkCurrentlyLinked(); // absent: only a problem if the row is CURRENTLY linked
}

function buildClient() {
  const base = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

  return base.$extends({
    name: 'shared-spec-write-guard',
    query: {
      spec: {
        async create({ args, query }) {
          // No prior row for a create -- an explicit id here always means "link now, with
          // this logic (or lack of it)", the exact shape Phase 1's spike flagged as the
          // easy-to-forget case. No DB read needed: there is nothing to check against yet.
          if (!isBypassActive() && touchesGuardedFields(args.data) && readSharedSpecId(args.data)) {
            throw new Error(GUARD_MESSAGE);
          }
          return query(args);
        },
        async update({ args, query }) {
          if (!isBypassActive()) {
            // Unlike updateMany below, this branch is NOT rare -- saveSpecDetailCore's upsert
            // (the app's single most common spec write) hits this exact "sharedSpecId absent"
            // path on every ordinary save that changes `logic`, since most nodes are unlinked.
            // Measured (2026-08-29): ~0.4ms/row for the added `findUnique` on an indexed unique
            // key, against a ~1ms/row full `update()` -- real but small next to normal request
            // latency; not shrinking the guard over it.
            const blocked = await violatesLinkedRowGuard(args.data, async () => {
              const current = await base.spec.findUnique({ where: args.where, select: { sharedSpecId: true } });
              return current?.sharedSpecId != null;
            });
            if (blocked) throw new Error(GUARD_MESSAGE);
          }
          return query(args);
        },
        async upsert({ args, query }) {
          if (!isBypassActive()) {
            // create branch: same reasoning as create() above -- fires only when no row
            // exists yet, so an explicit id there always means "link at creation time".
            if (touchesGuardedFields(args.create) && readSharedSpecId(args.create)) {
              throw new Error(GUARD_MESSAGE);
            }
            const blocked = await violatesLinkedRowGuard(args.update, async () => {
              const current = await base.spec.findUnique({ where: args.where, select: { sharedSpecId: true } });
              return current?.sharedSpecId != null;
            });
            if (blocked) throw new Error(GUARD_MESSAGE);
          }
          return query(args);
        },
        async updateMany({ args, query }) {
          if (!isBypassActive()) {
            // Only measured cost: a `count` against `where` (the write's own filter) plus
            // `sharedSpecId: { not: null }` -- paid only when this write touches `logic` and/or
            // `sharedSpecId` without declaring the latter, which today only ever happens via
            // updateSharedSpecCore's fan-out, and that always sets the bypass.
            const blocked = await violatesLinkedRowGuard(args.data, async () => {
              const count = await base.spec.count({ where: { ...(args.where ?? {}), sharedSpecId: { not: null } } });
              return count > 0;
            });
            if (blocked) throw new Error(GUARD_MESSAGE);
          }
          return query(args);
        },
      },
    },
  });
}

// The extended client's generated types are structurally stricter than the plain
// `Prisma.TransactionClient`/`PrismaClient` this codebase used everywhere pre-phase-4 (Prisma's
// `$extends` wraps every model method in an `Exact<...>` constraint that a plain client's
// method doesn't have, so TS rejects passing an extended `tx` where a plain one is typed) --
// derive the real types FROM this client instead of from the unextended `Prisma` namespace, so
// every function that takes a transaction client (screen-editable.ts, fingerprint-gate.ts,
// build-input.ts) stays assignable regardless of which client constructed it.
export type PrismaClientExtended = ReturnType<typeof buildClient>;
export type PrismaTx = Parameters<Parameters<PrismaClientExtended['$transaction']>[0]>[0];

// Reuse the client across Next.js dev hot-reloads so we don't exhaust Postgres
// connections -- each module reload would otherwise construct a fresh client.
export const prisma = globalForPrisma.prisma ?? buildClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
