'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { TEAM_GRANTABLE_ROLES } from '@screen-spec/shared';
import { Link, useRouter } from '@/i18n/navigation';
import { ACCESS_ERROR } from '@/lib/project-access-errors';
import { removeProjectTeam, setProjectTeamRoles } from '@/lib/actions/project-access';
import { Avatar } from '@/components/ui/person';
import { Picker } from '@/components/ui/picker';
import { RoleSelect, type RoleKey } from '@/components/ui/role-select';
import { RowMenu } from '@/components/ui/row-menu';
import { useToast } from '@/components/ui/toast';

export type TeamProjectGrant = { projectId: string; name: string; roles: string[]; canManage: boolean };
type ProjectOption = { id: string; name: string };
type ActionOutcome<T> = { success: true; data: T } | { success: false; error: string };

/**
 * The projects a team can reach, from the team's side. Changes go through the same project
 * actions the project settings page uses, which authorize maintainer on that project -- so a row
 * the viewer does not maintain shows its roles read-only, and only maintained projects are
 * offered to add.
 */
export function TeamProjects({
  teamId,
  initialGrants,
  attachable: initialAttachable,
}: {
  teamId: string;
  initialGrants: TeamProjectGrant[];
  attachable: ProjectOption[];
}) {
  const t = useTranslations('TeamPage');
  const tr = useTranslations('Roles');
  const tc = useTranslations('Common');
  const router = useRouter();
  const toast = useToast();
  const [grants, setGrants] = useState(initialGrants);
  const [attachable, setAttachable] = useState(initialAttachable);
  const [busy, setBusy] = useState<string | null>(null);

  function errorText(code: string) {
    switch (code) {
      case ACCESS_ERROR.forbidden:
        return t('errorForbidden');
      case ACCESS_ERROR.notFound:
        return t('errorProjectNotFound');
      case ACCESS_ERROR.unknownRole:
        return t('errorUnknownRole');
      case ACCESS_ERROR.unknownTeam:
        return t('errorUnknownTeam');
      default:
        return t('errorGeneric');
    }
  }

  async function run<T>(projectId: string, action: () => Promise<ActionOutcome<T>>, undo?: () => void) {
    setBusy(projectId);
    try {
      const result = await action();
      if (!result.success) {
        undo?.();
        toast(errorText(result.error), { tone: 'error' });
        return null;
      }
      return result.data;
    } catch {
      undo?.();
      toast(t('errorGeneric'), { tone: 'error' });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function attach(project: ProjectOption, roles: string[], message: string) {
    const data = await run(project.id, () => setProjectTeamRoles(project.id, teamId, roles));
    if (!data) return;
    setGrants((prev) =>
      [...prev.filter((g) => g.projectId !== project.id), { projectId: project.id, name: project.name, roles: data.roles, canManage: true }].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    );
    setAttachable((prev) => prev.filter((p) => p.id !== project.id));
    toast(message);
    router.refresh();
  }

  async function changeRoles(grant: TeamProjectGrant, roles: RoleKey[]) {
    const previous = grant.roles;
    setGrants((prev) => prev.map((g) => (g.projectId === grant.projectId ? { ...g, roles } : g)));
    const data = await run(
      grant.projectId,
      () => setProjectTeamRoles(grant.projectId, teamId, roles),
      () => setGrants((prev) => prev.map((g) => (g.projectId === grant.projectId ? { ...g, roles: previous } : g))),
    );
    if (data) toast(t('rolesSaved', { name: grant.name }));
  }

  async function detach(grant: TeamProjectGrant) {
    const ok = await run(grant.projectId, () => removeProjectTeam(grant.projectId, teamId));
    if (!ok) return;
    setGrants((prev) => prev.filter((g) => g.projectId !== grant.projectId));
    setAttachable((prev) => [...prev, { id: grant.projectId, name: grant.name }].sort((a, b) => a.name.localeCompare(b.name)));
    toast(t('projectDetached', { name: grant.name }), {
      action: { label: tc('undo'), onClick: () => void attach({ id: grant.projectId, name: grant.name }, grant.roles, t('rolesSaved', { name: grant.name })) },
    });
    router.refresh();
  }

  return (
    <section>
      <div className="section-head">
        <h2 className="text-base font-semibold">
          {t('projectsTitle')} <span className="font-normal text-ink-faint tabular-nums">{grants.length}</span>
        </h2>
        {(attachable.length > 0 || grants.some((g) => g.canManage)) && (
          <Picker
            buttonLabel={t('attachProject')}
            emptyLabel={t('noAttachable')}
            options={attachable.map((p) => ({ id: p.id, label: p.name, square: true }))}
            onSelect={(id) => {
              const project = attachable.find((p) => p.id === id);
              if (project) void attach(project, [], t('projectAttached', { name: project.name }));
            }}
          />
        )}
      </div>
      {grants.length === 0 ? (
        <p className="empty-state">{t('noProjects')}</p>
      ) : (
        <ul className="list">
          {grants.map((g) => (
            <li key={g.projectId} className="list-row">
              <div className="flex min-w-44 flex-1 items-center gap-3">
                <Avatar text={g.name} square />
                <Link href={`/projects/${g.projectId}`} className="truncate text-sm font-medium hover:underline">
                  {g.name}
                </Link>
              </div>
              {g.canManage ? (
                <>
                  <div className="ml-auto flex items-center gap-1">
                    <RoleSelect
                      roles={g.roles}
                      available={TEAM_GRANTABLE_ROLES as readonly RoleKey[]}
                      disabled={busy === g.projectId}
                      onChange={(roles) => void changeRoles(g, roles)}
                    />
                    <RowMenu
                      disabled={busy === g.projectId}
                      items={[
                        { label: t('openProject'), onSelect: () => router.push(`/projects/${g.projectId}`) },
                        {
                          label: t('detachProject'),
                          tone: 'danger',
                          confirm: { title: t('detachConfirm', { name: g.name }), confirmLabel: t('remove') },
                          onSelect: () => void detach(g),
                        },
                      ]}
                    />
                  </div>
                </>
              ) : (
                <span className="text-sm text-ink-muted">{g.roles.map((r) => tr(r as RoleKey)).join(', ') || tr('viewerOnly')}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {attachable.length > 0 && <p className="mt-2 text-xs text-ink-faint">{t('attachHintShort')}</p>}
    </section>
  );
}
