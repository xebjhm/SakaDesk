/**
 * The recap stage's geometry, in design px (Ref §A.1, §B.11.1): where the slides read these
 * numbers (the stage size is also a design token, `recap.stage` in `design/tokens/recap.ts`).
 * Imports neither React nor the copy module, so a pure layout rule (the sentence's side,
 * `vsplit`, the copy module's fits) can read them without pulling either in.
 */

/** The recap stage's design grid: slides are laid out in these px and scaled as a whole. */
export const STAGE_W = 1280;
export const STAGE_H = 800;

/** The progress bar's inset from the stage's left and right edges (its segments span the rest). */
export const BAR_INSET = 40;

/** The vertical sentence's inset from the stage edge on its own side (right 84, or left 84 when it sits away from her face on the left). */
export const SENTENCE_INSET = 84;
/** The vertical sentence's column pitch (`leading-stage-vertical`), in ems. */
export const SENTENCE_PITCH = 1.9;
