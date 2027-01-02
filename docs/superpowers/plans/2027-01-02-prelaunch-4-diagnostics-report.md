# Pre-launch 4 — Diagnostics and Report Attachment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person who meets a problem can send the owner one report that can be debugged remotely: it carries the machine facts, the live sync state and the scrubbed recent errors, trail and `crash.log` tail, and the person sees every byte of it first.

**Architecture:** One new backend module, `backend/services/log_excerpt.py`, reads the three log sources (error/debug log entries with their continuation lines, `report_trail.log`, `crash.log`) and passes every line through one strict scrubber built in `backend/api/report.py`; nothing else reads those files for a report. A second new module, `backend/services/diagnostics_facts.py`, gathers the machine and sync facts once for both the Diagnostics screen and the report. The report payload becomes schema 2 with an optional `diagnostics` object that is fitted into the existing 49,152-byte body by dropping the oldest log lines. The receiver's handler code accepts schema 2 and files the attachment inside the issue. The Diagnostics screen and the report dialog show the same content the backend built.

**Tech Stack:** Python 3.9+ (FastAPI, structlog, pytest), React + TypeScript (Vitest + MSW, Playwright), Node 22 test runner for the receiver handler in `website/`.

**Spec:** `docs/superpowers/specs/2027-01-01-prelaunch-ux-readiness-design.md`, Part 4 ("Diagnostics and reports"), with its anti-goal "a report that sends anything the user did not see first, or sign-in details, message text, nicknames, the Windows user name or profile paths".

## Global Constraints

- Repo: `SakaDesk`, branch `feat/diagnostics-report` (from `dev` at `631ffa2dc`). Backend commands run in the repo root with `uv run` (`uv run pytest <file>`, `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy backend/`); never `pip`, never bare `pytest`. Frontend commands run in `frontend/` (`npm run test:run -- <file>`, `npm run lint`, `npx tsc --noEmit`, `npm run build`). Receiver handler tests run in `website/` (`npm test`).
- Implementer agents edit files only. **The controller runs the tests and makes the commits**, through `uv run git commit`.
- **What must never be in a report, a preview, the Diagnostics JSON or a log line:** sign-in details (tokens, cookies, keys), message text, nicknames, the Windows user name, the home folder and any profile path, the archive folder (current and earlier ones). Member and group names are allowed (owner, 2027-01-01).
- **Nothing is sent that was not shown.** The preview text is rendered from the exact bytes that Send posts; the dialog composes no second version.
- **Fail closed.** When the strict scrubber cannot be built (nicknames unreadable, neither login name nor home folder readable, earlier archive folders unreadable, or a scrub step raises), no log line and no `crash.log` text leaves: the attachment is refused with `redaction_unavailable`, and the person may still send the report without it.
- The request body limit stays **49,152 bytes** on both sides (`report_payload.MAX_BODY_BYTES`, `website/src/lib/report/handler.ts`). An attachment that does not fit loses its oldest log lines and says how many; it is never a reason to refuse.
- `REPORT_RECEIVER_URL` stays `None` in this plan. Hosting the receiver and opening it need a separate yes from the owner (plan 5).
- No hard-coded user-facing strings. Every new key exists in `en`, `ja`, `zh-TW`, `zh-CN`, `yue` (`src/i18n/keyParity.test.ts`). Copy is soft and indirect, states nothing unmeasured, says "save"/"backup", never "download", and does not rename official terms (線上 / 離線).
- UI uses the design-system tokens and primitives (`docs/design/DESIGN_SYSTEM.md`); `src/design/guard.test.ts` must pass without raising a baseline.
- Structured log lines on every new decision, skip and failure path: counts, codes and error types only.
- One implementation per behaviour: log reading for a report lives only in `log_excerpt.py`; machine facts only in `diagnostics_facts.py` (the start-up line `app_start_info` reuses it).
- All file I/O is `encoding="utf-8"` through `pathlib.Path`. No `print()`. No `time.sleep()`.
- Commit subjects: Conventional Commits, ≤ 72 characters. User-visible changes add a `CHANGELOG.md` entry under `[Unreleased]`, written for end users.
- Pinned tests this plan changes, covered by the spec: `frontend/src/shell/components/SettingsErrorToast.test.tsx` (the "Debug" button becomes "Report a problem"), `frontend/src/i18n/reportFlow.test.ts` and the tests of `reportFlow.nothingAdded` (the sentence is rewritten to stay true), `website/tests/report/validate.test.ts` (schema 2 is accepted), `backend/tests/test_report_preview.py` / `test_report_privacy.py` where they assert `"schema": 1` or the exact key list. Any other test that pins old behaviour: stop and report.
- Only the handle `xebjhm` may appear in anything public. Test fixtures use made-up user names (`tester`, `山田`), never the machine's.
- Filesystem safety on this machine: never run a recursive search from `/` or under `/mnt/<drive>`.

