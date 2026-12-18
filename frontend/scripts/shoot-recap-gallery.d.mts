/** Types of the screenshot script's exported helpers (`shoot-recap-gallery.mjs`), for its test. */
export interface ShootOptions {
    base: string;
    case: string | null;
    slide: string | null;
    viewport: { width: number; height: number };
    fit: boolean;
    lang: string;
    /** A fixed time (ms) on the slide's own clock (`--at`), or null for the final frame. */
    at: number | null;
    /** The voice call held at a state (`--call`: playing, paused, ended, failed), or null. */
    call: string | null;
    /** Shoot with `prefers-reduced-motion: reduce` emulated (`--reduced-motion`; `.rm` in the name). */
    reducedMotion: boolean;
    /** Shoot the real player paused at --slide (`--player`) instead of the bare slide. */
    player: boolean;
    /** The step zone given keyboard focus before the player is shot (`--focus prev|next`), or null. */
    focus: string | null;
    /** The recap's member wait held at a stage, or its failed card (`--entry`: shown, slow, verySlow, failed), or null. */
    entry: string | null;
    /** The year poster gallery's layout (`--poster`: full, paper), or null. */
    poster: string | null;
    /** The member poster style gallery's style (`--poster-style`: title_page, year_map, twelve_months), or null. */
    posterStyle: string | null;
    /** The poster page's case (`--poster-page`: full_final, phrase_fallback), or null. */
    posterPage: string | null;
    /** Shoot with `forced-colors: active` emulated (`--forced-colors`; `.fc` in the name). */
    forcedColors: boolean;
    /** The keys pressed on the poster page before it is shot (`--keys`). */
    keys: string[];
    /** The poster page's "Pick…" dialog opened on this tab (`--picker`: photos, sentences), or null. */
    picker: string | null;
    /** How the routed picker lists answer (`--picker-answer`: ok, empty, error, slow). */
    pickerAnswer: string;
    /** One slide of the multi-member opening (`--opening`: o1_stars, o2_titles), or null. */
    opening: string | null;
    /** The generated roster's size for `--opening` (`--roster`, 2 to 200), or null for the fixture's overview. */
    roster: number | null;
    /** The personal year poster's gallery variant (`--personal`), or null. */
    personal: string | null;
}
/** The browser page's options (Playwright `newPage`). */
export interface PageOptions {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
    reducedMotion: 'reduce' | 'no-preference';
    forcedColors?: 'active';
}
export const LANGS: string[];
export const CALLS: string[];
export const ZONES: string[];
export const ENTRY_STAGES: string[];
export const OPENING_KEYS: string[];
export const POSTER_LAYOUTS: string[];
export const POSTER_STYLE_SHOTS: string[];
export const POSTER_FOOT: number;
export const POSTER_ROWS_BOTTOM: number;
export const POSTER_PAGE_CASES: string[];
export const PERSONAL_VARIANTS: string[];
export const PICKER_TABS: string[];
export const PICKER_ANSWERS: string[];
export function posterPageUrl(opts: ShootOptions): string;
export function posterPageName(opts: ShootOptions): string;
export function personalUrl(opts: ShootOptions): string;
export function personalName(opts: ShootOptions): string;
export function footTopProblem(top: number): string | null;
export function rowsBottomProblem(bottom: number): string | null;
export const POSTER_W: number;
export function textInsideProblem(box: { left: number; top: number; right: number; bottom: number } | null): string | null;
export const PAPER_UNFIT_VARIANTS: string[];
export const PAPER_BY_MEASURE_VARIANTS: string[];
export function shownLayoutProblem(variant: string, asked: string, shown: string | null, fits: boolean): string | null;
export function playerUrl(opts: ShootOptions): string;
export function playerName(opts: ShootOptions): string;
export function entryUrl(opts: ShootOptions): string;
export function entryName(opts: ShootOptions): string;
export function openingUrl(opts: ShootOptions): string;
export function openingName(opts: ShootOptions): string;
export function posterUrl(opts: ShootOptions, variant?: string): string;
export function posterName(opts: ShootOptions, variant: string): string;
export function posterStyleUrl(opts: ShootOptions, variant?: string): string;
export function posterStyleName(opts: ShootOptions, variant: string): string;
export function personalProblem(fits: string | null, rows: { name: string | null; top: number; left: number; right: number; bottom: number }[], box: { width: number; height: number }): string | null;
export function blocksProblem(blocks: { name: string | null; top: number; left: number; right: number; bottom: number }[], footTop: number): string | null;
export function parseArgs(argv: string[]): ShootOptions;
export function indexUrl(opts: ShootOptions): string;
export function shotUrl(opts: ShootOptions, recapCase: string, key: string): string;
export function shotName(opts: ShootOptions, recapCase: string, key: string): string;
export function pageOptions(opts: ShootOptions): PageOptions;
