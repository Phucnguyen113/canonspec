import type { SpecDesign } from '@screen-spec/shared';

/**
 * The two numbers the stage sizing rule in styles.ts reads off the active design.
 *
 * Unitless number strings, not lengths: the stylesheet both feeds them to `aspect-ratio` and
 * multiplies/divides by them to fit the frame height, and a `px` suffix breaks both. The
 * `* 1px` that turns the width into the "never scale past 1:1" cap lives in the stylesheet
 * beside the rest of the rule, where it can be read together with the two bounds it sits
 * next to.
 *
 * Shared by both modes so the stage cannot size differently depending on which one you are
 * in -- before this, each mode set `aspectRatio` inline on its own.
 */
export function stageVars(design: SpecDesign): Record<string, string> {
  return {
    '--sv-design-w': String(design.width),
    '--sv-design-h': String(design.height),
  };
}
