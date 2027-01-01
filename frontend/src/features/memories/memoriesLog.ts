import { clientLog } from '../../utils/clientLog';
import type { PollResult } from '../../utils/pollJson';
import type { AlbumKind, CapsuleAnchorKind, GachaRarity, GachaReason, RadioProgram } from './types';
import type { RecapFaces, RecapPosterStyle } from './recap/api';
import type { SentenceFallback } from './recap/slides/kit/textSide';

/** The Memories router's pages (route names, camelCase). */
export const MEMORIES_PAGES = [
    'home', 'recap', 'onThisDay', 'album', 'memoir', 'favorites', 'radio', 'gacha', 'calendar', 'day',
] as const;
export type MemoriesPage = (typeof MEMORIES_PAGES)[number];

/**
 * The code each page logs in `memories_page` `target`. The backend accepts snake_case codes only
 * (`^[a-z0-9_]{1,40}$`), so a camelCase route name must never be sent as is.
 */
export const MEMORIES_PAGE_CODES: Record<MemoriesPage, string> = {
    home: 'home',
    recap: 'recap',
    onThisDay: 'on_this_day',
    album: 'album',
    memoir: 'memoir',
    favorites: 'favorites',
    radio: 'radio',
    gacha: 'gacha',
    calendar: 'calendar',
    day: 'day',
};

/** `memories_open`: the Memories feature was shown. Pass only the service id. */
export function logMemoriesOpen(service: string): void {
    clientLog('memories_open', { service });
}

/** `memories_page`: the Memories router moved to a page. Never pass names, text or paths. */
export function logMemoriesPage(page: MemoriesPage): void {
    clientLog('memories_page', { target: MEMORIES_PAGE_CODES[page] });
}

/**
 * A Memories core view, as logged in `target` (a code, never a name or path). `album_members`,
 * `album_month` and `album_colors` are the album's member list, one month's grid and the colour
 * ribbon (`album` is its months); `film_strip` the film strip's day (favorites, names);
 * `timeline_month` the memoir timeline's selected month (`timeline` is its month rail);
 * `memoir_members` the memoir's member list (`memoir` is the selected person's header).
 * Fun wave: `radio` the radio page itself, `radio_members` / `radio_program` / `radio_cassettes`
 * its member list, a program's tracks and the cassette shelf; `gacha` the gacha state;
 * `calendar` one calendar month, `calendar_months` the month picker; `capsule` an anchor's notes,
 * `capsule_due` the notes resurfacing on a date; `same_time` the 同じ時刻 line; `day24` her 24
 * hours; `then_now` 初見と今 (the timeline's first-and-recent rows); `album_pregen` the album's read of the
 * thumbnail pre-generation status (media pipeline: `ok` once per activation, or `error`);
 * `album_prefetch` the album's newest-month prefetch beside its months list (`albumPrefetch.ts`);
 * `letters` the fan's own sent letters, read to open one from the あなた shelf (`SentLetter`);
 * `day_years` the day view's 歷年同一天 mode (the same month-day across years).
 * `recap` the recap page's route (the router's decision about its year).
 */
export const MEMORIES_VIEWS = [
    'hub', 'on_this_day', 'day', 'album', 'favorites', 'memoir', 'binder', 'names', 'timeline',
    'album_members', 'album_month', 'album_colors', 'film_strip', 'timeline_month', 'memoir_members',
    'radio', 'radio_members', 'radio_program', 'radio_cassettes', 'gacha', 'calendar', 'calendar_months',
    'capsule', 'capsule_due', 'same_time', 'day24', 'then_now', 'album_pregen', 'album_prefetch',
    'letters', 'day_years', 'recap',
] as const;
export type MemoriesView = (typeof MEMORIES_VIEWS)[number];

/** Who loaded a view, when not its own page: `home`, the home hero (its photo fan reads the album's months). */
export const MEMORIES_LOAD_SURFACES = ['home'] as const;
export type MemoriesLoadSurface = (typeof MEMORIES_LOAD_SURFACES)[number];

/**
 * `memories_load`: a core view's request finished. `outcome` `ok` carries `count` (the view's
 * main list length, when it has one); `timeout` means no answer within the API timeout; `error`
 * carries `error_code` (the HTTP status) when the backend answered. `surface` names another
 * page that loaded the view (`MEMORIES_LOAD_SURFACES`). An aborted request (change or unmount)
 * logs nothing.
 */
export function logMemoriesLoad(
    target: MemoriesView,
    outcome: 'ok' | 'error' | 'timeout',
    extra: { count?: number; error_code?: number; surface?: MemoriesLoadSurface } = {},
): void {
    clientLog('memories_load', { target, outcome, ...extra });
}