## Already in place (do not redo)

Plans 2 and 3 closed the logging gaps of Part 4: the start-up line `app_start_info`, `webview_info` and `webview_process_failed`, the crash hooks and `faulthandler` writing `crash.log` (unscrubbed, which is why Task 1 comes first), the backend import inside the crash handler, page errors through `clientLog` (`frontend/src/core/diagnostics/globalErrors.ts`), method and route template on `unhandled_request_error`, and the "Report a problem or idea" entry points on the failure states of setup, login and first sync.

## Review Focus

1. **A traceback or `crash.log` entry that holds a profile path in another form** (`C:\\Users\\name`, `C:/Users/name`, `c:\users\NAME`, an 8.3 short name, a `repr()`-escaped path). Expected: every form is replaced; the test plants each form in each of the three sources.
2. **The scrubber cannot be built while the person has ticked "attach".** Expected: no log text in the body, the refusal code reaches the dialog, and the dialog offers to go on without the attachment instead of a dead end.
3. **A very large attachment** (400 trail lines, 100 long error entries, a 64 KiB crash tail, a 4,000-character text with CJK). Expected: the body is ≤ 49,152 bytes, the person's text and the facts are whole, and an "omitted" count is visible in the preview.
4. **A log file that is missing, empty, locked by another process or not UTF-8.** Expected: that source is an empty list with one log line; the report is still built.
5. **A `crash.log` written by `faulthandler`** (no timestamp header, thread stacks with file paths). Expected: it is read as plain lines, scrubbed line by line, and the tail keeps whole lines.

---

### Task 1: One reader for report log text, and the strict scrubber

**Files:**
- Create: `backend/services/log_excerpt.py`
- Modify: `backend/api/report.py` (add `attachment_scrubber`; `_scrub_report_text` keeps its behaviour)
- Test: `backend/tests/test_log_excerpt.py` (new), `backend/tests/test_report_privacy.py` (add cases)

**Interfaces:**
- Produces, in `backend/api/report.py`:
  - `Scrubber = Callable[[str], str]`
  - `attachment_scrubber() -> Scrubber` — blocking. Returns a function that applies `scrub_log_line` with the login name, the home folder, the nicknames and **every** known archive folder. Raises `report_payload.ReportRefused("redaction_unavailable", 503)` when the nicknames cannot be read, when neither login name nor home folder can be read, or when the earlier archive folders cannot be read. For the last case add `_indexed_output_dirs_strict() -> list[str]` that raises where `_indexed_output_dirs` logs and returns `[]`; the existing function calls it and keeps its own behaviour. Logs `report_redaction_unavailable` with `cause` (`nicknames_unavailable` | `user_folder_unknown` | `former_dirs_unreadable` | `scrub_failed`).
