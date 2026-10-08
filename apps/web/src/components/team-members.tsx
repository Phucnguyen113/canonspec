'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { teamErrorText } from '@/lib/team-error-text';
import { addTeamMember, removeTeamMember, setTeamLead, type TeamMemberRow } from '@/lib/actions/teams';
import { Person } from '@/components/ui/person';
import { Picker } from '@/components/ui/picker';
import { RowMenu } from '@/components/ui/row-menu';
import { useToast } from '@/components/ui/toast';

type UserOption = { id: string; name: string | null; githubLogin: string | null };
const who = (u: { name: string | null; githubLogin: string | null }) => u.name ?? u.githubLogin ?? '—';

/**
 * A team's members. Lead is a badge, not a checkbox column; making or unmaking a lead (admins)
 * and removing someone live in the row's `⋯` menu, the removal behind a confirmation and
 * followed by an Undo. A lead who is not an admin can add and remove ordinary members only.
 */
export function TeamMembers({
  teamId,
  initialMembers,
  users,
  currentUserId,
  canManage,
  isAdmin,
}: {
  teamId: string;
  initialMembers: TeamMemberRow[];
  users: UserOption[];
  currentUserId: string;
  canManage: boolean;
  isAdmin: boolean;
}) {
  const t = useTranslations('TeamPage');
  const tc = useTranslations('Common');
  const router = useRouter();
  const toast = useToast();
  const [members, setMembers] = useState(initialMembers);
  const [busy, setBusy] = useState<string | null>(null);

  const errorLabels = {
    errorNameRequired: t('errorNameRequired'),
    errorNameTaken: t('errorNameTaken'),
    errorUnknownUser: t('errorUnknownUser'),
    errorLeadRemoval: t('errorLeadRemoval'),
    errorNotFound: t('errorNotFound'),
    errorForbidden: t('errorForbidden'),
  };

  const upsert = (row: TeamMemberRow) =>
    setMembers((prev) => (prev.some((m) => m.userId === row.userId) ? prev.map((m) => (m.userId === row.userId ? row : m)) : [...prev, row]));

  async function run<T>(userId: string, action: () => Promise<{ success: true; data: T } | { success: false; error: string }>) {
    setBusy(userId);
    try {
      const result = await action();
      if (!result.success) {
        toast(teamErrorText(result.error, errorLabels), { tone: 'error' });
        return null;
      }
      // Your own membership decides what this page lets you do.
      if (userId === currentUserId) router.refresh();
      return result.data;
    } finally {
      setBusy(null);
    }
  }

  async function add(user: UserOption) {
    const row = await run(user.id, () => addTeamMember(teamId, user.id));
    if (!row) return;
    upsert(row);
    toast(t('memberAdded', { name: who(user) }));
  }

  async function toggleLead(member: TeamMemberRow) {
    const row = await run(member.userId, () => setTeamLead(teamId, member.userId, !member.isLead));
    if (!row) return;
    upsert(row);
    toast(row.isLead ? t('leadSet', { name: who(member) }) : t('leadUnset', { name: who(member) }));
  }

  async function remove(member: TeamMemberRow) {
    const ok = await run(member.userId, () => removeTeamMember(teamId, member.userId));
    if (!ok) return;
    setMembers((prev) => prev.filter((m) => m.userId !== member.userId));
    toast(t('memberRemoved', { name: who(member) }), {
      action: {
        label: tc('undo'),
        onClick: async () => {
          const row = await run(member.userId, () => addTeamMember(teamId, member.userId));
          if (!row) return;
          // Only an admin can restore lead; for a lead removing a member this never applies,
          // since leads cannot remove leads.
          const restored = member.isLead && isAdmin ? await run(member.userId, () => setTeamLead(teamId, member.userId, true)) : row;
          upsert(restored ?? row);
        },
      },
    });
  }

  const options = users
    .filter((u) => !members.some((m) => m.userId === u.id))
    .map((u) => ({ id: u.id, label: who(u), sublabel: u.name && u.githubLogin ? `@${u.githubLogin}` : null }));

  return (
    <section>
      <div className="section-head">
        <h2 className="text-base font-semibold">
          {t('membersTitle')} <span className="font-normal text-ink-faint tabular-nums">{members.length}</span>
        </h2>
        {canManage && (
          <Picker
            buttonLabel={t('addMember')}
            emptyLabel={t('nobodyToAdd')}
            options={options}
            onSelect={(id) => {
              const user = users.find((u) => u.id === id);
              if (user) void add(user);
            }}
          />
        )}
      </div>
      {members.length === 0 ? (
        <p className="empty-state">{t('noMembers')}</p>
      ) : (
        <ul className="list">
          {members.map((m) => (
            <li key={m.userId} className="list-row">
              <div className="min-w-0 flex-1">
                <Person user={m} isSelf={m.userId === currentUserId} badge={m.isLead ? <span className="tag tag-accent">{t('leadTag')}</span> : undefined} />
              </div>
              {canManage && (
                <RowMenu
                  disabled={busy === m.userId}
                  items={[
                    isAdmin && { label: m.isLead ? t('unsetLead') : t('makeLead'), onSelect: () => void toggleLead(m) },
                    (isAdmin || !m.isLead) && {
                      label: t('removeMember'),
                      tone: 'danger',
                      confirm: { title: t('removeMemberConfirm', { name: who(m) }), confirmLabel: t('remove') },
                      onSelect: () => void remove(m),
                    },
                  ]}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