/** `memories_jump`: a Memories view opened her chat. `target` is the source view; `has_target` a message id was passed. */
export function logMemoriesJump(target: MemoriesView, hasTarget: boolean): void {
    clientLog('memories_jump', { target, has_target: hasTarget });
}

/**
 * A Memories control, as logged in `memories_toggle` `target`:
 * `other_services` the day view's 「包含其他團體」 switch; `day_mode` the day view's merged / lanes
 * toggle (`on` = lanes B, `off` = merged A); `member_filter` a day-view member chip or an album
 * member row (`on` = one person, `off` = everyone); `lane_card` a swimlane card (`on` = expanded,
 * `off` = collapsed); `album_filter` an album filter pill (`on` = narrowed, `off` = all; `kind`
 * carries the filter code); `album_burst` a burst's sequence (`on` = opened, `off` = closed);
 * `film_strip` the film strip of a favourite or a name moment (`on` = opened, `off` = closed);
 * `radio_program` a radio program was picked (`kind` = its {@link RadioProgram} code);
 * `cassette` a cassette year was loaded (always `on`); `sleep_timer` the sleep timer (`on` = set,
 * `off` = cancelled); `then_now` the timeline's 初見と今 pill (`on` = the rows shown, `off` =
 * hidden); `day_years` the day view's 歷年同一天 mode (`on` = shown, `off` = back to the merged
 * or lanes mode); `calendar_member` the calendar's member filter (`on` = one person);
 * `album_cover` 「この月の表紙にする」 (`on` = set, `off` = cleared; a failed write is `off` with a
 * `reason`).
 */
export const MEMORIES_TOGGLES = [
    'other_services', 'day_mode', 'member_filter', 'lane_card', 'album_filter', 'album_burst', 'film_strip',
    'radio_program', 'cassette', 'sleep_timer', 'then_now', 'calendar_member', 'album_cover', 'day_years',
] as const;
export type MemoriesToggle = (typeof MEMORIES_TOGGLES)[number];

/** `memories_toggle` `kind`: an album filter or a radio program (the fixture lists exactly these). */
export type MemoriesToggleKind = AlbumKind | RadioProgram;

/**
 * Why a Memories control's write failed (`memories_toggle` `reason`, with `outcome` `off`):
 * `not_in_month` the backend refused the album cover (400 `not_in_month`), `timeout` no answer
 * within the API timeout (the write may have landed), `request_failed` anything else.
 */
export const MEMORIES_TOGGLE_REASONS = ['request_failed', 'timeout', 'not_in_month'] as const;
export type MemoriesToggleReason = (typeof MEMORIES_TOGGLE_REASONS)[number];

/**
 * `memories_toggle`: a Memories control was switched. `target` is the control code; `kind` a filter
 * code (an album kind or a radio program). A failed write (the album cover) logs `off` with a
 * `reason` and, when the backend answered, `error_code` (the HTTP status), so it never reads as a
 * successful `off`.
 */
export function logMemoriesToggle(
    target: MemoriesToggle,
    on: boolean,
    extra: { kind?: MemoriesToggleKind; reason?: MemoriesToggleReason; error_code?: number } = {},
): void {
    clientLog('memories_toggle', { target, outcome: on ? 'on' : 'off', ...extra });
}

/**
 * Why a Memories view skipped something or fell back (`memories_skip` `reason`):
 * `focus_missing` the film strip's message is not in its day (the strip opens on the day's first
 * message); `empty_note` a text favourite without text was left off the board; `unknown_card` binder
 * cards whose key this build has no copy for were left off the binder (`count`).
 * Fun wave: `transcript_missing` a radio track has no transcript to show (the words line is left
 * out); `pull_missing` a gacha pull's message is no longer in the archive (a date-only card);
 * `day24_thin` her day is too thin (the thin-data card instead); `note_empty` an empty capsule note
 * was not saved; `same_time_none` nothing at this JST minute (the line is hidden).
 * Notifications wave: `card_missing` a notification's card is not an earned card of her binder
 * (the binder is shown without the card detail).
 * Album (D-M3): `prefetch_none` no newest month is remembered for the album's scope (its first
 * open this session), so nothing was prefetched; `prefetch_unused` a prefetched month was dropped
 * (the months list named another newest month, or the page left before its band took it);
 * `prefetch_reveal_held` the top band held its skeleton past the normal reveal delay while the
 * prefetch it will take was still in flight (a warm open, up to `PREFETCH_REVEAL_MS`).
 * `page_parked` a parked page's route was asked for and the hub opened instead (`target`: the page).
 * Recap route (`target` `recap`): `year_not_offered` a recap route named a year the year list does
 * not offer (the current year before Dec 1, a year without a recap), so the list's own year opened
 * instead; `recap_not_open` no year is offered at all, so the hub opened; `shelf_failed` the year
 * list could not be read, so the recap page shows its failed state with Retry and keeps the route;
 * it is logged once per failed load of the year list (service and Retry count), not once per
 * visit to a recap route.
 */
