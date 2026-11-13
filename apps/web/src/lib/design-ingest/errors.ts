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
  | 'not_figma';

export class IngestError extends Error {
  constructor(readonly code: IngestErrorCode, message: string) {
    super(message);
    this.name = 'IngestError';
  }
}
