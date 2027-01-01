# Pre-launch 2 of 3 — Sync Engine and Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The backend knows, per group, whether its first sync is complete; an interrupted sync continues where it stopped; and a full disk, a lost connection, a missing Chrome or a failed login each come back to the screen under their own name.

**Architecture:** A new module `backend/services/first_sync.py` owns the "first sync complete" fact (stored in each service's `sync_metadata.json`) and is the only place that decides a service's status; `GET /api/sync/first-status` reports it. `SyncService.start_sync` gains a first step that finishes the downloads an earlier run still owed, marks a room's history as read as soon as it is on disk, and moves cursors forward after every media chunk, using the pysaka 0.5.3 primitives from plan 1. Small endpoints give the screen what it needs to be honest: free disk space, whether Chrome is installed, why a login failed, and a way to quit. The logging gaps are closed in the desktop entry and the API layer.

**Tech Stack:** Python 3.9+, FastAPI, pysaka 0.5.3, pywebview/WebView2, pytest (`asyncio_mode = "strict"`), `MagicMock`/`AsyncMock` fakes of the SDK.

**Spec:** `docs/superpowers/specs/2027-01-01-prelaunch-ux-readiness-design.md` (Parts 1–3, and the logging gaps of Part 4). Depends on plan 1 (`2027-01-01-prelaunch-1-sdk-053.md`) being **published**: CI runs `uv sync --no-sources`. Plan 3 (`2027-01-01-prelaunch-3-first-run.md`) consumes the endpoints defined here.

## Global Constraints

- Repo: `SakaDesk`, branch `feat/prelaunch-ux-readiness` (already holds the pysaka 0.5.2 pin fix and the spec).
- `uv` only. Backend gate, as CI runs it: `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy backend/`, `uv run pytest -q --ignore=tests/test_startup.py` (coverage floor 80 %).
- Move `frontend/dist` away before running the backend suite (one memories test fails when it exists) and rebuild it before any e2e run.
- Implementer agents edit files only. **The controller runs the tests and makes the commits**, through `uv run git commit`.
- Commit subjects: Conventional Commits, ≤ 72 characters, no trailing period. User-visible changes add a `CHANGELOG.md` entry under `[Unreleased]` written for end users (bold lead-in, ≤ 3 sentences, no code identifiers). Read `docs/DOC_FORMATS.md` first.
- `pathlib.Path`, `encoding="utf-8"`, no `print()`, no `time.sleep()`. No user-facing strings in the backend: it returns codes, the frontend owns the words.
- Every new decision, skip and failure path writes one structured log line: counts, ids, codes and error types only. Never a message text, a nickname, a link, the Windows user name or a profile path.
- One implementation per behaviour: the status of a service is decided only in `first_sync.py`; the media download loop is one function used by both the resume step and phase 3.
- Only the handle `xebjhm` may appear in anything public.
- Tests that pin reviewed behaviour change only with the owner's yes. The spec the owner approved on 2027-01-01 covers: removing what `/api/settings/fresh` decides, and marking a room's history before the media phase. Anything else that pins old behaviour: stop and report.
- The next app version is 0.6.3 or later; this plan does not bump it.
- Filesystem safety on this machine: never run a recursive search from `/` or under `/mnt/<drive>`; keep `find` inside the repo with `-xdev`.

## Review Focus

1. **The output folder is on a drive that is not plugged in** when the app starts: the answer is `folder_missing`, no sync starts, nothing is created at that path, and no service is stamped or un-stamped. Pinned in Task 2.
2. **An existing user upgrades while a sync of the old version had been interrupted, or with an unreadable `sync_metadata.json`:** the one-time recognition lets them in (`complete`) or reads `unknown`; it never locks an established archive. Pinned in Tasks 1 and 2.
3. **The app is killed in the media phase with 30,000 files queued:** the next run downloads what is left without reading any finished room's history again, and the progress starts at the number already saved. Pinned in Tasks 5 and 6.
4. **The saved owed-media list is useless** (links expired, or the file is damaged): the run falls back to reading history from the held cursors and completes; nothing is counted as unavailable. Pinned in Task 6.
5. **A room fails on every run** (its member list or a save): after the second full run with no new failures the group is marked complete with the number of rooms left out, so the gate cannot stay shut for ever. Pinned in Task 3.

---

### Task 1: The first-sync marker and the status of a service

**Files:**
- Create: `backend/services/first_sync.py`
- Test: `backend/tests/test_first_sync.py`

**Interfaces:**
- Produces:

```python
FirstSyncStatus = Literal["complete", "pending", "unknown", "folder_missing"]
MARKER_KEY = "first_sync_completed_at"        # in <output_dir>/<service display name>/sync_metadata.json
LEFT_OUT_KEY = "first_sync_left_out"          # {"gids": [int, ...], "runs": int}
OPENED_WITH_KEY = "first_sync_left_out_rooms" # int, written with the marker when rooms were left out

def service_status(output_dir: Path, service: str, *, root_seen: Optional[str]) -> FirstSyncStatus: ...
def left_out_rooms(output_dir: Path, service: str) -> int: ...
def record_run(metadata: dict[str, Any], left_out_gids: set[int], now_iso: str) -> bool: ...
def stamp_existing(output_dir: Path, now_iso: str) -> list[str]: ...
```

- `service_status`: `folder_missing` when `root_seen` equals `str(output_dir)` and `output_dir` does not exist (an `OSError` while checking counts as missing). Otherwise `pending` when the service folder or its metadata file does not exist; `unknown` when the file exists and cannot be read or is not a JSON object; `complete` when `MARKER_KEY` is a non-empty string; else `pending`. The path of a service's folder comes from the helper `SyncService` already uses (`sync_service.py:341`), not from a second copy of that rule.
- `record_run` is called by the sync at the end of a run that went through all phases; it edits `metadata` in place and returns whether the marker is set after it. No rooms left out: set `MARKER_KEY` (keep an earlier value), remove `LEFT_OUT_KEY`. Rooms left out and the marker already set: change nothing. Rooms left out, no marker: if `LEFT_OUT_KEY` exists and the new set is a non-empty subset of its `gids`, `runs += 1` with the new `gids`; else start at `{"gids": sorted, "runs": 1}`. When `runs >= 2`: set `MARKER_KEY` and `OPENED_WITH_KEY = len(gids)`.
- `stamp_existing` is the one-time recognition of installs older than the marker: for every service folder directly under `output_dir` whose metadata has a truthy `last_sync` or `last_partial_sync`, or whose `sync_state.json` holds any `room_*` entry with `history_scanned_at`, write `MARKER_KEY = now_iso` into its metadata (atomic write, other keys untouched). Returns the services stamped. Unreadable files are skipped with a log line.
- Log lines: `first_sync_marked service= left_out_rooms=`, `first_sync_left_out_run service= rooms= runs=`, `first_sync_existing_stamped services=<count>`, `first_sync_metadata_unreadable service= error_type=`.

**Amendments after the Task 1 review (binding; they replace the text above where they differ):**
- `OPENED_WITH_KEY` is the number of rooms left out **by the latest full run**, not the number the gate opened with. A run with no rooms left out removes it. A run with rooms left out while the marker is set writes `len(left_out_gids)`. (The screen says "N conversations are not saved yet"; a stale count would be untrue.)
- `record_run(metadata, left_out_gids, now_iso, *, service=None)`: `service` is only for the log lines.
- `stamp_existing(output_dir, now_iso) -> tuple[list[str], list[str]]`: the services stamped, and the services skipped because a file that exists could not be read (a locked or damaged file). The caller decides what a skip means (Task 2).

- [ ] **Step 1: Write the failing tests:**

```python
def test_status_of_each_state(tmp_path):
    assert service_status(tmp_path, "hinatazaka46", root_seen=None) == "pending"        # no folder
    # metadata without the marker                                   -> "pending"
    # metadata with first_sync_completed_at                          -> "complete"
    # metadata file holding "{"                                       -> "unknown"
    # root_seen == str(missing_dir), missing_dir absent               -> "folder_missing"
    # root_seen is None, dir absent (fresh install, default folder)   -> "pending"

def test_clean_run_sets_the_marker_once():
    meta = {}
    assert record_run(meta, set(), "2027-01-02T00:00:00+00:00") is True
    assert meta["first_sync_completed_at"] == "2027-01-02T00:00:00+00:00"
    record_run(meta, set(), "2027-02-01T00:00:00+00:00")
    assert meta["first_sync_completed_at"] == "2027-01-02T00:00:00+00:00"

def test_same_rooms_failing_twice_opens_with_a_count():
    meta = {}
    assert record_run(meta, {5, 9}, T1) is False and meta["first_sync_left_out"] == {"gids": [5, 9], "runs": 1}
    assert record_run(meta, {9}, T2) is True                       # subset: no new failure
    assert meta["first_sync_left_out_rooms"] == 1

def test_a_new_failing_room_starts_the_count_again():
    record_run(meta, {5}, T1); assert record_run(meta, {5, 9}, T2) is False
    assert meta["first_sync_left_out"]["runs"] == 1

def test_existing_install_is_stamped_from_any_old_signal(tmp_path):
    # a: last_sync; b: last_partial_sync only; c: sync_state.json with room_7.history_scanned_at only;
    # d: metadata with none of them; e: unreadable metadata
    assert sorted(stamp_existing(tmp_path, NOW)) == ["a", "b", "c"]
    # d and e files are byte-for-byte unchanged
```

- [ ] **Step 2: Run** `uv run pytest backend/tests/test_first_sync.py -q` — expected: FAIL (module missing).
- [ ] **Step 3: Implement** `backend/services/first_sync.py` as specified.
- [ ] **Step 4: Run** the same command — expected: PASS.
- [ ] **Step 5: Commit** — `feat(sync): record when a group's first sync is complete`

### Task 2: One-time recognition, the folder that was used, and the status endpoint

**Files:**
- Modify: `backend/services/settings_store.py` (defaults 46-73), `backend/api/settings.py` (`update_settings` 370-440; remove `check_fresh_install` 486-504 and `FreshCheckResponse` 181), `backend/main.py` (start-up), `backend/api/sync.py`, `backend/services/sync_service.py` (start of `start_sync`)
- Test: `backend/tests/test_first_sync_api.py` (new); delete the fresh-check tests in `backend/tests/test_settings_api_extended.py:387-453`

**Interfaces:**
- Consumes: Task 1.
- Settings keys (no defaults, absent means "never decided"): `first_sync_gate: 1` and `output_root_seen: str`.
- Produces: `async def recognise_existing_installs() -> str` in `first_sync.py`, run once at backend start-up before the start-up jobs. Returns and logs (`first_sync_gate_migration outcome=`) one of: `already` (key present), `fresh` (not configured: nothing written; the key is written by `update_settings` when the folder is first saved), `deferred` (configured, output folder not reachable: nothing written, tried again next start), `stamped` (configured and reachable: `stamp_existing`, then `output_root_seen = str(output_dir)` and `first_sync_gate = 1` in one `update_config`).
- `update_settings`: when a save sets `is_configured` for the first time, also write `first_sync_gate = 1`. `SyncService.start_sync`: once the output folder exists for the run, write `output_root_seen = str(output_dir)` if it differs.
- Produces `GET /api/sync/first-status`:

```json
{"configured": true,
 "folder_missing": false,
 "services": {"hinatazaka46": {"status": "pending", "left_out_rooms": 0}}}
```

`services` holds every service the auth layer knows (the same list `/api/auth/status` answers for). When not configured, every status is `pending` and `folder_missing` is false. When `folder_missing`, every status is `folder_missing`.
- Guard in `backend/api/sync.py` (`/start`, `/start-all`) and in the automatic sync trigger: when the status is `folder_missing`, no sync starts; the endpoints answer 409 `{"detail": "output folder missing", "code": "folder_missing"}` through `CodedHTTPException`, and the automatic trigger logs `sync_skipped reason=folder_missing`. The folder is not created.

**Amendment after the Task 1 review (binding):** `stamp_existing` returns `(stamped, skipped)`. When `skipped` is not empty, `recognise_existing_installs` keeps the stamps it wrote but does **not** write `first_sync_gate`: the outcome is `deferred` (log `first_sync_gate_migration outcome=deferred skipped=<count>`), and the next start tries again, so a file that was only locked for a moment cannot leave an established user reading `pending`. Test: `test_a_locked_metadata_file_defers_the_one_time_key`.

- [ ] **Step 1: Write the failing tests:**

```python
async def test_configured_install_with_an_old_archive_is_recognised_once(tmp_settings, tmp_path):
    # settings: is_configured true, output_dir = tmp_path, no first_sync_gate; service "a" has last_sync
    assert await recognise_existing_installs() == "stamped"
    assert service_status(tmp_path, "a", root_seen=str(tmp_path)) == "complete"
    assert (await load_config())["first_sync_gate"] == 1
    assert await recognise_existing_installs() == "already"

async def test_a_sync_in_progress_after_the_key_is_not_read_as_complete(tmp_settings, tmp_path):
    # first_sync_gate already 1; service "b" gets last_partial_sync and room_7.history_scanned_at
    assert await recognise_existing_installs() == "already"
    assert service_status(tmp_path, "b", root_seen=str(tmp_path)) == "pending"

async def test_unplugged_drive_defers_and_writes_nothing(tmp_settings):
    # output_dir points at a path that does not exist
    assert await recognise_existing_installs() == "deferred"
    assert "first_sync_gate" not in await load_config()

def test_first_folder_save_writes_the_gate_key(client): ...
def test_status_endpoint_shapes(client): ...                 # the JSON above, per state
def test_start_is_refused_while_the_folder_is_missing(client, tmp_path):
    r = client.post("/api/sync/start?service=hinatazaka46")
    assert r.status_code == 409 and r.json()["code"] == "folder_missing"
    assert not missing_dir.exists()
def test_fresh_endpoint_is_gone(client):
    assert client.get("/api/settings/fresh").status_code == 404
```

- [ ] **Step 2: Run** `uv run pytest backend/tests/test_first_sync_api.py -q` — expected: FAIL.
- [ ] **Step 3: Implement.** Use the settings-file fixture pattern of `backend/tests/test_settings_output_dir.py:32-47`.
- [ ] **Step 4: Run** `uv run pytest backend/tests/test_first_sync_api.py backend/tests/test_settings_api_extended.py backend/tests/test_sync_api.py tests/test_api_sync_endpoints.py tests/test_api_settings.py -q` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(sync): report first-sync status and a missing folder`

### Task 3: The sync writes the marker

**Files:**
- Modify: `backend/services/sync_service.py` (end-of-run block 2376-2410; the no-groups branch of phase 1)
- Test: `backend/tests/test_sync_outcome.py` (extend; reuse `_run_start_sync`, `_mock_sync_manager`, `_make_metadata`)

**Interfaces:**
- Consumes: `first_sync.record_run(metadata, left_out_gids, now_iso)`.
- The call sits next to where `last_sync` / `last_partial_sync` are set, before `save_metadata`. Files left out do not matter to it (owner decision 1); rooms do. The branch that ends a run early because the account has no groups also calls it with an empty set and saves.

**Amendments after the Task 1 review (binding):**
- Pass `service=self._service` (the service id the run is for) to `record_run`.
- **A damaged metadata file of an established archive must not end in `pending`.** Today `load_metadata` answers a default dict for an unreadable file and the end-of-run save replaces it; if that run left a room out, no marker would be written and an established user would be locked. When the stored `sync_metadata.json` existed at the start of the run and could not be read, the end-of-run block sets `MARKER_KEY` whatever was left out (log `first_sync_marked service= reason=metadata_unreadable`). Test: `test_unreadable_metadata_of_an_existing_archive_is_marked_complete`.

**Amendments after the Task 2 reviews (binding):**
- **A marker stamped on disk while this service is syncing must survive the sync's saves.** The sync loads the metadata into memory at the start of a run and saves it more than once (an early save, the end-of-run save); a recognition retry from a status call can stamp `MARKER_KEY` into the file in between, and a save from memory would remove it. Every `save_metadata` of a run keeps a `MARKER_KEY` that is on disk when the in-memory dict has none (one helper in `first_sync.py`, used by the save path; an unreadable file on disk changes nothing). Test: `test_a_marker_stamped_between_load_and_save_is_kept`.
- In `first_sync.py`'s status function: after the settings are read again, a configured install with a saved `output_dir` and no `first_sync_gate` answers `unknown` instead of `pending` (a folder change in progress). Test: `test_status_during_a_folder_change_is_never_pending`.
- `recognise_saved_folder`: check reachability again after stamping and write nothing when the folder is gone; an unreachable folder right after a newly accepted save is `deferred`, not settled. Test: `test_a_folder_that_vanishes_during_recognition_is_not_settled`.
- The retry and `already` log lines are written at debug level when nothing changed.
- `start_sync` now begins with the folder guard and the recognition retry (Task 2); the marker work of this task goes after them and does not move them.

- [ ] **Step 1: Write the failing tests:** `test_clean_first_run_sets_the_marker`, `test_files_left_out_still_set_the_marker` (`failed[0] > 0`, no room left out), `test_room_left_out_does_not_set_it_on_the_first_run`, `test_second_run_with_the_same_room_left_out_sets_it` (two `_run_start_sync` calls; assert `first_sync_left_out_rooms == 1`), `test_account_without_groups_sets_it`, `test_cancelled_run_sets_nothing`, `test_session_expired_run_sets_nothing`. Each asserts on the metadata passed to `save_metadata`.
- [ ] **Step 2: Run** `uv run pytest backend/tests/test_sync_outcome.py -q` — expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `uv run pytest backend/tests/test_sync_outcome.py backend/tests/test_sync_service_core.py backend/tests/test_first_sync_smoke.py -q` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(sync): mark the first sync complete at the end of a run`

### Task 4: Require pysaka 0.5.3 and stop a sync on a full disk

**Files:**
- Modify: `pyproject.toml:10` (`"pysaka==0.5.3"`), `uv.lock`, `tests/test_release_hygiene.py:300-311` (assertion and its docstring: add why 0.5.3 is needed)
- Modify: `backend/services/sync_coordinator.py` (`failure_code` 76-112), `backend/services/sync_service.py` (the `except` blocks around a room's sync and the media chunks)
- Test: `backend/tests/test_service_failure_codes.py`, `backend/tests/test_sync_outcome.py`

**Interfaces:**
- Consumes: `pysaka.StorageFullError` (plan 1, Task 1).
- `failure_code(StorageFullError(...))` returns `"storage"` with or without a cause. In `start_sync`, a `StorageFullError` from a room's sync or from `process_media_queue` is not treated as "this room is left out": it ends the run (`progress.error("storage", code="storage")`), and neither `last_sync` nor `last_partial_sync` nor the marker is written.

**Amendment after plan 1 (what pysaka 0.5.3 really does):** `StorageFullError` now also comes out of `backfill_past_messages`, `sync_letters`, `_save_media_metadata`, the direct `update_sync_state` calls in `sync_service.py`, `MediaCursorTracker.settle`, `save_owed_media` and `reconcile_member_media`. Every `except Exception` in `start_sync` that today logs and leaves a room out (around the room sync, the past-messages backfill and the letters sync) lets `StorageFullError` through, so the run ends with the `storage` code from any of them; add `test_full_disk_in_the_backfill_stops_the_run` and `test_full_disk_in_the_letters_sync_stops_the_run`. The Verify job already fails through its own handler: assert its failure code is `storage` (`test_full_disk_in_verify_reports_storage`). The steps that are best-effort by design (`settle_media_run`, `finalize_deferred_media`, `mark_history_scanned`) keep their handlers.

- [ ] **Step 1: Confirm** pysaka 0.5.3 is on PyPI; then `uv lock --upgrade-package pysaka` and `uv sync`.
- [ ] **Step 2: Write the failing tests:** `test_storage_full_error_maps_to_storage`; `test_full_disk_in_a_room_stops_the_run_at_once` (the second room's `sync_member` is never awaited; the tracker's `error_code == "storage"`); `test_full_disk_in_the_media_phase_stops_after_that_chunk` (`process_media_queue.await_count == 1` of 3 chunks).
- [ ] **Step 3: Run** `uv run pytest backend/tests/test_service_failure_codes.py backend/tests/test_sync_outcome.py tests/test_release_hygiene.py -q` — expected: new tests FAIL, hygiene FAIL until the assertion is updated.
- [ ] **Step 4: Implement**, then run the same command — expected: PASS. Also `uv run python tooling/ci/check_locked_versions.py` — expected: exit 0.
- [ ] **Step 5: Commit** — `fix(sync): stop at once when the output drive is full`

### Task 5: Checkpoint a room's history and move cursors during the media phase

**Files:**
- Modify: `backend/services/sync_service.py` (scan gate 1400-1416, room completion 2012-2028, phase 3 loop 2310-2322, `_mark_scanned_rooms` call 2350)
- Test: `backend/tests/test_sync_resume.py` (new)

**Interfaces:**
- Consumes: `pysaka.MediaCursorTracker(manager, queue)` with `.settle(processed) -> dict[str, int]`; `SyncManager.save_owed_media(queue) -> bool`; `SyncManager.clear_owed_media()`; the existing `mark_history_scanned(gid)`.
- Produces: `async def _download_media(self, session, queue, *, on_item, media_run, tracker) -> None` — the chunk loop (50 items) of phase 3 moved into one method: per chunk `process_media_queue`, `_save_media_metadata`, then `tracker.settle(chunk)`. Task 6 calls the same method.
- **Early mark.** A room that was scanned in this run and for which `room_archive_complete` is true is marked with `mark_history_scanned(gid)` right there, in phase 2, **only if no member of the room had a cursor before this run started** (a true first read: every queued file holds its member's cursor, so nothing can be lost). A scanned room some of whose members already had a cursor keeps today's rule and is marked after phase 3. Record which rule applied: `logger.info("room_history_marked", group_id=..., when="after_history"|"after_media")`.
- **Owed list.** After each room finishes in phase 2, and once more after `_contained_media` at the start of phase 3, call `save_owed_media(media_queue)`. After phase 3 has run to its end, call `clear_owed_media()`. A `False` from the save is logged (`owed_media_save_failed`) and otherwise ignored.

**Amendments after plan 1 (binding; they replace the text above where they differ):**
- **Do this first: the room's fetch window must cover every author.** Today the window (`since_timestamps`, near `sync_service.py:1695`) is built from the listed members' cursors only, while the extra authors of the room (graduated members, the official account) are synced from the same prefetched rows. `sync_member` computes a member's new cursor only from the rows it is handed, so the window must start at or before the cursor of **every** member synced from it. Build the minimum over all of them (use `manager.get_last_ts` for the extra authors, found before the fetch from the room's stored state). Without this, releasing the listed members' cursors would let an extra author's held media fall out of the window. Test: `test_window_starts_at_an_extra_authors_held_cursor` (listed member's cursor at T9, extra author's held at T1 → `get_messages` is called with `since_ts` no later than T1 minus the existing overlap).
- **The tracker** is built once per run, from the whole media queue, after the last `sync_member` of phase 2 and after `_contained_media` (never before a `sync_member`). `_download_media` takes `tracker: Optional[MediaCursorTracker]`; per chunk the order is `process_media_queue` → `_save_media_metadata` (the metadata must be written before the settle) → `tracker.settle(chunk)`. After `settle_media_run` at the end of phase 3, call `tracker.settle(media_queue)` once more: a file that answered 403 is given up only by `settle_media_run`, and only that last settle releases its cursor. Test: `test_final_settle_runs_after_settle_media_run`.
- **The owed list.** `save_owed_media(queue)` replaces the saved list, so it is always given the whole queue built so far. `save_owed_media` and `load_owed_media` do file-system work per entry: call them through `asyncio.to_thread`. `StorageFullError` from either ends the run (Task 4).

- [ ] **Step 1: Write the failing tests** (fakes as in `test_sync_service_core.py`; the manager mock records calls in order):

```python
async def test_first_read_room_is_marked_before_the_media_phase():
    # room 7: no cursors before the run, archive complete
    assert order.index("mark_history_scanned:7") < order.index("process_media_queue")

async def test_room_with_earlier_cursors_is_marked_only_after_the_media_phase():
    assert order.index("mark_history_scanned:8") > order.index("process_media_queue")

async def test_incomplete_room_is_not_marked_at_all(): ...

async def test_cursors_are_settled_after_every_chunk():
    # 120 queued items -> 3 chunks
    assert [len(c.args[0]) for c in tracker.settle.call_args_list] == [50, 50, 20]

async def test_owed_list_is_saved_per_room_and_cleared_at_the_end():
    assert manager.save_owed_media.call_count == rooms + 1
    assert order[-1] != "save_owed_media" and "clear_owed_media" in order

async def test_run_killed_in_the_media_phase_keeps_the_owed_list():
    # process_media_queue raises CancelledError on the second chunk
    manager.clear_owed_media.assert_not_called()

async def test_second_run_after_a_kill_reads_no_finished_room_again():
    # run 1 is cancelled in phase 3 after both rooms were marked; run 2 runs to the end
    # with history_scanned True. Count get_messages calls that have since_ts=None in run 2.
    assert full_reads_in_run_2 == 0
```

- [ ] **Step 2: Run** `uv run pytest backend/tests/test_sync_resume.py -q` — expected: FAIL.
- [ ] **Step 3: Implement.** Update the comment at 2015-2018 and the one above `_mark_scanned_rooms` so they describe both rules.
- [ ] **Step 4: Run** `uv run pytest backend/tests/test_sync_resume.py backend/tests/test_sync_service_core.py backend/tests/test_sync_outcome.py backend/tests/test_first_sync_smoke.py backend/tests/test_force_resync_metadata.py -q` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(sync): keep finished rooms when a sync is interrupted`

### Task 6: Finish owed downloads first, and show progress from where it stopped

**Files:**
- Modify: `backend/api/progress.py` (`_ETA_PHASES` :25, `get_status` 259-282, a setter), `backend/services/sync_service.py` (between phase 1 and phase 2)
- Test: `backend/tests/test_sync_resume.py`, `backend/tests/test_progress.py`

**Interfaces:**
- Consumes: `SyncManager.load_owed_media() -> {"items", "total", "saved", "expired", "refused"}`; `_download_media` (Task 5); `MediaRun`, `settle_media_run`.
- Progress: new phase `("resuming", "Finishing Earlier Downloads", 1, total, "files")`; `"resuming"` joins `_ETA_PHASES`. New status key `resumed: int` (files of this phase that were already on disk when it started; `0` otherwise), set by `SyncProgress.set_resumed(n: int)`, reset by `start_phase`.
- Behaviour: after phase 1, `loaded = manager.load_owed_media()`. When `loaded["items"]` is not empty: pass them through `_contained_media`, `start_phase("resuming", ..., total=loaded["total"])`, `set_resumed(loaded["saved"])`, `set_completed(loaded["saved"])`, then `_download_media(...)` with its own `MediaRun` and tracker, then `settle_media_run`. Failures here are not counted into the run's `failed` figure (phase 2 queues those files again). Then phase 2 runs as usual: rooms whose cursors were released now need a single page. Log `owed_media_resumed total= saved= expired= refused= downloaded= failed=`.

**Amendments after plan 1 (binding; they replace the text above where they differ):**
- `load_owed_media()` returns `{"items", "expired_items", "total", "saved", "expired", "refused", "complete"}`. `expired_items` are still owed (their link is past) and are not downloaded here. `complete` is False when the list may not name every file that holds a cursor.
- Order after phase 1: `loaded = await asyncio.to_thread(manager.load_owed_media)`. When `loaded["items"]` is not empty: `_contained_media`, the `resuming` phase, `_download_media(...)` with **its own `MediaRun` that is never passed to `settle_media_run`** (a stale link answers 403; counting it toward "given up" would be wrong) and with a tracker built as `MediaCursorTracker(manager, loaded["items"] + loaded["expired_items"])` **only when `loaded["complete"]` is True**, else `tracker=None` (the cursors stay held and phase 2 reads those stretches again). Then, in every case where a list file existed, `manager.clear_owed_media()` **before the first `sync_member` of phase 2**; a run that ends inside the resuming phase (cancelled, connection lost, full drive) does not clear it.
- The log line becomes `owed_media_resumed total= saved= expired= refused= complete= downloaded= failed=`.
- Tests added or changed: `test_incomplete_list_downloads_without_a_tracker` (`complete` False → `MediaCursorTracker` not built for the resuming phase, items still downloaded); `test_expired_items_are_given_to_the_tracker_and_not_downloaded`; `test_owed_list_is_cleared_before_the_first_room_is_read` (`order.index("clear_owed_media") < order.index("sync_member")`); `test_owed_run_is_not_settled_toward_given_up` (the `MediaRun` given to the resuming download is not the one passed to `settle_media_run`). In `test_dead_links_fall_back_to_the_history_read` the `settle_media_run` assertion is about phase 3's own run.

- [ ] **Step 1: Write the failing tests:**

```python
async def test_owed_files_are_downloaded_before_any_history_is_read():
    assert order.index("process_media_queue") < order.index("get_messages")

async def test_progress_starts_at_what_was_already_saved():
    # loaded: total 100, saved 60, 40 items
    assert statuses[0]["phase"] == "resuming" and statuses[0]["total"] == 100
    assert statuses[0]["completed"] == 60 and statuses[0]["resumed"] == 60

async def test_no_owed_list_means_no_resuming_phase(): ...

async def test_dead_links_fall_back_to_the_history_read():
    # every owed item fails; phase 2 queues the same files again and phase 3 fetches them
    assert final["state"] == "complete" and final["failed"] == 0
    manager.settle_media_run.assert_called()

def test_resuming_phase_has_an_eta_and_resumed_resets_on_the_next_phase(): ...   # test_progress.py
```

- [ ] **Step 2: Run** `uv run pytest backend/tests/test_sync_resume.py backend/tests/test_progress.py -q` — expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command plus `backend/tests/test_sync_api.py` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(sync): resume owed downloads before reading history`

### Task 7: Pause the media phase when the connection is gone

**Files:**
- Modify: `backend/services/sync_service.py` (`_download_media`), `backend/services/sync_coordinator.py` (`failure_code`)
- Test: `backend/tests/test_sync_resume.py`, `backend/tests/test_service_failure_codes.py`

**Interfaces:**
- Produces: `class MediaConnectionLost(Exception)` in `sync_service.py`; `failure_code` maps it to `"network"`. Constant `MEDIA_LOST_CHUNK_MIN = 10`.
- Rule, checked after each chunk in `_download_media`: the chunk had at least `MEDIA_LOST_CHUNK_MIN` items, none succeeded, and `len(media_run.held)` did not grow during the chunk (so the failures were not refusals by the server). Then raise `MediaConnectionLost`: the run ends with the `network` code, the owed list is kept (not cleared), and the marker is not written. Log `media_connection_lost chunk_items= processed= remaining=`.

- [ ] **Step 1: Write the failing tests:** `test_a_chunk_with_no_success_ends_the_run_as_network` (3 chunks queued, `process_media_queue.await_count == 1`, `error_code == "network"`, `clear_owed_media` not called); `test_a_chunk_of_refusals_does_not_count_as_a_lost_connection` (held grows by 50: the run goes on); `test_a_small_failed_chunk_does_not_count` (9 items); `test_one_success_in_the_chunk_keeps_the_run_going`.
- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `uv run pytest backend/tests/test_sync_resume.py backend/tests/test_service_failure_codes.py -q` — expected: PASS.
- [ ] **Step 5: Commit** — `fix(sync): stop the media phase when the connection is lost`

### Task 8: Blog backup keeps its list between runs

**Files:**
- Modify: `backend/services/blog_service.py` (`AUTO_CHECK_PAUSE` :111, `AUTO_CHECK_KEY` :749, `_checked_recently` 1338-1349, `save_blog_index` 2459, the loop that lists each member's posts)
- Test: the existing blog service test file that covers `_checked_recently` (extend)

**Interfaces:**
- Constant `INDEX_SAVE_EVERY_MEMBERS = 5`: while the list of posts is being built, `save_blog_index(service, index, merge=True)` is called after every fifth member and at the end, so a stopped run keeps the members already listed.
- New index key `last_run_finished: bool`. It is written `False` when a listing run starts and `True` when it ends normally. `_checked_recently` returns `False` when the key is `False`, whatever `last_auto_check` says: a run that did not finish is not held back for 30 minutes. An index without the key behaves as today.

- [ ] **Step 1: Read** `_checked_recently`, the callers of `save_blog_index` and the listing loop; name the loop's function in the commit body.
- [ ] **Step 2: Write the failing tests:** `test_list_is_saved_every_five_members` (12 members → 3 saves: after 5, after 10, at the end); `test_members_listed_before_a_stop_are_not_listed_again` (second run asks the blog source only for members 6–12); `test_unfinished_run_is_not_held_for_thirty_minutes`; `test_finished_run_is_still_held`; `test_index_without_the_key_behaves_as_before`.
- [ ] **Step 3: Run** the blog service tests — expected: new tests FAIL.
- [ ] **Step 4: Implement**, run again — expected: PASS.
- [ ] **Step 5: Commit** — `fix(blogs): keep the post list of a backup that was stopped`

### Task 9: Free space on the output drive

**Files:**
- Modify: `backend/api/settings.py`, `backend/services/sync_service.py` (start of `start_sync`)
- Test: `backend/tests/test_settings_output_dir.py` (extend)

**Interfaces:**
- Produces `GET /api/settings/free-space?path=<folder>` → `{"path": str, "free_bytes": int | null, "total_bytes": int | null, "low": bool}`. `path` is optional (default: the saved or default output folder) and must pass the same acceptance as a folder to be saved (`_accept_output_dir`), else 400 with that function's code. The figure is `shutil.disk_usage` of the nearest existing ancestor; any `OSError` gives `null`, `null`, `low: false`. `low` is `free_bytes < LOW_FREE_BYTES`, with `LOW_FREE_BYTES = 2 * 1024**3`. It warns only; nothing refuses a folder or a sync because of it.
- `start_sync` logs once per run: `sync_free_space free_gb=<int> low=<bool>` (or `free_gb=None`).

- [ ] **Step 1: Write the failing tests:** `test_free_space_of_the_saved_folder`, `test_folder_that_does_not_exist_yet_uses_its_nearest_parent`, `test_unreadable_drive_answers_null_and_not_low`, `test_path_that_was_not_granted_is_refused`, `test_low_is_true_under_two_gib` (patch `shutil.disk_usage`).
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `feat(settings): report free space on the output drive`

### Task 10: Chrome check before login, and why a login failed

**Files:**
- Modify: `backend/services/auth_service.py` (`_is_chrome_missing` 101-105, `login_with_browser` 870-960), `backend/api/auth.py` (login route 49-115)
- Test: `backend/tests/test_auth_api.py`, `backend/tests/test_auth_service.py`

**Interfaces:**
- Produces: `def chrome_installed() -> Optional[bool]` in `auth_service.py`. Windows: true when `chrome.exe` exists under `Google\Chrome\Application` in `%PROGRAMFILES%`, `%PROGRAMFILES(X86)%` or `%LOCALAPPDATA%`, or the registry value `SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe` (HKLM, then HKCU) names an existing file. Other systems: `shutil.which("google-chrome") or shutil.which("google-chrome-stable")`. Any exception: `None` (unknown: the screen does not warn). Logs `chrome_check result=present|missing|unknown`.
- Produces `GET /api/auth/browser` → `{"chrome": true | false | null}`.
- Consumes: `BrowserAuth.login(..., on_failure=...)` (plan 1, Task 6). `login_with_browser` passes a callback and keeps the reason; the login route answers a failed login with 401 `{"detail": "Login failed", "code": "login_closed" | "login_timeout" | "login_offline" | "login_failed"}` through `CodedHTTPException`. `chrome_not_found` (503) and `login_cancelled` (409) stay as they are.

- [ ] **Step 1: Write the failing tests:** `test_browser_endpoint_reports_each_state`; `test_chrome_found_in_program_files` / `..._through_the_registry` / `test_check_that_raises_is_unknown` (patch `os.environ`, `Path.exists`, `winreg` via `sys.modules`); `test_login_answers_with_the_reason` parametrised over `closed`, `timeout`, `offline`, `error` → codes above (patch `backend.services.auth_service.BrowserAuth` so its `login` calls `on_failure` and returns `None`).
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** `uv run pytest backend/tests/test_auth_api.py backend/tests/test_auth_service.py -q` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(auth): check for Chrome and name why a login failed`

### Task 11: Quit from a screen that has no menu

**Files:**
- Create: `backend/services/app_control.py`; Modify: `backend/api/settings.py` or a new `backend/api/app.py` mounted in `backend/main.py`; `desktop.py` (where `make_quit_handler` 682-706 is wired to the tray)
- Test: `backend/tests/test_app_control.py`, `tests/test_desktop_lifecycle.py`

**Interfaces:**
- Produces: `register_quit(handler: Callable[[], None]) -> None`, `request_quit() -> bool` (false when nothing is registered; the handler runs on a worker thread, never inside the request).
- Produces `POST /api/app/quit` → 202 `{"status": "quitting"}`, or 503 `{"code": "quit_unavailable"}` when no handler is registered (browser dev mode). `desktop.py` registers the same handler the tray's Quit uses. Logs `app_quit_requested origin=api`.

- [ ] **Step 1: Write the failing tests:** `test_quit_runs_the_registered_handler_once`, `test_quit_without_a_handler_answers_503`, `test_desktop_registers_the_tray_quit_handler`.
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `feat(app): let a screen without the menu quit the app`

### Task 12: Logging gaps in the backend and the shell

**Files:**
- Modify: `desktop.py` (imports at :92 and :119, `main()` 1647-1871, window creation :1698), `desktop_runtime.py` (`record_crash` 346-362), `backend/main.py` (after logging setup 17-47; exception handlers near :681), `backend/api/errors.py`
- Test: `tests/test_desktop_failures.py`, `tests/test_desktop_start.py`, `backend/tests/test_private_log_lines.py`, a new `backend/tests/test_unhandled_request.py`

**Interfaces:**
- **Start-up line**, once, right after logging is configured: `app_start_info app_version= sdk_version= os= os_build= locale= ram_gb= cpu_count= frozen=`. `sdk_version` from `importlib.metadata.version("pysaka")`; RAM through `ctypes` `GlobalMemoryStatusEx` on Windows, else `None`. A second line once the window exists: `webview_info webview2_version= scale_percent=` (`None` when not readable). No user name, no path.
- **Uncaught errors:** `install_excepthooks(logs_dir: Callable[[], Path]) -> None` in `desktop_runtime.py` sets `sys.excepthook` and `threading.excepthook` to call `record_crash` (then the previous hook) and enables `faulthandler` into `<logs>/crash.log` (append, file kept open). Called first thing in `main()`.
- **Import inside the crash handler:** `from backend.main import app` and `import webview` move inside the `try` of `main()` (lazy import through one function `_load_backend()`), so an import-time failure is written to `crash.log` and shows the error dialog.
- **Unhandled request errors:** a generic handler registered with `app.add_exception_handler(Exception, ...)` logs `unhandled_request_error method= route=<route template, not the raw path> error_type= origin=` with the traceback through the existing scrubbed path, and answers 500 `{"detail": "Internal Server Error", "code": "internal"}`.
- **WebView2 process failure:** in the same place `nav_guard.install` hooks the native control, subscribe `CoreWebView2.ProcessFailed` and log `webview_process_failed kind=<ProcessFailedKind name> exit_code=`. Guarded: any failure to subscribe logs `webview_process_hook_unavailable error_type=` and changes nothing else.

- [ ] **Step 1: Write the failing tests:** `test_start_up_line_names_versions_and_machine` (assert the keys, and that no value contains the home directory or `getpass.getuser()`); `test_thread_exception_reaches_crash_log`; `test_import_failure_of_the_backend_reaches_crash_log_and_the_dialog`; `test_unhandled_request_error_logs_the_route_template` (a test route `/boom/{name}` raising: log has `route="/boom/{name}"`, not the value); `test_process_failed_is_logged` (fake native control exposing the event); `test_hook_failure_is_logged_and_start_up_goes_on`.
- [ ] **Step 2: Run** `uv run pytest tests/test_desktop_failures.py tests/test_desktop_start.py backend/tests/test_unhandled_request.py backend/tests/test_private_log_lines.py -q` — expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command plus `tests/test_desktop_runtime.py tests/test_desktop_lifecycle.py` — expected: PASS.
- [ ] **Step 5: Commit** — `feat(logging): record start-up facts and uncaught failures`

### Task 13: Client-log events for the first-run screens

**Files:**
- Modify: `backend/api/client_log.py` (`ClientEvent` 26-135, `ALLOWED_FIELDS` 137-187, `WARNING_EVENTS` 188-205)
- Test: `backend/tests/test_client_log_api.py`

**Interfaces:**
- New events (plan 3 sends them): `first_sync_gate` (fields `state`: `locked|opened|folder_missing|unknown`, `services`: int, `reason`: slug), `sync_stall` (`phase`: slug, `seconds`: int), `gate_action` (`action`: `retry|sign_in|sign_out|report|quit|change_folder`), `js_error` and `js_rejection` (`name`: slug of the error's class name, `script`: slug of the script file's base name (not `source`: that name is taken by the log call itself), `line`: int, `col`: int), `chrome_preflight` (`result`: `present|missing|unknown`), `login_failure` (`reason`: `closed|timeout|offline|failed|chrome_not_found`). `sync_stall`, `js_error`, `js_rejection` join `WARNING_EVENTS`. Add any field key above that `ALLOWED_FIELDS` lacks.

- [ ] **Step 1: Write the failing tests:** each event is accepted with its fields (204) and logged at the stated level; `js_error` with a `message` field is rejected (422), since free text is not allowed.
- [ ] **Step 2: Run** — expected: FAIL. **Step 3: Implement. Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `feat(logging): accept first-run events from the screen`

### Task 14: Whole backend gate

- [ ] **Step 1:** Move `frontend/dist` away if present. Run `uv run ruff check . && uv run ruff format --check . && uv run mypy backend/ && uv run pytest -q --ignore=tests/test_startup.py --cov=backend --cov-fail-under=80` — expected: all PASS.
- [ ] **Step 2:** Add the `CHANGELOG.md` entries under `[Unreleased]` (Fixed: an interrupted sync continues where it stopped; a full drive and a lost connection are named; Added: nothing user-visible beyond plan 3). Commit — `docs(changelog): note the sync resume and failure fixes`.