export const MEMORIES_SKIP_REASONS = [
    'focus_missing', 'empty_note', 'unknown_card',
    'transcript_missing', 'pull_missing', 'day24_thin', 'note_empty', 'same_time_none',
    'card_missing', 'prefetch_none', 'prefetch_unused', 'prefetch_reveal_held', 'page_parked',
    'year_not_offered', 'recap_not_open', 'shelf_failed',
] as const;
export type MemoriesSkipReason = (typeof MEMORIES_SKIP_REASONS)[number];

/** `memories_skip`: a Memories view skipped an item or fell back. Ids, codes and counts only. */
export function logMemoriesSkip(
    target: MemoriesView,
    reason: MemoriesSkipReason,
    extra: { message_id?: number; count?: number } = {},
): void {
    clientLog('memories_skip', { target, reason, ...extra });
}

/** The pages a notification click can open (`notify_open_memories` `target`, as page codes). */
export const NOTIFY_OPEN_MEMORIES_PAGES = ['onThisDay', 'memoir', 'recap'] as const satisfies readonly MemoriesPage[];
export type NotifyOpenMemoriesPage = (typeof NOTIFY_OPEN_MEMORIES_PAGES)[number];
/**
 * Why a notification click did not open Memories (`notify_open_memories` `reason`): `malformed` the
 * payload failed the route whitelist, `unknown_service` the service is not one the fan added,
 * `onboarding` the setup wizard, the login carousel, the held first sync or the missing-folder screen is up.
 */
export const NOTIFY_OPEN_MEMORIES_REASONS = ['malformed', 'unknown_service', 'onboarding'] as const;
export type NotifyOpenMemoriesReason = (typeof NOTIFY_OPEN_MEMORIES_REASONS)[number];

export const MEMORIES_RADIO_PHASES = ['play', 'track', 'track_error', 'pause', 'resume', 'sleep_set', 'sleep_fade', 'end'] as const;
export type MemoriesRadioPhase = (typeof MEMORIES_RADIO_PHASES)[number];
/**
 * `memories_radio` `reason`: why a track failed (`media_error`, `play_rejected`) or the radio ended
 * (`queue_end`, `sleep_timer`, `user`: the fan left the page or switched member, `preempted`:
 * another Memories voice started).
 */
export const MEMORIES_RADIO_REASONS = ['media_error', 'play_rejected', 'queue_end', 'sleep_timer', 'user', 'preempted'] as const;
export type MemoriesRadioReason = (typeof MEMORIES_RADIO_REASONS)[number];
/** `memories_radio` `outcome`: whether a `play` / `resume` started audio. */
export const MEMORIES_RADIO_OUTCOMES = ['ok', 'failed'] as const;
export type MemoriesRadioOutcome = (typeof MEMORIES_RADIO_OUTCOMES)[number];

/**
 * `memories_radio`: a voice-radio decision. `kind` is the program code; `play` carries `count`
 * (tracks) and `outcome`; `track` the `index` started; `track_error` the `index` and a `reason`
 * (`media_error`, `play_rejected`; the radio moves on); `sleep_set` `count` (minutes); `sleep_fade`
 * the timer's fade began; `end` a `reason` (`queue_end`, `sleep_timer`, `user`, `preempted`). Codes and counts only.
 */
export function logMemoriesRadio(
    phase: MemoriesRadioPhase,
    extra: { kind?: RadioProgram; index?: number; count?: number; reason?: MemoriesRadioReason; outcome?: MemoriesRadioOutcome } = {},
): void {
    clientLog('memories_radio', { phase, ...extra });
}

export const MEMORIES_GACHA_PHASES = ['open', 'pull', 'reveal', 'refused', 'favorite', 'context'] as const;
export type MemoriesGachaPhase = (typeof MEMORIES_GACHA_PHASES)[number];
/**
 * `memories_gacha` `reason` for `refused` (a rarity's {@link GachaReason} otherwise):
 * `no_pulls_left` (409), `empty_pool` (nothing to draw), `request_failed` (any other failure).
 */
export const MEMORIES_GACHA_REFUSALS = ['no_pulls_left', 'empty_pool', 'request_failed'] as const;
export type MemoriesGachaRefusal = (typeof MEMORIES_GACHA_REFUSALS)[number];
/** `memories_gacha` `outcome` for `favorite`: the ★ was set (`on`) or cleared (`off`). */
export const MEMORIES_GACHA_OUTCOMES = ['on', 'off'] as const;
export type MemoriesGachaOutcome = (typeof MEMORIES_GACHA_OUTCOMES)[number];

