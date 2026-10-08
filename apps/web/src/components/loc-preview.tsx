'use client';

import { resolveForAuthoring, specLanguageLabel, stripMarkdown, type LocMap } from '@screen-spec/shared';

export type LocPreviewLabels = {
  /** `{language}` is filled with the language actually being shown. */
  fallbackNote: string;
  empty: string;
};

/** Spec content shown on an authoring surface, in the reader's language when it exists.
 *
 * When it does not, this falls back to the project's primary language AND says so. The saying
 * so is the whole point: unlabelled fallback puts Vietnamese under a Japanese heading, and a
 * reader has no way to tell that from a translation somebody wrote. The customer-facing export
 * does not fall back at all -- a gap there stays a gap.
 *
 * Empty renders as a marker rather than as nothing, so "not written yet" cannot be mistaken for
 * a rendering bug.
 *
 * Every caller passes spec logic, which is Markdown (packages/shared/spec-markdown.ts). This is a
 * one-line preview, so the syntax is stripped -- the same stripMarkdown search uses -- rather than
 * rendered; showing `**`, `####` and `[x](url)` raw read as garbage. For plain text (e.g. a name)
 * stripping is harmless apart from a leading `- `/`1. `/`# ` marker. */
export function LocPreview({
  loc,
  language,
  primaryLanguage,
  labels,
  className,
}: {
  loc: LocMap;
  language: string;
  primaryLanguage: string;
  labels: LocPreviewLabels;
  className?: string;
}) {
  const resolved = resolveForAuthoring(loc, language, primaryLanguage);

  if (resolved.kind === 'empty') {
    return <span className={`text-ink-faint italic ${className ?? ''}`}>{labels.empty}</span>;
  }

  return (
    <span className={className}>
      {stripMarkdown(resolved.text)}
      {resolved.kind === 'fallback' && (
        <span className="ml-1.5 tag tag-neutral whitespace-nowrap">
          {labels.fallbackNote.replaceAll('{language}', specLanguageLabel(resolved.language))}
        </span>
      )}
    </span>
  );
}