- Produces, in `backend/services/log_excerpt.py` (no import from `backend.api`):
  - `ENTRY_START: re.Pattern` — a line that begins with an ISO timestamp (`2027-01-02T06:19:07.320541Z`).
  - `read_entries(path: Path, *, max_bytes: int = 1_000_000) -> list[str]` — the last `max_bytes` of the file as entries: a line matching `ENTRY_START` plus the lines that follow it until the next such line, joined with `\n`. A first partial entry is dropped. Missing, unreadable or undecodable (`errors="replace"`) files give `[]` and one `log_excerpt_unreadable` line (`source`, `error_type`).
  - `error_entries(log_dir: Path, scrub: Scrubber, *, limit: int = 60) -> list[str]` — the last `limit` entries at warning or error level from `error.log`, else from `debug.log`; each scrubbed line by line.
  - `trail_lines(log_dir: Path, scrub: Scrubber, *, limit: int = 200) -> list[str]` — the last `limit` lines of `report_trail.log`, each scrubbed.
  - `crash_tail(log_dir: Path, scrub: Scrubber, *, max_chars: int = 16_000) -> str` — the end of `crash.log` (then of `crash.log.1` when the first is empty or absent), whole lines only, each scrubbed; `""` when there is none.
  - `Excerpt` (frozen dataclass): `errors: list[str]`, `trail: list[str]`, `crash: str`.
  - `build_excerpt(log_dir: Path, scrub: Scrubber) -> Excerpt`.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_log_excerpt.py`:
  - `test_an_entry_keeps_its_traceback_lines` — a log with one warning line, then an error line followed by three `Traceback` lines, gives two entries and the second holds all four lines.
  - `test_only_warnings_and_errors_are_kept_newest_last` — info lines are left out; with `limit=2` the two newest remain.
  - `test_a_missing_or_locked_file_reads_as_nothing` — no file, and a path whose `open` raises `PermissionError`, both give `[]` and one `log_excerpt_unreadable`.
  - `test_bytes_that_are_not_utf8_do_not_raise`.
  - `test_the_crash_tail_keeps_whole_lines` — a 40,000-character `crash.log` with `max_chars=1000` returns ≤ 1000 characters that start at a line start.
  - `test_a_faulthandler_dump_is_read_as_plain_lines` — a file with no timestamp header (`Fatal Python error: ...`, `Thread 0x...`, `  File "C:\\Users\\tester\\AppData\\...", line 3 in run`) is returned scrubbed.
  - `test_the_older_crash_file_is_used_when_the_current_one_is_empty`.
  - `test_every_line_of_every_source_goes_through_the_scrubber` — with `scrub=lambda s: s.replace("SECRET", "x")`, `SECRET` planted in `error.log` (in a traceback line too), `report_trail.log` and `crash.log` appears nowhere in `build_excerpt(...)`.
- [ ] **Step 2: Add the privacy cases** to `backend/tests/test_report_privacy.py`, through the real `attachment_scrubber()` with the user name `tester`, home `C:\Users\tester`, nickname `ももんが`, archive folder `D:\保存先`:
  - `test_profile_paths_in_every_form_are_removed_from_the_excerpt` — each of `C:\Users\tester\x`, `C:\\Users\\tester\\x`, `C:/Users/tester/x`, `c:\users\TESTER\x`, `C:\Users\TESTER~1\x` planted in all three sources; assert `tester`, `TESTER` and `TESTER~1` are absent from the whole excerpt.
  - `test_nickname_token_and_archive_folder_are_removed_from_the_excerpt` — the nickname, `Bearer eyJhbGciOi...` and `D:\保存先\日向坂46` planted in all three sources; none remains.
  - `test_the_scrubber_is_refused_when_nicknames_cannot_be_read`, `..._when_no_user_folder_is_known`, `..._when_earlier_archive_folders_cannot_be_read` — each raises `ReportRefused` with code `redaction_unavailable` and logs its `cause`.
- [ ] **Step 3: Run them to see them fail.** `uv run pytest backend/tests/test_log_excerpt.py backend/tests/test_report_privacy.py -q` — expected: import errors for the new names.
- [ ] **Step 4: Implement** `log_excerpt.py` and `attachment_scrubber` / `_indexed_output_dirs_strict` as specified above. `read_entries` reads from the end of the file (seek to `size - max_bytes`), never the whole file.
- [ ] **Step 5: Run the tests, then the lint and type checks.** Expected: all pass; `uv run mypy backend/` clean.
- [ ] **Step 6: Commit.** `feat(report): read log text for a report through one scrubber`

### Task 2: Machine and sync facts in one place

**Files:**
- Create: `backend/services/diagnostics_facts.py`
- Modify: `backend/services/desktop_runtime.py` (`log_app_start_info` takes its values from the new module; `_log_webview_info` remembers what it logged)
- Test: `backend/tests/test_diagnostics_facts.py` (new)

**Interfaces:**
- Consumes: `desktop_runtime.ram_gb()`, `desktop_runtime.locale_tag()`, `desktop_runtime.scale_percent`, the function that answers `GET /api/sync/first-status` (built on `first_sync.service_status`; reuse it, do not write a second reading), `sync_coordinator` `snapshot()`, `progress_manager` (per-service `get_status()`), the free-space helper behind `GET /api/settings/free-space`.
- Produces:
  - `desktop_runtime.webview_facts() -> dict[str, Any]` — `{"webview2_version": str | None, "scale_percent": int | None}` as last logged by `webview_info`; both `None` before a window exists (dev server, tests).
  - `diagnostics_facts.machine_facts() -> dict[str, Any]` — keys, in this order: `app_version`, `sdk_version`, `os`, `os_build`, `locale`, `ram_gb`, `cpu_count`, `frozen`, `webview2_version`, `scale_percent`. A value that cannot be read is `None`. Never raises, no name and no path.
  - `async diagnostics_facts.sync_facts() -> dict[str, Any]` — `{"first_sync": {service: status}, "queue": {"running": service | None, "waiting": int}, "services": {service: {"state", "phase", "completed", "total", "failed", "error_code"}}, "free_gb": float | None}`. Only codes and counts: never `detail`, `detail_extra`, a path or a name. `free_gb` is the free space of the drive that holds the archive folder, one decimal, `None` when it cannot be read.
  - `async diagnostics_facts.gather() -> dict[str, Any]` — `{"machine": machine_facts(), "sync": await sync_facts()}`.

- [ ] **Step 1: Write the failing tests:**
  - `test_machine_facts_have_fixed_keys_and_no_path` — the key list equals the one above; no value contains `\\`, `/` or the current login name.
  - `test_a_value_that_cannot_be_read_is_none` — with `ram_gb` patched to raise, `machine_facts()["ram_gb"] is None` and nothing raises.
  - `test_webview_facts_repeat_what_was_logged` — after `_log_webview_info(fake_control)`, `webview_facts()` returns the same two values.
  - `test_sync_facts_carry_codes_and_counts_only` — with a tracker in `error` state whose `detail` is `"C:\\Users\\tester\\x 花子"`, the result holds `error_code` and no `detail`, and `json.dumps(result)` contains neither `tester` nor `花子`.
  - `test_the_start_up_line_and_the_facts_agree` — `capture_logs()` around `log_app_start_info()`; the logged fields equal the matching keys of `machine_facts()`.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement.** Move the value gathering of `log_app_start_info` into `machine_facts()` and have the log call spread it (same event name and field names as today, plus nothing new in the log line except what it already had).
- [ ] **Step 4: Run tests, lint, mypy.** Also `uv run pytest tests/test_desktop_lifecycle.py -q` (it pins the start-up order).
- [ ] **Step 5: Commit.** `feat(diagnostics): gather machine and sync facts in one module`

### Task 3: The Diagnostics answer gains the facts, whole entries and the crash tail

**Files:**
- Modify: `backend/api/diagnostics.py`
- Test: `backend/tests/test_diagnostics_api_extended.py`, `tests/test_api_diagnostics.py`

**Interfaces:**
- Consumes: Task 1 (`log_excerpt`, `attachment_scrubber`), Task 2 (`diagnostics_facts.gather`).
- Produces: `DiagnosticsResponse` gains `machine: dict`, `sync: dict`, `crash: str`, `withheld: Optional[str]`. `LogsSummary.errors` / `.warnings` now hold whole entries (continuation lines kept, joined with `\n`), read through `log_excerpt.read_entries`; `recent` stays the last 50 lines. When the strict scrubber is refused, `logs` is empty, `crash` is `""` and `withheld` is the refusal's cause; the facts are still returned. Existing keys keep their names and meaning.

- [ ] **Step 1: Failing tests:**
  - `test_diagnostics_hold_machine_and_sync_facts` — the keys of Task 2 are present.
  - `test_an_error_keeps_its_traceback` — an error entry with a traceback in `error.log` comes back as one string with its lines.
  - `test_the_crash_tail_is_scrubbed` — `crash.log` holding `C:\Users\tester\AppData\x.py`; the answer's `crash` holds no `tester`.
  - `test_logs_are_withheld_when_they_cannot_be_scrubbed` — nicknames unreadable: `logs` empty, `crash == ""`, `withheld == "nicknames_unavailable"`, `machine` present.
- [ ] **Step 2: Run to see them fail. Step 3: Implement** by replacing the inline tail-and-filter code with `log_excerpt` calls and adding the new fields. **Step 4: Run** the two diagnostics test files, `backend/tests/test_diagnostics_offload.py` and `test_diagnostics_disk_usage.py`, lint, mypy.
- [ ] **Step 5: Commit.** `feat(diagnostics): add machine facts, whole errors and the crash tail`

### Task 4: Report payload schema 2 with an attachment that always fits

**Files:**
- Modify: `backend/services/report_payload.py`
- Test: `backend/tests/test_report.py`, `backend/tests/test_report_preview.py`

**Interfaces:**
- Produces:
  - `SCHEMA = 2`.
  - `Draft` gains `attach: bool`. `check_draft(kind, area, text, contact, locale, attach=None)`: `attach` must be a boolean or absent; absent means `kind == "problem"`; anything else is refused with `invalid_request`.
  - `Attachment` (frozen dataclass): `facts: dict[str, Any]`, `errors: list[str]`, `trail: list[str]`, `crash: str`.
  - `build_body(draft, scrubbed_text, app_version, sdk_version, attachment: Optional[Attachment] = None) -> bytes`. Key order: `schema`, `kind`, `area`, `text`, `contact` (when given), `app`, `os`, `locale`, `diagnostics` (when an attachment is given). `diagnostics` is `{"facts": ..., "errors": [...], "trail": [...], "crash": "...", "omitted": {"errors": n, "trail": n, "crash_chars": n}}`.
  - **Fitting rule** (`_fit(payload) -> bytes`): while the encoded body is over `MAX_BODY_BYTES`, drop in this order and count what was dropped in `omitted`: the oldest trail line; when none is left, the oldest error entry; when none is left, the first half of `crash` (cut at a line start). The person's text, the contact and `facts` are never cut; a body that is still too large with an empty attachment is refused with `too_large` as today.
  - `render_text(body)` appends, when `diagnostics` is present, a section per part in this order: facts (one `key: value` line each, nested keys dotted), recent errors, trail, crash; each part with a heading from a fixed English label set (the report is read by the owner), and one line `"(n older lines left out to fit)"` under a part whose `omitted` count is above 0. An empty part prints `"(none)"`.
  - `build_github_url(body)` never includes `diagnostics`: the public address carries the person's text and versions only, as today.

- [ ] **Step 1: Failing tests:**
  - `test_schema_is_2_and_the_key_order_is_fixed` — with and without an attachment.
  - `test_attach_defaults_to_on_for_a_problem_and_off_for_an_idea`; `test_attach_must_be_a_boolean`.
  - `test_a_large_attachment_is_fitted_not_refused` — 400 trail lines of 120 characters, 100 error entries of 600 characters, a 64,000-character crash, a 4,000-character CJK text: `len(body) <= 49152`; the text and `facts` are whole; `omitted` counts are above 0; the newest trail line and the newest error are still there.
  - `test_what_is_dropped_goes_oldest_first_trail_then_errors_then_crash`.
  - `test_the_readable_text_shows_every_part_and_says_what_was_left_out` — each part's heading, a value from each part and the "left out" line appear in `render_text(body)`.
  - `test_the_readable_text_holds_everything_the_body_holds` — every string value in the body's `diagnostics` occurs in `render_text(body)`.
  - `test_the_github_address_never_carries_the_attachment` — a marker string in each part is absent from the URL (decoded).
  - `test_a_body_too_large_without_an_attachment_is_still_refused`.
- [ ] **Step 2: Run to see them fail. Step 3: Implement. Step 4: Run** `uv run pytest backend/tests/test_report.py backend/tests/test_report_preview.py -q`, lint, mypy. Update the literal `"schema": 1` in existing assertions of these two files to 2 (listed in Global Constraints).
- [ ] **Step 5: Commit.** `feat(report): carry a fitted diagnostics attachment in schema 2`

### Task 5: The preview builds the attachment, or says why it cannot

**Files:**
- Modify: `backend/api/report.py` (`_build_preview`, `preview_report` docstring, `PreviewResponse`)
- Test: `backend/tests/test_report_preview.py`, `backend/tests/test_report_privacy.py`, `backend/tests/test_report_send.py`

**Interfaces:**
- Consumes: Tasks 1, 2, 4.
- Produces:
  - `POST /api/report/preview` accepts `attach` (boolean, optional). With `attach` true it builds `Attachment(facts=await diagnostics_facts.gather(), **excerpt)` through `attachment_scrubber()` and `log_excerpt.build_excerpt(get_logs_dir(), scrub)`.
  - When the scrubber is refused and `attach` is true, the answer is **200** with the report built **without** the attachment and `attachment: "unavailable"`; the person's own text is still scrubbed by `_scrub_report_text` as today (which refuses on its own narrower conditions with 503 `redaction_unavailable`, unchanged).
  - `PreviewResponse` gains `attachment: Literal["attached", "none", "unavailable"]` and `omitted: int` (the sum of the three `omitted` counts).
  - Log line `report_preview_built` gains `attachment`, `error_entries`, `trail_lines`, `crash_chars`, `omitted`.
  - `POST /api/report/send` is unchanged: it posts the kept bytes.

- [ ] **Step 1: Failing tests:**
  - `test_a_problem_preview_carries_the_attachment_by_default` — `attachment == "attached"`; the body has `diagnostics.facts.machine.app_version`.
  - `test_attach_false_builds_the_report_as_before` — no `diagnostics` key; `attachment == "none"`.
  - `test_an_attachment_that_cannot_be_scrubbed_is_left_out_and_said` — earlier archive folders unreadable: 200, `attachment == "unavailable"`, no `diagnostics` key, one `report_redaction_unavailable` line.
  - `test_the_preview_text_is_rendered_from_the_kept_bytes` — `text == render_text(previews.get(id))`.
  - `test_nothing_personal_reaches_the_kept_bytes` (privacy file) — user name, home path in three forms, nickname, a token and the archive folder planted in `debug.log`, `error.log`, `report_trail.log`, `crash.log` and in a tracker's `detail`; none occurs in the kept bytes or in `text`.
  - `test_send_posts_the_attachment_bytes_unchanged` (send file) — with a fake receiver, the posted bytes equal the kept bytes of a preview with an attachment.
- [ ] **Step 2: Run to see them fail. Step 3: Implement** (`_build_preview` stays blocking; gather the async facts in `preview_report` before the thread hop and pass them in). **Step 4: Run** the three files plus `backend/tests/test_report_api.py`, lint, mypy.
- [ ] **Step 5: Commit.** `feat(report): attach scrubbed diagnostics to the preview`

### Task 6: The receiver's handler accepts schema 2 and files the attachment

**Files:**
- Modify: `website/src/lib/report/validate.ts`, `website/src/lib/report/issue.ts`, `website/src/lib/report/README.md`
- Test: `website/tests/report/validate.test.ts`, `website/tests/report/issue.test.ts`, `website/tests/report/helpers.ts`

**Interfaces:**
- Consumes: the schema-2 body of Task 4.
- Produces:
  - `parseReport` accepts `schema` 1 (no `diagnostics`) and 2 (optional `diagnostics`). `diagnostics` must be an object with exactly `facts` (an object of JSON scalars and nested objects, at most 3 levels, at most 80 keys in all), `errors` and `trail` (arrays of strings), `crash` (a string) and `omitted` (an object with the three non-negative integers). Anything else is `'shape'`. Half surrogate pairs are refused in these strings too.
  - `Report` gains `diagnostics?: Diagnostics`.
  - `buildIssue` appends, when present, one collapsed block per part (`<details><summary>Recent errors (12, 3 left out)</summary>` … `</details>`), its content indented by four spaces through the existing `indented()` so nothing in it is read as Markdown, HTML or a mention. Title, labels and reference are unchanged. The issue body stays under GitHub's 65,536-character limit because the request is at most 49,152 bytes; assert it in a test with the largest accepted body.

- [ ] **Step 1: Failing tests:** `schema 2 without diagnostics is accepted`; `schema 2 with a whole attachment is accepted`; `an attachment with an unknown key, a number in errors, or facts nested too deep is refused`; `schema 3 is refused`; `the issue shows each part collapsed and indented`; `an attachment holding "</details>", "@someone" and a code fence cannot break out of its block` (the rendered body has exactly one `</details>` per part and no line of the attachment starts in column 0); `the largest accepted body gives an issue under 65,536 characters`.
- [ ] **Step 2: Run** `npm test` in `website/` to see them fail. **Step 3: Implement. Step 4: Run** `npm test`; `tests/static.test.ts` must still pass (no route is added). Update the README's request table (schema 1 or 2, the `diagnostics` key).
- [ ] **Step 5: Commit.** `feat(report): accept schema 2 and file the attachment in the issue`

### Task 7: The report dialog offers the attachment and shows all of it

**Files:**
- Modify: `frontend/src/core/modals/ReportIssueModal.tsx`, `reportApi.ts`, `reportDraft.ts`, the five files in `frontend/src/i18n/locales/`, `README.md` (the "Report a problem or idea" paragraph)
- Test: `frontend/src/core/modals/ReportIssueModal.test.tsx`, `frontend/src/i18n/reportFlow.test.ts`

**Interfaces:**
- Consumes: Task 5 (`attach` in the request; `attachment`, `omitted` in the answer).
- Produces:
  - `ReportDraft` gains `attach: boolean`; `readDraft` starts it `true`; choosing the kind `idea` sets it `false`, choosing `problem` sets it `true`, and a change made by hand afterwards is kept.
  - `ReportPreview` gains `attachment: 'attached' | 'none' | 'unavailable'` and `omitted: number`.
  - Step one: a checkbox `reportFlow.attach` ("Attach diagnostics") with the helper line `reportFlow.attachHint` under it.
  - Step two: the preview text as the backend rendered it (unchanged mechanism). Above it, one line by state: `reportFlow.attached`, `reportFlow.attachedOmitted` (with `{{count}}`), or `reportFlow.attachUnavailable`. The GitHub button's helper line gains `reportFlow.githubNoAttachment` when an attachment is present.
  - `reportFlow.nothingAdded` is rewritten and split: `reportFlow.nothingAdded` for a report without the attachment (as today) and `reportFlow.whatIsAdded` for one with it.
- Copy (English; the other four locales follow the same meaning and the house tone):
  - `attach`: "Attach diagnostics"
  - `attachHint`: "Adds details about this PC and SakaDesk's recent activity, so the problem can be looked into. You will see all of it on the next step."
  - `attached`: "Diagnostics are attached. Everything that would be sent is shown below."
  - `attachedOmitted`: "Diagnostics are attached. {{count, number}} older lines were left out to keep the report small."
  - `attachUnavailable`: "The diagnostics could not be prepared safely this time, so they are left out. The report can still be sent."
  - `githubNoAttachment`: "Posting on GitHub carries your text only; the diagnostics stay out of it."
  - `whatIsAdded`: "The diagnostics hold details about this PC, the sync state and recent errors. Sign-in details, message text, your nickname and your folder paths are taken out first."

- [ ] **Step 1: Failing tests:**
  - `attach is ticked for a problem and cleared for an idea, and a manual change is kept`.
  - `the preview request carries attach`.
  - `step two says the diagnostics are attached and shows the backend's text unchanged`.
  - `step two says how many lines were left out`.
  - `when the attachment is unavailable the person is told and can still send` — Send, Copy and Save stay enabled.
  - `the GitHub line says the diagnostics are not posted`.
  - `reportFlow.test.ts`: the new keys exist in five locales; no locale's `whatIsAdded` promises more than the English one (no "nothing personal" claim).