/**
 * `memories_gacha`: a gacha decision. `open` carries `count` (pulls left); `pull` the `index`;
 * `reveal` the rarity `kind`, its `reason`, `index` and `message_id`; `refused` a refusal `reason`;
 * `favorite` `outcome` and `message_id`; `context` the pull's message was opened in its day
 * (`message_id`). Ids, codes and counts only.
 */
export function logMemoriesGacha(
    phase: MemoriesGachaPhase,
    extra: {
        kind?: GachaRarity; reason?: GachaReason | MemoriesGachaRefusal; count?: number; index?: number;
        outcome?: MemoriesGachaOutcome; message_id?: number;
    } = {},
): void {
    clientLog('memories_gacha', { phase, ...extra });
}

export const MEMORIES_CAPSULE_PHASES = ['open', 'save', 'delete', 'failed', 'resurface_open'] as const;
export type MemoriesCapsulePhase = (typeof MEMORIES_CAPSULE_PHASES)[number];
/** `memories_capsule` `outcome` for `save`: a new note or an edit. */
export const MEMORIES_CAPSULE_OUTCOMES = ['created', 'updated'] as const;
export type MemoriesCapsuleOutcome = (typeof MEMORIES_CAPSULE_OUTCOMES)[number];
/**
 * `memories_capsule` `error_code` for `failed`: the server's reason (`bad_note`, `bad_body`,
 * `store_unavailable`), `not_found` (404), `timeout`, or `request_failed` (anything else).
 */
export const MEMORIES_CAPSULE_ERROR_CODES = [
    'bad_note', 'bad_body', 'store_unavailable', 'not_found', 'timeout', 'request_failed',
] as const;
export type MemoriesCapsuleErrorCode = (typeof MEMORIES_CAPSULE_ERROR_CODES)[number];

/**
 * `memories_capsule`: a capsule-note decision. `kind` is the anchor (`day`, `card`); `open` carries
 * `count` (notes on the anchor); `save` an `outcome`; `failed` an `error_code`; `resurface_open` a
 * resurfaced note was opened. Never the note body (the fan's own words): there is no field for it.
 */
export function logMemoriesCapsule(
    phase: MemoriesCapsulePhase,
    extra: { kind?: CapsuleAnchorKind; count?: number; outcome?: MemoriesCapsuleOutcome; error_code?: MemoriesCapsuleErrorCode } = {},
): void {
    clientLog('memories_capsule', { phase, ...extra });
}

export const RECAP_LOAD_TARGETS = ['members', 'member', 'years', 'personal'] as const;
export type RecapLoadTarget = (typeof RECAP_LOAD_TARGETS)[number];
/** `year_mismatch`: an `ok` answer for another year than the one asked (offered nothing; never logged as `ok`). */
export const RECAP_LOAD_OUTCOMES = ['ok', 'empty', 'timeout', 'rejected', 'failed', 'skipped', 'aborted', 'year_mismatch'] as const;
export type RecapLoadOutcome = (typeof RECAP_LOAD_OUTCOMES)[number];
/**
 * `recap_load` `reason`: `cannot_open` a failed load answered 404 or 400 (no Retry is offered);
 * `after_cannot_open` the member list read again after Back from a member's "cannot be opened";
 * `wait_cancelled` (outcome `aborted`, attempt 1) the quiet re-read's wait was dropped before it ran
 * (unmount, another service or year).
 */
export const RECAP_LOAD_REASONS = ['cannot_open', 'after_cannot_open', 'wait_cancelled'] as const;
export type RecapLoadReason = (typeof RECAP_LOAD_REASONS)[number];
/** Who loaded: `home`, the home hero's offer (`usePersonalOffer`); without it, the recap page itself. */
export const RECAP_LOAD_SURFACES = ['home'] as const;
export type RecapLoadSurface = (typeof RECAP_LOAD_SURFACES)[number];

