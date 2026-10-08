'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { GRANTABLE_ROLES, TEAM_GRANTABLE_ROLES } from '@screen-spec/shared';
import { Link, useRouter } from '@/i18n/navigation';
import { ACCESS_ERROR } from '@/lib/project-access-errors';
import { removeProjectMember, removeProjectTeam, setProjectMemberRoles, setProjectTeamRoles } from '@/lib/actions/project-access';
import { Avatar, Person } from '@/components/ui/person';
import { Picker, type PickerOption } from '@/components/ui/picker';
import { RoleSelect, type RoleKey } from '@/components/ui/role-select';
import { RowMenu } from '@/components/ui/row-menu';
import { useToast } from '@/components/ui/toast';

export type DirectMember = {
  userId: string;
  name: string | null;
  githubLogin: string | null;
  roles: string[];
  isAdmin: boolean;
};

export type GrantedTeam = {
  teamId: string;
  name: string;
  roles: string[];
  members: { userId: string; name: string | null; githubLogin: string | null; isLead: boolean }[];
};

type Who = { id: string; name: string | null; githubLogin: string | null };

const who = (u: { name: string | null; githubLogin: string | null }) => u.name ?? u.githubLogin ?? '—';

/**
 * The project's access list, replacing three stacked tables (direct grants, team grants, and an
 * "effective access" table repeating both). People and teams each get one row: identity, one
 * role control, and a `⋯` menu holding the destructive action behind a confirmation.
 *
 * Every change saves as it is made and says so in a toast; removals offer Undo, which re-grants
 * the roles the row had.
 */
