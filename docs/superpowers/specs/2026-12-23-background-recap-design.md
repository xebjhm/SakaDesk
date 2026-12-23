# Background-prepared year recap: design

Date: 2026-12-23. Status: built (see "As built" at the end, which governs where it differs
from the design); controller's design under the owner's standing delegation
("接著做還沒做完的部分", 2026-12-23); the release that carries it needs the owner's go.

## Why

The owner's idea (2026-12-21): like a music app's year review, the current year's recap
should be prepared in the background ahead of time, and a notification should say so when it
is ready, so that opening it is immediate. Past years stay on demand.

Today nothing builds a recap before the page asks for it. The first open of a member's recap
can wait up to 12 s for face jobs ("choosing photos"), and the two recap notices are tied only
to the calendar and to the year having enough messages, not to anything being prepared. The
December notice is due on December 1 only and is lost if the app is not running that day.

## What already exists (as of 0.5.1)

- A member's recap is stored on disk (`recap_cache`) under a data hash that includes the JST
  date, each room's index hash, the faces token and more. The overview, the years shelf and
  the "My year" poster live in an in-process cache only.
- Reads that failed are served and never stored.
- In the season (December 1 to January 31 JST) a face feed queues background face jobs after
  each sync's index build and once 60 s after launch. A member build queues its missing face
  jobs at the user's priority and waits up to 12 s.
- After a sync, `_refresh_memories` runs profiles, the index build, media pre-generation, the
  face feed and `warm_album` (the one existing warm-up).
- `MemoriesNotifyScheduler` sends `("recap", service, "open", Y)` on December 1 (slot to
  midnight JST) and `("recap", service, "ready", Y-1)` on the first tick in January. Each asks
  only whether the year is on the shelf. A key is claimed before the toast and never retried.
- No battery or CPU check exists anywhere; background work yields through
  `media_pregen.default_is_busy` (shutdown, sync, pending index refresh, blog backup, a
  foreground media request in the last 3 s) and the face thread runs in Windows background mode.

## Design

### 1. A preparation pass (backend only)

A new small service, `backend/services/memories/recap_prep.py`, prepares the season year
(`faces.feed.season_year`: the current year in December, the previous year in January) for
each service that has an archive. One pass for one service:

1. the years shelf (`recap_years_checked`); stop quietly when the season year is not on it
   (`prep.skip reason=year_not_on_shelf`);
2. the group overview (`members_overview_checked`);
3. each member the overview lists with a full or standard tier, one at a time: build her
   recap through the same function the route uses, so the stored row is the row the page
   will read;
4. the "My year" poster (`personal_poster_checked`).

Rules:

- **Background priority.** The pass checks `default_is_busy()` before each step and between
  members and stops when busy (`prep.yield reason=<code>`); it is started again by its next
  wake. A member build made by the pass queues its missing face jobs at background priority
  and does not wait for them: when her faces are still pending she is left for a later pass
  (`prep.member_wait reason=faces_pending`). The 12 s wait and the user's priority stay for
  builds the page asks for.
- **One build at a time per member-year.** A single-flight guard keyed by
  (service, person, year) wraps the member build: a second caller, whether the page or the
  pass, waits for the first and takes its result. Today two identical requests both build.
- **Nothing new is stored.** The pass adds no cache and changes no key. A read that failed is
  still served and not stored; the pass counts that member as not prepared and tries again on
  a later wake.
