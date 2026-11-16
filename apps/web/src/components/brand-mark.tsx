import { BRAND_GLYPH } from '@/lib/brand-glyph';

// The bare glyph in currentColor, for use next to the app name (colour it with text-accent).
export function BrandMark({ className }: { className?: string }) {
  const { frame, slashes, slashWidth } = BRAND_GLYPH;
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className}>
      <rect
        x={frame.x}
        y={frame.y}
        width={frame.width}
        height={frame.height}
        rx={frame.rx}
        fill="none"
        stroke="currentColor"
        strokeWidth={frame.strokeWidth}
      />
      <g stroke="currentColor" strokeWidth={slashWidth} strokeLinecap="round">
        {slashes.map(([x1, y1, x2, y2]) => (
          <line key={x1} x1={x1} y1={y1} x2={x2} y2={y2} />
        ))}
      </g>
    </svg>
  );
}
