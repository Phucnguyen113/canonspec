'use client';

// Compare two versions of one design (spec §4). Side by side (default): both images with every
// change framed on them (added green, removed red dashed, text/type changed amber, moved blue),
// the clicked row's frame drawn strongest. Slider: the two images stacked, top-left aligned in a
// box as large as the larger of the two (the rest transparent); dragging the handle shows the
// older version on its left and the newer one on its right. The version picker is a plain GET
// form, so the page works without JavaScript; the mode switch only rewrites `?mode=`.
import Image from 'next/image';
import { useState, type PointerEvent } from 'react';
import { useTranslations } from 'next-intl';
import type { BBoxPercent, DesignChangeKind } from '@screen-spec/shared';
import type { ComparedChange, ComparedSide } from '@/lib/design-history/compare';

export type CompareMode = 'side' | 'slider';

type Tone = 'added' | 'removed' | 'changed' | 'moved';

function toneOf(kinds: DesignChangeKind[]): Tone {
  if (kinds.includes('added')) return 'added';
  if (kinds.includes('removed')) return 'removed';
  if (kinds.includes('textChanged') || kinds.includes('typeChanged')) return 'changed';
  return 'moved';
}

const FRAME: Record<Tone, string> = {
  added: 'border-diff-added',
  removed: 'border-diff-removed border-dashed',
  changed: 'border-diff-changed',
  moved: 'border-diff-moved',
};
// Outlined like the frames (removed dashed), so the legend explains what the frames mean.
const SWATCH: Record<Tone, string> = {
  added: 'border-2 border-diff-added',
  removed: 'border-2 border-dashed border-diff-removed',
  changed: 'border-2 border-diff-changed',
  moved: 'border-2 border-diff-moved',
};

/** A frame at `bbox` (fractions of one image), drawn in a box whose extent is `scale` times that
 * image's (1 when the box is the image itself). */
function Frame({ bbox, tone, active, scale = { x: 1, y: 1 } }: { bbox: BBoxPercent; tone: Tone; active: boolean; scale?: { x: number; y: number } }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute ${FRAME[tone]} ${active ? 'border-3 opacity-100' : 'border-2 opacity-60'}`}
      style={{
        left: `${bbox.x * scale.x * 100}%`,
        top: `${bbox.y * scale.y * 100}%`,
        width: `${bbox.w * scale.x * 100}%`,
        height: `${bbox.h * scale.y * 100}%`,
      }}
    />
  );
}

export interface CompareResult {
  from: ComparedSide;
  to: ComparedSide;
  changes: ComparedChange[];
  /** Elements on either side that could not be matched (position-based ids). */
  uncomparable: number;
}

export function DesignCompare({
  imageBase,
  options,
  selected,
  initialMode,
  notices,
  result,
}: {
  /** `/api/.../designs/<id>/revisions`, with the base path; `/<number>/image` is appended. */
  imageBase: string;
  /** Every version, newest first; empty when there is nothing to pick between. */
  options: { value: number; label: string }[];
  selected: { from?: number; to?: number };
  initialMode: CompareMode;
  notices: string[];
  result: CompareResult | null;
}) {
  const t = useTranslations('DesignHistory');
  const [mode, setMode] = useState<CompareMode>(initialMode);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  function switchMode(next: CompareMode) {
    setMode(next);
    const params = new URLSearchParams(window.location.search);
    params.set('mode', next);
    window.history.replaceState(null, '', `?${params.toString()}`);
  }

  const imageUrl = (side: ComparedSide) => `${imageBase}/${side.number}/image`;

  return (
    <div className="flex flex-col gap-4">
      {options.length > 0 && (
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-ink-muted">{t('fromLabel')}</span>
            <select name="from" defaultValue={selected.from ?? options[1]?.value} className="input input-sm">
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <span className="pb-1.5 text-ink-faint" aria-hidden>
            ↔
          </span>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-ink-muted">{t('toLabel')}</span>
            <select name="to" defaultValue={selected.to ?? options[0].value} className="input input-sm">
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <input type="hidden" name="mode" value={mode} />
          <button type="submit" className="btn btn-sm btn-primary">
            {t('compare')}
          </button>
        </form>
      )}

      {notices.map((notice) => (
        <p key={notice} className="text-sm text-ink-muted">
          {notice}
        </p>
      ))}

      {result && (
        <>
          <div className="flex gap-1" role="group" aria-label={t('modeLabel')}>
            {(['side', 'slider'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => switchMode(m)}
                className={`btn btn-sm ${mode === m ? 'btn-primary' : 'btn-outline'}`}
              >
                {m === 'side' ? t('modeSide') : t('modeSlider')}
              </button>
            ))}
          </div>

          <div className={`grid gap-4 ${mode === 'side' ? 'lg:grid-cols-[1fr_1fr_minmax(16rem,20rem)]' : 'lg:grid-cols-[1fr_minmax(16rem,20rem)]'}`}>
            {mode === 'side' ? (
              <>
                {(['from', 'to'] as const).map((which) => {
                  const side = result[which];
                  return (
                    <figure key={which} className="flex min-w-0 flex-col gap-1">
                      <figcaption className="text-xs text-ink-muted">{t('version', { number: side.number })}</figcaption>
                      <div className="relative overflow-hidden rounded border border-line bg-surface-2">
                        <Image src={imageUrl(side)} alt="" width={side.width} height={side.height} unoptimized className="block h-auto w-full" />
                        {result.changes.map((change, index) => {
                          const facts = which === 'from' ? change.before : change.after;
                          return facts ? <Frame key={index} bbox={facts.bbox} tone={toneOf(change.kinds)} active={activeIndex === index} /> : null;
                        })}
                      </div>
                    </figure>
                  );
                })}
              </>
            ) : (
              <SliderView
                from={result.from}
                to={result.to}
                fromUrl={imageUrl(result.from)}
                toUrl={imageUrl(result.to)}
                active={activeIndex === null ? null : result.changes[activeIndex]}
              />
            )}

            <ChangeList changes={result.changes} uncomparable={result.uncomparable} activeIndex={activeIndex} onSelect={setActiveIndex} />
          </div>
        </>
      )}
    </div>
  );
}

function SliderView({ from, to, fromUrl, toUrl, active }: { from: ComparedSide; to: ComparedSide; fromUrl: string; toUrl: string; active: ComparedChange | null }) {
  const t = useTranslations('DesignHistory');
  const [position, setPosition] = useState(50);
  const [dragging, setDragging] = useState(false);
  const boxWidth = Math.max(from.width, to.width);
  const boxHeight = Math.max(from.height, to.height);
  const extent = (side: ComparedSide) => ({ x: side.width / boxWidth, y: side.height / boxHeight });
  const imageStyle = (side: ComparedSide) => ({ width: `${extent(side).x * 100}%`, height: `${extent(side).y * 100}%` });

  function moveTo(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setPosition(Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100)));
  }

  const tone = active ? toneOf(active.kinds) : null;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        className="relative w-full cursor-ew-resize touch-pan-y select-none overflow-hidden rounded border border-line"
        style={{ aspectRatio: `${boxWidth} / ${boxHeight}` }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
          moveTo(event);
        }}
        onPointerMove={(event) => dragging && moveTo(event)}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
      >
        <div className="absolute inset-0">
          <Image src={fromUrl} alt="" width={from.width} height={from.height} unoptimized draggable={false} className="absolute left-0 top-0 max-w-none" style={imageStyle(from)} />
        </div>
        <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${position}%)` }}>
          <Image src={toUrl} alt="" width={to.width} height={to.height} unoptimized draggable={false} className="absolute left-0 top-0 max-w-none" style={imageStyle(to)} />
        </div>
        {active && tone && active.before && <Frame bbox={active.before.bbox} tone={tone} active scale={extent(from)} />}
        {active && tone && active.after && <Frame bbox={active.after.bbox} tone={tone} active scale={extent(to)} />}
        <div aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-ink" style={{ left: `${position}%` }} />
      </div>
      <input
        type="range"
        min={0}
        max={100}
        value={Math.round(position)}
        onChange={(event) => setPosition(Number(event.target.value))}
        aria-label={t('sliderLabel')}
      />
      <p className="text-xs text-ink-muted">{t('sliderHint', { from: from.number, to: to.number })}</p>
    </div>
  );
}

