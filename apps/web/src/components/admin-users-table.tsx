'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Role } from '@screen-spec/shared';
import { addOrgUser, deactivateUser, reactivateUser, updateUserRole, type UserRow } from '@/lib/actions/admin-users';
import { ADMIN_USER_ERROR, type AdminUserErrorCode } from '@/lib/admin-user-errors';
import { Person } from '@/components/ui/person';
import { Popover } from '@/components/ui/popover';
import { RowMenu } from '@/components/ui/row-menu';
import { useToast } from '@/components/ui/toast';

const who = (u: { name: string | null; githubLogin: string | null }) => u.name ?? u.githubLogin ?? '—';

type Filter = 'all' | 'admins' | 'pending' | 'deactivated';

const MATCH: Record<Filter, (u: UserRow) => boolean> = {
  all: () => true,
  admins: (u) => u.role === 'admin' && !u.deactivated,
  pending: (u) => !u.hasSignedIn && !u.deactivated,
  deactivated: (u) => u.deactivated,
};

/**
 * The org's user list. Role is a badge and every change to it -- promoting to admin, demoting,
 * deactivating -- goes through the row's `⋯` menu behind a confirmation. The old table changed a
 * role the instant a <select> moved, so one stray click made someone an admin, and it printed a
 * red "Deactivate" on every row where a status belonged.
 *
 * devFallbackUserId: the local-dev ALLOW_DEV_AUTH_FALLBACK row (auth-guard's DEV_FALLBACK_USER_ID,
 * passed in by the page so this client component never imports a server-only module). It
 * re-promotes itself to admin on every dev request, so role and deactivate controls on it would
 * only mislead.
 */
