import type { ComponentChildren } from 'preact';
import { useContext } from 'preact/hooks';
import { isHttpUrl, type BBoxPercent, type ReadingIssueView, type SpecDesign } from '@canonspec/shared';
import { cropBackground, cropView } from './crop';
import type { ViewerLabels } from './i18n';
import { ReadContext } from './read-source';
import { SpecText } from './spec-text';

// A spec issue in its five parts (design 2026-12-22 §5.5.4): the title (a user action), the crop
// of the design around the item, the context, the two sides that disagree, the impact, and the
// question body for the BrSE. Author text goes through SpecText; the quoted source is plain text.

// The crop's height cap: a tall frame is drawn narrower rather than taller than this.
const CROP_MAX_H = 240;

function IssueCrop({ design, bbox, t }: { design: SpecDesign; bbox: BBoxPercent; t: ViewerLabels }) {
  const { frame, box } = cropView(design, bbox);
  const bg = cropBackground(frame);
  // The frame's shape in design pixels (fractions alone when the design has no size).
  const ratio = (frame.w * (design.width || 1)) / (frame.h * (design.height || 1));
  return (
    <div
      className="sv-read-crop"
      role="img"
      aria-label={t.readIssueCrop}
      style={{
        backgroundImage: `url(${JSON.stringify(design.imageUrl)})`,
        backgroundSize: bg.size,
        backgroundPosition: bg.position,
        aspectRatio: `${ratio}`,
        width: `min(100%, ${Math.round(CROP_MAX_H * ratio)}px)`,
      }}
    >
      <div
        className="sv-read-crop-box"
        style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
      />
    </div>
  );
}

function Part({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div className="sv-read-issue-part">
      <p className="sv-read-label">{label}</p>
      {children}
    </div>
  );
}

export function IssueView({ issue, body, t }: { issue: ReadingIssueView; body: string; t: ViewerLabels }) {
  const { designs } = useContext(ReadContext);
  const design = issue.crop ? designs.find((d) => d.id === issue.crop!.designId) : undefined;
  return (
    <div className="sv-read-issue">
      {issue.title.trim() && <SpecText className="sv-read-issue-title" text={issue.title} />}
      {design && issue.crop && <IssueCrop design={design} bbox={issue.crop.bbox} t={t} />}
      {issue.context.trim() && (
        <Part label={t.readIssueContext}>
          <SpecText text={issue.context} />
        </Part>
      )}
      {issue.sides.length > 0 && (
        <Part label={t.readIssueSides}>
          <ul className="sv-read-sides" role="list">
            {issue.sides.map((side, i) => (
              <li key={i} className="sv-read-side">
                <span className="sv-read-side-label">{side.label}</span>
                <blockquote className="sv-read-quote">{side.quote}</blockquote>
                {/* The server sends http(s) only; a file built elsewhere must still never get a script href. */}
                {isHttpUrl(side.url) ? (
                  <a className="sv-read-where" href={side.url} target="_blank" rel="noopener noreferrer">
                    {side.where ?? side.url}
                  </a>
                ) : (
                  side.where && <span className="sv-read-where">{side.where}</span>
                )}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {issue.impact.trim() && (
        <Part label={t.readIssueImpact}>
          <SpecText text={issue.impact} />
        </Part>
      )}
      {body && (
        <Part label={t.readIssueAsk}>
          <SpecText className="sv-read-q-body" text={body} />
        </Part>
      )}
    </div>
  );
}