function ChangeList({
  changes,
  uncomparable,
  activeIndex,
  onSelect,
}: {
  changes: ComparedChange[];
  uncomparable: number;
  activeIndex: number | null;
  onSelect: (index: number | null) => void;
}) {
  const t = useTranslations('DesignHistory');

  function kindText(change: ComparedChange, kind: DesignChangeKind): string {
    if (kind === 'typeChanged') return t('change.typeChanged', { before: change.before?.itemType ?? '', after: change.after?.itemType ?? '' });
    return t(`change.${kind}`);
  }

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <p className="font-medium">{t('changesHeading', { count: changes.length })}</p>
      {uncomparable > 0 && <p className="text-warning-text">{t('uncomparable', { count: uncomparable })}</p>}
      {changes.length === 0 ? (
        <p className="text-ink-muted">{t('noChanges')}</p>
      ) : (
        <>
          <ul className="flex flex-col gap-1">
            {changes.map((change, index) => {
              const tone = toneOf(change.kinds);
              const active = activeIndex === index;
              return (
                <li key={index}>
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelect(active ? null : index)}
                    className={`flex w-full items-start gap-2 rounded px-2 py-1 text-left hover:bg-surface-2 ${active ? 'bg-surface-2' : ''}`}
                  >
                    <span aria-hidden className={`mt-1.5 h-2.5 w-3.5 shrink-0 rounded-sm ${SWATCH[tone]}`} />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-ink">{change.itemName ?? change.name}</span>
                      <span className="text-ink-muted">: {change.kinds.map((k) => kindText(change, k)).join(', ')}</span>
                      {change.kinds.includes('textChanged') && (
                        <span className="block break-words text-xs text-ink-muted">
                          “{change.before?.text ?? ''}” → “{change.after?.text ?? ''}”
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-ink-faint">{t('clickHint')}</p>
        </>
      )}
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted" aria-hidden>
        {(['added', 'removed', 'changed', 'moved'] as const).map((tone) => (
          <li key={tone} className="flex items-center gap-1">
            <span className={`h-2.5 w-3.5 rounded-sm ${SWATCH[tone]}`} />
            {t(`legend.${tone}`)}
          </li>
        ))}
      </ul>
    </div>
  );
}
