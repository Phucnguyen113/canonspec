import { ImageResponse } from 'next/og';
import { BRAND_GLYPH, BRAND_TILE } from '@/lib/brand-glyph';

const { frame } = BRAND_GLYPH;

// The link-preview card Slack/Facebook/etc. show for any app URL. Deliberately generic: a crawler
// has no session, so every protected page redirects it to /signin -- and serving screen or item
// names to an unauthenticated request would leak them to anyone holding (or guessing) the link.
//
// Lives under [locale]/ rather than app/: proxy.ts only skips paths containing a dot, and the
// generated `/opengraph-image-<hash>` has none, so at the app root next-intl would redirect it
// to a locale-prefixed path that does not exist.
export const alt = 'Canonspec';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '0 96px',
          background: '#09090b',
          color: '#f4f4f5',
        }}
      >
        {/* The app icon (app/icon.svg), redrawn at 160px. */}
        <svg width="160" height="160" viewBox="0 0 32 32">
          <rect width="32" height="32" rx={BRAND_TILE.radius} fill={BRAND_TILE.background} />
          <g transform={BRAND_TILE.glyphTransform}>
            <rect x={frame.x} y={frame.y} width={frame.width} height={frame.height} rx={frame.rx} fill="none" stroke={BRAND_TILE.glyph} strokeWidth={frame.strokeWidth} />
            {BRAND_GLYPH.slashes.map(([x1, y1, x2, y2]) => (
              <line key={x1} x1={x1} y1={y1} x2={x2} y2={y2} stroke={BRAND_TILE.glyph} strokeWidth={BRAND_GLYPH.slashWidth} strokeLinecap="round" />
            ))}
          </g>
        </svg>
        <div style={{ marginTop: 48, fontSize: 96, letterSpacing: '-0.02em' }}>Canonspec</div>
        {/* The first half of SITE_DESCRIPTION: the whole tagline does not fit one line at this size. */}
        <div style={{ marginTop: 16, fontSize: 40, color: '#a1a1aa' }}>The living spec of your product, pinned to its screens</div>
      </div>
    ),
    size,
  );
}
