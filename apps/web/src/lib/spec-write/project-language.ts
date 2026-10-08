import 'server-only';
import type { ProjectLanguageConfig } from '@screen-spec/shared';
import type { PrismaClientExtended, PrismaTx } from '@/lib/prisma';

/** Where the caller happens to be standing when it needs to know the project's primary
 * language. One entry point rather than one lookup per core, so the four join paths cannot
 * drift into four different answers for the same project. */
export type LanguageScope =
  | { projectId: string }
  | { screenId: string }
  | { nodeId: string }
  | { designId: string }
  | { sharedSpecId: string };

// Derived from the extended client, not from the `Prisma` namespace -- see the comment on
// PrismaClientExtended in lib/prisma.ts for why a plain PrismaClient is not assignable here.
type Db = PrismaClientExtended | PrismaTx;

const SELECT_CONFIG = { languages: true, primaryLanguage: true } as const;

/**
 * The project's whole language configuration, from wherever the caller happens to be standing.
 *
 * A database read, so it lives here rather than in packages/shared: the pure half -- whether a
 * given value holds text in a language -- is `locHasText`, and these two are deliberately not
 * the same function (docs/code-standards.md, "Enforcement that needs the database stays in the
 * action").
 *
 * Throws rather than defaulting when the row is missing. A default would silently validate new
 * content against the wrong language, which is invisible until someone notices a screen that
 * will not reach 100%; a throw surfaces the bad id at the call that used it.
 */
export async function languageConfigFor(db: Db, scope: LanguageScope): Promise<ProjectLanguageConfig> {
  if ('projectId' in scope) {
    return db.project.findUniqueOrThrow({ where: { id: scope.projectId }, select: SELECT_CONFIG });
  }
  if ('screenId' in scope) {
    const screen = await db.screen.findUniqueOrThrow({
      where: { id: scope.screenId },
      select: { project: { select: SELECT_CONFIG } },
    });
    return screen.project;
  }
  if ('designId' in scope) {
    const design = await db.design.findUniqueOrThrow({
      where: { id: scope.designId },
      select: { screen: { select: { project: { select: SELECT_CONFIG } } } },
    });
    return design.screen.project;
  }
  if ('nodeId' in scope) {
    const node = await db.node.findUniqueOrThrow({
      where: { id: scope.nodeId },
      select: { screen: { select: { project: { select: SELECT_CONFIG } } } },
    });
    return node.screen.project;
  }
  const sharedSpec = await db.sharedSpec.findUniqueOrThrow({
    where: { id: scope.sharedSpecId },
    select: { project: { select: SELECT_CONFIG } },
  });
  return sharedSpec.project;
}

/** The language a spec item has to be written in before it counts as written. */
export async function primaryLanguageFor(db: Db, scope: LanguageScope): Promise<string> {
  return (await languageConfigFor(db, scope)).primaryLanguage;
}
