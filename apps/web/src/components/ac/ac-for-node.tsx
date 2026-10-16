'use client';

// "AC for this item" in the spec panel: a read-only digest of the acceptance criteria that
// target this node, linking to the AC tab filtered to it. Props are plain serializable data.
import { Link } from '@/i18n/navigation';

export type AcForNodeLabels = { title: string; then: string; viewAll: string; none: string };
export type AcForNodeData = {
  labels: AcForNodeLabels;
  // Base AC-tab href (already carries ?tab=ac and the kept design param).
  acHref: string;
  byNode: Record<string, { count: number; preview: { code: string; then: string }[] }>;
};

export function AcForNode({ data, nodeId, isRule }: { data: AcForNodeData; nodeId: string; isRule: boolean }) {
  const entry = data.byNode[nodeId];
  const count = entry?.count ?? 0;
  const { labels } = data;
  if (count === 0 && !isRule) return null;
  return (
    <section className="mt-4 border-t border-line pt-3" aria-label={labels.title}>
      <h3 className="mb-1.5 text-sm font-medium text-ink">{labels.title}</h3>
      {count === 0 ? (
        <p className="text-sm text-ink-muted">{labels.none}</p>
      ) : (
        <>
          <ul className="space-y-1 text-sm text-ink-muted">
            {entry.preview.map((p) => (
              <li key={p.code}>
                <span className="font-medium text-ink">{p.code}</span> · {labels.then}: {p.then}
              </li>
            ))}
          </ul>
          <Link
            href={`${data.acHref}&nodeId=${encodeURIComponent(nodeId)}`}
            className="mt-1.5 inline-block text-sm text-accent-text underline-offset-2 hover:underline"
          >
            {labels.viewAll.replace('{n}', String(count))}
          </Link>
        </>
      )}
    </section>
  );
}
