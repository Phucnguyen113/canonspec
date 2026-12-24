'use client';

import { useEffect, useState } from 'react';
import { itemCodeLabel, resolveForAuthoring } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import { LocPreview, type LocPreviewLabels } from '@/components/loc-preview';
import { createSharedSpecFromGroup, findSharedSpecDuplicates, linkManyToShared } from '@/lib/actions/shared-specs';
import type { ContentDuplicateGroup, ComponentSuggestion, DuplicateGroupMember, FindDuplicatesResult } from '@/lib/shared-spec/find-duplicates';
import { formatMessage } from '@/lib/format-message';

export type SharedSpecPanelLabels = {
  title: string;
  loadError: string;
  empty: string;
  contentGroupsHeading: string;
  componentSuggestionsHeading: string;
  groupMembersLabel: string; // "{count} item trên {screenCount} màn"
  groupNamePlaceholder: string;
  createButton: string;
  creating: string;
  linkButton: string; // "Link {count} item vào {code}"
  linking: string;
  actionSuccess: string; // "{count} item đã được link vào {code}"
  prevPage: string;
  nextPage: string;
  pageIndicator: string; // "{from}-{to} / {total}"
};

// Client-side pagination over an already-fully-fetched list -- findDuplicateSpecs is one
// read-only project-scoped query, cheap enough to load whole; this only exists so a project
// with many groups shows "page 1 of N", never a silent top-N cut (plan.md's own risk table:
// "cắt im lặng top-N đọc thành 'chỉ có bấy nhiêu'").
const PAGE_SIZE = 5;

function Paginated<T>({ items, page, onPage, renderItem, labels }: { items: T[]; page: number; onPage: (p: number) => void; renderItem: (item: T, index: number) => React.ReactNode; labels: SharedSpecPanelLabels }) {
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const clampedPage = Math.min(page, totalPages - 1);
  const start = clampedPage * PAGE_SIZE;
  const pageItems = items.slice(start, start + PAGE_SIZE);
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">{pageItems.map((item, i) => renderItem(item, start + i))}</ul>
      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
          <button type="button" disabled={clampedPage === 0} onClick={() => onPage(clampedPage - 1)} className="btn btn-xs btn-ghost">
            {labels.prevPage}
          </button>
          <span>{formatMessage(labels.pageIndicator, { from: start + 1, to: Math.min(start + PAGE_SIZE, items.length), total: items.length })}</span>
          <button type="button" disabled={clampedPage >= totalPages - 1} onClick={() => onPage(clampedPage + 1)} className="btn btn-xs btn-ghost">
            {labels.nextPage}
          </button>
        </div>
      )}
    </div>
  );
}

/** One group member as a link to the item itself. The screen name alone left a reviewer with
 * "2 items on 1 screen" and no way to tell which two -- hence the badge, written the way the
 * authoring board writes it. Curate rather than view: these specs are still inline and may not
 * be exported, and view only shows exported items. New tab, because leaving this page drops the
 * project-wide scan and any name already typed into a group's field. */
function MemberChip({ projectId, member, locale, primaryLanguage }: { projectId: string; member: DuplicateGroupMember; locale: string; primaryLanguage: string }) {
  const badge = itemCodeLabel({ specScope: member.specScope, badge: member.badgeNumber, ruleNumber: member.ruleNumber, externalKey: member.externalKey });
  const name = resolveForAuthoring(member.nodeName, locale, primaryLanguage);
  const label = `${member.screenName} · ${badge}${name.kind === 'empty' ? '' : ` ${name.text}`}`;
  return (
    <li className="max-w-full">
      <Link
        href={`/projects/${projectId}/screens/${member.screenId}/curate?item=${encodeURIComponent(member.nodeId)}`}
        target="_blank"
        rel="noopener"
        title={label}
        className="tag tag-neutral max-w-full hover:underline"
      >
        <span className="truncate">{label}</span>
      </Link>
    </li>
  );
}

/** Project-level migration path for pre-existing inline specs -- read-only detection, two bulk
 * actions. Lives on the shared-spec management route (moved there 2026-09-03, from the project
 * screens page): the work is project-scoped and done in batches, and it belongs beside the list
 * of what it produces. These are *candidates* -- nhóm trùng nội dung, spec items whose text
 * happens to match -- not spec dùng chung, which is what gathering one of them creates. */
