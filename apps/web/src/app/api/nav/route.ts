import { NextResponse, type NextRequest } from 'next/server';
import { getOptionalSession } from '@/lib/auth-guard';
import { accessibleProjectIds, getProjectAccess, projectWhere } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export type NavPayload = {
  user: { login: string | null; name: string | null; role: string };
  projects: { id: string; name: string }[];
  /** Only for the project named by `?project=`: whether its Settings page is reachable. */
  activeProject: { id: string; canMaintain: boolean } | null;
};

// Feeds the sidebar. The locale layout may not read the session (see lib/auth-guard.ts: a layout
// does not re-render on client navigation and must stay statically renderable), so the sidebar
// asks for its data here instead. This route is navigation only, never a gate: every page still
// authorizes itself, and a project listed here that the reader has since lost opens as a 404.
export async function GET(request: NextRequest) {
  const user = await getOptionalSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const visible = await accessibleProjectIds(user);
  const [row, projects] = await Promise.all([
    prisma.user.findUnique({ where: { id: user.id }, select: { name: true, githubLogin: true } }),
    prisma.project.findMany({ where: projectWhere(visible), orderBy: { name: 'asc' }, select: { id: true, name: true } }),
  ]);

  const activeId = request.nextUrl.searchParams.get('project');
  const access = activeId && projects.some((p) => p.id === activeId) ? await getProjectAccess(user, activeId) : null;

  const payload: NavPayload = {
    user: { login: row?.githubLogin ?? null, name: row?.name ?? null, role: user.role },
    projects,
    activeProject: access ? { id: access.projectId, canMaintain: access.roles.has('maintainer') } : null,
  };
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
}
