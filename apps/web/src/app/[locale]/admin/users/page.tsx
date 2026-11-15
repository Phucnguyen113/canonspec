import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { DEV_FALLBACK_USER_ID, requirePageSession } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { AdminUsersTable } from '@/components/admin-users-table';
import type { UserRow } from '@/lib/actions/admin-users';
import { recordPageView } from '@/lib/usage/record';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string }>;
};

export default async function AdminUsersPage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx -- same rationale as every other page here
  // (see requirePageSession's doc comment).
  const user = await requirePageSession();
  // A page-local role check, not a new auth-guard export: every other role check in this app
  // lives inside a Server Action, where requireRole's throw is the right behavior. This is
  // the only page that needs a role-aware redirect instead.
  if (user.role !== 'admin') {
    redirect({ href: '/', locale });
  }
  // Record the page view after the role gate: a non-admin visitor is redirected away before
  // this line runs, so we don't count them as users of a page they never see.
  await recordPageView('admin-users');

  const t = await getTranslations('AdminUsersPage');

  const rows = await prisma.user.findMany({
    // Active people first, then the deactivated ones, each alphabetical.
    orderBy: [{ deactivatedAt: { sort: 'asc', nulls: 'first' } }, { githubLogin: 'asc' }, { name: 'asc' }],
    select: {
      id: true, githubLogin: true, name: true, email: true, role: true, deactivatedAt: true,
      _count: { select: { accounts: true } },
      teamMemberships: { orderBy: { team: { name: 'asc' } }, select: { isLead: true, team: { select: { id: true, name: true } } } },
    },
  });
  const users: UserRow[] = rows.map((u) => ({
    id: u.id, githubLogin: u.githubLogin, name: u.name, email: u.email, role: u.role,
    deactivated: u.deactivatedAt != null,
    hasSignedIn: u._count.accounts > 0,
    teams: u.teamMemberships.map((m) => ({ id: m.team.id, name: m.team.name, isLead: m.isLead })),
  }));

  return (
    <div className="shell">
      <div className="page-header">
        <div>
          <h1 className="text-2xl font-extrabold sm:text-3xl">{t('title')}</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">{t('roleNote')}</p>
        </div>
      </div>
      <AdminUsersTable users={users} currentUserId={user.id} devFallbackUserId={DEV_FALLBACK_USER_ID} />
    </div>
  );
}
