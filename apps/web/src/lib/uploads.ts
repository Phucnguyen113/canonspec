// Where design PNGs live: see ./uploads-path (the implementation is shared with the backup CLI,
// which cannot import `server-only`). This wrapper keeps app code server-only.
import 'server-only';
export { uploadsRoot, designImagePath, designHtmlPath, designRevisionImagePath } from './uploads-path';