- **Wakes.** Startup (90 s after launch, after the face feed's own delay), the end of a
  sync's Memories refresh, the face worker running out of background jobs for the service,
  and JST midnight (the date is part of every key, so each new day needs a new pass; the
  midnight wake also asks for the face feed, which closes the gap where an app left open
  across the start of the season never feeds). Wakes for one service collapse into one more
  pass, as the face feed's do.
- **Out of season nothing runs.** Past years stay on demand.
- **Lifecycle.** Started in `lifespan` beside the notifier and behind
  `scheduler_allowed_in_env`; its tasks go through `track_background_task`; it stops on
  `begin_shutdown`.

### 2. "Prepared"

`recap_prep.prepared(service, year) -> bool` is true when the latest pass of today (JST) for
that service ended with: the overview whole, the poster whole or legitimately absent, and
every listed member built without a failed read. A member whose face step failed for good
(no engine, a pool that cannot be read) counts as built: her recap works without faces. A
member whose face jobs are still pending does not, while the worker still has jobs for the
service; when the worker has none left she counts as built with what there is.

The state is in process and per JST day. After a restart it is false until the first pass
ends, which costs seconds when the stored rows still match.

### 3. Notices tied to preparation

- `open` (this year, December): the window grows from "December 1" to "December 1 through
  December 31, each day from the slot to midnight JST", so a PC that was off on the 1st is not
  left out, and the notice needs `prepared`. Until then the occasion stays owed and nothing
  is recorded (`not_prepared_yet`), exactly like `no_recap_yet` today.
- `ready` (last year, January): unchanged window; it also needs `prepared` (the final-phase
  pass of the new year).
- The prep service wakes the notifier when a pass ends prepared.
- **Not for someone already there.** When the user has already opened a member's recap of
  that year, the `open` notice is recorded as `skipped` with reason `already_opened` and no
  toast is sent. A small marker in `app_state` (`recap_opened`, service + year, first time
  only) is written when the member-recap route serves that year to the page. The `ready`
  notice does not look at it: the year being complete is news either way.
- Texts do not change. "{year} so far / Look back on this year in Memories" and "Your {year}
  in Memories is complete / Every page is open now, to the last one" stay true, and now the
  page they lead to opens without a wait.
- Settings do not change: `memories_notify_recap` gates both notices; preparation itself has
  no switch.

### 4. A head start for faces

The face feed's season starts seven days early (November 24 JST) so that the long part, the
year's photos, is done before December 1. Only the feed's own season test changes; the recap,
the notices and the page keep December 1. The January half is unchanged.

### 5. Logging

Every decision leaves a breadcrumb with codes and counts only: `prep.wake` (source),
`prep.skip` (reason), `prep.yield` (busy reason), `prep.member_built` / `prep.member_wait` /
`prep.member_failed` (reason code, elapsed_ms), `prep.done` (members, built, waiting, failed,
elapsed_ms, prepared), and on the notifier `not_prepared_yet` and `already_opened`.
No names, no text.

## What it does not do

- No interface change. The home card and the recap page are as they are; an open before the
  pass has finished takes today's path.
- No new stored format and no change to any cache key; the date stays in the keys, so nothing
  prepared yesterday can be shown as today's.
- No preparation of past years.
- No battery or CPU sensing (none exists; the pass is a few seconds of work per member and
  yields to everything the face worker yields to).

## Testing

Unit tests with frozen JST time for: the pass order; yield and resume; single-flight (two
callers, one build); faces pending then done; a failed read then a clean pass; `prepared`
across midnight; the wider `open` window (Dec 1, Dec 2 after a missed day, Dec 31, Jan 1);
`not_prepared_yet` leaves the key unclaimed; `already_opened` skips `open` and not `ready`;
the feed season on Nov 23 / Nov 24 / Dec 1 / Jan 31 / Feb 1; shutdown during a pass.
On a Windows build against the verify data: the log shows a pass after launch and after a
sync, opening a member's recap right after `prep.done` shows no "choosing photos" wait, and
the elapsed times are recorded in the report.

## Versions

No PAYLOAD / RULES / CARDS / HEADER version moves: no stored payload or rule changes.
(As built, the rules version did move; see below.)

## As built (2026-12-24)

Where this section and the design above differ, this section is what the code does. The
module docstrings of `recap_prep.py` and `notify_scheduler.py` are the exact reference.

### The preparation pass

As designed, plus:

- **An owed pass comes back by itself.** A pass that yields because the app is busy (any
  reason but shutdown) leaves its service owed. One timer for all owed services asks the
  busy check every 30 s; once the app is no longer busy it asks for the pass again
  (`prep.wake source=retry`), and while it is still busy the service stays owed
  (`prep.retry_wait`, debug). A retry drops no answer. A pass that stops at a gate a retry
  cannot help (no archive, out of season, an unknown service) is not owed. Without the
  timer the blog backup that follows every sync kept the pass from ever running, which the
  first Windows build showed.
- **New data drops the answer.** A request that follows new data (source `sync` or
  `faces_drained`) drops the service's answers before its pass (`prep.forget`).
- The wake sources in the log are `startup`, `midnight`, `sync`, `faces_drained`, `owed`
  and `retry`.
- **The "My year" poster is built over one room listing**, the one its key is made from.
  Before, a room that came or went between two listings could store a poster under a key
  that did not match the people it held.

### "Prepared"

True only when the last pass of today (JST) that ended for that service and year found the
shelf whole with the year on it, the overview and the poster whole, and no failed member;
and since that pass ended no new data arrived, no pass raised, no pass found the archive
missing, and no sync is writing the service or refreshing its Memories. A listing that is
away, gone, holds a room out or cannot open the index never gives true. A member left
waiting for faces counts as built only once the face worker has no jobs left for that
folder, so the answer can turn true without a pass, and then without a call to the
listener.

### The notices

As designed, with these decisions:

- **Order of the checks for a recap occasion.** A sync of that service running or queued
  holds it (`sync_running`). Then the years scan: a scan that is not whole holds it
  (`recap_years_incomplete`) whether or not the year is listed from the other rooms (the
  owner's ruling of 2026-12-24, "wait until it can be read"; before, a listed year was sent);
  a whole scan without the year is `no_recap_yet`. Then, for `open` only, the opened marker
  (`already_opened`, the one case that is recorded, as `skipped`). Last, `prepared`
  (`not_prepared_yet`). A held occasion records nothing and is asked again.
- **The marker** is written by the member-recap route on any 200, whatever the tier, with
  the canonical service id, the first time only (`recap.opened_marked`). A failed write is
  one warning (`recap.opened_mark_failed`, the error's type only) and the recap is served.
  The preparation pass does not go through the route and never writes it. It lives in the
  existing key-value preferences of `app_state.db` (no schema change) and is not pruned.
  It has no season test: the app's own pages offer the current year from December 1 only.
- **The wake.** A pass that ends prepared wakes the notifier only when the notifier's last
  recap build left that service and year at `not_prepared_yet`; otherwise nothing is
  woken. Every tick reads `prepared` and the ledger itself, so a call to the listener
  alone never sends.
- **A consequence to know.** A room that stays unreadable through the whole window keeps
  that service's recap notice from being sent at all. The page still serves the shelf
  without her.

### Faces head start

As designed: the feed's season opens seven days before December 1.

### Versions

The single-flight guard and the poster's one listing changed a rule module, so the rules
version moved from 35 to 36 (approved by the owner on 2026-12-23) and stored member recaps
are rebuilt once under it. No payload, cards or header version moved.
