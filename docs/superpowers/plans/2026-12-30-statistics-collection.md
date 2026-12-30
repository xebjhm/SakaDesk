# Statistics collection, steps 1 to 3: implementation plan

> **For agentic workers:** implement one task at a time with superpowers:subagent-driven-development.
> The spec is `docs/superpowers/specs/2026-12-30-statistics-collection-design.md`; read it first.
> The controller runs test suites, formatters and type checks, and commits. Implementers write
> code and tests and report.

**Goal:** Everything the collection needs, finished and tested, with no receiver address set, so
that nothing is sent and nothing new is shown.

**Architecture:** A package `backend/services/statistics/` (schema, state, records, plan, sender),
one API router, a Privacy tab and an invitation card in the front end, and a separate service in
`receiver/`. The app and the receiver read one schema file.

## Global constraints

- `RECEIVER_URL: Optional[str] = None` in `backend/services/statistics/__init__.py`. While it is
  `None`: no request, no state file written, no flag kept, no tab, no card, every changing
  endpoint answers 409 `unavailable`.
- Nothing is sent in test, E2E or development mode or after shutdown began.
- No record holds two members. No request holds two records. No list of members is ever sent.
- Log lines hold reason codes, kinds and counts only: never a member, name, token, secret or body.
- All times and periods are UTC. A fan period is `YYYY-MM`; an app period is an ISO week
  `YYYY-Www`.
- `pathlib`, `encoding="utf-8"`, structlog, no `print`, blocking work off the event loop.
- UI text through i18n in en, ja, zh-TW, zh-CN, yue. Never "anonymous" or "cannot be traced".
  Design-system tokens only (`docs/design/DESIGN_SYSTEM.md`).
- No new dependency. pysaka is not touched. No existing test is changed.

## Shared contract

`data/statistics/schema.json` is the only list of allowed values:

```json
{
  "schema": 1,
  "services": ["hinatazaka46", "sakurazaka46", "nogizaka46"],
  "fan": {
    "requests_per_period": 24, "max_members": 10, "max_generations": 5,
    "send_days": [2, 20],
    "bands": {
      "together": ["lt3m", "m3_12", "y1_2", "y2_4", "y4_plus", "unknown"],
      "since": ["lt1y", "y1_2", "y2_4", "y4_6", "y6_plus"],
      "count": ["0", "1", "2_3", "4_6", "7_plus"],
      "amount": ["0", "1_9", "10_49", "50_plus"],
      "archive": ["lt1k", "k1_10", "k10_50", "k50_plus"]
    },
    "kinds": {
      "member": {"subject": "member", "together": "together", "oshi": "bool", "letter": "bool"},
      "generation": {"subject": "generation"},
      "follow": {"count": "count", "groups": "services"},
      "longest": {"together": "together"},
      "since": {"since": "since"},
      "first": {"subject": "member"},
      "letters": {"amount": "amount"},
      "archive": {"archive": "archive"},
      "stars": {"amount": "amount"},
      "keeps": {"keeps": "bool"},
      "cover": {}
    }
  },
  "app": {
    "windows": ["10", "11", "other"],
    "languages": ["en", "ja", "zh-TW", "zh-CN", "yue"],
    "features": ["chats", "blogs", "search", "memories", "recap", "translation", "transcription",
                 "blog_backup", "incoming_call", "notifications", "tray", "autostart"],
    "problems": ["page_crash", "sync_failed", "sign_in_lost", "sign_in_not_kept",
                 "settings_unreadable", "file_recovered", "update_unfinished"]
  }
}
```

- `subject` of a member is `<service>:<blogId>`, of a generation `<service>:<generation>`, both
  checked against `data/members/*.json`.
- Wire form of a record: `{"schema", "part": "fan"|"app", "period", "kind", ...values, "token",
  "pad"}`, UTF-8 JSON padded with `pad` to exactly 1024 bytes. The app record has
  `"kind": "app"` with `version`, `windows`, `language`, `features`, `problems`.
- `token` is 64 hex characters: `HMAC-SHA256(secret, "part|kind|period|subject")`, an empty
  subject where a kind has none. A cover record's token is random.
