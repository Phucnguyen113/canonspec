// What the rest of the app uses of HTML designs: the static scan (upload preview), the create
// core and the rejection audit line. The renderer and the scan's internals stay behind these.
export { analyzeHtml, type HtmlAnalysis, type HtmlSectionInfo, type HtmlViolation } from './scan';
export { htmlDesignConfig } from './config';
export * from './create';
export * from './audit';