- [ ] **Step 2: Run to see them fail. Step 3: Implement. Step 4: Run** the two test files, `src/i18n`, `src/design`, `npx tsc --noEmit`, `npm run lint`. Rewrite the README paragraph so it names what the attachment holds and that it is shown first.
- [ ] **Step 5: Commit.** `feat(report): offer the diagnostics attachment and show it in full`

### Task 8: The Diagnostics screen shows the new facts, in the person's language

**Files:**
- Modify: `frontend/src/core/modals/DiagnosticsModal.tsx`, the five locale files, `frontend/src/shell/components/SettingsErrorToast.tsx`
- Test: `frontend/src/core/modals/DiagnosticsModal.test.tsx`, `frontend/src/shell/components/SettingsErrorToast.test.tsx`

**Interfaces:**
- Consumes: Task 3's answer (`machine`, `sync`, `crash`, `withheld`).
- Produces:
  - A "This PC" section (version, SDK, Windows, language, memory, processors, WebView2, scaling, free space) and a "Sync" section (first-sync status and live state per group, queue), each label from `diagnostics.*` keys. A "Last crash" section shows `crash` in a scrolling block, or `diagnostics.noCrash`.
  - Every string on the screen comes from the locale files, including the ones that are English literals today (`Copy JSON`, `Copied!`, section titles, error lines).
  - Copy awaits `navigator.clipboard.writeText` with a 5 s limit (same rule as `ReportIssueModal`'s `COPY_TIMEOUT_MS`; move that helper to one shared function both dialogs use) and shows `diagnostics.copyFailed` when it fails.
  - When `withheld` is set, the log and crash sections show `diagnostics.logsWithheld` instead of content.
  - `SettingsErrorToast`: the button's label becomes `common.reportProblem`, its prop `onDebug` is renamed `onReport`, and the one caller passes the handler that opens the report dialog instead of Diagnostics; `common.debug` is removed from the five locale files when nothing else uses it.

- [ ] **Step 1: Failing tests:** `shows the machine and sync facts`; `shows the crash tail, or says there is none`; `no English literal is left on the screen in ja` (render in `ja`; assert `Copy JSON`, `Copied!` and the English section titles are absent); `a failed copy says so`; `withheld logs are explained, not shown empty`; `the settings error toast offers "Report a problem" and opens the report dialog`.
- [ ] **Step 2: Run to see them fail. Step 3: Implement. Step 4: Run** the two files, `src/i18n`, `src/design`, `tsc`, lint.
- [ ] **Step 5: Commit.** `feat(diagnostics): show PC and sync facts and localise the screen`

### Task 9: Whole gate, changelog, then the Windows check

**Files:**
- Modify: `CHANGELOG.md`, `frontend/e2e/` (one spec), `.github/workflows/build.yml` only if the new spec is not picked up by the existing e2e job's list

- [ ] **Step 1: One e2e test**, `frontend/e2e/report-attachment.spec.ts`: open the report dialog through the app's existing "Report a problem or idea" entry (as `e2e/dialogs-app.spec.ts` does), write a text, go to step two, assert the attached line and that the preview shows the "This PC" facts heading; untick the attachment, go again, assert the facts are gone. Backend real, receiver absent (`can_send` false).
- [ ] **Step 2: Run everything.** Backend: `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy backend/`, `uv run pytest -q --ignore=tests/test_startup.py` (with `frontend/dist` moved away). Frontend: `npx vitest run` (with a timeout and a log file), `npx tsc --noEmit`, `npm run lint`, `npm run test:coverage`, `npm run build`, then the e2e specs. Website: `npm test`.
- [ ] **Step 3: CHANGELOG** under `[Unreleased]`: Added — "**A report can carry diagnostics.**" (what it holds, that it is shown first, that personal details are taken out); Changed — "**Diagnostics show more about this PC and the sync**" and "in your language"; Changed — the settings-error notice offers "Report a problem".
- [ ] **Step 4: Stop for the owner** before any push or pull request.
- [ ] **Step 5 (after the owner's yes): Windows check** on a verify build with the owner's real logs: open a preview with the attachment and search the text for the Windows user name, the home folder, a nickname and the archive folder (expected: none); check the crash section with a planted `crash.log`; check the report dialog and Diagnostics in `ja` and `zh-TW`.

---

## After this plan (not part of it)

**Plan 5 — the receiver's own deployment.** Move `website/src/lib/report/` into its own project that serves only `POST /api/report`, write the runbook (hosting project, GitHub App, private repository, secrets, firewall), then set `REPORT_RECEIVER_URL` so Send appears. It needs the owner's accounts and a separate yes; until then Copy, Save and GitHub keep working, and the attachment travels with Copy and Save.