/**
 * `recap_load`: a recap request finished. `outcome` `skipped`: the poll was refused because the
 * same request was already in flight (shown as the retry state, never an endless spinner).
 * `aborted`: for a member, the wait ended before its answer (Back, leaving, another member), so
 * every member load ends with exactly one line; for the years or the hero's personal read, with
 * `reason` `wait_cancelled`, the quiet re-read's wait was dropped before it ran. `year_mismatch` (personal only): the answer was
 * for another year than the one asked.
 * `count` is the members with a recap (overview), the playable slides (member), the years on the
 * shelf (years) or the poster's entries (personal); `error_code` the HTTP status, with `reason`
 * `cannot_open` when it is a 404 or 400 (the page then offers no Retry); on a member list read
 * again after Back from a member's "cannot be opened", `reason` is `after_cannot_open` (whatever the
 * answer; the HTTP status of a failed one stays in `error_code`); `member_id` the
 * member of an answered member load; `fallback` is `no_nickname` when the fan's nickname is unset
 * (a gentle word stands in).
 * On a member load, `wait_ms` is the time from request to answer, or to leaving (ms), and, when
 * the recap came, `kind` is the payload's `faces` (`RECAP_FACES`: how far the face data had come;
 * omitted when the value is not one of them).
 * `personal`: the personal year poster (`empty` when not offered; a failure is logged, and shown
 * only on the home's "My year").
 * `surface` `home`: the home hero's own load of it, told apart from the recap page's.
 * `attempt` (the years read and both personal reads): 0 the first read, 1 the quiet re-read after
 * a first fast failure that can heal by itself (a 5xx, a network failure, a skipped poll; the
 * recap page's personal read only on the home's "My year").
 */
export function logRecapLoad(
    target: RecapLoadTarget,
    outcome: RecapLoadOutcome,
    extra: { count?: number; error_code?: number; reason?: RecapLoadReason; member_id?: string; fallback?: string; kind?: RecapFaces; wait_ms?: number; surface?: RecapLoadSurface; attempt?: 0 | 1 } = {},
): void {
    clientLog('recap_load', { target, outcome, ...extra });
}

/**
 * Outcome code of a finished request, or null when it was aborted by our own cleanup (no
 * breadcrumb). A `skipped` poll (the same request already in flight) shows the retry state, so a
 * load can never hang on the spinner.
 */
export function outcomeOf<T>(res: PollResult<T>): Exclude<RecapLoadOutcome, 'ok' | 'empty' | 'year_mismatch'> | 'ok' | null {
    switch (res.status) {
        case 'ok': return 'ok';
        case 'timeout': return 'timeout';
        case 'rejected': return 'rejected';
        case 'failed': return 'failed';
        case 'skipped': return 'skipped';
        case 'aborted': return null;
    }
}

export const RECAP_PLAY_PHASES = [
    'open', 'step', 'pause', 'resume', 'end', 'close', 'skip', 'media_hold', 'media_held',
    'voice_start', 'voice_clip', 'voice_error', 'voice_end', 'photo_error', 'data_fallback', 'cover_video', 'layout', 'slide_error',
] as const;
export type RecapPlayPhase = (typeof RECAP_PLAY_PHASES)[number];

/** Why a slide holds the player's timer (`media_hold` `reason`): its media plays, or a reader scrolls. */
export const RECAP_HOLD_REASONS = ['media', 'scroll'] as const;
export type RecapHoldReason = (typeof RECAP_HOLD_REASONS)[number];

/**
 * Why the player stepped (`step` `reason`): `auto` the slide's time ran out, `key` an arrow key,
 * `click` a step zone, `media` a held slide's media ended (also a hold reason), `start` a gate's
 * own ▶, `error` the slide before threw and was skipped. Listed in the log-codes fixture under
 * `recap_play.reason`.
 */
export const RECAP_STEP_REASONS = ['auto', 'key', 'click', 'media', 'start', 'error'] as const;
export type RecapStepReason = (typeof RECAP_STEP_REASONS)[number];

/**
 * The cover clip's breadcrumb (`cover_video` `reason`): `playing` its first frame played,
 * `media_error` it failed to load or decode (an unsupported source included), `play_rejected`
 * `play()` was refused for another reason (not an abort, not unsupported), `bad_window` its
 * `[start, end)` cannot play (`end <= start`, or `start` at or past the clip's duration),
 * `reduced_motion` / `still` it did not autoplay (or reduced motion turned on and stopped it),
 * `user_pause` / `user_play` the fan pressed the badge's button. Only an element's first failure
 * is logged. Listed in the log-codes fixture under `recap_play.reason`.
 */
export const RECAP_COVER_VIDEO_REASONS = ['playing', 'media_error', 'play_rejected', 'bad_window', 'reduced_motion', 'still', 'user_pause', 'user_play'] as const;
export type RecapCoverVideoReason = (typeof RECAP_COVER_VIDEO_REASONS)[number];

/**
 * The closing sentence's side (`layout` `reason`): `text_right` or `text_left`, the side away from
 * her face (`slides/kit/textSide.ts`). Listed in the log-codes fixture under `recap_play.reason`.
 */
export const RECAP_LAYOUT_REASONS = ['text_right', 'text_left'] as const;
export type RecapLayoutReason = (typeof RECAP_LAYOUT_REASONS)[number];
/**
 * Why the side rule did not decide (`layout` `fallback`, the text then stays right): `no_face`,
 * `no_size` or a `portrait` hero. The values of `SentenceFallback`; listed in the log-codes
 * fixture under `recap_play.fallback`.
 */
