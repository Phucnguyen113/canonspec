import type { JSX } from 'preact';

export interface ZoomControlProps {
  scale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  labels: { zoomIn: string; zoomOut: string; fit: string };
}

export function ZoomControl({ scale, onZoomIn, onZoomOut, onFit, labels }: ZoomControlProps): JSX.Element {
  return (
    <div className="sv-zoom-control">
      <button type="button" className="sv-zoom-btn" aria-label={labels.zoomOut} onClick={onZoomOut}>
        −
      </button>
      <button type="button" className="sv-zoom-pct" aria-label={labels.fit} title={labels.fit} onClick={onFit}>
        {Math.round(scale * 100)}%
      </button>
      <button type="button" className="sv-zoom-btn" aria-label={labels.zoomIn} onClick={onZoomIn}>
        +
      </button>
    </div>
  );
}