- Receiver: `POST /v1/records` 204 stored or already there, 400 refused, 413 too large, 429, 503
  closed. `POST /v1/forget` `{"tokens": [...]}` with 1 to 128 tokens, 204. `GET /v1/state`
  `{"schema": 1, "fan": bool, "app": bool}`.
- Accepted periods: the current month for `fan`; the last finished week for `app`; each with one
  day of grace.

## Task 1: schema, roster, state

**Files:** create `data/statistics/schema.json`, `backend/services/statistics/{__init__,schema,roster,state}.py`,
`backend/tests/test_statistics_{schema,roster,state}.py`; modify `tooling/build_windows.spec`
(bundle `data/members/*.json` and `data/statistics/schema.json`).

**Produces:**
- `schema.load() -> Schema` (cached); `schema.check(record: dict) -> None` raises
  `RecordRefused(code)` for an unknown kind, field, value, subject, period form or token form.
- `roster.member_code(service, name) -> str | None` through `normalize_member_name`;
  `roster.generation(code) -> str | None`; `roster.is_member(code)`; `roster.is_generation(code)`.
  A name matching two entries of one group gives `None`.
- `state.read() -> State`, `state.update(fn) -> State` (one lock, atomic write, file
  `statistics.json` in the app data folder). `State` holds per part: `on`, `secret`
  (32 random bytes, hex), `joined` (date), `schema`, `sent` (kind, period, subject, token, body);
  for fan also `excluded` and `plan`; for app also `flags` (week, features, problems); and
  `invite` (`first_sync`, `answer`), `forget` (tokens waiting).
- `state.join(part)`, `state.leave(part)`: leaving moves the tokens still removable to `forget` and
  destroys the secret, sent list, plan and flags in one write.

Tests: damaged or unreadable state counts as off and is never overwritten by a read; join twice
keeps the secret; leave then join gives a new secret; the packaged paths resolve when frozen;
every `(service, blogId)` in the roster is unique; a newer schema than the one agreed to counts as
off until agreed again.

## Task 2: the records

**Files:** create `backend/services/statistics/{facts,records,plan}.py`,
`backend/tests/test_statistics_{facts,records,plan}.py`.

**Produces:**
- `facts.gather(now) -> FanFacts` reads the same sources as the app's own views: checked listing
  (`memories.index.list_members_checked`), `subscription_state.server_states`, the days
  together of the memoir header (`memoir.memoir_header`, its own count, no second rule),
  `binder.subscription_start`, `people.oshi_rooms`, `letters_local.read_local_letters`, archive
  totals, favourites. Only services the user has selected and that are in the schema.
  A source that cannot be read leaves its record out with a reason; it never becomes 0.
- `records.fan_records(facts, excluded) -> dict[(kind, subject), values]`, pure.
  `records.app_record(flags, ...)`, pure. `records.wire(part, kind, period, subject, values,
  secret) -> bytes` (1024 bytes, passes `schema.check`).
- `plan.make(records, secret, period) -> tuple[Slot, ...]`: exactly 24 slots, each a
  `(kind, subject)` or cover, in keyed order with keyed times between the start of day 2 and the
  end of day 20; the keyed draw keeps 10 members and 5 generations.
- `plan.due(slots, sent, now)`.

Rules: a member needs an active subscription stated by the service, a one-to-one room, a roster
entry and a `last_sync` at most seven days old. An excluded member also disappears from
`first`, and from `generation` when no other followed member has it; `follow` and `longest` are
unchanged. `first` only when every person's first day rests on a welcome message and one day is
the earliest alone. No plan without a fresh sync; joining after day 20 starts next month.

Tests: every band edge; each skip reason; an unreadable source; a graduated member; two rooms of
one person; 0, 1, 10 and 40 followed; the same secret gives the same plan and another secret
another; the slot count and byte size never vary with the number followed.

## Task 3: flags, sender, leaving, API

