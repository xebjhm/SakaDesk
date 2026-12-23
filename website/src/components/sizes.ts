/**
 * The `sizes` of each capture placement: the width its slot is drawn at, per breakpoint, so
 * the browser picks the 1x or the 2x file for the real slot. Derived from the layout:
 * `.sheet` is at most 1120 px with 20 px (below `sm`, 640) or 32 px side padding, so the
 * content is 1056 px from 1184 px up, `100vw - 64px` from `sm`, `100vw - 40px` below; the
 * app-window frame takes 1 px each side. Change these with the layout they describe.
 */
const FULL = '(min-width: 1184px) 1054px, (min-width: 640px) calc(100vw - 66px), calc(100vw - 42px)';

export const SIZES = {
  /** The hero's window: the full content width. */
  hero: FULL,
  /** An archive tab's window: the content less the 17 rem text column and 3 rem gap (lg). */
  archive: `(min-width: 1184px) 734px, (min-width: 1024px) calc(100vw - 386px), ${FULL.split(', ').slice(1).join(', ')}`,
  /** A wide Memories card: half the content less the 2 rem gap (lg). */
  memoriesWide: `(min-width: 1184px) 510px, (min-width: 1024px) calc(50vw - 50px), ${FULL.split(', ').slice(1).join(', ')}`,
  /** A small Memories card: a third of the content less two 2 rem gaps (lg). */
  memoriesSmall: `(min-width: 1184px) 329px, (min-width: 1024px) calc(33.33vw - 45px), ${FULL.split(', ').slice(1).join(', ')}`,
  /** The radio card's window: two thirds of the card's inside less the 2.5 rem gap (lg); the card pads 16 / 24 / 32 px. */
  radio:
    '(min-width: 1184px) 633px, (min-width: 1024px) calc(66.67vw - 114px), (min-width: 640px) calc(100vw - 114px), calc(100vw - 74px)',
  /** The story player's stage: the content less the 16 rem caption column and 2.5 rem gap (lg). */
  stage: '(min-width: 1184px) 760px, (min-width: 1024px) calc(100vw - 360px), (min-width: 640px) calc(100vw - 64px), calc(100vw - 40px)',
};

/**
 * A poster's slot: the row shares the content (less four gaps: 24 px from lg, 16 px below)
 * in proportion to each poster's width; below lg the row is at least 56 rem wide and scrolls.
 */
export function posterSizes(share: number): string {
  const px = (n: number) => `${Math.round(n * share)}px`;
  return `(min-width: 1184px) ${px(1056 - 96)}, (min-width: 1024px) calc((100vw - 160px) * ${share.toFixed(4)}), ${px(896 - 64)}`;
}
