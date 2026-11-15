// Typed refusals from the ingest service. Each caller turns the code into its own words: the
// REST server actions keep the exact sentences they always showed, the plugin API maps codes to
// HTTP statuses (lib/plugin-api/http.ts).
export type IngestErrorCode =
  | 'no_bbox'
  | 'no_candidates'
  | 'duplicate'
  | 'screen_code_taken'
  | 'busy'
  | 'pool_changed'
  | 'image_swap_failed'
  | 'not_found'
  | 'not_figma'
  | 'not_html'
  | 'source_missing'
  | 'image_invalid'
  | 'image_too_large'
  | 'html_rejected'
  | 'renderer_unavailable'
  | 'renderer_busy'
  | 'render_timeout'
  | 'section_empty'
  | 'section_too_tall'
  | 'rate_limited'
  | 'replace_no_match'
  | 'replace_duplicate_label'
  | 'source_changed'
  | 'revision_not_found'
  | 'revision_not_restorable'
  | 'revision_is_current'
  /** A request field out of bounds (e.g. a replace note over 500 characters). */
  | 'invalid';

export class IngestError extends Error {
  constructor(readonly code: IngestErrorCode, message: string, readonly details?: string[]) {
    super(message);
    this.name = 'IngestError';
  }
}