export function SharedSpecPanel({
  projectId,
  locale,
  primaryLanguage,
  locPreviewLabels,
  labels,
}: {
  projectId: string;
  locale: string;
  primaryLanguage: string;
  locPreviewLabels: LocPreviewLabels;
  labels: SharedSpecPanelLabels;
}) {
  const [data, setData] = useState<FindDuplicatesResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [contentPage, setContentPage] = useState(0);
  const [componentPage, setComponentPage] = useState(0);
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  async function load() {
    const result = await findSharedSpecDuplicates(projectId);
    if (!result.success) {
      setLoadError(labels.loadError);
      return;
    }
    setLoadError(null);
    setData(result.data);
  }

  // Unconditional now. The scan used to be gated behind the collapsed state, because this panel
  // sat on the project page and would otherwise have cost a project-wide duplicate scan on every
  // visit there. On its own route that reasoning is gone: arriving here IS asking for the scan.
  //
  // `data` still guards re-entry within one page view. It would pin a stale project's groups on
  // screen if this instance were ever reused across a projectId change -- it isn't, since every
  // route in unmounts it. Add a reset here if a project-to-project link ever exists.
  useEffect(() => {
    if (data) return;
    let cancelled = false;
    findSharedSpecDuplicates(projectId).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setLoadError(labels.loadError);
        return;
      }
      setData(result.data);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function handleCreateFromGroup(group: ContentDuplicateGroup) {
    const name = (nameDrafts[group.key] ?? '').trim();
    if (!name) return;
    setBusyKey(group.key);
    setActionError(null);
    setActionNotice(null);
    const result = await createSharedSpecFromGroup(
      projectId,
      name,
      group.logic,
      group.members.map((m) => m.nodeId),
    );
    setBusyKey(null);
    if (!result.success) {
      setActionError(result.error);
      return;
    }
    setActionNotice(formatMessage(labels.actionSuccess, { count: result.data.linkedNodeIds.length, code: result.data.sharedSpec.code }));
    await load();
  }

  async function handleLinkSuggestion(suggestion: ComponentSuggestion) {
    const key = `${suggestion.figmaComponentId}:${suggestion.sharedSpec.id}`;
    setBusyKey(key);
    setActionError(null);
    setActionNotice(null);
    const result = await linkManyToShared(
      projectId,
      suggestion.sharedSpec.id,
      suggestion.candidateNodes.map((n) => n.nodeId),
    );
    setBusyKey(null);
    if (!result.success) {
      setActionError(result.error);
      return;
    }
    setActionNotice(formatMessage(labels.actionSuccess, { count: result.data.linkedNodeIds.length, code: result.data.sharedSpec.code }));
    await load();
  }

  // Keeps the heading: a failed scan is still this section, and saying only "error" with no
  // title above it leaves the reader guessing which part of the page failed.
  if (loadError) {
    return (
      <div className="card flex flex-col gap-3 p-4">
        <h2 className="text-sm font-semibold">{labels.title}</h2>
        <p className="text-sm text-danger-text">{loadError}</p>
      </div>
    );
  }
  if (!data) return null;
  const isEmpty = data.contentGroups.length === 0 && data.componentSuggestions.length === 0;
  // Hide entirely only when there's nothing to show AND nothing to say -- once an action has
  // produced a notice/error (e.g. resolving a project's last group), the panel must stay
  // mounted long enough to render that feedback, even though `isEmpty` just became true.
  if (isEmpty && !actionNotice && !actionError) return null;

  return (
    <div className="card flex flex-col gap-4 p-4">
      <h2 className="text-sm font-semibold">{labels.title}</h2>

      {actionError && <p className="text-sm text-danger-text">{actionError}</p>}
      {actionNotice && <p className="text-sm text-positive-text">{actionNotice}</p>}

      {isEmpty && <p className="empty-state">{labels.empty}</p>}

      {data.contentGroups.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold text-ink-muted">{labels.contentGroupsHeading}</h3>
          <Paginated
            items={data.contentGroups}
            page={contentPage}
            onPage={setContentPage}
            labels={labels}
            renderItem={(group) => (
              <li key={group.key} className="flex flex-col gap-2 rounded-md border border-line p-3 text-sm">
                <p className="text-ink-muted">
                  {formatMessage(labels.groupMembersLabel, {
                    count: group.members.length,
                    screenCount: new Set(group.members.map((m) => m.screenId)).size,
                  })}
                </p>
                <p className="truncate text-xs text-ink-faint">
                  <LocPreview loc={group.logic} language={locale} primaryLanguage={primaryLanguage} labels={locPreviewLabels} />
                </p>
                <ul className="flex flex-wrap gap-1">
                  {group.members.map((m) => (
                    <MemberChip key={m.nodeId} projectId={projectId} member={m} locale={locale} primaryLanguage={primaryLanguage} />
                  ))}
                </ul>
                <div className="flex gap-2">
                  <input
                    value={nameDrafts[group.key] ?? ''}
                    onChange={(e) => setNameDrafts((d) => ({ ...d, [group.key]: e.target.value }))}
                    placeholder={labels.groupNamePlaceholder}
                    className="input input-sm flex-1"
                  />
                  <button
                    type="button"
                    disabled={busyKey === group.key || !(nameDrafts[group.key] ?? '').trim()}
                    onClick={() => handleCreateFromGroup(group)}
                    className="btn btn-sm btn-primary shrink-0"
                  >
                    {busyKey === group.key ? labels.creating : labels.createButton}
                  </button>
                </div>
              </li>
            )}
          />
        </div>
      )}

      {data.componentSuggestions.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold text-ink-muted">{labels.componentSuggestionsHeading}</h3>
          <Paginated
            items={data.componentSuggestions}
            page={componentPage}
            onPage={setComponentPage}
            labels={labels}
            renderItem={(suggestion) => {
              const key = `${suggestion.figmaComponentId}:${suggestion.sharedSpec.id}`;
              return (
                <li key={key} className="flex flex-col gap-2 rounded-md border border-line p-3 text-sm">
                  <p className="font-medium">
                    {suggestion.sharedSpec.code} · {suggestion.sharedSpec.name}
                  </p>
                  <ul className="flex flex-wrap gap-1">
                    {suggestion.candidateNodes.map((n) => (
                      <MemberChip key={n.nodeId} projectId={projectId} member={n} locale={locale} primaryLanguage={primaryLanguage} />
                    ))}
                  </ul>
                  <button
                    type="button"
                    disabled={busyKey === key}
                    onClick={() => handleLinkSuggestion(suggestion)}
                    className="btn btn-sm btn-outline self-start"
                  >
                    {busyKey === key
                      ? labels.linking
                      : formatMessage(labels.linkButton, { count: suggestion.candidateNodes.length, code: suggestion.sharedSpec.code })}
                  </button>
                </li>
              );
            }}
          />
        </div>
      )}
    </div>
  );
}