export function ProjectMembers({
  projectId,
  initialMembers,
  initialTeams,
  users,
  teams,
  currentUserId,
}: {
  projectId: string;
  initialMembers: DirectMember[];
  initialTeams: GrantedTeam[];
  users: Who[];
  teams: { id: string; name: string; members: GrantedTeam['members'] }[];
  currentUserId: string;
}) {
  const t = useTranslations('ProjectSettingsPage');
  const tc = useTranslations('Common');
  const router = useRouter();
  const toast = useToast();
  const [members, setMembers] = useState(initialMembers);
  const [granted, setGranted] = useState(initialTeams);
  const [busy, setBusy] = useState<string | null>(null);

  const errorText = (code: string) =>
    ({
      [ACCESS_ERROR.lastMaintainer]: t('accessErrorLastMaintainer'),
      [ACCESS_ERROR.unknownRole]: t('accessErrorUnknownRole'),
      [ACCESS_ERROR.unknownUser]: t('accessErrorUnknownUser'),
      [ACCESS_ERROR.forbidden]: t('accessErrorForbidden'),
      [ACCESS_ERROR.notFound]: t('accessErrorNotFound'),
      [ACCESS_ERROR.unknownTeam]: t('accessErrorUnknownTeam'),
    })[code] ?? code;

  /** Runs one action for a row; `undo` restores local state when the server refuses. */
  async function run<T>(key: string, action: () => Promise<{ success: true; data: T } | { success: false; error: string }>, undo?: () => void) {
    setBusy(key);
    try {
      const result = await action();
      if (!result.success) {
        undo?.();
        toast(errorText(result.error), { tone: 'error' });
        return null;
      }
      return result.data;
    } finally {
      setBusy(null);
    }
  }

  // ---- People -------------------------------------------------------------------------------

  async function grantPerson(user: Who, roles: string[], message: string) {
    const data = await run(user.id, () => setProjectMemberRoles(projectId, user.id, roles));
    if (!data) return;
    setMembers((prev) =>
      prev.some((m) => m.userId === user.id)
        ? prev.map((m) => (m.userId === user.id ? { ...m, roles: data.roles } : m))
        : [...prev, { userId: user.id, name: user.name, githubLogin: user.githubLogin, roles: data.roles, isAdmin: false }],
    );
    toast(message);
    // Your own row can take away the access this page is gated on; let the gate re-run.
    if (user.id === currentUserId) router.refresh();
  }

  async function changePersonRoles(member: DirectMember, roles: RoleKey[]) {
    const previous = member.roles;
    setMembers((prev) => prev.map((m) => (m.userId === member.userId ? { ...m, roles } : m)));
    const data = await run(
      member.userId,
      () => setProjectMemberRoles(projectId, member.userId, roles),
      () => setMembers((prev) => prev.map((m) => (m.userId === member.userId ? { ...m, roles: previous } : m))),
    );
    if (!data) return;
    toast(t('rolesSaved', { name: who(member) }));
    if (member.userId === currentUserId) router.refresh();
  }

  async function removePerson(member: DirectMember) {
    const data = await run(member.userId, () => removeProjectMember(projectId, member.userId));
    if (!data) return;
    setMembers((prev) => prev.filter((m) => m.userId !== member.userId));
    toast(t('removed', { name: who(member) }), {
      action: {
        label: tc('undo'),
        onClick: () =>
          void grantPerson({ id: member.userId, name: member.name, githubLogin: member.githubLogin }, member.roles, t('rolesSaved', { name: who(member) })),
      },
    });
    if (member.userId === currentUserId) router.refresh();
  }

  // ---- Teams --------------------------------------------------------------------------------

  async function grantTeam(team: { id: string; name: string; members: GrantedTeam['members'] }, roles: string[], message: string) {
    const data = await run(team.id, () => setProjectTeamRoles(projectId, team.id, roles));
    if (!data) return;
    setGranted((prev) =>
      prev.some((g) => g.teamId === team.id)
        ? prev.map((g) => (g.teamId === team.id ? { ...g, roles: data.roles } : g))
        : [...prev, { teamId: team.id, name: team.name, roles: data.roles, members: team.members }],
    );
    toast(message);
    // A team change can alter the "also via" notes and the caller's own roles.
    router.refresh();
  }

  async function changeTeamRoles(team: GrantedTeam, roles: RoleKey[]) {
    const previous = team.roles;
    setGranted((prev) => prev.map((g) => (g.teamId === team.teamId ? { ...g, roles } : g)));
    const data = await run(
      team.teamId,
      () => setProjectTeamRoles(projectId, team.teamId, roles),
      () => setGranted((prev) => prev.map((g) => (g.teamId === team.teamId ? { ...g, roles: previous } : g))),
    );
    if (!data) return;
    toast(t('rolesSaved', { name: team.name }));
    router.refresh();
  }

  async function removeTeam(team: GrantedTeam) {
    const data = await run(team.teamId, () => removeProjectTeam(projectId, team.teamId));
    if (!data) return;
    setGranted((prev) => prev.filter((g) => g.teamId !== team.teamId));
    toast(t('removed', { name: team.name }), {
      action: {
        label: tc('undo'),
        onClick: () => void grantTeam({ id: team.teamId, name: team.name, members: team.members }, team.roles, t('rolesSaved', { name: team.name })),
      },
    });
    router.refresh();
  }

  const personOptions: PickerOption[] = users
    .filter((u) => !members.some((m) => m.userId === u.id))
    .map((u) => ({ id: u.id, label: who(u), sublabel: u.name && u.githubLogin ? `@${u.githubLogin}` : null }));
  const teamOptions: PickerOption[] = teams
    .filter((team) => !granted.some((g) => g.teamId === team.id))
    .map((team) => ({ id: team.id, label: team.name, sublabel: t('teamSummary', { count: team.members.length }), square: true }));

  return (
    <div className="flex flex-col gap-10">
      <section>
        <div className="section-head">
          <h2 className="text-base font-semibold">
            {t('peopleTitle')} <span className="font-normal text-ink-faint tabular-nums">{members.length}</span>
          </h2>
          <Picker
            buttonLabel={t('addPerson')}
            emptyLabel={t('noPeopleToAdd')}
            options={personOptions}
            onSelect={(id) => {
              const user = users.find((u) => u.id === id);
              if (user) void grantPerson(user, [], t('added', { name: who(user) }));
            }}
          />
        </div>
        {members.length === 0 ? (
          <p className="empty-state">{t('noDirect')}</p>
        ) : (
          <ul className="list">
            {members.map((member) => {
              // Granted teams this person is also in -- so "why can they still see it after I
              // removed them?" has an answer on the same row. Derived from current state, so it
              // stays right through adds, removals and undo.
              const via = granted.filter((team) => team.members.some((m) => m.userId === member.userId)).map((team) => team.name);
              return (
                <li key={member.userId} className="list-row">
                  <div className="min-w-44 flex-1">
                    <Person
                      user={member}
                      isSelf={member.userId === currentUserId}
                      badge={member.isAdmin ? <span className="tag tag-accent">{t('adminBadge')}</span> : undefined}
                    />
                    {via.length > 0 && <p className="mt-1 pl-11 text-xs text-ink-faint">{t('alsoVia', { teams: via.join(', ') })}</p>}
                  </div>
                  <div className="ml-auto flex items-center gap-1">
                    <RoleSelect
                      roles={member.roles}
                      available={GRANTABLE_ROLES as readonly RoleKey[]}
                      disabled={busy === member.userId}
                      onChange={(roles) => void changePersonRoles(member, roles)}
                    />
                    <RowMenu
                      disabled={busy === member.userId}
                      items={[
                        {
                          label: t('removePerson'),
                          tone: 'danger',
                          confirm: { title: t('removePersonConfirm', { name: who(member) }), confirmLabel: t('accessRemove') },
                          onSelect: () => void removePerson(member),
                        },
                      ]}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <div className="section-head">
          <h2 className="text-base font-semibold">
            {t('teamsTitle')} <span className="font-normal text-ink-faint tabular-nums">{granted.length}</span>
          </h2>
          <Picker
            buttonLabel={t('addTeam')}
            emptyLabel={t('noTeamsToAddShort')}
            options={teamOptions}
            onSelect={(id) => {
              const team = teams.find((x) => x.id === id);
              if (team) void grantTeam(team, [], t('added', { name: team.name }));
            }}
          />
        </div>
        {granted.length === 0 ? (
          <p className="empty-state">{t('noTeamGrants')}</p>
        ) : (
          <ul className="list">
            {granted.map((team) => (
              <li key={team.teamId} className="list-row">
                <div className="flex min-w-44 flex-1 items-center gap-3">
                  <Avatar text={team.name} square />
                  <div className="min-w-0">
                    <Link href={`/teams/${team.teamId}`} className="block truncate text-sm font-medium hover:underline">
                      {team.name}
                    </Link>
                    <p className="truncate text-xs text-ink-faint">
                      {t('teamSummary', { count: team.members.length })}
                      {team.members.length > 0 && ' · '}
                      {team.members.map((m) => `${who(m)}${m.isLead ? ` (${t('leadMark')})` : ''}`).join(', ')}
                    </p>
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1">
                  <RoleSelect
                    roles={team.roles}
                    available={TEAM_GRANTABLE_ROLES as readonly RoleKey[]}
                    disabled={busy === team.teamId}
                    onChange={(roles) => void changeTeamRoles(team, roles)}
                  />
                  <RowMenu
                    disabled={busy === team.teamId}
                    items={[
                      { label: t('openTeam'), onSelect: () => router.push(`/teams/${team.teamId}`) },
                      {
                        label: t('removeTeam'),
                        tone: 'danger',
                        confirm: { title: t('removeTeamConfirm', { name: team.name }), confirmLabel: t('accessRemove') },
                        onSelect: () => void removeTeam(team),
                      },
                    ]}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-sm text-ink-faint">{t('adminNote')}</p>
    </div>
  );
}
