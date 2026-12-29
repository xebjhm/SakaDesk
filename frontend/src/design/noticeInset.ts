/**
 * On the root element while the start-up notice shows (set by StartupNotice): the bottom edge of the
 * fixed frame around its card, in px rounded up. Sheet dialogs built on `Modal` and the welcome page
 * open below it. A dialog that sets its own max height writes it as `min(<value>, 100%)` to stay inside
 * that space (Settings and the blog member dialogs do; the search dialog and the poster picker are the
 * exceptions named in docs/design/DESIGN_SYSTEM.md, "Layering").
 */
export const NOTICE_INSET_PROPERTY = '--sd-notice-inset';

/** Top padding that starts content below the notice: its inset plus 1rem (as `p-4`), or 1rem without one. */
export const BELOW_NOTICE_PADDING_TOP = `calc(var(${NOTICE_INSET_PROPERTY}, 0px) + 1rem)`;