export const RECAP_LAYOUT_FALLBACKS = ['no_face', 'no_size', 'portrait'] as const satisfies readonly SentenceFallback[];
/** Compile-time: every `SentenceFallback` is registered above (a new one fails `tsc` until it is). */
const LAYOUT_FALLBACKS_COMPLETE: [Exclude<SentenceFallback, (typeof RECAP_LAYOUT_FALLBACKS)[number]>] extends [never] ? true : never = true;
void LAYOUT_FALLBACKS_COMPLETE;

/**
 * `recap_play`: a player decision. `open` the story started (`count` slides); `step` it moved to
 * another slide; `pause` / `resume` the fan's Pause; `end` the last slide was passed (`count`
 * slides); `close` the fan left (`index` the slide shown). `key` is a slide key, `index` its
 * position, `reason` the trigger ({@link RECAP_STEP_REASONS}) or why a slide was
 * skipped (`not_built`; `declined`: the voice call was declined unanswered) or the voice call failed
 * (`media_error`, `play_rejected`) or how it ended (on `voice_end`: `declined`, `preempted` by another
 * Memories voice starting, `left` when the slide was left mid-call; none when the audio ended),
 * `fallback` a fallback code. The `voice_*` phases trace the voice slide's call: answer pressed
 * (`voice_start`, `reason` the pick's `star` / `longest`), the audio started (`voice_clip`, `index` 0),
 * it failed, it ended.
 * `resume` with `reason` `gate`: a step onto the cover cleared the pause (the
 * cover has no Pause). `media_hold`: a slide asked to stay, so its timer stops until the media
 * ends or a step; `reason` says why ({@link RECAP_HOLD_REASONS}: `media` the voice call was
 * answered, `scroll` a reader scrolled the letter). `media_held`: a media slide's playback ended while the player was
 * paused, so the step waits for resume. `photo_error`: one of her photos on a slide failed to load
 * (once per URL; `key` is the slide, never the URL). `data_fallback`: a slide met data it could not
 * place and drew its plain form instead (`key` the slide, `reason` a code such as `no_period` or
 * `bad_date`; never the value). `cover_video`: the cover's ★ clip (`key` `cover`, `reason` one of
 * {@link RECAP_COVER_VIDEO_REASONS}; the fan's presses every time, the rest once per visit; never
 * the URL). `layout`: the closing slide placed its text; `reason` the side
 * ({@link RECAP_LAYOUT_REASONS}), `fallback` why the rule did not decide
 * ({@link RECAP_LAYOUT_FALLBACKS}); once per visit. `slide_error` a slide threw while rendering and
 * was skipped (`index`, `key`; the following `step` has `reason` `error`); never the error's text.
 * Ids and codes only.
 */
export function logRecapPlay(
    phase: RecapPlayPhase,
    extra: { key?: string; index?: number; count?: number; reason?: string; fallback?: string; member_id?: string } = {},
): void {
    clientLog('recap_play', { phase, ...extra });
}

export const RECAP_POSTER_PHASES = [
    'open', 'close', 'layout', 'swap', 'pick', 'reset', 'choice_failed', 'save', 'save_failed', 'font_fallback', 'soft_failed',
    'photo_wait', 'picker_failed', 'photo_error', 'choice_decided', 'choice_unapplied', 'style', 'no_poster', 'save_released', 'flush',
    'photo_unshown', 'save_recapture',
] as const;
export type RecapPosterPhase = (typeof RECAP_POSTER_PHASES)[number];
/** Where the poster page was opened from: the end of the story, or the cover's Poster. */
export const RECAP_POSTER_SURFACES = ['end', 'cover'] as const;
export type RecapPosterSurface = (typeof RECAP_POSTER_SURFACES)[number];
/**
 * `recap_poster` reasons: a layout's placement (`vertical_right`, `vertical_left`, `horizontal`,
 * `covers_face`, or `paper`), what a fit refused (`paper_unfit`, `text_unfit`), what a swap or a
 * pick changed (`sentence`, `photo`), and why a save failed (`render_failed`, `encode_failed`,
 * `write_failed`, `photo_unreadable`, `choice_changed`).
 */
export const RECAP_POSTER_REASONS = [
    'vertical_right', 'vertical_left', 'horizontal', 'covers_face', 'paper', 'sentence', 'photo', 'render_failed', 'encode_failed', 'write_failed',
    'photo_unreadable', 'paper_unfit', 'text_unfit', 'choice_changed',
] as const;
export type RecapPosterReason = (typeof RECAP_POSTER_REASONS)[number];
/**
 * `recap_poster` outcomes: Save's (`handed_off`; `cancelled` when the page ended while it ran), how
 * a photo wait ended (`settled`, `gave_up`, `cancelled`), how the refetched payload decided a
 * timed-out write (`stored`, `not_stored`, `unknown`) and Watch again's `flush` answer (`clean`,
 * `stored`, `failed`).
 */