export function AdminUsersTable({ users: initialUsers, currentUserId, devFallbackUserId }: { users: UserRow[]; currentUserId: string; devFallbackUserId: string }) {
  const t = useTranslations('AdminUsersPage');
  const toast = useToast();
  const [users, setUsers] = useState(initialUsers);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [login, setLogin] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const errorLabels: Record<AdminUserErrorCode, string> = {
    [ADMIN_USER_ERROR.invalidLogin]: t('errorInvalidLogin'),
    [ADMIN_USER_ERROR.alreadyExists]: t('errorAlreadyExists'),
    [ADMIN_USER_ERROR.existsDeactivated]: t('errorExistsDeactivated'),
    [ADMIN_USER_ERROR.notFound]: t('errorNotFound'),
    [ADMIN_USER_ERROR.lastAdmin]: t('errorLastAdmin'),
    [ADMIN_USER_ERROR.self]: t('errorSelf'),
    [ADMIN_USER_ERROR.deactivated]: t('errorDeactivated'),
    [ADMIN_USER_ERROR.invalidRole]: t('errorInvalidRole'),
  };
  const errorText = (code: string) => errorLabels[code as AdminUserErrorCode] ?? t('errorGeneric');
  const roleLabel = (role: string) => (role === 'admin' ? t('roleAdmin') : t('roleMember'));

  async function run(user: UserRow, action: () => ReturnType<typeof updateUserRole>, message: (row: UserRow) => string) {
    setBusy(user.id);
    try {
      const result = await action();
      if (!result.success) {
        toast(errorText(result.error), { tone: 'error' });
        return;
      }
      setUsers((prev) => prev.map((u) => (u.id === user.id ? result.data : u)));
      toast(message(result.data));
    } catch {
      toast(t('errorGeneric'), { tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function invite(close: () => void) {
    setInviteError(null);
    setAdding(true);
    try {
      const result = await addOrgUser(login);
      if (!result.success) {
        setInviteError(errorText(result.error));
        return;
      }
      // Active rows sort before deactivated ones, so the new person goes to the top.
      setUsers((prev) => [result.data, ...prev]);
      setLogin('');
      setFilter('all');
      close();
      toast(t('added', { name: who(result.data) }));
    } catch {
      setInviteError(t('errorGeneric'));
    } finally {
      setAdding(false);
    }
  }

  const counts = useMemo(
    () => Object.fromEntries((Object.keys(MATCH) as Filter[]).map((key) => [key, users.filter(MATCH[key]).length])) as Record<Filter, number>,
    [users],
  );
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter(MATCH[filter]).filter((u) => !q || [u.name, u.githubLogin, u.email].some((v) => v?.toLowerCase().includes(q)));
  }, [users, filter, query]);

  const filterLabel: Record<Filter, string> = { all: t('filterAll'), admins: t('filterAdmins'), pending: t('filterPending'), deactivated: t('filterDeactivated') };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          className="input input-sm w-72 max-w-full"
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchPlaceholder')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div role="group" aria-label={t('filterLabel')} className="flex flex-wrap gap-1 rounded-lg bg-surface-2 p-1">
          {(Object.keys(MATCH) as Filter[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`rounded-md px-2.5 py-1 text-sm transition-colors duration-150 ${filter === key ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-muted hover:text-ink'}`}
            >
              {filterLabel[key]} <span className="text-ink-faint tabular-nums">{counts[key]}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto">
          <Popover
            panelClassName="w-80 p-3"
            onOpenChange={(open) => {
              if (!open) setInviteError(null);
            }}
            trigger={(props) => (
              <button type="button" {...props} className="btn btn-primary">
                <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
                  <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                {t('invite')}
              </button>
            )}
          >
            {(close) => (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void invite(close);
                }}
              >
                <label className="field">
                  {t('addLabel')}
                  <input autoFocus className="input" placeholder={t('addPlaceholder')} value={login} onChange={(e) => setLogin(e.target.value)} disabled={adding} autoComplete="off" />
                </label>
                <p className="text-xs text-ink-faint">{t('inviteHint')}</p>
                {inviteError && <p className="text-sm text-danger-text">{inviteError}</p>}
                <button type="submit" className="btn btn-primary" disabled={adding || login.trim() === ''}>
                  {t('addButton')}
                </button>
              </form>
            )}
          </Popover>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs font-medium text-ink-faint">
              <th className="px-4 py-2.5 font-medium">{t('userColumn')}</th>
              <th className="px-4 py-2.5 font-medium">{t('teamsColumn')}</th>
              <th className="px-4 py-2.5 font-medium">{t('roleColumn')}</th>
              <th className="px-4 py-2.5 font-medium">{t('statusColumn')}</th>
              <th className="w-12 px-2 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-ink-muted">
                  {t('noMatch')}
                </td>
              </tr>
            )}
            {visible.map((u) => {
              const isDevFallback = u.id === devFallbackUserId;
              const isSelf = u.id === currentUserId;
              return (
                <tr key={u.id} className={u.deactivated ? 'text-ink-muted' : undefined}>
                  <td className="px-4 py-3">
                    <div className={u.deactivated ? 'opacity-60' : undefined}>
                      <Person user={u} isSelf={isSelf} />
                    </div>
                    {u.email && <p className="mt-0.5 truncate pl-11 text-xs text-ink-faint">{u.email}</p>}
                  </td>
                  <td className="px-4 py-3">
                    {u.teams.length === 0 ? (
                      <span className="text-ink-faint">{t('noTeams')}</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {u.teams.map((team) => (
                          <span key={team.id} className="tag tag-neutral">
                            {team.name}
                            {team.isLead && <span className="text-accent-text">{t('leadSuffix')}</span>}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`tag ${u.role === 'admin' ? 'tag-accent' : 'tag-neutral'}`}>{roleLabel(u.role)}</span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {u.deactivated ? (
                      <span className="tag tag-warning">{t('deactivatedTag')}</span>
                    ) : !u.hasSignedIn ? (
                      <span className="text-xs text-ink-faint">{t('pendingTag')}</span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-positive-text" />
                        {t('statusActive')}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-3 text-right">
                    {!isDevFallback && (
                      <RowMenu
                        disabled={busy === u.id}
                        items={
                          u.deactivated
                            ? [{ label: t('reactivate'), onSelect: () => void run(u, () => reactivateUser(u.id), (row) => t('reactivated', { name: who(row) })) }]
                            : [
                                u.role === 'admin'
                                  ? {
                                      label: t('makeMember'),
                                      confirm: { title: t('makeMemberConfirm', { name: who(u) }), confirmLabel: t('makeMember') },
                                      onSelect: () => void run(u, () => updateUserRole(u.id, 'member' as Role), (row) => t('roleSaved', { name: who(row), role: roleLabel(row.role) })),
                                    }
                                  : {
                                      label: t('makeAdmin'),
                                      confirm: { title: t('makeAdminConfirm', { name: who(u) }), confirmLabel: t('makeAdmin') },
                                      onSelect: () => void run(u, () => updateUserRole(u.id, 'admin' as Role), (row) => t('roleSaved', { name: who(row), role: roleLabel(row.role) })),
                                    },
                                !isSelf && {
                                  label: t('deactivate'),
                                  tone: 'danger',
                                  confirm: { title: t('deactivateConfirm', { name: who(u) }), confirmLabel: t('confirm') },
                                  onSelect: () => void run(u, () => deactivateUser(u.id), (row) => t('deactivated', { name: who(row) })),
                                },
                              ]
                        }
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