**Files:** create `backend/services/statistics/{flags,sender,scheduler}.py`,
`backend/api/statistics.py`, their tests; modify `backend/main.py` (router; start and stop beside the
Memories notifier, same env gate) and the call sites of the flags.

**Produces:**
- `flags.use(feature)`, `flags.problem(code)`: do nothing unless the address is set and part app is
  on; never raise. Features that are settings are read when the record is built. Problems hook the
  places that log them today.
- `sender.send(url, body) -> Literal["sent", "refused", "later"]`: a new client per request, no
  cookies, no redirects, User-Agent `SakaDesk`, 10 s limit.
- `scheduler`: asks `GET /v1/state` first, at most every 6 hours, and sends nothing without a
  clear yes. One due record, then a random 10 to 40 minutes. Values are built at sending time; a
  slot whose fact no longer holds sends a cover. The app record goes out in the week after the one
  it describes at a keyed time. Waiting `forget` tokens go first, also when both parts are off.
- API under `/api/statistics`: `GET /status` (`available`, per part `on`, `invite`,
  `forget_waiting`), `GET /preview` (records as they would be sent, each with a readable form for
  the front end: kind, values, member name from the roster), `POST /join`, `POST /leave`,
  `POST /exclude`, `GET /sent`, `POST /invite` (`later`), `POST /use`.

Tests: no request while off, without an address, in test mode, during shutdown, on `false`, on an
unreadable or missing state answer; preview equals sent bytes except cover tokens; retry reuses the
token; leaving offline waits and is tried again; off while a send is due sends nothing; logs of
every path hold no member, token or secret.

## Task 4: the Privacy tab and the invitation

**Files:** create `frontend/src/shell/components/settings/PrivacyTab.tsx`,
`frontend/src/shell/components/StatisticsInvite.tsx`, `frontend/src/api/statistics.ts` (or the
folder the neighbours use), tests; modify `SettingsModal.tsx`, the shell where cards are mounted,
the five locale files.

- Tab and card exist only when `/status` says `available`.
- The tab: a switch per part, what each holds and why, possible publishing named, the records in
  readable lines with the raw data behind a disclosure, a tick per member, the sent list,
  "Leave and remove" with a confirmation that says what cannot be undone, and the waiting state.
- Turning a part on always shows its records first.
- The card: two buttons of equal weight, "See what would be sent" (opens the tab) and "Not now"
  (final). Not over a dialog, a call or a terms screen, and only when due.
- A page crash and the opening of a feature are reported through `/use`.

Tests: hidden when not available; nothing turns on without the records shown; "Not now" never
returns; failed requests say so and leave the switch as it was; keyboard and screen reader names;
locale key parity.

## Task 5: the receiver

**Files:** create `receiver/` (`package.json`, `README.md`, `src/{validate,handler,store,time}.ts`,
`sql/001_init.sql`, `scripts/copy-shared.mjs`, `tests/`); modify `.github/workflows/build.yml` (a
job like `test-website`). No route files for a host yet, no deployment, no dependency.

- `handler.ts`: pure functions from a `Request` and injected `{store, now, open, log}` to a
  `Response`. Body limit 1024 bytes checked while reading. `open` false gives 503 before the body is
  read. `cover` gives 204 and touches nothing.
- `validate.ts` reads the copied schema and rosters and refuses any other field.
- `store.ts`: `Store` interface, an in-memory store for tests, and an SQL store over an injected
  `query(text, params)`. Rows `(token_hash, part, period, kind, values)`, totals
  `(part, period, kind, values, count)`, arrivals `(day, part, kind, count)`. No other column.
  Folding: a bounded batch of rows whose period ended 35 days ago, in one statement with their
  deletion, on accepted inserts.
- Logs hold outcome codes only.

Tests: schema parity with the app's file; every refusal; a repeat counts once; folding keeps the
totals and runs once; forget deletes only what it is given and answers the same for unknown tokens;
nothing stored or logged holds an address, a User-Agent or a time of day. The SQL store's
statements are not run against a database here; the README says so.

## Order

Task 1, then 2, 4 and 5 side by side (separate files), then 3, then a review of the whole. Each
task gets its own review.
