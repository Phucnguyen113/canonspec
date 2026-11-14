// Layer 5 of the HTML design security model (spec §4): what the collector hands back from the
// rendered page is untrusted, so it is validated here before anything uses it. Finite numbers,
// capped strings, a capped element count -- the same caps the collector applies, so a value
// that fails here was not produced by an untampered collector.
import { z } from 'zod';
import { HTML_MAX_ELEMENTS } from './limits';

/** Longest `directText` kept per element (the candidate's text is cut to this too). */
export const RAW_TEXT_MAX = 2000;
/** Longest name-like attribute kept (`data-spec-name`, `aria-label`, ...). */
export const RAW_NAME_MAX = 200;
/** A path or tag name past this is not something the collector produces. */
const RAW_PATH_MAX = 2048;
const RAW_TAG_MAX = 64;
/** No real page coordinate is anywhere near this; it keeps area/overlap maths finite. */
const RAW_COORD_MAX = 1e7;
const RAW_PROBLEM_MAX = 1000;

const coord = z.number().finite().min(-RAW_COORD_MAX).max(RAW_COORD_MAX);
const size = z.number().finite().min(0).max(RAW_COORD_MAX);

export const htmlRectSchema = z.object({ x: coord, y: coord, w: size, h: size }).strict();

const name = z.string().max(RAW_NAME_MAX).nullable();

export const htmlRawElementSchema = z
  .object({
    path: z.string().regex(/^\d+(\.\d+)*$/).max(RAW_PATH_MAX),
    tag: z.string().min(1).max(RAW_TAG_MAX),
    role: name,
    inputType: name,
    hasHref: z.boolean(),
    directText: z.string().max(RAW_TEXT_MAX),
    fullText: z.string().max(RAW_TEXT_MAX),
    placeholder: name,
    value: z.string().max(RAW_TEXT_MAX).nullable(),
    specId: name,
    ariaLabel: name,
    specName: name,
    specType: name,
    rect: htmlRectSchema,
    visible: z.boolean(),
    ignored: z.boolean(),
    docOrder: z.number().int().min(0).max(HTML_MAX_ELEMENTS),
  })
  .strict();

export const collectedSectionSchema = z
  .object({
    rect: htmlRectSchema,
    elements: z.array(htmlRawElementSchema).max(HTML_MAX_ELEMENTS),
    problem: z.string().max(RAW_PROBLEM_MAX).nullable(),
  })
  .strict();
