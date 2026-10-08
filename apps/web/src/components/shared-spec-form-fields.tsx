'use client';

import type { LocMap } from '@screen-spec/shared';
import { SpecMarkdownField } from '@/components/spec-markdown-field';

export type SharedSpecFormLabels = {
  nameLabel: string;
  logicLabel: string;
};

/** The editable body of a spec dùng chung -- its name plus one textarea per locale. Extracted so
 * creating and editing cannot drift apart in what they ask for, and so neither owns the layout.
 *
 * Deliberately not the owner of its own validity rule: the authoring bar is "text in the
 * project's primary language", checked with `locHasText` by whichever form embeds this and by
 * the server core. A copy of that rule here would be a second definition to keep in step. */
export function SharedSpecFormFields({
  name,
  logic,
  languages,
  onNameChange,
  onLogicChange,
  labels,
}: {
  name: string;
  logic: LocMap;
  // The project's spec languages, in configured order. One box each -- a project that only
  // writes Vietnamese should not be shown two it will never fill, and one that added Korean
  // needs somewhere to type it.
  languages: string[];
  onNameChange: (next: string) => void;
  onLogicChange: (next: LocMap) => void;
  labels: SharedSpecFormLabels;
}) {
  return (
    <>
      <label className="field mb-3">
        {labels.nameLabel}
        <input value={name} onChange={(e) => onNameChange(e.target.value)} className="input" />
      </label>

      <div className="mb-3">
        <SpecMarkdownField label={labels.logicLabel} languages={languages} value={logic} onChange={onLogicChange} />
      </div>
    </>
  );
}