export const RECAP_POSTER_OUTCOMES = ['handed_off', 'settled', 'gave_up', 'cancelled', 'stored', 'not_stored', 'unknown', 'clean', 'failed'] as const;
export type RecapPosterOutcome = (typeof RECAP_POSTER_OUTCOMES)[number];

/**
 * `recap_poster`: a decision of the year poster page. `open` carries `surface` ({@link
 * RECAP_POSTER_SURFACES}); `style` the fan chose another poster style (`style`, one of
 * `RECAP_POSTER_STYLES`); `open`, `save` and `save_failed` carry the style shown; `close` the page
 * ended (Back, Esc, Watch again, or unmount by the app's navigation or a year change; once per
 * visit); `layout` the shown placement changed: `reason` the fit's placement or `paper`, `size` its
 * text size; or a fit refused: `paper_unfit` (no `size`) once each time the paper layout starts
 * being refused because it cannot hold the sentence (full-bleed drawn in place of the paper layout
 * the fan chose, or her face covered in full-bleed where paper would be the way out; on open too,
 * when the page would have opened in paper), and `text_unfit` (with `size`) once each time not even
 * the full-bleed rows hold it; `swap` (Another sentence / photo) and `pick` a `reason` (`sentence`,
 * `photo`); `reset` back to the app's pick; `choice_failed` a write of the stored choice failed
 * (`error_code`: the server's reason code, the HTTP status, `timeout` (the refetched payload then
 * decides) or `network`): every failed write of the fan's latest press logs it, the one sent on
 * unmount and one still in flight at unmount included; a write superseded by a newer press does
 * not; `choice_decided` how the refetched payload decided a timed-out write (`outcome` `stored`,
 * `not_stored`, or `unknown` when it could not be fetched); `choice_unapplied` a stored part the
 * rebuilt payload does not carry (`reason` `photo` or `sentence`); `font_fallback` one `fallback`
 * code per event (`font_embed_failed`, `font_embed_timeout`, `font_partial`, `font_truncated`; the
 * last also carries `count` faces needed and `dropped` faces cut); `save` an `outcome`
 * (`handed_off`: the save dialog was asked to open; `cancelled`: the page ended while the save ran,
 * so nothing was handed over) with the style saved and the variant as booleans (`style`, `soft`,
 * `nickname_shown`); `save_failed` a `reason` (`render_failed`, `encode_failed`, `write_failed`,
 * `photo_unreadable`: her photo could not be decoded or read, or none was drawn, so nothing was
 * saved, or `choice_changed`: the choice shown changed during both captures), the same style and
 * booleans and, for a refused handoff, `error_code` (`export_rejected`,
 * `export_too_large`, `export_timeout`, `export_network`), or `no_node` when the export copy was
 * not mounted; `soft_failed` a photo could not be softened (once per photo; it is drawn and saved
 * as it is); `photo_error` the poster's photo could not be loaded on screen (once per photo, a
 * Twelve months tile's included; `error_code` `load_failed`); `photo_wait` a picked photo's wait
 * for its face ended (exactly one line per wait): `outcome` `settled` (shown with its analysis),
 * `gave_up` (shown as it is: out of retries, or a refetch failed) or `cancelled` (a newer photo
 * swap or pick, Reset, a failed write, a rebuilt payload without the photo or unmount ended it),
 * `count` the retries it used;
 * `picker_failed` a list of the "Pick…" dialog could not be loaded: `reason` which (`photo`,
 * `sentence`), `error_code` (the server's reason code, the HTTP status, `timeout` or `network`),
 * `count` the filter's length for a sentence page (never the filter itself); `no_poster` a refetched
 * payload holds no poster, so the page closes (`RecapEntry` leaves it); `save_released` Save, held
 * for her phrase's count, was let go without it (the refetch after a stored write failed: the
 * phrase is drawn without its count); `flush` Watch again's wait for the latest write answered
 * (`outcome` `clean`, `stored` or `failed`); `photo_unshown` a picked photo was stored but the
 * refetch that would show it failed, so the earlier photo stays drawn and Save is held until the
 * next press; `save_recapture` the choice shown changed while Save captured the image, so it was
 * captured once more (`save_failed` `choice_changed` when it changed again: nothing was saved).
 * Every line may carry
 * `member_id`. Ids, codes, counts and booleans only: never a text, a name, a nickname or a file
 * name.
 */
