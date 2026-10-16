'use client';

import { stripRefMarkdown } from '@screen-spec/shared';
import type { AcLabels } from './ac-types';

export function AcFixture({
  fixture,
  defaultOpen,
  labels,
}: {
  fixture: { body: string; updatedAt: string } | null;
  defaultOpen: boolean;
  labels: AcLabels;
}) {
  return (
    <details open={defaultOpen} className="card px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">{labels.fixtureTitle}</summary>
      <div className="mt-2 text-sm">
        {fixture && fixture.body.trim() ? (
          <p className="whitespace-pre-wrap break-words">{stripRefMarkdown(fixture.body)}</p>
        ) : (
          <p className="text-ink-muted">{labels.fixtureEmpty}</p>
        )}
      </div>
    </details>
  );
}
