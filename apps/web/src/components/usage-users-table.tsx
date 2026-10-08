// Bảng "Người dùng" trên /admin/usage (2026-09-30): đằng sau cột "Số người dùng" của các bảng
// bên dưới là NHỮNG AI. Cùng bố cục hai khối như UsageTable -- khối "không hoạt động" là nửa câu
// trả lời dễ bị bỏ sót nhất, nên nó phải đọc được ngay chứ không nằm cuối một bảng dài.
import type { UsageActor, UserUsageRow } from '@/lib/usage/queries';
import { UsageActorName } from '@/components/usage-actor-name';
import { UsageLastSeen } from '@/components/usage-last-seen';

type Labels = {
  user: string;
  calls: string;
  mcpCalls: string;
  webCalls: string;
  lastSeen: string;
  inactiveHeading: string;
  inactiveNone: string;
  anonymous: string;
  deletedUser: string;
};

type Props = {
  heading: string;
  note: string;
  rows: UserUsageRow[];
  inactive: UsageActor[];
  days: number;
  now: Date;
  labels: Labels;
};

export function UsageUsersTable({ heading, note, rows, inactive, days, now, labels }: Props) {
  return (
    <section className="mb-10">
      <h2 className="mb-2 text-lg font-semibold">{heading}</h2>
      <p className="mb-3 max-w-2xl text-sm text-ink-muted">{note}</p>

      {rows.length > 0 ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
                <th className="px-3 py-2">{labels.user}</th>
                <th className="px-3 py-2 text-right">{labels.calls}</th>
                <th className="px-3 py-2 text-right">{labels.mcpCalls}</th>
                <th className="px-3 py-2 text-right">{labels.webCalls}</th>
                <th className="px-3 py-2 text-right">{labels.lastSeen}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.actorId ?? '__anonymous'}>
                  <td className="px-3 py-2">
                    <UsageActorName actorId={row.actorId} user={row.user} days={days} labels={labels} />
                  </td>
                  <td className="px-3 py-2 text-right">{row.calls}</td>
                  <td className="px-3 py-2 text-right">{row.mcpCalls}</td>
                  <td className="px-3 py-2 text-right">{row.webCalls}</td>
                  <td className="px-3 py-2 text-right text-ink-muted">
                    <UsageLastSeen at={row.lastSeenAt} now={now} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <h3 className="mt-4 mb-2 text-sm font-medium text-ink-muted">{labels.inactiveHeading}</h3>
      {inactive.length === 0 ? (
        <p className="empty-state">{labels.inactiveNone}</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {inactive.map((user) => (
            <li key={user.id} className="tag tag-neutral" title={user.email ?? undefined}>
              {user.githubLogin ?? user.name ?? user.email ?? user.id}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