export function logRecapPoster(
    phase: RecapPosterPhase,
    extra: {
        count?: number; dropped?: number; reason?: RecapPosterReason; outcome?: RecapPosterOutcome; fallback?: string;
        member_id?: string; surface?: RecapPosterSurface; error_code?: string; size?: number;
        soft?: boolean; nickname_shown?: boolean; style?: RecapPosterStyle;
    } = {},
): void {
    clientLog('recap_poster', { phase, ...extra });
}

export const RECAP_OPENING_PHASES = ['show', 'skip', 'end', 'close', 'personal'] as const;
export type RecapOpeningPhase = (typeof RECAP_OPENING_PHASES)[number];
export const RECAP_OPENING_SKIP_REASONS = ['single_member', 'list_shown'] as const;
export type RecapOpeningSkipReason = (typeof RECAP_OPENING_SKIP_REASONS)[number];

/**
 * `recap_opening`: the multi-member opening. `show` carries `count` (stars drawn); `skip` a
 * `reason` (`single_member`: fewer than two members have a recap; `list_shown`: two or more
 * have one, and the opening was left out because the year's list was already shown in this
 * visit) and `count` (members with a recap), each once per year and visit; `end` `count`
 * (slides played through); `close` (Esc or ✕; the player's own `recap_play` close
 * carries the slide index). Counts only.
 * `personal`: the last slide's button opened the personal poster (`count`: slides).
 */
export function logRecapOpening(
    phase: RecapOpeningPhase,
    extra: { count?: number; reason?: RecapOpeningSkipReason } = {},
): void {
    clientLog('recap_opening', { phase, ...extra });
}

export const RECAP_PERSONAL_PHASES = ['open', 'close', 'layout', 'save', 'save_failed', 'font_fallback', 'skip', 'load_failed'] as const;
export type RecapPersonalPhase = (typeof RECAP_PERSONAL_PHASES)[number];
/**
 * Where the personal poster was opened from: the card above the member list, or the opening's last slide.
 * `home` means the poster was opened by the home's "My year".
 */
export const RECAP_PERSONAL_SURFACES = ['list', 'opening', 'home'] as const;
export type RecapPersonalSurface = (typeof RECAP_PERSONAL_SURFACES)[number];
/** Why a save failed (`render_failed`, `encode_failed`, `write_failed`), or that no fit step held every line (`text_unfit`). */
export const RECAP_PERSONAL_REASONS = ['render_failed', 'encode_failed', 'write_failed', 'text_unfit'] as const;
export type RecapPersonalReason = (typeof RECAP_PERSONAL_REASONS)[number];
/** Why the home's "My year" intent was dropped on arrival (`skip`, `surface` `home`): the poster is not offered for the year. */
export const RECAP_PERSONAL_SKIP_REASONS = ['not_offered'] as const;
export type RecapPersonalSkipReason = (typeof RECAP_PERSONAL_SKIP_REASONS)[number];
/** How the home's "My year" load failed (`load_failed`, `surface` `home`): timed out, rejected, failed or skipped. */
export const RECAP_PERSONAL_LOAD_REASONS = ['timeout', 'rejected', 'failed', 'skipped'] as const;
export type RecapPersonalLoadReason = (typeof RECAP_PERSONAL_LOAD_REASONS)[number];
/** Save's outcome: `handed_off`, or `cancelled` when the page ended while it ran. */
export const RECAP_PERSONAL_OUTCOMES = ['handed_off', 'cancelled'] as const;
export type RecapPersonalOutcome = (typeof RECAP_PERSONAL_OUTCOMES)[number];

/**
 * `recap_personal`: the personal year poster page. `open` carries `surface` and `count` (entries
 * drawn); `close` once per visit; `layout` `index` (the fit step, 0-15), `count`, `dropped` (entries
 * with no known line) and `reason` `text_unfit` when no step held every line; `save` `outcome` and
 * `nickname_shown`; `save_failed` `reason`, `error_code` and `nickname_shown`; `font_fallback`
 * `fallback`, once per code per visit; `skip` `surface` `home` and a `reason`
 * (`RECAP_PERSONAL_SKIP_REASONS`) when the home's "My year" found the poster not offered and the
 * list showed instead; `load_failed` `surface` `home` and a `reason`
 * (`RECAP_PERSONAL_LOAD_REASONS`) when its load failed and the failed state with Retry showed.
 * Counts and codes only.
 */
export function logRecapPersonal(
    phase: RecapPersonalPhase,
    extra: {
        count?: number; dropped?: number; index?: number; reason?: RecapPersonalReason | RecapPersonalSkipReason | RecapPersonalLoadReason;
        outcome?: RecapPersonalOutcome;
        surface?: RecapPersonalSurface; error_code?: string; fallback?: string; nickname_shown?: boolean;
    } = {},
): void {
    clientLog('recap_personal', { phase, ...extra });
}
