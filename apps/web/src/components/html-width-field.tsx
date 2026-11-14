'use client';

import { HTML_WIDTH_MAX, HTML_WIDTH_MIN } from '@/lib/design-ingest/html/limits';

export type WidthPreset = '1440' | '390' | 'custom';

export type WidthLabels = {
  widthLabel: string;
  widthDesktop: string;
  widthMobile: string;
  widthCustom: string;
  widthCustomLabel: string;
  widthInvalid: string;
};

/** The page width a file is rendered at (desktop / mobile / custom px): shared by the "add" and
 * "replace" forms. */
export function parseWidth(preset: WidthPreset, custom: string): { width: number; valid: boolean } {
  const width = preset === 'custom' ? Number(custom) : Number(preset);
  return { width, valid: Number.isInteger(width) && width >= HTML_WIDTH_MIN && width <= HTML_WIDTH_MAX };
}

/** The preset (and custom text) that shows a width in CSS px. */
export function presetFor(width: number): { preset: WidthPreset; custom: string } {
  return { preset: width === 1440 ? '1440' : width === 390 ? '390' : 'custom', custom: String(width) };
}

export function HtmlWidthField({
  name,
  preset,
  custom,
  onPreset,
  onCustom,
  disabled,
  valid,
  labels,
}: {
  name: string;
  preset: WidthPreset;
  custom: string;
  onPreset: (preset: WidthPreset) => void;
  onCustom: (custom: string) => void;
  disabled: boolean;
  valid: boolean;
  labels: WidthLabels;
}) {
  return (
    <>
      <fieldset className="flex flex-wrap items-center gap-3">
        <legend className="mb-1 text-sm text-ink-muted">{labels.widthLabel}</legend>
        {(
          [
            ['1440', labels.widthDesktop],
            ['390', labels.widthMobile],
            ['custom', labels.widthCustom],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="flex items-center gap-1 text-sm">
            <input type="radio" name={name} checked={preset === value} disabled={disabled} onChange={() => onPreset(value)} />
            {text}
          </label>
        ))}
        {preset === 'custom' && (
          <label className="flex items-center gap-2 text-sm">
            <span className="sr-only">{labels.widthCustomLabel}</span>
            <input
              type="number"
              min={HTML_WIDTH_MIN}
              max={HTML_WIDTH_MAX}
              value={custom}
              onChange={(e) => onCustom(e.target.value)}
              disabled={disabled}
              aria-label={labels.widthCustomLabel}
              aria-invalid={!valid}
              className="input input-sm w-28"
            />
            <span className="text-xs text-ink-faint">{labels.widthCustomLabel}</span>
          </label>
        )}
      </fieldset>
      {!valid && <p className="text-xs text-danger-text">{labels.widthInvalid}</p>}
    </>
  );
}
