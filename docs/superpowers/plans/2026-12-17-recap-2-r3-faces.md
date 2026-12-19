# Recap 2.0 — R3: faces (backend + packaging) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fill in what R1 left as `null`: find faces in the recap's photo and video pools, tell whether a face is her, and use that to choose and crop the hero, cover, month and poster photos and the cover video. Also keep near-black and near-blank photos out of the picks, and ship the face stack inside the Windows installer. The recap must still build end to end, within the spec's 12 s, when faces are off or broken.

**Architecture:** A new package `backend/services/memories/faces/` has one job per module. `model_files` names, locates and pins the two ONNX files. `detector` is the only module that imports OpenCV, lazily, behind the `FaceEngine` seam. `store` holds the derived tables in `memories_index.db`. `identity` is numpy-only maths: background, reference, per-photo and per-video verdicts. `worker` is one daemon thread with a priority queue, modelled on `media_pregen`. `feed` decides when the worker is fed. `selfcheck` proves the bundle works. The recap modules gain little: `recap_photos` gets the mode-aware thresholds, the brightness floor, the text overlap and the video pick. `recap_inputs` gets the pool jobs and attaches the store's faces to the pool. `recap.py` gets the 12 s wait, the `faces` state and the cache token. `recap_slides_*` get the fractional face box and the cover video.

**Tech Stack:** Python 3.12, `opencv-python-headless` (`>=4.14,<5`), `numpy`, Pillow (already a dependency), SQLite (`memories_index.db`), structlog, pytest + pytest-asyncio + time-machine, PyInstaller 6.13 + Inno Setup (unchanged).

**Spec:** `docs/superpowers/specs/2026-12-17-recap-2-design.md` (approved 2026-12-17). § numbers refer to it: §6 faces, §7 which slide uses which pick, §9 payload, §10 architecture and packaging, §12 logging, §13 verification, §14 item 3, §15 decision 8. Where this plan and the spec disagree, the spec wins. Fix the plan, or update the spec in the same commit when this plan refines it (each such edit is named in its task).

**Format models:** `2026-12-17-recap-2-r1-text-period.md` and `…-r2-stage-slides.md` (same header, constraints and task shape).

## Global Constraints

- `uv` only: `uv add …`, `uv run pytest …`, `uv run ruff …`, `uv run python -m mypy backend/`. Never `pip`, never bare `python` / `pytest`.
- **WSL filesystem safety (mandatory):** never run `find /` or any recursive search or scan (`find`, `bfs`, `grep -r`, `rg`, `fd`, `du`, `ls -R`, `tree`, `**` globs) that starts at `/` or under `/mnt/c` or another `/mnt/<drive>`. Search only inside this worktree (`/home/xtorker/repos/Project-Saka/SakaDesk-recap2`), with `-xdev` on `find` and `timeout 60` on anything that could run long. Locate a Python package with `uv pip show -f <pkg>` or under `.venv/lib/python*/site-packages/`. Read a file on `/mnt/c` only by its exact known path, and only in the controller steps that name it.
- Work only in this worktree. Never `cd` to another checkout. Never bare `git stash`, never `git checkout` / `git reset` of other people's work. Stage files by name.
- **Rule-based only** (§1.2): the two models only find faces and compare them. They never produce text and never decide what a slide says. Every threshold is a named constant with a unit test.
- **Hermetic tests:** unit tests never load the real ONNX models and never read a real photo or video. Detection and embedding sit behind `detector.FaceEngine`; tests use `backend/tests/faces_fakes.py` (Task 2), synthetic numpy arrays, and tiny images or clips generated in `tmp_path` (Pillow, `cv2.VideoWriter` with MJPG). Only `backend/tests/test_faces_integration.py` runs the real models, and it is skipped when `model_files.problem()` is not `None`. No real member data, names, nickname or message text anywhere in the repository: tests, fixtures, comments, commit messages. Use invented data only (the existing test archive names are invented).
- **Faces off must work:** a missing model, an OpenCV import error, a failed load or an unreadable file leaves a breadcrumb, and the recap falls back to quality-only picks with `faces: "unavailable"` (or skips that one file). `build_member_recap` never waits more than `recap.FACE_WAIT_S` (12 s, counted from the request's start).
- **Privacy:** embeddings and face boxes never appear in a log, an API other than the §9 `face` box, or a file outside `memories_index.db`. Logs carry ids, codes, counts, scores, milliseconds and seconds only (structlog, events `faces.*` and `recap.*`). No `print()`.
- File I/O through `pathlib.Path`; text files with `encoding="utf-8"`. Async hygiene: no `time.sleep` in async code; SQLite, decoding and model work run in worker threads (`asyncio.to_thread` or the face thread), never on the event loop.
- **Rules ratchet:** every commit that changes a rule module (the list in `backend/tests/test_memories_recap_rules_version.py`, which gains `faces/identity.py` in Task 4) raises `recap.RULES_VERSION` by one. Then run the ratchet test and pin the `PINNED = (N, '…')` pair it prints. `PAYLOAD_VERSION` stays 7: every field R3 fills (`face`, `is_her`, `faces`, `cover.video`) is already in the v7 contract, and the frontend type already reads `face` as fractions of the picture.
- New modules are covered line for line (`--cov=… --cov-report=term-missing`, no missed line). `uv run ruff check backend scripts tooling`, `uv run ruff format --check backend scripts tooling` and `uv run python -m mypy backend/` are clean before each commit.
- Commits follow `docs/DOC_FORMATS.md`: Conventional Commits, imperative subject, whole line ≤ 72 characters, no trailing period. They end with the `Co-Authored-By:` line from the implementer's attribution reminder. Commit with `uv run git commit` (a bare `git commit` fails because pre-commit is not on PATH), and stage files by name.
- **Zero drift:** docstrings match the code. When a task changes what the spec, `docs/DEVELOPMENT.md` or a code comment describes, that file changes in the same commit.

## Porting source

The thresholds and algorithms of §6 were validated with review scripts that live outside the repository. They are on the verify machine at `C:\D\saka-verify\tools\wr\{faces,who,who_eval,vid_report,bench_face}.py`. Git-ignored copies of `who.py`, `who_report.py`, `vid_report.py`, `faces.py` and `build_preview2.py` are in this worktree under `.superpowers/recap2-prototype/`. Port **logic** only, never paths, names or data. The pieces used here:

| Piece | Prototype | Here |
|---|---|---|
| detection on a 320 px long side, rows scaled back by `/k` | `who.py faces_in` | `detector.OpenCVEngine._faces` |
| counted face (score ≥ 0.75, area ≥ 1.2 %) | `who_report.ok_faces` | `detector.is_counted` |
| background `μ` over every counted face | `who_report.background` | `identity.background` |
| reference: 0.6-quantile seed, five rounds keeping ≥ 0.3 quantile, solo faces when ≥ 5 | `who_report.reference` | `identity.reference`, `identity.identity_for` |
| per photo: main face sim, her-box when the best face passes | `who_report.per_photo`, `build_preview2.load_photos` | `identity.face_info` |
| fully inside the frame (2 % tolerance) | `build_preview2.load_photos` | `identity.INSIDE_TOLERANCE` |
| video sampling (2 fps, first 12 s, largest face) | `who.py scan_video` | `detector.OpenCVEngine._sample` |
| non-ASCII path fallback for `VideoCapture` (copy, then open) | `who.py scan_video` | `detector.OpenCVEngine._open` |
| clip vote, longest run, size / solo factors, score | `vid_report.analyse`, `score` | `identity.video_verdict` |
| text-over-face share on the landscape hero | `build_preview2.hero_layout`, `face_x` | `recap_photos.text_overlap` |

## Decisions taken for this wave

1. **Frontend is not in R3.** §14 assigns R3 "faces (backend + packaging)", and no wave names the three frontend pieces that consume R3's data: the §6.5 "choosing photos" stage on the entry screen, playing `cover.video` on the cover, and the `sentence` slide placing the text on the side away from her face (R2 "never flips"). R3 only updates the stale comments that say "null until the faces wave". The three pieces are listed under Open points with a proposed owner.
2. **Face boxes:** the store keeps boxes in pixels of the EXIF-oriented full-size image (as the prototype did). `FaceInfo` boxes stay in pixels (R1's `quality` is unchanged). `photo_json` serves `face` as **fractions of the picture**, rounded to four places, which is what `frontend/src/features/memories/recap/api.ts` (`RecapFaceBox`) and `objpos.ts` already expect. `face` is `null` when the size is unknown. When a store row exists, `Photo.w` / `h` come from it (oriented pixels) instead of R1's header read, so the box and the size always share one frame.
3. **Photos are decoded with Pillow** (`ImageOps.exif_transpose`, unicode paths, the decompression-bomb guard) and handed to OpenCV as BGR arrays. Videos go through `cv2.VideoCapture`.
4. **Brightness floor (controller's real-data finding):** the detector stores the mean and standard deviation of the Rec. 601 luma of the 320 px detection image (0–255) with every photo row. A photo is **dim** when `luma_mean < LUMA_MEAN_MIN` (40.0: near-black, e.g. a night sky) or `luma_std < LUMA_STD_MIN` (18.0: near-blank, e.g. a plain wall or a flat title card). A dim photo is dropped from every candidate list (hero, cover, poster, month best, letter polaroid) whenever a candidate that is not dim exists. It costs nothing extra: the numbers come with the store row. A photo without a store row is never dim. A photo with no person (a plush toy) already loses to any photo with a counted face: the face terms of §6.3 add at least about 10 points, and Task 5 pins this with a test.
5. **Identity population:** `μ` comes from every counted face in the store (all services, all years), and centred mode needs ≥ 3 rooms with ≥ 20 counted faces each (§6.2). Her reference comes from her **pool** rows of this recap, as in the validated prototype.
6. **Worker lifecycle:** the thread starts with the app (behind the same env gate as `media_pregen`), but it loads the models only when the first job arrives. Outside the season, nobody opening a recap means no 145 MB. Once loaded, the models stay loaded for the session.
7. **Pause rule:** a job at `P_PICK` or `P_RECAP` (the fan is waiting on it) yields only to `shutdown`. Background jobs yield to every reason of `media_pregen.default_is_busy` except `budget_full`, which is about the thumbnail cache.
8. **Cache token:** `recap._data_hash` folds `faces-off`, or `<MODEL_ID>:<store generation>`. The generation goes up with every store write. So a recap cached while the worker was still filling other members' pools is rebuilt once later. That is correct, and costs about 1 s.
9. **Unreadable and missing files:** an unreadable file is stored as an unreadable row (`w = h = 0`), so it counts as analysed and is not retried until it changes. A pool file that does not exist on disk is never waited for. Neither keeps a payload `partial`.
10. **Models live in `models/` at the repository root** (git-ignored `*.onnx`, a committed `models/README.md`). They are fetched by `scripts/fetch_models.py` from the OpenCV model zoo at a pinned commit and verified against pinned SHA-256 values held in one place (`faces/model_files.py`). The spec chose fetch-at-build (§10, §15.8). The engine re-checks both hashes before it loads, so a damaged file means `unavailable`, not a crash.

## Controller amendments (2026-12-17, after reviewing the draft)

Each item is binding and is repeated in the dispatch of the task it touches.

1. **Models are created from memory, never from a path (Task 2).** Probe on Windows with `opencv-python-headless` 4.14.0: `FaceDetectorYN.create(path, …)` and `FaceRecognizerSF.create(path, …)` both fail when the path has a non-ASCII character, and the installer is per user (`{autopf}` with `PrivilegesRequired=lowest`), so a Windows account with a Japanese or Chinese name would never get faces. Creating both from a `uint8` buffer works (`create("onnx", buffer, empty, …)`). `detector._yunet` / `_sface` read the bytes with `Path.read_bytes()` (Python opens any path). Tests: a fake `cv2` records the `create` arguments and the test asserts `"onnx"` plus a buffer equal to the file's bytes and no `str` path; the integration test loads the real models from a copy under a folder named with non-ASCII characters. Task 9's self-check and Task 10 also run `--self-check-faces` once from a copy of the installed app under a non-ASCII folder. Spec §6.1 / §10 say so.
2. **Videos (Task 2).** Same probe: `cv2.VideoCapture` opens a file under a non-ASCII folder with its default (FFmpeg) backend on 4.14.0; only the MSMF backend fails. So the copy to `faces_tmp` is a rare fallback, kept as written. `cv2.imread` / `cv2.imwrite` do fail on such paths: never use them with a path (photos go through Pillow, as planned).
3. **Idle unload (Task 6).** The tray app runs all day, so the worker drops the engine after `IDLE_UNLOAD_S = 600.0` seconds without a job (breadcrumb `faces.state state="idle_unloaded"`); the next job loads it again. Test with an injected clock or a tiny timeout.
4. **Hermetic guard (Task 2).** Add the guard test of Open point 13: no test module other than `test_faces_integration.py` constructs `OpenCVEngine(` without `make_detector=`.
5. **Brightness thresholds are set from real data (done 2026-12-17; the measurements stay in the controller's ledger, not in the repository).** Measured on the real photo pools: the near-black pictures that today's build really picked lie far below a mean luma of 40, and the flat title card it picked lies just under a standard deviation of 18, while no photo that is clearly her has a deviation that low. So `LUMA_MEAN_MIN = 40.0` stays and `LUMA_STD_MIN` becomes **18.0**. A dim photo that is clearly her is not exempt: such photos are rare, and a dim photo is only dropped when another candidate exists. Task 10 re-checks the picks, not the constants.
6. **Notices (Task 9).** `THIRD_PARTY_NOTICES.md` is installed next to the exe; the installer shows no extra page. The audit of the other bundled dependencies goes on the 0.5.0 release list (R5).
7. **CI (Task 9).** The backend test job caches `models/*.onnx` with `actions/cache`, keyed on `hashFiles('backend/services/memories/faces/model_files.py')`, and fetches only on a miss.
8. **Accepted as drafted:** urgent jobs run during a sync (Open point 10); the store-wide cache token (9); one row per video with packed frames, spec sentence updated in Task 7 (14); EXIF handling (7); the prototype differences (6), with 6(b) checked in Task 10.
9. **Frontend follow-up = wave R3b, between Task 9 and Task 10** (own short plan): the "choosing photos" stage on the entry screen, `cover.video` playback, and the `sentence` slide putting its text on the side away from her face. Task 10's real-data pass then sees all three.
10. **The hero's landscape test is the slide's (Task 5; found while planning R3b).** `_hero_score` gives the landscape bonus and the text-overlap penalty to any photo with `w > h`, but the closing slide fills the stage only from `w ≥ 1.15 h` (`isLandscape` in `frontend/src/features/memories/recap/slides/kit/objpos.ts`) and draws a photo between the two as a portrait, where the text never covers her. Task 5 therefore adds `HERO_FILL_RATIO = 1.15` and `_fills_stage(p: Photo) -> bool` (`w` and `h` known and `w >= HERO_FILL_RATIO * h`) to `recap_photos.py`, and `_hero_score` applies `+ 1.5 − 10 × text_overlap(p)` only when `_fills_stage(p)`. `_is_landscape` and `_is_portrait` keep their other uses. Tests: a 1100 × 1000 photo with a face under the right text zone scores exactly `base_score + nearness`; a 1150 × 1000 one gets the bonus and the penalty; an unknown size gets neither. Spec §6.3's hero sentence gains "(landscape: wide enough to fill the stage, `w ≥ 1.15 h`)". It rides on Task 5's own `RULES_VERSION` bump. The R3b plan pins the same number on the frontend side (its amendment 2).

## File structure

| File | Responsibility |
|---|---|
| `backend/services/memories/faces/__init__.py` (new) | package docstring only |
| `backend/services/memories/faces/model_files.py` (new) | model names, zoo URLs, pinned SHA-256, licences, `model_dir()`, `problem()` (stdlib only) |
| `backend/services/memories/faces/detector.py` (new) | `FaceEngine` seam, `OpenCVEngine` (the only `cv2` importer, lazy), image read, luma, counted rule, video sampling, `MODEL_ID` |
| `backend/services/memories/faces/store.py` (new) | `photo_faces`, `video_faces`, `face_meta` tables; pack / unpack; freshness; rows; generation; all embeddings (memoised) |
| `backend/services/memories/faces/identity.py` (new, rule module) | background, centred / raw mode, her reference, `face_info`, `video_verdict` (numpy only) |
| `backend/services/memories/faces/worker.py` (new) | `FaceJob`, priority queue, pause, thread, `wait_for`, snapshot, module API |
| `backend/services/memories/faces/feed.py` (new) | when to feed: after sync, at start-up in season, per recap member; one photo for the R4 picker |
| `backend/services/memories/faces/selfcheck.py` (new) | `--self-check-faces`: bundled models load, a photo and an MP4 go through the engine |
| `backend/services/memories/recap_photos.py` (modify) | `FaceInfo` mode thresholds and luma, `is_dim` / `lit`, `text_overlap`, `Video` / `pick_video` |
| `backend/services/memories/recap_slides_base.py`, `recap_slides_year.py`, `recap_slides_fan.py`, `recap_slides.py` (modify) | fractional `face`, mode-aware `is_her`, `SlideInputs.videos`, cover video, letter photo floor, hero text overlap |
| `backend/services/memories/recap_inputs.py` (modify) | `pool_photos`, `pool_videos`, `period_items`, `face_jobs`, `face_jobs_for`, `FaceData`, `attach_faces`; `build_inputs(faces_model=…)` |
| `backend/services/memories/recap.py` (modify) | `FACE_WAIT_S`, the wait, the `faces` state, the cache token, breadcrumbs |
| `backend/services/memories/people.py` (modify) | public `media_rel(media_file)` (the rule `media_file_for` already applies) |
| `backend/main.py`, `backend/services/sync_service.py` (modify) | start / stop the worker; feed after a sync and at start-up |
| `desktop.py` (modify) | `--self-check-faces` before the heavy imports |
| `scripts/fetch_models.py` (new) | download + verify (`--check`: verify only) |
| `models/README.md` (new), `.gitignore` (modify) | where the models come from; `models/*.onnx` ignored |
| `THIRD_PARTY_NOTICES.md` (new) | OpenCV (and its bundled FFmpeg), numpy, YuNet, SFace licence texts |
| `tooling/build_windows.spec`, `tooling/windows/build_windows.py`, `tooling/windows/setup.iss`, `.github/workflows/build.yml` (modify) | collect `cv2` / `numpy`, bundle models + notices, fetch before building, bundle gate, self-check, CI fetch |
| `pyproject.toml`, `uv.lock` (modify via `uv add`) | the two dependencies |
| Tests (new): `backend/tests/faces_fakes.py`, `test_faces_model_files.py`, `test_faces_detector.py`, `test_faces_integration.py`, `test_faces_store.py`, `test_faces_identity.py`, `test_faces_worker.py`, `test_faces_feed.py`, `test_faces_selfcheck.py` | |
| Tests (modify): `backend/tests/test_memories_recap_photos.py`, `test_memories_recap_slides.py`, `test_memories_recap.py`, `test_memories_recap_rules_version.py`, `test_sync_memories_refresh.py`, `tests/test_release_hygiene.py`, `tests/test_desktop_lifecycle.py` | |
| `frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json` (regenerated), `api.ts`, `slides/Cover.tsx`, `slides/kit/objpos.ts` (comments only) | contract case `faces_ready`; no "until the faces wave" left |
| Docs: the spec (§6.3, §6.5, §9 Semantics, §10), `docs/DEVELOPMENT.md` | zero drift |

Task order: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10, a chain. The picks keep working after every task. Tasks 1–3 and 6 add code that nothing calls yet. Tasks 4–5 change scoring only when face data exists, which it never does before Task 7. Task 7 switches the recap on, but only when a worker runs, and Task 8 starts the worker. Task 9 is packaging. Task 10 closes the wave.

---

### Task 1: Dependencies, model files and the fetch script

**Files:**
- Modify (through `uv add`): `pyproject.toml`, `uv.lock`
- Create: `backend/services/memories/faces/__init__.py`, `backend/services/memories/faces/model_files.py`, `scripts/fetch_models.py`, `models/README.md`, `THIRD_PARTY_NOTICES.md`
- Modify: `.gitignore`, `docs/DEVELOPMENT.md` (Quick Start), the spec §10 *Packaging* paragraph
- Test: `backend/tests/test_faces_model_files.py`

**Interfaces:**
- Consumes: nothing.
- Produces (`model_files.py`, stdlib only):

```python
YUNET_FILE = "face_detection_yunet_2023mar.onnx"
SFACE_FILE = "face_recognition_sface_2021dec.onnx"
ZOO_COMMIT: str                     # 40-hex commit of github.com/opencv/opencv_zoo (Step 1)
FOLDERS: dict[str, str]             # file -> zoo folder under models/
SHA256: dict[str, str]              # file -> 64-hex digest of the validated file (Step 1)
LICENCES: dict[str, str]            # file -> SPDX id ("MIT", "Apache-2.0")
BUNDLE_DIR = "models"
def url(name: str) -> str
def model_dir() -> Path             # frozen: <_MEIPASS>/models; source: <repo>/models
def sha256_of(path: Path) -> str
def problem(directory: Path | None = None) -> str | None   # "model_missing" | "model_hash" | None
```

- Produces (`scripts/fetch_models.py`): `main(argv: list[str] | None = None, *, opener=urllib.request.urlopen) -> int`. Arguments: `--check` (verify only, no network) and `--dest DIR` (default `model_files.model_dir()`). It exits 0 when both files are present and match.

- [x] **Step 1 (controller, done 2026-12-17): the two files are pinned.** The validated copies on the verify machine hash to the values below, and the OpenCV model zoo serves exactly these bytes (Git LFS oid and size) at the pinned commit:

| | value |
|---|---|
| `ZOO_COMMIT` | `48b10fa505aeb51fbd127fc60a5c660040e823b7` (`opencv/opencv_zoo` `main` on 2026-12-17) |
| YuNet `face_detection_yunet_2023mar.onnx` | sha256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`, 232,589 bytes, MIT |
| SFace `face_recognition_sface_2021dec.onnx` | sha256 `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79`, 38,696,353 bytes, Apache-2.0 |

`https://github.com/opencv/opencv_zoo/raw/<commit>/models/<folder>/<file>` redirects to `media.githubusercontent.com` (checked: HTTP 206 on a range request). The licence texts for `THIRD_PARTY_NOTICES.md` are the `LICENSE` files of the two zoo folders at that commit (`https://raw.githubusercontent.com/opencv/opencv_zoo/<commit>/models/<folder>/LICENSE`): fetch them with `curl` into the notices file verbatim. The thresholds of §6 were validated on `opencv-python-headless` **4.14.0** (numpy 2.5.5), so the dependency floor is `>=4.14,<5` (the spec's `>=4.10` becomes `>=4.14` in this task's spec edit: the in-memory model loading of Task 2 was verified on 4.14.0 only).

- [ ] **Step 2: Add the dependencies.**

```bash
uv add "opencv-python-headless>=4.14,<5" numpy
uv run python -c "import cv2, numpy; print(cv2.__version__, numpy.__version__)"
```

Expected: both import, and OpenCV is 4.x. Record the two versions in the commit body.

- [ ] **Step 3: Write the failing tests** (`backend/tests/test_faces_model_files.py`):

```python
"""Model file pins and the fetch script (spec §10): hermetic, no network."""

from __future__ import annotations

import hashlib
import importlib.util
import io
import sys
from pathlib import Path
from types import ModuleType

import pytest

from backend.services.memories.faces import model_files as mf

ROOT = Path(__file__).resolve().parents[2]
YUNET_BYTES = b"invented yunet bytes"
SFACE_BYTES = b"invented sface bytes"


def _fetch() -> ModuleType:
    path = ROOT / "scripts" / "fetch_models.py"
    spec = importlib.util.spec_from_file_location("fetch_models", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def pins(monkeypatch):
    monkeypatch.setattr(
        mf,
        "SHA256",
        {
            mf.YUNET_FILE: hashlib.sha256(YUNET_BYTES).hexdigest(),
            mf.SFACE_FILE: hashlib.sha256(SFACE_BYTES).hexdigest(),
        },
    )


class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def _opener(blobs: dict[str, bytes]):
    def opener(url: str, timeout: float):
        assert timeout > 0
        return _Resp(blobs[url])

    return opener


def test_pins_are_complete_and_well_formed():
    assert set(mf.SHA256) == set(mf.FOLDERS) == set(mf.LICENCES) == {
        mf.YUNET_FILE,
        mf.SFACE_FILE,
    }
    assert all(len(v) == 64 and int(v, 16) >= 0 for v in mf.SHA256.values())
    assert len(mf.ZOO_COMMIT) == 40 and int(mf.ZOO_COMMIT, 16) >= 0
    assert mf.LICENCES == {mf.YUNET_FILE: "MIT", mf.SFACE_FILE: "Apache-2.0"}
    assert mf.url(mf.YUNET_FILE) == (
        "https://github.com/opencv/opencv_zoo/raw/"
        f"{mf.ZOO_COMMIT}/models/face_detection_yunet/{mf.YUNET_FILE}"
    )


def test_model_dir_source_and_frozen(monkeypatch, tmp_path):
    assert mf.model_dir() == ROOT / "models"
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert mf.model_dir() == tmp_path / "models"


def test_problem_reports_missing_then_hash_then_none(tmp_path, pins):
    assert mf.problem(tmp_path) == "model_missing"
    (tmp_path / mf.YUNET_FILE).write_bytes(YUNET_BYTES)
    (tmp_path / mf.SFACE_FILE).write_bytes(b"tampered")
    assert mf.problem(tmp_path) == "model_hash"
    (tmp_path / mf.SFACE_FILE).write_bytes(SFACE_BYTES)
    assert mf.problem(tmp_path) is None


def test_fetch_downloads_verifies_and_checks(tmp_path, pins):
    fetch = _fetch()
    blobs = {mf.url(mf.YUNET_FILE): YUNET_BYTES, mf.url(mf.SFACE_FILE): SFACE_BYTES}
    assert fetch.main(["--dest", str(tmp_path)], opener=_opener(blobs)) == 0
    assert (tmp_path / mf.YUNET_FILE).read_bytes() == YUNET_BYTES
    assert fetch.main(["--check", "--dest", str(tmp_path)], opener=None) == 0
    # present and right: nothing is downloaded again
    assert fetch.main(["--dest", str(tmp_path)], opener=_opener({})) == 0


def test_fetch_refuses_wrong_bytes_and_leaves_nothing(tmp_path, pins):
    fetch = _fetch()
    blobs = {mf.url(mf.YUNET_FILE): b"wrong", mf.url(mf.SFACE_FILE): SFACE_BYTES}
    assert fetch.main(["--dest", str(tmp_path)], opener=_opener(blobs)) == 1
    assert not (tmp_path / mf.YUNET_FILE).exists()
    assert not list(tmp_path.glob("*.part"))
    assert fetch.main(["--check", "--dest", str(tmp_path)], opener=None) == 1


def test_fetch_replaces_a_damaged_file(tmp_path, pins):
    fetch = _fetch()
    (tmp_path / mf.YUNET_FILE).write_bytes(b"damaged")
    (tmp_path / mf.SFACE_FILE).write_bytes(SFACE_BYTES)
    blobs = {mf.url(mf.YUNET_FILE): YUNET_BYTES}
    assert fetch.main(["--dest", str(tmp_path)], opener=_opener(blobs)) == 0
    assert mf.problem(tmp_path) is None


def test_onnx_files_are_ignored_by_git():
    text = (ROOT / ".gitignore").read_text(encoding="utf-8")
    assert "models/*.onnx" in text.splitlines()
```

- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_faces_model_files.py`. Expect `ModuleNotFoundError: … faces`.

- [ ] **Step 5: Implement.** `backend/services/memories/faces/__init__.py`:

```python
"""Faces for the year recap (spec §6): models, detector, store, identity, worker."""
```

`backend/services/memories/faces/model_files.py`. Fill the two digests and the commit from Step 1. These are the only literals that come from outside this plan.

```python
"""The two face model files (spec §6.1, §10): names, sources, pinned hashes, place.

The models are not committed. ``scripts/fetch_models.py`` downloads them
from the OpenCV model zoo at :data:`ZOO_COMMIT` into :func:`model_dir` and
checks :data:`SHA256` (the digests of the files the thresholds of §6 were
validated with). The Windows build bundles that folder as ``models``
(``tooling/build_windows.spec``). The detector calls :func:`problem` before
loading, so a missing or damaged file makes faces ``unavailable`` instead
of failing later. Standard library only: the fetch script, the build script
and the PyInstaller spec load this file by path.
"""

from __future__ import annotations

import hashlib
import sys
from pathlib import Path

YUNET_FILE = "face_detection_yunet_2023mar.onnx"
SFACE_FILE = "face_recognition_sface_2021dec.onnx"
ZOO_COMMIT = "48b10fa505aeb51fbd127fc60a5c660040e823b7"
FOLDERS = {
    YUNET_FILE: "face_detection_yunet",
    SFACE_FILE: "face_recognition_sface",
}
SHA256 = {
    YUNET_FILE: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    SFACE_FILE: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
}
LICENCES = {YUNET_FILE: "MIT", SFACE_FILE: "Apache-2.0"}
BUNDLE_DIR = "models"
_ZOO_URL = "https://github.com/opencv/opencv_zoo/raw/{commit}/models/{folder}/{name}"


def url(name: str) -> str:
    """Download URL of one model file at the pinned zoo commit."""
    return _ZOO_URL.format(commit=ZOO_COMMIT, folder=FOLDERS[name], name=name)


def model_dir() -> Path:
    """``<_MEIPASS>/models`` in the frozen app, else ``<repository>/models``."""
    base = getattr(sys, "_MEIPASS", None)
    if base:
        return Path(base) / BUNDLE_DIR
    return Path(__file__).resolve().parents[4] / BUNDLE_DIR


def sha256_of(path: Path) -> str:
    """SHA-256 of a file, read in 1 MiB chunks."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def problem(directory: Path | None = None) -> str | None:
    """``model_missing`` or ``model_hash`` for the first bad file, else ``None``."""
    d = directory if directory is not None else model_dir()
    for name, want in SHA256.items():
        path = d / name
        if not path.is_file():
            return "model_missing"
        if sha256_of(path) != want:
            return "model_hash"
    return None
```

The two `<…>` strings above are not placeholders for the implementer to invent. They are the Step 1 values, and the test of Step 3 fails until real 40-hex and 64-hex values are in place.

`scripts/fetch_models.py`:

```python
"""Download the face models into ``models/`` and verify their pinned SHA-256 (spec §10).

    uv run python scripts/fetch_models.py           fetch what is missing or wrong, verify
    uv run python scripts/fetch_models.py --check   verify only, no network

Exit 0 when both files are present and match ``model_files.SHA256``, else 1.
A download is written to ``<name>.part`` and renamed only after its hash
matches, so a broken download never leaves a file that looks complete.
"""

from __future__ import annotations

import argparse
import logging
import sys
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.services.memories.faces import model_files as mf  # noqa: E402

log = logging.getLogger("fetch_models")
TIMEOUT_S = 120.0


def _fetch(name: str, dest: Path, opener: Callable[..., Any]) -> bool:
    target = dest / name
    part = dest / (name + ".part")
    with opener(mf.url(name), timeout=TIMEOUT_S) as resp, part.open("wb") as out:
        while chunk := resp.read(1 << 20):
            out.write(chunk)
    if mf.sha256_of(part) != mf.SHA256[name]:
        part.unlink()
        log.error("%s: downloaded bytes do not match the pinned SHA-256", name)
        return False
    part.replace(target)
    log.info("%s: fetched and verified", name)
    return True


def main(
    argv: list[str] | None = None,
    *,
    opener: Callable[..., Any] | None = urllib.request.urlopen,
) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="verify only")
    parser.add_argument("--dest", type=Path, default=None)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    dest: Path = args.dest if args.dest is not None else mf.model_dir()
    dest.mkdir(parents=True, exist_ok=True)
    ok = True
    for name, want in mf.SHA256.items():
        path = dest / name
        if path.is_file() and mf.sha256_of(path) == want:
            continue
        if args.check or opener is None:
            log.error("%s: missing or not the pinned file", name)
            ok = False
            continue
        ok = _fetch(name, dest, opener) and ok
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
```

`.gitignore`: add a line `models/*.onnx` (and `models/*.part`) under the "Distribution / packaging" block.

`models/README.md` (committed): what the two files are, the zoo commit, both SHA-256 values, the licences (YuNet MIT, SFace Apache-2.0), and one sentence each on how to fetch (`uv run python scripts/fetch_models.py`) and check (`… --check`). Add no other content.

`THIRD_PARTY_NOTICES.md` (committed): one section each for OpenCV (Apache-2.0; also the FFmpeg library that `opencv-python-headless` ships as `opencv_videoio_ffmpeg*.dll`, LGPL-2.1), numpy (BSD-3-Clause, plus the libraries its Windows wheel bundles), YuNet (MIT) and SFace (Apache-2.0). Each section holds the project URL and the **verbatim** licence text: copy it from the installed wheels' licence files (`uv pip show -f opencv-python-headless numpy` lists them under `.venv`) and from the zoo folders' `LICENSE` files the controller handed over in Step 1. Never write a licence text from memory.

`docs/DEVELOPMENT.md` Quick Start: after `uv sync`, add `uv run python scripts/fetch_models.py   # face models for the recap (once; ~39 MB, verified)` plus one sentence saying the app runs without them (recap faces `unavailable`) and that the integration test is skipped without them.

Spec §10 *Packaging*: name the source location (`models/` at the repository root, git-ignored `*.onnx`, `models/README.md`) and the notices file (`THIRD_PARTY_NOTICES.md`, installed next to the exe).

- [ ] **Step 6: Run** `uv run pytest -q backend/tests/test_faces_model_files.py`. Expect 7 passed. Run `uv run python scripts/fetch_models.py` once (it downloads into `models/`), then `uv run python scripts/fetch_models.py --check` and expect exit 0. Check `git status --short models` shows only `models/README.md`. Run ruff and mypy.
- [ ] **Step 7: Commit** `build(memories): add the face stack and its pinned model files`

---

### Task 2: `faces/detector.py` — the engine seam and OpenCV engine

**Files:**
- Create: `backend/services/memories/faces/detector.py`, `backend/tests/faces_fakes.py`
- Test: `backend/tests/test_faces_detector.py`, `backend/tests/test_faces_integration.py`

**Interfaces:**
- Consumes: `model_files.problem`, `model_files.model_dir`, `model_files.YUNET_FILE`, `model_files.SFACE_FILE`, `platform.get_app_data_dir`.
- Produces:

```python
Box = tuple[float, float, float, float]          # x, y, w, h in pixels of the oriented full image
DETECT_SIDE = 320; SCORE_THRESHOLD = 0.6; NMS_THRESHOLD = 0.3; TOP_K = 50
COUNT_SCORE = 0.75; COUNT_AREA = 0.012; EMBED_DIM = 128
VIDEO_SECONDS = 12.0; VIDEO_PER_SECOND = 2; FALLBACK_FPS = 30.0
MODEL_ID = "yunet2023mar+sface2021dec:320:0.6:0.3:50:0.75:0.012:v1"

class FacesUnavailable(Exception): reason: str      # "import_error" | "model_missing" | "model_hash" | "load_failed"

@dataclass(frozen=True) class DetectedFace: box: Box; score: float; emb: np.ndarray   # (128,) float32, unit length
@dataclass(frozen=True) class PhotoFaces: w: int; h: int; luma_mean: float; luma_std: float; faces: tuple[DetectedFace, ...]
@dataclass(frozen=True) class VideoFrame: t: float; n: int; face: DetectedFace | None   # face = the largest counted face
@dataclass(frozen=True) class VideoFaces: w: int; h: int; fps: float; frames: tuple[VideoFrame, ...]

class FaceEngine(Protocol):
    model_id: str
    def load(self) -> None: ...                                  # raises FacesUnavailable
    def analyse_photo(self, path: Path) -> PhotoFaces | None: ... # None: unreadable
    def analyse_video(self, path: Path) -> VideoFaces | None: ... # None: unreadable

def scale_for(w: int, h: int) -> float
def is_counted(score: float, bw: float, bh: float, w: int, h: int) -> bool
def luma(bgr: np.ndarray) -> tuple[float, float]            # Rec. 601 mean, std on 0–255
def read_image(path: Path) -> np.ndarray | None             # BGR uint8, EXIF orientation applied

class OpenCVEngine:
    model_id = MODEL_ID
    def __init__(self, model_dir: Path | None = None, *, make_detector=…, make_recognizer=…,
                 check_files: bool = True, tmp_dir: Path | None = None) -> None
```

- `backend/tests/faces_fakes.py` produces `unit_vec(seed, *, near=None, noise=0.0) -> np.ndarray`, `face_at(x, y, w, h, *, emb, score=0.9) -> DetectedFace`, `photo_result(*, w=1200, h=800, faces=(), luma=(120.0, 50.0)) -> PhotoFaces`, `video_result(frames, *, w=400, h=400, fps=30.0) -> VideoFaces`, `FakeEngine`, `yrow(x, y, w, h, score) -> list[float]`, `FakeYuNet`, `FakeSFace`. Later tasks import these.

- [ ] **Step 1: Write the shared fakes** (`backend/tests/faces_fakes.py`):

```python
"""Hermetic stand-ins for the face models: no ONNX file, no real photo, no real face."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from backend.services.memories.faces.detector import (
    EMBED_DIM,
    DetectedFace,
    FacesUnavailable,
    PhotoFaces,
    VideoFaces,
    VideoFrame,
)


def unit_vec(
    seed: int, *, near: np.ndarray | None = None, noise: float = 0.0
) -> np.ndarray:
    """A unit 128-vector: random by ``seed``, or ``near`` plus seeded noise."""
    rng = np.random.default_rng(seed)
    v = rng.normal(size=EMBED_DIM) if near is None else near + noise * rng.normal(size=EMBED_DIM)
    return (v / np.linalg.norm(v)).astype(np.float32)


def face_at(x: float, y: float, w: float, h: float, *, emb: np.ndarray, score: float = 0.9) -> DetectedFace:
    return DetectedFace((float(x), float(y), float(w), float(h)), score, emb)


def photo_result(
    *,
    w: int = 1200,
    h: int = 800,
    faces: Sequence[DetectedFace] = (),
    luma: tuple[float, float] = (120.0, 50.0),
) -> PhotoFaces:
    return PhotoFaces(w, h, luma[0], luma[1], tuple(faces))


def video_result(
    frames: Sequence[VideoFrame], *, w: int = 400, h: int = 400, fps: float = 30.0
) -> VideoFaces:
    return VideoFaces(w, h, fps, tuple(frames))


@dataclass
class FakeEngine:
    """A ``FaceEngine`` answering from tables keyed by file name (default: no face)."""

    photos: dict[str, PhotoFaces | None] = field(default_factory=dict)
    videos: dict[str, VideoFaces | None] = field(default_factory=dict)
    fail_load: str | None = None
    raise_on: set[str] = field(default_factory=set)
    model_id: str = "fake-model:1"
    seen: list[str] = field(default_factory=list)
    loads: int = 0

    def load(self) -> None:
        self.loads += 1
        if self.fail_load is not None:
            raise FacesUnavailable(self.fail_load)

    def analyse_photo(self, path: Path) -> PhotoFaces | None:
        self.seen.append(path.name)
        if path.name in self.raise_on:
            raise RuntimeError("invented failure")
        return self.photos.get(path.name, photo_result())

    def analyse_video(self, path: Path) -> VideoFaces | None:
        self.seen.append(path.name)
        if path.name in self.raise_on:
            raise RuntimeError("invented failure")
        return self.videos.get(path.name)


def yrow(x: float, y: float, w: float, h: float, score: float) -> list[float]:
    """One YuNet output row: box, ten landmark coordinates, score."""
    return [x, y, w, h, *([0.0] * 10), score]


class FakeYuNet:
    """Stands in for ``cv2.FaceDetectorYN``: returns fixed rows (small-image pixels)."""

    def __init__(self, rows: Sequence[Sequence[float]] | None) -> None:
        self.rows = rows
        self.sizes: list[tuple[int, int]] = []

    def setInputSize(self, size: tuple[int, int]) -> None:  # noqa: N802 - OpenCV's name
        self.sizes.append(size)

    def detect(self, img: np.ndarray) -> tuple[int, np.ndarray | None]:
        if self.rows is None:
            return 1, None
        return 1, np.asarray(self.rows, dtype=np.float32)


class FakeSFace:
    """Stands in for ``cv2.FaceRecognizerSF``: the vector encodes the row's x."""

    def __init__(self, *, fail: bool = False, zero: bool = False) -> None:
        self.fail = fail
        self.zero = zero

    def alignCrop(self, img: np.ndarray, row: np.ndarray) -> np.ndarray:  # noqa: N802
        return np.asarray(row, dtype=np.float32)

    def feature(self, crop: np.ndarray) -> np.ndarray:
        import cv2

        if self.fail:
            raise cv2.error("invented crop failure")
        v = np.zeros((1, EMBED_DIM), np.float32)
        if not self.zero:
            v[0, 0] = float(crop[0]) + 1.0
            v[0, 1] = 1.0
        return v
```

- [ ] **Step 2: Write the failing tests** (`backend/tests/test_faces_detector.py`):

```python
"""Face detector (spec §6.1, §6.4) with fake models: real OpenCV, no ONNX file."""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image
from structlog.testing import capture_logs

from backend.services.memories.faces import detector
from backend.tests.faces_fakes import FakeSFace, FakeYuNet, yrow

PINNED = (
    "yunet2023mar+sface2021dec:320:0.6:0.3:50:0.75:0.012:v1",
    (320, 0.6, 0.3, 50, 0.75, 0.012, 128, 12.0, 2),
)


def engine(rows, rec=None, tmp=None) -> detector.OpenCVEngine:
    e = detector.OpenCVEngine(
        Path("/nonexistent-models"),
        make_detector=lambda cv, d: FakeYuNet(rows),
        make_recognizer=lambda cv, d: rec or FakeSFace(),
        check_files=False,
        tmp_dir=tmp,
    )
    e.load()
    return e


def jpeg(path: Path, size=(640, 480), colour=(100, 100, 100)) -> Path:
    Image.new("RGB", size, colour).save(path, quality=95)
    return path


def write_clip(path: Path, frames=30, fps=10.0, size=(64, 48)) -> Path:
    w = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), fps, size)
    assert w.isOpened()
    for i in range(frames):
        w.write(np.full((size[1], size[0], 3), (i * 7) % 255, np.uint8))
    w.release()
    return path


def test_model_id_is_pinned_with_its_parameters():
    params = (
        detector.DETECT_SIDE,
        detector.SCORE_THRESHOLD,
        detector.NMS_THRESHOLD,
        detector.TOP_K,
        detector.COUNT_SCORE,
        detector.COUNT_AREA,
        detector.EMBED_DIM,
        detector.VIDEO_SECONDS,
        detector.VIDEO_PER_SECOND,
    )
    assert (detector.MODEL_ID, params) == PINNED, "bump MODEL_ID with any parameter"


def test_counted_rule_and_scale():
    assert detector.is_counted(0.75, 120, 100, 1000, 1000)  # 1.2 %
    assert not detector.is_counted(0.74, 500, 500, 1000, 1000)
    assert not detector.is_counted(0.9, 100, 100, 1000, 1000)  # 1.0 %
    assert detector.scale_for(640, 480) == 0.5
    assert detector.scale_for(64, 48) == 5.0


def test_luma_mean_and_std():
    assert detector.luma(np.full((4, 4, 3), 50, np.uint8)) == (50.0, 0.0)
    half = np.zeros((2, 2, 3), np.uint8)
    half[0] = 255
    mean, std = detector.luma(half)
    assert mean == pytest.approx(127.5) and std == pytest.approx(127.5)


def test_read_image_applies_exif_orientation(tmp_path):
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90° on display
    path = tmp_path / "rot.jpg"
    Image.new("RGB", (40, 20), (10, 20, 30)).save(path, exif=exif)
    img = detector.read_image(path)
    assert img is not None and img.shape == (40, 20, 3)


def test_read_image_unreadable_logs_a_code(tmp_path):
    path = tmp_path / "x.jpg"
    path.write_text("not an image ☀️", encoding="utf-8")
    with capture_logs() as logs:
        assert detector.read_image(path) is None
    assert logs == [
        {"event": "faces.image_unreadable", "error_type": "UnidentifiedImageError", "log_level": "info"}
    ]


def test_photo_keeps_counted_faces_in_full_image_pixels(tmp_path):
    rows = [
        yrow(40, 30, 64, 64, 0.9),  # -> 80, 60, 128, 128: counted
        yrow(2, 2, 8, 8, 0.95),  # -> 16 x 16: under 1.2 %
        yrow(100, 100, 60, 60, 0.7),  # under 0.75
    ]
    res = engine(rows).analyse_photo(jpeg(tmp_path / "p.jpg"))
    assert res is not None and (res.w, res.h) == (640, 480)
    assert res.luma_mean == pytest.approx(100.0, abs=1.5)
    assert res.luma_std < 2.0
    (f,) = res.faces
    assert f.box == (80.0, 60.0, 128.0, 128.0)
    assert f.score == pytest.approx(0.9)
    assert f.emb.shape == (128,) and float(np.linalg.norm(f.emb)) == pytest.approx(1.0)
    assert f.emb[0] > f.emb[1]  # the fake vector encodes x = 80


def test_no_detection_and_bad_embeddings_give_no_face(tmp_path):
    img = jpeg(tmp_path / "p.jpg")
    assert engine(None).analyse_photo(img).faces == ()
    row = [yrow(40, 30, 64, 64, 0.9)]
    with capture_logs() as logs:
        assert engine(row, FakeSFace(fail=True)).analyse_photo(img).faces == ()
        assert engine(row, FakeSFace(zero=True)).analyse_photo(img).faces == ()
    assert [e["error_type"] for e in logs if e["event"] == "faces.embed_failed"] == [
        "error",
        "bad_vector",
    ]


def test_unreadable_photo_is_none(tmp_path):
    bad = tmp_path / "bad.jpg"
    bad.write_bytes(b"\x00\x01")
    assert engine([]).analyse_photo(bad) is None


def test_load_failures_are_reasons(monkeypatch, tmp_path):
    def broken():
        raise ImportError("no cv2")

    monkeypatch.setattr(detector, "_import_cv2", broken)
    with pytest.raises(detector.FacesUnavailable) as e1:
        detector.OpenCVEngine(tmp_path).load()
    assert e1.value.reason == "import_error"
    monkeypatch.undo()
    with pytest.raises(detector.FacesUnavailable) as e2:
        detector.OpenCVEngine(tmp_path).load()  # empty dir
    assert e2.value.reason == "model_missing"

    def boom(cv, d):
        raise cv2.error("invented")

    eng = detector.OpenCVEngine(tmp_path, make_detector=boom, check_files=False)
    with pytest.raises(detector.FacesUnavailable) as e3:
        eng.load()
    assert e3.value.reason == "load_failed"
    with pytest.raises(RuntimeError):
        detector.OpenCVEngine(tmp_path).analyse_photo(tmp_path / "x.jpg")


def test_video_two_frames_per_second_with_the_largest_face(tmp_path):
    clip = write_clip(tmp_path / "c.avi")  # 30 frames at 10 fps
    res = engine([yrow(50, 50, 100, 100, 0.9), yrow(0, 0, 40, 40, 0.9)]).analyse_video(clip)
    assert res is not None and (res.w, res.h, res.fps) == (64, 48, 10.0)
    assert [f.t for f in res.frames] == [0.0, 0.5, 1.0, 1.5, 2.0, 2.5]
    assert all(f.n == 2 for f in res.frames)
    assert res.frames[0].face is not None and res.frames[0].face.box == (10.0, 10.0, 20.0, 20.0)


def test_video_stops_after_twelve_seconds(tmp_path, monkeypatch):
    monkeypatch.setattr(detector, "VIDEO_SECONDS", 1.0)
    res = engine([]).analyse_video(write_clip(tmp_path / "c.avi"))
    assert [f.t for f in res.frames] == [0.0, 0.5, 1.0]
    assert all(f.n == 0 and f.face is None for f in res.frames)


def test_video_is_copied_when_its_path_cannot_be_opened(tmp_path, monkeypatch):
    real = cv2
    clip = write_clip(tmp_path / "動画.avi")

    class Proxy:
        def __getattr__(self, name):
            return getattr(real, name)

        def VideoCapture(self, p):  # noqa: N802 - OpenCV's name
            return real.VideoCapture(str(tmp_path / "missing.avi") if "動画" in p else p)

    monkeypatch.setattr(detector, "_import_cv2", lambda: Proxy())
    with capture_logs() as logs:
        res = engine([], tmp=tmp_path / "t").analyse_video(clip)
    assert res is not None and len(res.frames) == 6
    assert list((tmp_path / "t").iterdir()) == []  # the copy is gone
    assert any(e["event"] == "faces.video_copied" for e in logs)


def test_unreadable_video_is_none(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    with capture_logs() as logs:
        assert engine([], tmp=tmp_path / "t").analyse_video(bad) is None
    assert {"event": "faces.video_unreadable", "reason": "open", "log_level": "info"} in logs
```

`backend/tests/test_faces_integration.py`:

```python
"""The real models on generated media (spec §13): skipped until scripts/fetch_models.py ran."""

from __future__ import annotations

import cv2
import numpy as np
import pytest
from PIL import Image

from backend.services.memories.faces import detector, model_files

pytestmark = pytest.mark.skipif(
    model_files.problem() is not None,
    reason="face models not fetched (uv run python scripts/fetch_models.py)",
)


def test_real_models_run_on_a_generated_photo_and_clip(tmp_path):
    eng = detector.OpenCVEngine(tmp_dir=tmp_path / "t")
    eng.load()
    img = tmp_path / "g.jpg"
    Image.linear_gradient("L").convert("RGB").resize((640, 480)).save(img)
    res = eng.analyse_photo(img)
    assert res is not None and (res.w, res.h) == (640, 480) and res.faces == ()
    clip = tmp_path / "c.avi"
    w = cv2.VideoWriter(str(clip), cv2.VideoWriter_fourcc(*"MJPG"), 10.0, (64, 48))
    for i in range(30):
        w.write(np.full((48, 64, 3), i * 5, np.uint8))
    w.release()
    vid = eng.analyse_video(clip)
    assert vid is not None and len(vid.frames) == 6
```

- [ ] **Step 3: Run** `uv run pytest -q backend/tests/test_faces_detector.py backend/tests/test_faces_integration.py`. Expect an import failure (`detector` missing).

- [ ] **Step 4: Implement** `backend/services/memories/faces/detector.py`:

```python
"""Face detection and embedding for the recap's photo picks (spec §6.1, §6.4).

The only module that imports OpenCV, and only in :meth:`OpenCVEngine.load`
(through ``_import_cv2``). Importing this module costs nothing, and a
missing or broken OpenCV becomes :class:`FacesUnavailable` (``import_error``).

- **Photos** are decoded with Pillow (EXIF orientation applied, so the boxes
  match what the browser shows) and scaled to a :data:`DETECT_SIDE` px long
  side for YuNet (score threshold :data:`SCORE_THRESHOLD`, NMS
  :data:`NMS_THRESHOLD`, :data:`TOP_K`). A face **counts** when its score is
  at least :data:`COUNT_SCORE` and its box covers at least :data:`COUNT_AREA`
  of the image. Only counted faces get an SFace embedding (``alignCrop`` on
  the full-resolution image, L2-normalised, :data:`EMBED_DIM` floats). Boxes
  are in pixels of the oriented full image.
- **Brightness and detail**: :func:`luma` (Rec. 601 mean and standard
  deviation on 0–255) of the detection-size image, stored with the faces so
  the recap's brightness floor costs nothing extra.
- **Videos**: :data:`VIDEO_PER_SECOND` frames per second of the first
  :data:`VIDEO_SECONDS`; per frame the number of counted faces and the
  largest one. A video OpenCV cannot open by its path (a non-ASCII path on
  Windows) is copied once to ``<app data>/faces_tmp`` and opened from there.
  The copy is deleted afterwards.

:data:`MODEL_ID` names the models and these parameters. Change any of them
and bump it (``test_faces_detector.py`` pins the pair): the store then
recomputes every row. Thread-unsafe: one engine belongs to one thread (the
face worker). Logs carry codes only: ``faces.image_unreadable``,
``faces.video_unreadable`` (``reason``), ``faces.embed_failed`` (debug) and
``faces.video_copied`` (debug).
"""

from __future__ import annotations

import shutil
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import numpy as np
import structlog
from PIL import Image, ImageOps

from backend.services.memories.faces import model_files
from backend.services.platform import get_app_data_dir

logger = structlog.get_logger(__name__)

Box = tuple[float, float, float, float]

DETECT_SIDE = 320
SCORE_THRESHOLD = 0.6
NMS_THRESHOLD = 0.3
TOP_K = 50
COUNT_SCORE = 0.75
COUNT_AREA = 0.012
EMBED_DIM = 128
VIDEO_SECONDS = 12.0
VIDEO_PER_SECOND = 2
FALLBACK_FPS = 30.0
MODEL_ID = "yunet2023mar+sface2021dec:320:0.6:0.3:50:0.75:0.012:v1"
TMP_DIR = "faces_tmp"


class FacesUnavailable(Exception):
    """The face stack cannot run; ``reason`` is a log code."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class DetectedFace:
    box: Box
    score: float
    emb: np.ndarray  # (EMBED_DIM,) float32, unit length


@dataclass(frozen=True)
class PhotoFaces:
    w: int
    h: int
    luma_mean: float
    luma_std: float
    faces: tuple[DetectedFace, ...]


@dataclass(frozen=True)
class VideoFrame:
    t: float  # seconds from the start
    n: int  # counted faces in the frame
    face: DetectedFace | None  # the largest counted face


@dataclass(frozen=True)
class VideoFaces:
    w: int
    h: int
    fps: float
    frames: tuple[VideoFrame, ...]


class FaceEngine(Protocol):
    """What the face worker needs; ``detector.OpenCVEngine`` or a test fake."""

    model_id: str

    def load(self) -> None: ...

    def analyse_photo(self, path: Path) -> PhotoFaces | None: ...

    def analyse_video(self, path: Path) -> VideoFaces | None: ...


def _import_cv2() -> Any:
    import cv2  # the one OpenCV import of the app

    return cv2


def scale_for(w: int, h: int) -> float:
    """Factor that brings the long side to :data:`DETECT_SIDE`."""
    return DETECT_SIDE / max(w, h)


def is_counted(score: float, bw: float, bh: float, w: int, h: int) -> bool:
    """§6.1: score at least 0.75 and box at least 1.2 % of the image."""
    return score >= COUNT_SCORE and bw * bh >= COUNT_AREA * w * h


def luma(bgr: np.ndarray) -> tuple[float, float]:
    """Mean and standard deviation of the Rec. 601 luma (0–255) of a BGR image."""
    px = bgr.astype(np.float64)
    y = px[..., 2] * 0.299 + px[..., 1] * 0.587 + px[..., 0] * 0.114
    return float(y.mean()), float(y.std())


def read_image(path: Path) -> np.ndarray | None:
    """The image as a BGR array with its EXIF orientation applied; ``None`` when unreadable."""
    try:
        with Image.open(path) as im:
            rgb = ImageOps.exif_transpose(im).convert("RGB")
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        logger.info("faces.image_unreadable", error_type=type(exc).__name__)
        return None
    return np.ascontiguousarray(np.asarray(rgb)[:, :, ::-1])


def _model_bytes(d: Path, name: str) -> np.ndarray:
    """One model file as a uint8 buffer.

    OpenCV cannot open a model whose path has a non-ASCII character on
    Windows (verified on 4.14.0: both ``create`` calls fail), and the app
    installs per user, under the account's own folder. So the file is read
    by Python and both models are created from memory, never from a path.
    """
    return np.frombuffer((d / name).read_bytes(), dtype=np.uint8)


_NO_CONFIG = np.empty(0, dtype=np.uint8)


def _yunet(cv2: Any, d: Path) -> Any:
    return cv2.FaceDetectorYN.create(
        "onnx",
        _model_bytes(d, model_files.YUNET_FILE),
        _NO_CONFIG,
        (DETECT_SIDE, DETECT_SIDE),
        SCORE_THRESHOLD,
        NMS_THRESHOLD,
        TOP_K,
    )


def _sface(cv2: Any, d: Path) -> Any:
    return cv2.FaceRecognizerSF.create("onnx", _model_bytes(d, model_files.SFACE_FILE), _NO_CONFIG)


class OpenCVEngine:
    """YuNet + SFace through OpenCV (see the module docstring)."""

    model_id = MODEL_ID

    def __init__(
        self,
        model_dir: Path | None = None,
        *,
        make_detector: Callable[[Any, Path], Any] = _yunet,
        make_recognizer: Callable[[Any, Path], Any] = _sface,
        check_files: bool = True,
        tmp_dir: Path | None = None,
    ) -> None:
        self._dir = model_dir if model_dir is not None else model_files.model_dir()
        self._make_detector = make_detector
        self._make_recognizer = make_recognizer
        self._check_files = check_files
        self._tmp_dir = tmp_dir
        self._cv2: Any = None
        self._det: Any = None
        self._rec: Any = None

    def load(self) -> None:
        """Import OpenCV, check both files, create both models; ``FacesUnavailable`` otherwise."""
        try:
            cv2 = _import_cv2()
        except Exception as exc:  # noqa: BLE001 - ImportError, a broken DLL, anything
            raise FacesUnavailable("import_error") from exc
        if self._check_files:
            bad = model_files.problem(self._dir)
            if bad is not None:
                raise FacesUnavailable(bad)
        try:
            self._det = self._make_detector(cv2, self._dir)
            self._rec = self._make_recognizer(cv2, self._dir)
        except Exception as exc:  # noqa: BLE001 - cv2.error, OSError
            raise FacesUnavailable("load_failed") from exc
        cv2.setNumThreads(1)
        self._cv2 = cv2

    def _ready(self) -> Any:
        if self._cv2 is None:
            raise RuntimeError("OpenCVEngine.load() was not called")
        return self._cv2

    def _small(self, cv2: Any, img: np.ndarray) -> tuple[np.ndarray, float]:
        h, w = img.shape[:2]
        k = scale_for(w, h)
        size = (max(1, round(w * k)), max(1, round(h * k)))
        return cv2.resize(img, size, interpolation=cv2.INTER_AREA), k

    def _faces(
        self, cv2: Any, img: np.ndarray, small: np.ndarray, k: float
    ) -> list[DetectedFace]:
        h, w = img.shape[:2]
        self._det.setInputSize((small.shape[1], small.shape[0]))
        _, rows = self._det.detect(small)
        out: list[DetectedFace] = []
        if rows is None:
            return out
        for raw in rows:
            row = np.asarray(raw, dtype=np.float32).copy()
            row[:14] /= k
            x, y, bw, bh = (float(v) for v in row[:4])
            score = float(row[14])
            if not is_counted(score, bw, bh, w, h):
                continue
            try:
                emb = np.asarray(
                    self._rec.feature(self._rec.alignCrop(img, row)), dtype=np.float32
                ).reshape(-1)
            except cv2.error as exc:
                logger.debug("faces.embed_failed", error_type=type(exc).__name__)
                continue
            norm = float(np.linalg.norm(emb))
            if emb.shape != (EMBED_DIM,) or norm <= 0:
                logger.debug("faces.embed_failed", error_type="bad_vector")
                continue
            out.append(DetectedFace((x, y, bw, bh), score, emb / norm))
        return out

    def analyse_photo(self, path: Path) -> PhotoFaces | None:
        cv2 = self._ready()
        img = read_image(path)
        if img is None:
            return None
        small, k = self._small(cv2, img)
        mean, std = luma(small)
        h, w = img.shape[:2]
        faces = tuple(self._faces(cv2, img, small, k))
        return PhotoFaces(w, h, round(mean, 2), round(std, 2), faces)

    def analyse_video(self, path: Path) -> VideoFaces | None:
        cv2 = self._ready()
        cap, tmp = self._open(cv2, path)
        if cap is None:
            return None
        try:
            return self._sample(cv2, cap)
        finally:
            cap.release()
            if tmp is not None:
                tmp.unlink(missing_ok=True)

    def _open(self, cv2: Any, path: Path) -> tuple[Any, Path | None]:
        cap = cv2.VideoCapture(str(path))
        if cap.isOpened():
            return cap, None
        cap.release()
        tmp_dir = self._tmp_dir if self._tmp_dir is not None else get_app_data_dir() / TMP_DIR
        suffix = path.suffix.lower() if path.suffix.isascii() else ".mp4"
        tmp = tmp_dir / f"clip{suffix}"
        try:
            tmp_dir.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, tmp)
        except OSError as exc:
            logger.info("faces.video_unreadable", reason="copy", error_type=type(exc).__name__)
            return None, None
        logger.debug("faces.video_copied")
        cap = cv2.VideoCapture(str(tmp))
        if cap.isOpened():
            return cap, tmp
        cap.release()
        tmp.unlink(missing_ok=True)
        logger.info("faces.video_unreadable", reason="open")
        return None, None

    def _sample(self, cv2: Any, cap: Any) -> VideoFaces | None:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if not fps > 0:  # also NaN
            fps = FALLBACK_FPS
        step = max(1, round(fps / VIDEO_PER_SECOND))
        frames: list[VideoFrame] = []
        w = h = 0
        i = 0
        while i / fps <= VIDEO_SECONDS:
            if not cap.grab():
                break
            if i % step == 0:
                ok, img = cap.retrieve()
                if ok and img is not None:
                    h, w = img.shape[:2]
                    small, k = self._small(cv2, img)
                    found = self._faces(cv2, img, small, k)
                    main = max(found, key=lambda f: f.box[2] * f.box[3], default=None)
                    frames.append(VideoFrame(round(i / fps, 2), len(found), main))
            i += 1
        if not frames:
            logger.info("faces.video_unreadable", reason="no_frames")
            return None
        return VideoFaces(w, h, round(fps, 2), tuple(frames))
```

Note the unreadable-video test: for a file OpenCV cannot open, `_open` copies it, tries again, and logs `reason="open"`. Since the test passes a `tmp` dir, the copy succeeds and the second open fails.

- [ ] **Step 5: Run** `uv run pytest -q backend/tests/test_faces_detector.py backend/tests/test_faces_integration.py --cov=backend.services.memories.faces.detector --cov-report=term-missing`. Expect all detector tests to pass and no missed line. The integration test passes (or is skipped when the models were not fetched). Then ruff and mypy.
- [ ] **Step 6: Commit** `feat(memories): detect and embed faces behind an engine seam`

---

### Task 3: `faces/store.py` — derived face tables

**Files:**
- Create: `backend/services/memories/faces/store.py`
- Test: `backend/tests/test_faces_store.py`

**Interfaces:**
- Consumes: `index._connect` (the `memories_index.db` connection with WAL and busy timeout), `detector` dataclasses.
- Produces:

```python
FACE_FLOATS = 133      # x, y, w, h, score + 128
FRAME_FLOATS = 135     # t, n, x, y, w, h, score + 128
Stamp = tuple[int, int]            # (size, mtime_ns)
RoomFile = tuple[str, str]         # (member_dir, media_file)
Kind = Literal["photo", "video"]

@dataclass(frozen=True) class StoredFace: box: Box; score: float; emb: np.ndarray
@dataclass(frozen=True) class PhotoRow: member_dir: str; media_file: str; w: int; h: int; luma_mean: float | None; luma_std: float | None; faces: tuple[StoredFace, ...]   # .readable
@dataclass(frozen=True) class StoredFrame: t: float; n: int; face: StoredFace | None
@dataclass(frozen=True) class VideoRow: member_dir: str; media_file: str; w: int; h: int; fps: float; frames: tuple[StoredFrame, ...]       # .readable

def stamp(path: Path) -> Stamp | None
def pack_faces(faces: Sequence[DetectedFace | StoredFace]) -> bytes
def unpack_faces(blob: bytes) -> tuple[StoredFace, ...]
def pack_frames(frames: Sequence[VideoFrame]) -> bytes
def unpack_frames(blob: bytes) -> tuple[StoredFrame, ...]
def put_photo(service_dir: str, member_dir: str, media_file: str, st: Stamp, model: str, result: PhotoFaces | None) -> None
def put_video(service_dir: str, member_dir: str, media_file: str, st: Stamp, model: str, result: VideoFaces | None) -> None
def fresh(kind: Kind, service_dir: str, member_dir: str, media_file: str, st: Stamp, model: str) -> bool
def photo_rows(service_dir: str, model: str, wanted: Mapping[RoomFile, Stamp]) -> dict[RoomFile, PhotoRow]
def video_rows(service_dir: str, model: str, wanted: Mapping[RoomFile, Stamp]) -> dict[RoomFile, VideoRow]
def generation() -> int
def embeddings(model: str) -> tuple[np.ndarray, dict[tuple[str, str], int]]   # (N x 128), counted faces per (service_dir, member_dir); memoised per (model, generation)
```

- [ ] **Step 1: Write the failing tests** (`backend/tests/test_faces_store.py`):

```python
"""Derived face tables in memories_index.db (spec §6.5)."""

from __future__ import annotations

import numpy as np
import pytest

from backend.services.memories import index as mi
from backend.services.memories.faces import store
from backend.services.memories.faces.detector import VideoFrame
from backend.tests.faces_fakes import face_at, photo_result, unit_vec, video_result

M = "fake-model:1"


@pytest.fixture(autouse=True)
def db(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    store._reset_for_tests()
    yield
    store._reset_for_tests()


def test_pack_round_trip():
    faces = [face_at(1, 2, 30, 40, emb=unit_vec(1), score=0.8), face_at(5, 6, 7, 8, emb=unit_vec(2))]
    blob = store.pack_faces(faces)
    assert len(blob) == 2 * store.FACE_FLOATS * 4
    back = store.unpack_faces(blob)
    assert [f.box for f in back] == [(1.0, 2.0, 30.0, 40.0), (5.0, 6.0, 7.0, 8.0)]
    assert back[0].score == pytest.approx(0.8)
    assert np.allclose(back[1].emb, unit_vec(2))
    assert store.pack_faces([]) == b"" and store.unpack_faces(b"") == ()
    frames = [VideoFrame(0.0, 0, None), VideoFrame(0.5, 2, face_at(9, 9, 20, 20, emb=unit_vec(3)))]
    got = store.unpack_frames(store.pack_frames(frames))
    assert got[0].face is None and got[0].n == 0 and got[0].t == 0.0
    assert got[1].n == 2 and got[1].face.box == (9.0, 9.0, 20.0, 20.0)
    assert store.unpack_frames(store.pack_frames([])) == ()


def test_stamp(tmp_path):
    p = tmp_path / "a.jpg"
    assert store.stamp(p) is None
    p.write_bytes(b"abc")
    size, mtime = store.stamp(p)
    assert size == 3 and mtime > 0


def test_put_fresh_rows_and_generation():
    g0 = store.generation()
    res = photo_result(w=40, h=30, faces=[face_at(10, 5, 16, 16, emb=unit_vec(1))], luma=(90.5, 33.25))
    store.put_photo("svc", "room", "room/1.jpg", (3, 7), M, res)
    store.put_photo("svc", "room", "room/2.jpg", (4, 8), M, None)  # unreadable
    assert store.generation() == g0 + 2
    assert store.fresh("photo", "svc", "room", "room/1.jpg", (3, 7), M)
    assert not store.fresh("photo", "svc", "room", "room/1.jpg", (3, 9), M)  # file changed
    assert not store.fresh("photo", "svc", "room", "room/1.jpg", (3, 7), "other")
    assert not store.fresh("video", "svc", "room", "room/1.jpg", (3, 7), M)
    rows = store.photo_rows(
        "svc", M, {("room", "room/1.jpg"): (3, 7), ("room", "room/2.jpg"): (4, 8), ("room", "room/3.jpg"): (1, 1)}
    )
    one = rows[("room", "room/1.jpg")]
    assert (one.w, one.h, one.luma_mean, one.luma_std) == (40, 30, 90.5, 33.25)
    assert one.readable and one.faces[0].box == (10.0, 5.0, 16.0, 16.0)
    two = rows[("room", "room/2.jpg")]
    assert not two.readable and two.faces == () and two.luma_mean is None
    assert ("room", "room/3.jpg") not in rows
    assert store.photo_rows("svc", M, {("room", "room/1.jpg"): (3, 8)}) == {}  # stale stamp


def test_video_rows():
    frames = [VideoFrame(0.0, 1, face_at(1, 1, 50, 50, emb=unit_vec(4)))]
    store.put_video("svc", "room", "room/v.mp4", (10, 20), M, video_result(frames, fps=29.97))
    store.put_video("svc", "room", "room/bad.mp4", (11, 21), M, None)
    rows = store.video_rows("svc", M, {("room", "room/v.mp4"): (10, 20), ("room", "room/bad.mp4"): (11, 21)})
    v = rows[("room", "room/v.mp4")]
    assert v.readable and (v.w, v.h, v.fps) == (400, 400, 29.97) and v.frames[0].n == 1
    assert not rows[("room", "room/bad.mp4")].readable


def test_embeddings_per_room_and_memo():
    emb, rooms = store.embeddings(M)
    assert emb.shape == (0, 128) and rooms == {}
    two = photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(1)), face_at(0, 0, 9, 9, emb=unit_vec(2))])
    store.put_photo("svc", "a", "a/1.jpg", (1, 1), M, two)
    store.put_photo("svc", "b", "b/1.jpg", (1, 1), M, photo_result(faces=[face_at(0, 0, 9, 9, emb=unit_vec(3))]))
    store.put_photo("svc", "c", "c/1.jpg", (1, 1), "old-model", two)
    emb, rooms = store.embeddings(M)
    assert emb.shape == (3, 128)
    assert rooms == {("svc", "a"): 2, ("svc", "b"): 1}
    assert store.embeddings(M)[0] is emb  # memoised until the next write
    store.put_photo("svc", "b", "b/2.jpg", (1, 1), M, None)
    assert store.embeddings(M)[0] is not emb
```

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_faces_store.py`. Expect failure (`store` missing).

- [ ] **Step 3: Implement** `backend/services/memories/faces/store.py`:

```python
"""Derived face data in ``memories_index.db`` (spec §6.5): ``photo_faces``, ``video_faces``.

One row per photo or video file, keyed by ``(service_dir, member_dir,
media_file)`` (``media_file`` service-relative and ``/``-separated). A row is
**fresh** while the file's size and ``mtime_ns`` and the detector's
``MODEL_ID`` are those it was computed with. Anything else is recomputed by
the worker and ignored by the readers.

- ``photo_faces``: ``w``, ``h`` (oriented pixels; 0 and 0 for an unreadable
  file), ``n`` counted faces, ``luma_mean`` and ``luma_std`` (``NULL`` when
  unreadable), and ``faces``: per counted face :data:`FACE_FLOATS`
  little-endian float32 (``x, y, w, h, score``, then the embedding).
- ``video_faces``: ``w``, ``h``, ``fps``, ``frames`` and ``rows``: per
  sampled frame :data:`FRAME_FLOATS` float32 (``t, n, x, y, w, h, score``
  and the largest face's embedding; zeros when the frame has no counted
  face). An unreadable video has no rows.
- ``face_meta``: ``generation``, raised by every write. The recap cache and
  the identity background use it to see that the store changed.

Rebuildable cache data: the embeddings never leave this file and are never
logged. Blocking (SQLite): call it from a worker thread. Logs nothing.
"""

from __future__ import annotations

import contextlib
import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np

from backend.services.memories import index as mi
from backend.services.memories.faces.detector import (
    EMBED_DIM,
    Box,
    DetectedFace,
    PhotoFaces,
    VideoFaces,
    VideoFrame,
)

FACE_FLOATS = 5 + EMBED_DIM
FRAME_FLOATS = 7 + EMBED_DIM
Stamp = tuple[int, int]
RoomFile = tuple[str, str]
Kind = Literal["photo", "video"]
_TABLES: dict[str, str] = {"photo": "photo_faces", "video": "video_faces"}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS photo_faces (
    service_dir TEXT NOT NULL, member_dir TEXT NOT NULL, media_file TEXT NOT NULL,
    size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL, model TEXT NOT NULL,
    w INTEGER NOT NULL, h INTEGER NOT NULL, n INTEGER NOT NULL,
    luma_mean REAL, luma_std REAL, faces BLOB NOT NULL,
    PRIMARY KEY(service_dir, member_dir, media_file)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS video_faces (
    service_dir TEXT NOT NULL, member_dir TEXT NOT NULL, media_file TEXT NOT NULL,
    size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL, model TEXT NOT NULL,
    w INTEGER NOT NULL, h INTEGER NOT NULL, fps REAL NOT NULL,
    frames INTEGER NOT NULL, rows BLOB NOT NULL,
    PRIMARY KEY(service_dir, member_dir, media_file)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS face_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
"""


@dataclass(frozen=True)
class StoredFace:
    box: Box
    score: float
    emb: np.ndarray


@dataclass(frozen=True)
class PhotoRow:
    member_dir: str
    media_file: str
    w: int
    h: int
    luma_mean: float | None
    luma_std: float | None
    faces: tuple[StoredFace, ...]

    @property
    def readable(self) -> bool:
        return self.w > 0 and self.h > 0


@dataclass(frozen=True)
class StoredFrame:
    t: float
    n: int
    face: StoredFace | None


@dataclass(frozen=True)
class VideoRow:
    member_dir: str
    media_file: str
    w: int
    h: int
    fps: float
    frames: tuple[StoredFrame, ...]

    @property
    def readable(self) -> bool:
        return bool(self.frames)


_memo: dict[str, tuple[int, np.ndarray, dict[tuple[str, str], int]]] = {}


def _reset_for_tests() -> None:
    _memo.clear()


def _connect() -> sqlite3.Connection:
    conn = mi._connect()
    conn.executescript(_SCHEMA)
    return conn


def stamp(path: Path) -> Stamp | None:
    """``(size, mtime_ns)`` of a file, ``None`` when it does not exist or cannot be read."""
    try:
        st = path.stat()
    except OSError:
        return None
    return (st.st_size, st.st_mtime_ns)


def _row(face: DetectedFace | StoredFace) -> np.ndarray:
    head = np.array([*face.box, face.score], dtype=np.float32)
    return np.concatenate([head, np.asarray(face.emb, dtype=np.float32)])


def pack_faces(faces: Sequence[DetectedFace | StoredFace]) -> bytes:
    if not faces:
        return b""
    return np.stack([_row(f) for f in faces]).astype("<f4").tobytes()


def _stored(r: np.ndarray) -> StoredFace:
    box = (float(r[0]), float(r[1]), float(r[2]), float(r[3]))
    return StoredFace(box, float(r[4]), r[5:].astype(np.float32))


def unpack_faces(blob: bytes) -> tuple[StoredFace, ...]:
    a = np.frombuffer(blob, dtype="<f4").reshape(-1, FACE_FLOATS)
    return tuple(_stored(r) for r in a)


def pack_frames(frames: Sequence[VideoFrame]) -> bytes:
    rows = []
    for fr in frames:
        if fr.face is None:
            rows.append(np.concatenate([[fr.t, fr.n, 0, 0, 0, 0, 0], np.zeros(EMBED_DIM)]))
        else:
            rows.append(np.concatenate([[fr.t, fr.n], _row(fr.face)]))
    return np.asarray(rows, dtype="<f4").reshape(-1, FRAME_FLOATS).tobytes()


def unpack_frames(blob: bytes) -> tuple[StoredFrame, ...]:
    a = np.frombuffer(blob, dtype="<f4").reshape(-1, FRAME_FLOATS)
    out = []
    for r in a:
        n = int(round(float(r[1])))
        out.append(StoredFrame(round(float(r[0]), 2), n, _stored(r[2:]) if n > 0 else None))
    return tuple(out)


def _bump(c: sqlite3.Connection) -> None:
    c.execute(
        "INSERT INTO face_meta(key, value) VALUES('generation', 1) "
        "ON CONFLICT(key) DO UPDATE SET value = value + 1"
    )


def put_photo(
    service_dir: str,
    member_dir: str,
    media_file: str,
    st: Stamp,
    model: str,
    result: PhotoFaces | None,
) -> None:
    """Store one photo's result (``None``: unreadable) and raise the generation."""
    if result is None:
        w = h = n = 0
        lm: float | None = None
        ls: float | None = None
        blob = b""
    else:
        w, h, n = result.w, result.h, len(result.faces)
        lm, ls, blob = result.luma_mean, result.luma_std, pack_faces(result.faces)
    with contextlib.closing(_connect()) as c, c:
        c.execute(
            "INSERT OR REPLACE INTO photo_faces VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (service_dir, member_dir, media_file, st[0], st[1], model, w, h, n, lm, ls, blob),
        )
        _bump(c)


def put_video(
    service_dir: str,
    member_dir: str,
    media_file: str,
    st: Stamp,
    model: str,
    result: VideoFaces | None,
) -> None:
    """Store one video's sampled frames (``None``: unreadable) and raise the generation."""
    if result is None:
        w = h = 0
        fps = 0.0
        frames: Sequence[VideoFrame] = ()
    else:
        w, h, fps, frames = result.w, result.h, result.fps, result.frames
    with contextlib.closing(_connect()) as c, c:
        c.execute(
            "INSERT OR REPLACE INTO video_faces VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                service_dir, member_dir, media_file, st[0], st[1], model,
                w, h, fps, len(frames), pack_frames(frames),
            ),
        )
        _bump(c)


def fresh(
    kind: Kind, service_dir: str, member_dir: str, media_file: str, st: Stamp, model: str
) -> bool:
    """True when a row exists for this file, its current stamp and ``model``."""
    with contextlib.closing(_connect()) as c:
        row = c.execute(
            f"SELECT size, mtime_ns, model FROM {_TABLES[kind]} "
            "WHERE service_dir=? AND member_dir=? AND media_file=?",
            (service_dir, member_dir, media_file),
        ).fetchone()
    return row is not None and (row[0], row[1]) == st and row[2] == model


def _rooms(wanted: Mapping[RoomFile, Stamp]) -> list[str]:
    return sorted({m for m, _ in wanted})


def photo_rows(
    service_dir: str, model: str, wanted: Mapping[RoomFile, Stamp]
) -> dict[RoomFile, PhotoRow]:
    """The fresh rows of ``wanted`` (keys whose stored stamp equals the given one)."""
    out: dict[RoomFile, PhotoRow] = {}
    with contextlib.closing(_connect()) as c:
        for member_dir in _rooms(wanted):
            for media_file, size, mtime, w, h, lm, ls, blob in c.execute(
                "SELECT media_file, size, mtime_ns, w, h, luma_mean, luma_std, faces "
                "FROM photo_faces WHERE service_dir=? AND member_dir=? AND model=?",
                (service_dir, member_dir, model),
            ):
                key = (member_dir, media_file)
                if wanted.get(key) == (size, mtime):
                    out[key] = PhotoRow(member_dir, media_file, w, h, lm, ls, unpack_faces(blob))
    return out


def video_rows(
    service_dir: str, model: str, wanted: Mapping[RoomFile, Stamp]
) -> dict[RoomFile, VideoRow]:
    """The fresh video rows of ``wanted``."""
    out: dict[RoomFile, VideoRow] = {}
    with contextlib.closing(_connect()) as c:
        for member_dir in _rooms(wanted):
            for media_file, size, mtime, w, h, fps, blob in c.execute(
                "SELECT media_file, size, mtime_ns, w, h, fps, rows "
                "FROM video_faces WHERE service_dir=? AND member_dir=? AND model=?",
                (service_dir, member_dir, model),
            ):
                key = (member_dir, media_file)
                if wanted.get(key) == (size, mtime):
                    out[key] = VideoRow(member_dir, media_file, w, h, fps, unpack_frames(blob))
    return out


def generation() -> int:
    """How many writes the store has seen (0 for an empty store)."""
    with contextlib.closing(_connect()) as c:
        row = c.execute("SELECT value FROM face_meta WHERE key='generation'").fetchone()
    return int(row[0]) if row else 0


def embeddings(model: str) -> tuple[np.ndarray, dict[tuple[str, str], int]]:
    """Every counted face's embedding for ``model`` and the counts per room.

    Memoised until the next write (the generation). Rows of another model
    are left out.
    """
    gen = generation()
    hit = _memo.get(model)
    if hit is not None and hit[0] == gen:
        return hit[1], hit[2]
    parts: list[np.ndarray] = []
    rooms: dict[tuple[str, str], int] = {}
    with contextlib.closing(_connect()) as c:
        for service_dir, member_dir, blob in c.execute(
            "SELECT service_dir, member_dir, faces FROM photo_faces WHERE model=? AND n > 0",
            (model,),
        ):
            a = np.frombuffer(blob, dtype="<f4").reshape(-1, FACE_FLOATS)
            parts.append(a[:, 5:])
            key = (service_dir, member_dir)
            rooms[key] = rooms.get(key, 0) + len(a)
    emb = np.vstack(parts).astype(np.float32) if parts else np.zeros((0, EMBED_DIM), np.float32)
    _memo[model] = (gen, emb, rooms)
    return emb, rooms
```

- [ ] **Step 4: Run** the test file with `--cov=backend.services.memories.faces.store --cov-report=term-missing` (no missed line), then ruff and mypy.
- [ ] **Step 5: Commit** `feat(memories): store face results in the memories index`

---

### Task 4: `faces/identity.py` — is it her

**Files:**
- Create: `backend/services/memories/faces/identity.py`
- Modify: `backend/services/memories/recap_photos.py` (`FaceInfo` fields, mode-aware `base_score` / `_is_her`), `backend/services/memories/recap.py` (`RULES_VERSION` + 1; docstring "eleven" → "twelve"), `backend/tests/test_memories_recap_rules_version.py` (`RULE_MODULES` + `"faces/identity.py"`, re-pin), spec §10 (module table row of `faces/identity.py`: "depends on `store`, and on `recap_photos` for `FaceInfo`"; cache sentence "eleven" → "twelve")
- Test: `backend/tests/test_faces_identity.py`, `backend/tests/test_memories_recap_photos.py` (append)

**Interfaces:**
- Consumes: `store.PhotoRow`, `store.VideoRow`, `store.StoredFace`; `recap_photos.FaceInfo`.
- Produces (`recap_photos.FaceInfo` gains four defaulted fields, so R1 call sites are unchanged):

```python
@dataclass(frozen=True)
class FaceInfo:
    count: int; main_box: Box; main_score: float; main_inside: bool
    her: float | None; her_box: Box | None
    her_min: float = HER                  # the "her" threshold of the identity mode
    her_sure: float | None = HER_SURE     # "clearly her"; None in raw mode
    luma_mean: float | None = None        # 0–255, detection image
    luma_std: float | None = None
```

- Produces (`identity.py`):

```python
HER_CENTRED = 0.30; HER_SURE_CENTRED = 0.45; HER_RAW = 0.60
CENTRED_MIN_ROOMS = 3; CENTRED_MIN_FACES = 20
REF_MIN_FACES = 10; REF_MIN_SOLO = 5; REF_SEED_QUANTILE = 0.6; REF_KEEP_QUANTILE = 0.3; REF_ROUNDS = 5
INSIDE_TOLERANCE = 0.02
FRAME_STEP_S = 0.5; VOTE_MIN_FRAMES = 3; VOTE_SHARE = 0.35; RUN_MIN_S = 2.0; RUN_MAX_S = 6.0
SIZE_GOOD = (0.04, 0.35); SIZE_OK_MAX = 0.50

def unit(E: np.ndarray) -> np.ndarray
@dataclass(frozen=True) class Background: mu: np.ndarray | None; centred: bool; faces: int; rooms: int
def background(emb: np.ndarray, per_room: Mapping[object, int]) -> Background
def project(E: np.ndarray, bg: Background) -> np.ndarray
def reference(E: np.ndarray) -> np.ndarray
@dataclass(frozen=True) class Identity: bg: Background; ref: np.ndarray | None; faces: int
    # properties: mode ("centred" | "raw"), known, her_min, her_sure; method sims(faces) -> np.ndarray
def identity_for(rows: Sequence[PhotoRow], bg: Background) -> Identity
def face_info(row: PhotoRow, ident: Identity) -> FaceInfo | None
@dataclass(frozen=True) class VideoVerdict: score: float; start: float; end: float; focus: tuple[float, float] | None; frames: int; her_frames: int; voted: bool
def video_verdict(row: VideoRow, ident: Identity) -> VideoVerdict | None
```

- [ ] **Step 1: Write the failing tests** (`backend/tests/test_faces_identity.py`):

```python
"""Identity maths on synthetic embeddings (spec §6.2, §6.4)."""

from __future__ import annotations

import numpy as np
import pytest

from backend.services.memories.faces import identity as idn
from backend.services.memories.faces.store import PhotoRow, StoredFace, StoredFrame, VideoRow
from backend.services.memories.recap_photos import HER, HER_SURE
from backend.tests.faces_fakes import unit_vec

HER_DIR = unit_vec(100)
OTHER_DIR = unit_vec(200)


def sf(x=0.0, y=0.0, w=100.0, h=100.0, *, emb, score=0.9) -> StoredFace:
    return StoredFace((x, y, w, h), score, emb)


def her(seed: int) -> np.ndarray:
    return unit_vec(seed, near=HER_DIR, noise=0.04)


def row(faces, w=1000, h=800, luma=(110.0, 40.0), name="p.jpg") -> PhotoRow:
    return PhotoRow("room", name, w, h, luma[0], luma[1], tuple(faces))


RAW = idn.Background(None, False, 0, 0)


def known_raw(n_solo=12) -> idn.Identity:
    rows = [row([sf(emb=her(i))], name=f"{i}.jpg") for i in range(n_solo)]
    return idn.identity_for(rows, RAW)


def test_background_switches_to_centred_at_three_full_rooms():
    emb = np.stack([unit_vec(i) for i in range(60)])
    two = idn.background(emb, {"a": 20, "b": 20, "c": 19})
    assert not two.centred and two.rooms == 2 and two.faces == 60
    three = idn.background(emb, {"a": 20, "b": 20, "c": 20})
    assert three.centred and np.allclose(three.mu, emb.mean(axis=0))
    empty = idn.background(np.zeros((0, 128), np.float32), {})
    assert empty.mu is None and not empty.centred


def test_project_centres_only_in_centred_mode():
    e = np.stack([unit_vec(1), unit_vec(2)])
    assert np.allclose(idn.project(e, RAW), e)
    bg = idn.Background(e.mean(axis=0), True, 2, 3)
    p = idn.project(e, bg)
    assert np.allclose(np.linalg.norm(p, axis=1), 1.0)
    assert np.allclose(p[0], -p[1])  # two vectors around their mean


def test_reference_is_the_dense_cluster():
    E = np.stack([her(i) for i in range(12)] + [unit_vec(300 + i) for i in range(4)])
    ref = idn.reference(E)
    assert float(ref @ HER_DIR) > 0.95


def test_identity_needs_ten_faces_and_prefers_solo_photos():
    few = idn.identity_for([row([sf(emb=her(i))]) for i in range(9)], RAW)
    assert not few.known and few.faces == 9 and few.mode == "raw"
    # five solo photos of her, plus group photos dominated by someone else
    rows = [row([sf(emb=her(i))]) for i in range(5)]
    rows += [row([sf(emb=unit_vec(400 + i, near=OTHER_DIR, noise=0.04)), sf(emb=her(50 + i))]) for i in range(4)]
    ident = idn.identity_for(rows, RAW)
    assert ident.known and ident.faces == 13
    assert float(ident.ref @ HER_DIR) > 0.95
    assert (ident.her_min, ident.her_sure) == (idn.HER_RAW, None)
    centred = idn.Identity(idn.Background(np.zeros(128), True, 60, 3), ident.ref, 13)
    assert (centred.mode, centred.her_min, centred.her_sure) == ("centred", idn.HER_CENTRED, idn.HER_SURE_CENTRED)
    assert (idn.HER_CENTRED, idn.HER_SURE_CENTRED) == (HER, HER_SURE)


def test_face_info_her_box_follows_her_not_the_largest_face():
    ident = known_raw()
    other_big = sf(0, 0, 400, 400, emb=unit_vec(7, near=OTHER_DIR, noise=0.04))
    her_small = sf(600, 100, 150, 150, emb=her(77))
    info = idn.face_info(row([other_big, her_small]), ident)
    assert info.count == 2 and info.main_box == (0.0, 0.0, 400.0, 400.0)
    assert info.her_box == (600.0, 100.0, 150.0, 150.0)
    assert info.her > idn.HER_RAW and info.her_min == idn.HER_RAW and info.her_sure is None
    assert (info.luma_mean, info.luma_std) == (110.0, 40.0)


def test_face_info_without_her_unknown_none_and_unreadable():
    ident = known_raw()
    stranger = idn.face_info(row([sf(emb=unit_vec(8, near=OTHER_DIR, noise=0.04))]), ident)
    assert stranger.her is not None and stranger.her < idn.HER_RAW and stranger.her_box is None
    unknown = idn.face_info(row([sf(emb=her(9))]), idn.Identity(RAW, None, 3))
    assert unknown.her is None and unknown.count == 1
    empty = idn.face_info(row([], luma=(12.0, 3.0)), ident)
    assert empty.count == 0 and empty.her is None and empty.luma_mean == 12.0
    assert idn.face_info(PhotoRow("room", "x", 0, 0, None, None, ()), ident) is None


def test_inside_tolerance():
    ident = idn.Identity(RAW, None, 0)
    assert idn.face_info(row([sf(-15, 0, 100, 100, emb=her(1))]), ident).main_inside  # 1.5 % out
    assert not idn.face_info(row([sf(-30, 0, 100, 100, emb=her(1))]), ident).main_inside


def frames(flags, *, n=1, box=(150.0, 100.0, 100.0, 100.0), stranger_at=()):
    out = []
    for i, has in enumerate(flags):
        if not has:
            out.append(StoredFrame(i * 0.5, 0, None))
            continue
        emb = unit_vec(500 + i, near=OTHER_DIR, noise=0.04) if i in stranger_at else her(500 + i)
        out.append(StoredFrame(i * 0.5, n, StoredFace(box, 0.9, emb)))
    return tuple(out)


def vrow(fr, w=400, h=400) -> VideoRow:
    return VideoRow("room", "v.mp4", w, h, 30.0, fr)


def test_video_score_formula():
    v = idn.video_verdict(vrow(frames([True] * 8)), known_raw())
    # run 4 s, share 1, face 6.25 % of the frame (size 1.0), single faces
    assert v.score == pytest.approx(4 / 6, abs=1e-4)
    assert (v.start, v.end, v.focus, v.frames, v.her_frames) == (0.0, 4.0, (0.5, 0.375), 8, 8)


def test_video_vote_counts_every_face_frame_when_35_percent_are_her():
    fr = frames([True] * 6, stranger_at={1, 3, 5})  # three of six are her
    v = idn.video_verdict(vrow(fr), known_raw())
    assert v.voted and v.her_frames == 6 and v.end - v.start == 3.0
    lone = frames([True, True, False, False, False], stranger_at={1})  # two face frames: no vote
    w = idn.video_verdict(vrow(lone), known_raw())
    assert not w.voted and w.score == 0.0  # 0.5 s run


def test_video_size_and_solo_factors_and_caps():
    big = frames([True] * 20, n=2, box=(0.0, 0.0, 300.0, 300.0))  # 56 % of the frame, two faces
    v = idn.video_verdict(vrow(big), known_raw())
    assert v.score == pytest.approx(1.0 * 1.0 * 0.3 * 0.7, abs=1e-4)  # run capped at 6 s
    assert v.end - v.start == pytest.approx(6.0)
    mid = frames([True] * 8, box=(0.0, 0.0, 250.0, 250.0))  # 39 %
    assert idn.video_verdict(vrow(mid), known_raw()).score == pytest.approx(4 / 6 * 0.6, abs=1e-4)


def test_video_without_identity_or_frames_is_none():
    assert idn.video_verdict(vrow(frames([True] * 8)), idn.Identity(RAW, None, 0)) is None
    assert idn.video_verdict(vrow(()), known_raw()) is None


def test_frame_step_matches_the_detector():
    from backend.services.memories.faces import detector

    assert idn.FRAME_STEP_S == 1 / detector.VIDEO_PER_SECOND
```

Append to `backend/tests/test_memories_recap_photos.py`:

```python
def test_raw_mode_uses_its_own_thresholds():
    raw = {"her_min": 0.60, "her_sure": None}
    hi = photo(1, D, faces=replace(face(her=0.7), **raw))
    mid = photo(2, D, faces=replace(face(her=0.5), **raw))
    assert rp.base_score(hi) == pytest.approx(rp.quality(hi))  # no "clearly her" bonus
    assert rp.base_score(mid) == pytest.approx(rp.quality(mid) - 9)  # 0.5 is not her here
    fav_mid = replace(mid, favorited=True)
    assert rp.base_score(fav_mid) == pytest.approx(rp.quality(mid) - 9 + 3)
    assert rp.pick_pool([hi] * 6 + [mid]) == [hi] * 6
```

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_faces_identity.py backend/tests/test_memories_recap_photos.py`. Expect failure (`identity` is missing, and `FaceInfo` has no `her_min`).

- [ ] **Step 3: Implement.** In `recap_photos.py`, replace `FaceInfo`, `_is_her` and `base_score`. Leave everything else unchanged:

```python
@dataclass(frozen=True)
class FaceInfo:
    """Counted faces of one photo, from the face store (``None`` without a row).

    ``main_box`` / ``her_box`` are in pixels of the oriented image.
    ``her_min`` / ``her_sure`` are the thresholds of the identity mode
    (centred 0.30 / 0.45, raw 0.60 / none, ``faces.identity``).
    ``luma_mean`` / ``luma_std`` are the brightness and detail of the
    detection image (0–255).
    """

    count: int  # counted faces
    main_box: Box  # the largest counted face
    main_score: float
    main_inside: bool  # fully inside the frame
    her: float | None  # similarity of her face, None when identity is unknown
    her_box: Box | None
    her_min: float = HER
    her_sure: float | None = HER_SURE
    luma_mean: float | None = None
    luma_std: float | None = None


def _is_her(p: Photo) -> bool:
    f = p.faces
    return f is not None and f.her is not None and f.her >= f.her_min


def base_score(p: Photo) -> float:
    """The ``base`` of spec 6.3: quality, identity and favourite terms (mode-aware)."""
    f = p.faces
    her = f.her if f is not None else None
    if f is None or not _has_face(p) or her is None:
        identity = 0
    elif f.her_sure is not None and her >= f.her_sure:
        identity = 3
    elif her >= f.her_min:
        identity = 0
    else:
        identity = -9
    mine = f is not None and (her is None or her >= f.her_min)
    if p.favorited and _has_face(p) and mine:
        favourite = 20
    elif p.favorited:
        favourite = 3
    else:
        favourite = 0
    return quality(p) + identity + favourite
```

`backend/services/memories/faces/identity.py`:

```python
"""Is it her, and where is her face (spec §6.2, §6.4). Numpy only; logs nothing.

- **Background** (:func:`background`): ``μ`` = the mean embedding of every
  counted face in the store. **Centred mode** when at least
  :data:`CENTRED_MIN_ROOMS` rooms hold at least :data:`CENTRED_MIN_FACES`
  counted faces each: embeddings become ``normalise(e − μ)``; "her" at
  similarity ≥ :data:`HER_CENTRED`, "clearly her" ≥ :data:`HER_SURE_CENTRED`.
  **Raw mode** otherwise (``μ`` would be her own face): no centring, "her"
  ≥ :data:`HER_RAW`, no "clearly her".
- **Her reference** (:func:`identity_for`, :func:`reference`): from the
  counted faces of her pool photos. The faces of photos with exactly one
  counted face when there are at least :data:`REF_MIN_SOLO` of them, else
  every counted face. Pairwise similarities are thresholded at their 0.6
  quantile; the seed is the face with most neighbours above it; then the
  mean of its neighbours, then five rounds keeping the faces above the 0.3
  quantile of similarity to the mean. Fewer than :data:`REF_MIN_FACES`
  counted faces: identity unknown (``ref`` is ``None``).
- **Per photo** (:func:`face_info`): ``her`` = similarity of the largest
  counted face; when any face reaches the mode's threshold, that face is the
  **her-box** and ``her`` = the best similarity. "Fully inside" allows
  :data:`INSIDE_TOLERANCE` of the image on each side.
- **Per video** (:func:`video_verdict`): the largest face of each sampled
  frame. With at least :data:`VOTE_MIN_FRAMES` face frames of which at least
  :data:`VOTE_SHARE` are her, every face frame counts as her. ``run`` = the
  longest unbroken stretch of her frames (:data:`FRAME_STEP_S` each).
  ``score = 0`` below :data:`RUN_MIN_S`, else ``min(run, 6) / 6 × (0.5 +
  0.5 × share of her frames among all sampled frames) × size × (0.7 + 0.3 ×
  share of single-face frames in the run)``. Size is 1.0 when the face's
  mean share of the frame over the run is within 4–35 %, 0.6 up to 50 %,
  else 0.3. ``focus`` = the mean face centre of the run in fractions of the
  frame.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import numpy as np

from backend.services.memories.faces.store import PhotoRow, StoredFace, VideoRow
from backend.services.memories.recap_photos import FaceInfo

HER_CENTRED = 0.30
HER_SURE_CENTRED = 0.45
HER_RAW = 0.60
CENTRED_MIN_ROOMS = 3
CENTRED_MIN_FACES = 20
REF_MIN_FACES = 10
REF_MIN_SOLO = 5
REF_SEED_QUANTILE = 0.6
REF_KEEP_QUANTILE = 0.3
REF_ROUNDS = 5
INSIDE_TOLERANCE = 0.02
FRAME_STEP_S = 0.5
VOTE_MIN_FRAMES = 3
VOTE_SHARE = 0.35
RUN_MIN_S = 2.0
RUN_MAX_S = 6.0
SIZE_GOOD = (0.04, 0.35)
SIZE_OK_MAX = 0.50


def unit(E: np.ndarray) -> np.ndarray:
    """Rows (or one vector) scaled to unit length; zero rows stay zero."""
    n = np.linalg.norm(E, axis=-1, keepdims=True)
    return E / np.where(n > 0, n, 1.0)


@dataclass(frozen=True)
class Background:
    mu: np.ndarray | None
    centred: bool
    faces: int
    rooms: int  # rooms with at least CENTRED_MIN_FACES counted faces


def background(emb: np.ndarray, per_room: Mapping[object, int]) -> Background:
    rooms = sum(1 for n in per_room.values() if n >= CENTRED_MIN_FACES)
    if len(emb) == 0:
        return Background(None, False, 0, rooms)
    return Background(emb.mean(axis=0), rooms >= CENTRED_MIN_ROOMS, len(emb), rooms)


def project(E: np.ndarray, bg: Background) -> np.ndarray:
    E2 = np.atleast_2d(np.asarray(E, dtype=np.float64))
    if bg.centred and bg.mu is not None:
        return unit(E2 - bg.mu)
    return unit(E2)


def reference(E: np.ndarray) -> np.ndarray:
    S = E @ E.T
    off = S[~np.eye(len(E), dtype=bool)]
    thr = np.quantile(off, REF_SEED_QUANTILE)
    seed = int(np.argmax((S >= thr).sum(axis=1)))
    ref = unit(E[S[seed] >= thr].mean(axis=0))
    for _ in range(REF_ROUNDS):
        sims = E @ ref
        ref = unit(E[sims >= np.quantile(sims, REF_KEEP_QUANTILE)].mean(axis=0))
    return ref


@dataclass(frozen=True)
class Identity:
    bg: Background
    ref: np.ndarray | None
    faces: int  # counted faces in her pool

    @property
    def mode(self) -> str:
        return "centred" if self.bg.centred else "raw"

    @property
    def known(self) -> bool:
        return self.ref is not None

    @property
    def her_min(self) -> float:
        return HER_CENTRED if self.bg.centred else HER_RAW

    @property
    def her_sure(self) -> float | None:
        return HER_SURE_CENTRED if self.bg.centred else None

    def sims(self, faces: Sequence[StoredFace]) -> np.ndarray:
        if self.ref is None:
            raise ValueError("identity unknown")
        return project(np.stack([f.emb for f in faces]), self.bg) @ self.ref


def identity_for(rows: Sequence[PhotoRow], bg: Background) -> Identity:
    every = [f for r in rows for f in r.faces]
    if len(every) < REF_MIN_FACES:
        return Identity(bg, None, len(every))
    solo = [r.faces[0] for r in rows if len(r.faces) == 1]
    chosen = solo if len(solo) >= REF_MIN_SOLO else every
    return Identity(bg, reference(project(np.stack([f.emb for f in chosen]), bg)), len(every))


def _area(f: StoredFace) -> float:
    return f.box[2] * f.box[3]


def _inside(box: tuple[float, float, float, float], w: int, h: int) -> bool:
    x, y, bw, bh = box
    t = INSIDE_TOLERANCE
    return x >= -t * w and y >= -t * h and x + bw <= (1 + t) * w and y + bh <= (1 + t) * h


def face_info(row: PhotoRow, ident: Identity) -> FaceInfo | None:
    """The photo's ``FaceInfo`` (``None`` for an unreadable file)."""
    if not row.readable:
        return None
    extra = {
        "her_min": ident.her_min,
        "her_sure": ident.her_sure,
        "luma_mean": row.luma_mean,
        "luma_std": row.luma_std,
    }
    if not row.faces:
        return FaceInfo(0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None, **extra)
    main_i = max(range(len(row.faces)), key=lambda i: _area(row.faces[i]))
    main = row.faces[main_i]
    her: float | None = None
    her_box = None
    if ident.known:
        sims = ident.sims(row.faces)
        best = int(np.argmax(sims))
        her = float(sims[main_i])
        if float(sims[best]) >= ident.her_min:
            her_box = row.faces[best].box
            her = max(her, float(sims[best]))
    return FaceInfo(
        len(row.faces), main.box, main.score, _inside(main.box, row.w, row.h),
        her, her_box, **extra,
    )


@dataclass(frozen=True)
class VideoVerdict:
    score: float
    start: float
    end: float
    focus: tuple[float, float] | None
    frames: int
    her_frames: int
    voted: bool


def _longest(flags: Sequence[bool]) -> tuple[int, int]:
    best = (0, 0)
    cur: int | None = None
    for i, ok in enumerate([*flags, False]):
        if ok and cur is None:
            cur = i
        elif not ok and cur is not None:
            if i - cur > best[1]:
                best = (cur, i - cur)
            cur = None
    return best


def video_verdict(row: VideoRow, ident: Identity) -> VideoVerdict | None:
    """§6.4 verdict of one video; ``None`` without frames or without a known identity."""
    if not row.frames or not ident.known:
        return None
    frames = row.frames
    faced_idx = [i for i, f in enumerate(frames) if f.face is not None]
    her = [False] * len(frames)
    if faced_idx:
        sims = ident.sims([f.face for f in frames if f.face is not None])
        for i, s in zip(faced_idx, sims):
            her[i] = float(s) >= ident.her_min
    voted = len(faced_idx) >= VOTE_MIN_FRAMES and sum(her) / len(faced_idx) >= VOTE_SHARE
    if voted:
        her = [f.face is not None for f in frames]
    a, n = _longest(her)
    run_s = n * FRAME_STEP_S
    if run_s < RUN_MIN_S:
        return VideoVerdict(0.0, 0.0, 0.0, None, len(frames), sum(her), voted)
    run = [f.face for f in frames[a : a + n] if f.face is not None]
    area = max(row.w * row.h, 1)
    ratio = float(np.mean([b.box[2] * b.box[3] / area for b in run]))
    solo = float(np.mean([f.n == 1 for f in frames[a : a + n]]))
    size = 1.0 if SIZE_GOOD[0] <= ratio <= SIZE_GOOD[1] else 0.6 if ratio <= SIZE_OK_MAX else 0.3
    share = sum(her) / len(frames)
    length = min(run_s, RUN_MAX_S)
    score = length / RUN_MAX_S * (0.5 + 0.5 * share) * size * (0.7 + 0.3 * solo)
    fx = float(np.mean([(b.box[0] + b.box[2] / 2) / max(row.w, 1) for b in run]))
    fy = float(np.mean([(b.box[1] + b.box[3] / 2) / max(row.h, 1) for b in run]))
    start = frames[a].t
    return VideoVerdict(
        round(score, 4), start, round(start + length, 2),
        (round(fx, 4), round(fy, 4)), len(frames), sum(her), voted,
    )
```

Then the ratchet. Add `"faces/identity.py"` to `RULE_MODULES` (after `"recap_photos.py"`). Raise `RULES_VERSION` in `recap.py` by one from its current value (18 when this plan was written). Run `uv run pytest -q backend/tests/test_memories_recap_rules_version.py`, which prints the new `PINNED = (N, '…')`, and pin it. Update the `recap.py` docstring and spec §10 ("eleven" → "twelve" rule modules; the identity row's dependencies).

- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_faces_identity.py backend/tests/test_memories_recap_photos.py backend/tests/test_memories_recap_slides.py backend/tests/test_memories_recap.py backend/tests/test_memories_recap_rules_version.py --cov=backend.services.memories.faces.identity --cov=backend.services.memories.recap_photos --cov-report=term-missing`. Expect all to pass, no missed line in either module, and the R1 suites unchanged. Then ruff and mypy.
- [ ] **Step 5: Commit** `feat(memories): tell her face from others in the recap pool`

---

### Task 5: Photo score — brightness floor, text overlap, video pick, payload objects

**Files:**
- Modify: `backend/services/memories/recap_photos.py`, `recap_slides_base.py` (`SlideInputs.videos`, `photo_json`), `recap_slides_year.py` (`slide_cover`), `recap_slides_fan.py` (`_letter_photo`), `recap_slides.py` (hero with `text_overlap`), `recap.py` (`RULES_VERSION` + 1), `test_memories_recap_rules_version.py` (re-pin), spec §6.3 (new paragraph "Brightness floor"), spec §9 Semantics (`Photo.face` is in fractions of the picture; `is_her` is `null` without a counted face or a known identity; `cover.video` fields)
- Test: `backend/tests/test_memories_recap_photos.py`, `backend/tests/test_memories_recap_slides.py` (append; update the two `photo_json` tests)

**Interfaces:**
- Consumes: `FaceInfo` (Task 4).
- Produces (`recap_photos.py`):

```python
LUMA_MEAN_MIN = 40.0      # below: near-black (validated on fixtures and the real-data pass)
LUMA_STD_MIN = 18.0       # below: near-blank (a flat graphic, a plain wall)
def is_dim(p: Photo) -> bool
def lit(photos: Sequence[Photo]) -> list[Photo]          # the photos that are not dim, else all
STAGE_W = 1280; STAGE_H = 800
TEXT_SIDES = ((0.34, (0.64, 1.0)), (0.66, (0.0, 0.36)))  # (face aim, text zone): text right, text left
FACE_HALF = 0.68; SIDE_MARGIN = 0.05
def text_overlap(p: Photo) -> float                      # 0..1, the share of her face under the text
VIDEO_MIN_SCORE = 0.3
@dataclass(frozen=True) class Video: key: Key; date: date; ts: datetime; media_file: str; score: float; start: float; end: float; focus: tuple[float, float]
def pick_video(videos: Sequence[Video]) -> Video | None
```

- `pick_pool`: the her photos when at least six exist and some of them are not dim (those, minus the dim ones), else `lit(photos)`. `month_best`: per month, the her photos that are not dim, else `lit(month's photos)`.
- `SlideInputs` gains `videos: tuple[Video, ...] = ()` (last field).
- `photo_json` `face` = `{x, y, w, h}` in fractions of `w` / `h` (four decimals), `None` when there is no box or no size. `is_her` = `f.her >= f.her_min`.
- `slide_cover` `video` = `{media_url, start, end, focus: {x, y}}` of `pick_video(inp.videos)`, or `None`. It logs `recap.select` with `slide="cover_video"`: `rule="video"` (score, message id) or `rule="none"`.
- `_letter_photo`: the candidates within ten days pass through `lit` first.
- `build_slides`: `pick_hero(inp.photos, sentence_day, text_overlap=text_overlap)`.

- [ ] **Step 1: Write the failing tests.** Append to `backend/tests/test_memories_recap_photos.py`:

```python
def blank(mean: float, std: float) -> FaceInfo:
    return FaceInfo(0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None, luma_mean=mean, luma_std=std)


def test_is_dim_rules():
    assert rp.is_dim(photo(1, D, faces=blank(20.0, 30.0)))  # near-black: a night sky
    assert rp.is_dim(photo(2, D, faces=blank(128.0, 5.0)))  # near-blank: a plain wall
    at_floor = blank(rp.LUMA_MEAN_MIN, rp.LUMA_STD_MIN)
    assert not rp.is_dim(photo(3, D, faces=at_floor))
    assert not rp.is_dim(photo(4, D))  # no store row: never dim


def test_a_dim_photo_is_never_picked_when_another_exists():
    night = photo(1, D, fav=True, score=400, faces=blank(15.0, 8.0))
    plain = photo(2, D + timedelta(days=1), score=50, faces=blank(110.0, 40.0))
    assert rp.pick_cover([night, plain], None) == plain
    assert rp.pick_hero([night, plain], D) == plain
    assert rp.month_best([night, plain])[D.month] == plain
    assert rp.poster_photos([night, plain], None, D) == [plain]
    assert rp.lit([night]) == [night]  # the only candidate stays
    assert rp.month_best([night])[D.month] == night


def test_dim_her_photos_give_way_to_bright_ones():
    hers = [photo(i, D, faces=replace(face(her=0.5), luma_mean=10.0, luma_std=5.0)) for i in range(6)]
    other = photo(9, D, faces=face(her=0.1))
    assert rp.pick_pool([*hers, other]) == [other]
    bright = replace(hers[0], faces=replace(hers[0].faces, luma_mean=90.0, luma_std=40.0))
    assert rp.pick_pool([bright, *hers[1:], other]) == [bright]
    assert rp.month_best([*hers, other])[D.month] == other


def test_a_photo_without_a_person_loses_to_any_counted_face():
    toy = photo(1, D, fav=True, score=400, faces=blank(120.0, 45.0))
    person = photo(2, D, score=0, faces=face(her=None))
    assert rp.base_score(person) > rp.base_score(toy)
    assert rp.month_best([toy, person])[D.month] == person


def test_text_overlap_takes_the_side_away_from_her_face():
    left = photo(1, D, w=1600, h=900, faces=replace(face(), main_box=(200.0, 200.0, 200.0, 200.0)))
    assert rp.text_overlap(left) == 0.0
    centre = photo(2, D, w=1600, h=900, faces=replace(face(), main_box=(500.0, 100.0, 600.0, 600.0)))
    assert rp.text_overlap(centre) == pytest.approx(0.155, abs=0.002)
    hers = replace(centre, faces=replace(centre.faces, her_box=(200.0, 200.0, 200.0, 200.0)))
    assert rp.text_overlap(hers) == 0.0  # her box wins over the main face
    assert rp.text_overlap(photo(3, D)) == 0.0
    assert rp.text_overlap(photo(4, D, w=None, h=None, faces=face())) == 0.0
    assert rp.pick_hero([centre, replace(left, key=(MEMBER, 9))], None, text_overlap=rp.text_overlap).key == (MEMBER, 9)


def test_pick_video_needs_the_floor_and_prefers_the_best():
    def v(i: int, score: float) -> rp.Video:
        day = D + timedelta(days=i)
        ts = datetime(day.year, day.month, day.day, 3, tzinfo=timezone.utc)
        return rp.Video((MEMBER, i), day, ts, f"v{i}.mp4", score, 1.0, 5.0, (0.5, 0.4))

    assert rp.pick_video([]) is None
    assert rp.pick_video([v(1, 0.29)]) is None
    assert rp.pick_video([v(1, 0.3), v(2, 0.8)]).key == (MEMBER, 2)
    assert rp.pick_video([v(1, 0.5), v(2, 0.5)]).key == (MEMBER, 2)  # newer on ties
```

In `backend/tests/test_memories_recap_slides.py`, change the expected `face` of `test_photo_json_with_size_and_her_box` to `{"x": 0.0083, "y": 0.025, "w": 0.025, "h": 0.05}`. In `test_photo_json_main_box_and_unknown_or_other_identity`, the main box becomes `{"x": 0.0008, "y": 0.0025, "w": 0.0025, "h": 0.005}`. Then append:

```python
def test_photo_json_face_needs_a_size_and_follows_the_mode() -> None:
    raw = FaceInfo(1, (10.0, 20.0, 30.0, 40.0), 0.9, True, 0.5, None, her_min=0.60, her_sure=None)
    j = rs.photo_json(inputs(), pic(5, date(2026, 3, 4), w=None, h=None, faces=raw))
    assert j["face"] is None and j["is_her"] is False


def test_cover_plays_the_best_video() -> None:
    v = Video((MEMBER, 70), date(2026, 5, 1), datetime(2026, 5, 1, 3, tzinfo=timezone.utc),
              "m/v70.mp4", 0.62, 1.5, 6.0, (0.4, 0.3))
    low = replace(v, key=(MEMBER, 71), score=0.2)
    inp = replace(inputs(), videos=(v, low))
    with capture_logs() as logs:
        data = rs.slide_cover(inp, None, {})
    assert data["video"] == {"media_url": MEDIA + "m/v70.mp4", "start": 1.5, "end": 6.0, "focus": {"x": 0.4, "y": 0.3}}
    assert {"event": "recap.select", "slide": "cover_video", "rule": "video", "score": 0.62,
            "message_id": 70, "log_level": "info"} in logs
    only_low = replace(inputs(), videos=(low,))
    assert rs.slide_cover(only_low, None, {})["video"] is None


def test_letter_photo_skips_a_dim_neighbour() -> None:
    dark = pic(1, date(2026, 9, 15), faces=FaceInfo(0, (0.0, 0.0, 0.0, 0.0), 0.0, False, None, None, luma_mean=8.0, luma_std=3.0))
    ok = pic(2, date(2026, 9, 20))
    photo_, rule = rsf._letter_photo(inputs(photos=[dark, ok]), date(2026, 9, 15), None, {}, None)
    assert photo_ == ok and rule == "near"
```

(Import `Video` from `recap_photos`, `replace` from `dataclasses`, `capture_logs` from `structlog.testing`, and `recap_slides_fan as rsf` at the top of the test module if they are not imported yet. The `pic` helper takes `faces=`.)

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap_photos.py backend/tests/test_memories_recap_slides.py`. Expect failure (`is_dim` and the other new names are missing, and the expected boxes are now fractions).

- [ ] **Step 3: Implement.** Add to `recap_photos.py` (constants next to the others; extend the module docstring with one paragraph each for the floor, the overlap and the video pick):

```python
LUMA_MEAN_MIN = 40.0  # 0–255 on the detection image: below is near-black (a night sky)
LUMA_STD_MIN = 18.0  # below is near-blank (a plain wall, a flat graphic)
VIDEO_MIN_SCORE = 0.3
STAGE_W, STAGE_H = 1280, 800
TEXT_SIDES = ((0.34, (0.64, 1.0)), (0.66, (0.0, 0.36)))  # (face aim, text zone)
FACE_HALF = 0.68  # half extent of the face band, as a share of the face width
SIDE_MARGIN = 0.05  # the second side must be this much better to win


def is_dim(p: Photo) -> bool:
    """Near-black or near-blank by the stored luma; ``False`` when unknown."""
    f = p.faces
    if f is None or f.luma_mean is None or f.luma_std is None:
        return False
    return f.luma_mean < LUMA_MEAN_MIN or f.luma_std < LUMA_STD_MIN


def lit(photos: Sequence[Photo]) -> list[Photo]:
    """``photos`` without the dim ones, unless every one is dim (then all of them)."""
    keep = [p for p in photos if not is_dim(p)]
    return keep if keep else list(photos)


def pick_pool(photos: Sequence[Photo]) -> list[Photo]:
    """The bright "her" photos when at least six "her" photos exist, else ``lit(photos)``."""
    mine = [p for p in photos if _is_her(p)]
    bright = [p for p in mine if not is_dim(p)]
    if len(mine) >= POOL_MIN_HER and bright:
        return bright
    return lit(photos)


def month_best(photos: Sequence[Photo]) -> dict[int, Photo]:
    """Per month of ``Photo.date`` the best base: bright "her" photos, else ``lit`` of all."""
    by_month: dict[int, list[Photo]] = defaultdict(list)
    for p in photos:
        by_month[p.date.month].append(p)
    out: dict[int, Photo] = {}
    for month, items in by_month.items():
        candidates = [p for p in items if _is_her(p) and not is_dim(p)] or lit(items)
        out[month] = max(candidates, key=lambda p: _rank(p, base_score(p)))
    return out


def _face_x(w: int, cx: float, s: float, aim: float) -> float:
    over = w * s - STAGE_W
    off = min(max(cx * s - aim * STAGE_W, 0.0), over)
    return (cx * s - off) / STAGE_W


def text_overlap(p: Photo) -> float:
    """§6.3 hero: the share of her face (her box, else the main face) under the sentence.

    The landscape hero is cover-fitted to the 1280 × 800 stage with the
    face aimed at 34 % (text on the right, zone 64–100 %) or at 66 % (text
    on the left, zone 0–36 %). The face band is ``FACE_HALF`` × its width on
    each side of its centre. The right side is kept unless the left one
    overlaps at least ``SIDE_MARGIN`` less. 0 without face data or size.
    """
    f = p.faces
    if f is None or f.count < 1 or not p.w or not p.h:
        return 0.0
    box = f.her_box or f.main_box
    cx = box[0] + box[2] / 2
    s = max(STAGE_W / p.w, STAGE_H / p.h)
    half = box[2] * s / STAGE_W * FACE_HALF
    best: float | None = None
    for aim, (z0, z1) in TEXT_SIDES:
        c = _face_x(p.w, cx, s, aim)
        a, b = c - half, c + half
        ov = max(0.0, min(b, z1) - max(a, z0)) / max(b - a, 1e-6)
        if best is None or ov < best - SIDE_MARGIN:
            best = ov
    return best if best is not None else 0.0


@dataclass(frozen=True)
class Video:
    """A ★ video of the period with its §6.4 verdict (``focus`` in fractions of the frame)."""

    key: Key
    date: date
    ts: datetime
    media_file: str
    score: float
    start: float
    end: float
    focus: tuple[float, float]


def pick_video(videos: Sequence[Video]) -> Video | None:
    """§6.4: the best video scoring at least ``VIDEO_MIN_SCORE`` (ties: newer, higher key)."""
    ok = [v for v in videos if v.score >= VIDEO_MIN_SCORE]
    return max(ok, key=lambda v: (v.score, v.ts, v.key), default=None)
```

`recap_slides_base.py`: import `Video`. Add the field `videos: tuple[Video, ...] = ()` at the end of `SlideInputs` (comment: "★ videos of the period with a §6.4 verdict"). `photo_json`:

```python
    f = p.faces
    box = None
    if f is not None:
        box = f.her_box or (f.main_box if f.count >= 1 else None)
    face = None
    if box is not None and p.w and p.h:
        face = {
            "x": round(box[0] / p.w, 4),
            "y": round(box[1] / p.h, 4),
            "w": round(box[2] / p.w, 4),
            "h": round(box[3] / p.h, 4),
        }
    return {
        ...,
        "face": face,
        "is_her": None if f is None or f.her is None else f.her >= f.her_min,
        ...,
    }
```

Update its docstring: the face is in fractions of the picture, and `None` without a box or a size. Remove the now-unused `HER` import.

`recap_slides_year.slide_cover`:

```python
    video = pick_video(inp.videos)
    if video is None:
        select("cover_video", "none")
    else:
        select("cover_video", "video", video.score, video.key[1])
    return {
        "photo": None if cover is None else photo_json(inp, cover),
        "video": None
        if video is None
        else {
            "media_url": media_url_of(inp.service, video.media_file),
            "start": video.start,
            "end": video.end,
            "focus": {"x": video.focus[0], "y": video.focus[1]},
        },
        "film": [...],  # unchanged
    }
```

Rewrite its docstring (no more "arrives in a later wave"). Then `recap_slides_fan._letter_photo`: wrap the `near` list in `lit(...)` (import `lit`), and add one sentence to its docstring. Then `recap_slides.build_slides`: `hero = pick_hero(inp.photos, sentence_day, text_overlap=text_overlap)` (import `text_overlap`).

Ratchet: raise `RULES_VERSION` by one, run the ratchet test, and pin the printed pair. Spec §6.3: add after the month-best bullet:

> **Brightness floor.** With face data, a photo is *dim* when the mean luma of its 320 px detection image is below 40 (near-black) or the standard deviation is below 18 (near-blank), on 0–255. A dim photo is never picked for the hero, the cover, the poster, a month or the letter polaroid while any candidate that is not dim exists. A photo without a counted face scores at least about 10 below any photo with one.

Spec §9 Semantics: replace "`face` and `is_her` are `null` until the faces wave" with:

> `face` is her box (else the largest counted face) in fractions of the picture as it is displayed (EXIF orientation applied), `null` without a counted face or a known size. `is_her` is `null` without a counted face or a known identity. `cover.video` is the best ★ video with a §6.4 score ≥ 0.3: `start` / `end` in seconds of the clip, `focus` the mean face centre in fractions of the frame. Otherwise `null`.

- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_memories_recap_photos.py backend/tests/test_memories_recap_slides.py backend/tests/test_memories_recap.py backend/tests/test_memories_recap_rules_version.py --cov=backend.services.memories.recap_photos --cov=backend.services.memories.recap_slides_base --cov=backend.services.memories.recap_slides_year --cov=backend.services.memories.recap_slides_fan --cov=backend.services.memories.recap_slides --cov-report=term-missing`. Expect all to pass with no missed line. The contract test does not rewrite `recap_v7.json`: without face data nothing changes. Then ruff and mypy.
- [ ] **Step 5: Commit** `feat(memories): pick bright photos of her and the cover video`

---

### Task 6: `faces/worker.py` — the face thread

**Files:**
- Create: `backend/services/memories/faces/worker.py`
- Test: `backend/tests/test_faces_worker.py`

**Interfaces:**
- Consumes: `detector.FaceEngine`, `detector.OpenCVEngine`, `detector.FacesUnavailable`, `detector.MODEL_ID`, `store.stamp`, `store.fresh`, `store.put_photo`, `store.put_video`, `low_priority.enter_background_mode`, `shutdown_state.is_shutting_down`, `media_pregen.default_is_busy` (imported lazily).
- Produces:

```python
P_PICK, P_RECAP, P_OSHI, P_BACKGROUND = 0, 1, 2, 3
POLL_PAUSED_S = 2.0; IDLE_WAIT_S = 1.0; STOP_TIMEOUT_S = 5.0; WAIT_POLL_S = 0.1
@dataclass(frozen=True) class FaceJob: kind: Literal["photo", "video"]; service_dir: str; member_dir: str; media_file: str; path: Path   # .key
class FaceWorker:
    def __init__(self, *, engine_factory: Callable[[], FaceEngine] = OpenCVEngine,
                 is_busy: Callable[[], str | None] = <media_pregen.default_is_busy>,
                 thread_factory: Callable[..., threading.Thread] = threading.Thread,
                 poll_s: float = POLL_PAUSED_S) -> None
    thread: threading.Thread | None
    def start(self) -> None
    def available(self) -> bool                     # not unavailable / stopped (true before the models load)
    @property def model_id(self) -> str
    def enqueue(self, jobs: Sequence[FaceJob], priority: int) -> int
    def pending(self, jobs: Sequence[FaceJob]) -> int
    async def wait_for(self, jobs: Sequence[FaceJob], timeout_s: float) -> bool
    def snapshot(self) -> dict[str, Any]           # state, paused_reason, pending, queued, done, skipped, failed, missing, unreadable
    async def stop(self) -> None
def start(**kwargs: Any) -> FaceWorker               # the app's worker (once)
def active() -> FaceWorker | None
async def stop() -> None                             # the _writer_stops hook
def _reset_for_tests() -> None
```

- [ ] **Step 1: Write the failing tests** (`backend/tests/test_faces_worker.py`):

```python
"""The face worker (spec §6.5) with a fake engine: priorities, pause, failures, wait."""

from __future__ import annotations

import pytest
from structlog.testing import capture_logs

from backend.services import low_priority
from backend.services.memories import index as mi
from backend.services.memories.faces import store
from backend.services.memories.faces import worker as fw
from backend.services.memories.faces.detector import VideoFrame
from backend.services.memories.faces.worker import (
    P_BACKGROUND,
    P_OSHI,
    P_PICK,
    P_RECAP,
    FaceJob,
    FaceWorker,
)
from backend.tests.faces_fakes import FakeEngine, face_at, photo_result, unit_vec, video_result


@pytest.fixture(autouse=True)
def db(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    store._reset_for_tests()
    fw._reset_for_tests()
    yield
    fw._reset_for_tests()


def jobs(tmp_path, names, kind="photo"):
    out = []
    for n in names:
        p = tmp_path / n
        p.write_bytes(b"x")
        out.append(FaceJob(kind, "svc", "room", f"room/{n}", p))
    return out


def make(engine, busy=lambda: None) -> FaceWorker:
    return FaceWorker(engine_factory=lambda: engine, is_busy=busy, poll_s=0.01)


def test_queue_keeps_the_better_priority_and_never_doubles(tmp_path):
    w = make(FakeEngine())
    (a,) = jobs(tmp_path, ["a.jpg"])
    assert w.enqueue([a], P_BACKGROUND) == 1
    assert w.enqueue([a], P_BACKGROUND) == 0
    assert w.enqueue([a], P_OSHI) == 1
    assert w.snapshot()["pending"] == 1 and w.pending([a]) == 1


@pytest.mark.asyncio
async def test_priority_order_then_first_queued(tmp_path, monkeypatch):
    entered: list[bool] = []
    monkeypatch.setattr(low_priority, "enter_background_mode", lambda: entered.append(True))
    eng = FakeEngine()
    w = make(eng)
    a, b, c, d = jobs(tmp_path, ["a.jpg", "b.jpg", "c.jpg", "d.jpg"])
    w.enqueue([a, b], P_BACKGROUND)
    w.enqueue([c], P_RECAP)
    w.enqueue([d], P_PICK)
    with capture_logs() as logs:
        w.start()
        assert await w.wait_for([a, b, c, d], 5.0)
        await w.stop()
    assert eng.seen == ["d.jpg", "c.jpg", "a.jpg", "b.jpg"] and eng.loads == 1
    assert entered == [True]
    (batch,) = [e for e in logs if e["event"] == "faces.batch"]
    assert batch["done"] == 4 and "seconds" in batch
    assert not w.available() and w.enqueue([a], P_PICK) == 0


@pytest.mark.asyncio
async def test_models_load_only_with_the_first_job(tmp_path):
    eng = FakeEngine()
    w = make(eng)
    w.start()
    await asyncio.sleep(0.2)
    assert eng.loads == 0 and w.snapshot()["state"] == "idle"
    j = jobs(tmp_path, ["late.jpg"])
    w.enqueue(j, P_RECAP)
    assert await w.wait_for(j, 5.0) and eng.loads == 1
    await w.stop()


@pytest.mark.asyncio
async def test_background_jobs_wait_for_sync_but_a_recap_does_not(tmp_path):
    busy = {"reason": "sync"}
    eng = FakeEngine()
    w = make(eng, busy=lambda: busy["reason"])
    bg, urgent = jobs(tmp_path, ["bg.jpg", "u.jpg"])
    with capture_logs() as logs:
        w.enqueue([bg], P_BACKGROUND)
        w.start()
        assert not await w.wait_for([bg], 0.3)
        w.enqueue([urgent], P_RECAP)
        assert await w.wait_for([urgent], 5.0)
        assert eng.seen == ["u.jpg"]
        busy["reason"] = None
        assert await w.wait_for([bg], 5.0)
        await w.stop()
    states = [(e["state"], e["reason"]) for e in logs if e["event"] == "faces.pause"]
    assert ("paused", "sync") in states and ("resumed", "sync") in states


@pytest.mark.asyncio
async def test_budget_full_never_pauses_and_shutdown_pauses_everything(tmp_path):
    w = make(FakeEngine(), busy=lambda: "budget_full")
    j = jobs(tmp_path, ["a.jpg"])
    w.enqueue(j, P_BACKGROUND)
    w.start()
    assert await w.wait_for(j, 5.0)
    await w.stop()
    w2 = make(FakeEngine(), busy=lambda: "shutdown")
    k = jobs(tmp_path, ["b.jpg"])
    w2.enqueue(k, P_PICK)
    w2.start()
    assert not await w2.wait_for(k, 0.3)
    await w2.stop()


@pytest.mark.asyncio
async def test_a_busy_check_that_raises_does_not_stop_the_worker(tmp_path):
    def broken():
        raise RuntimeError("invented")

    w = make(FakeEngine(), busy=broken)
    j = jobs(tmp_path, ["a.jpg"])
    with capture_logs() as logs:
        w.enqueue(j, P_BACKGROUND)
        w.start()
        assert await w.wait_for(j, 5.0)
        await w.stop()
    assert any(e["event"] == "faces.busy_check_failed" for e in logs)


@pytest.mark.asyncio
@pytest.mark.parametrize(("engine", "reason"), [(FakeEngine(fail_load="model_missing"), "model_missing"), (None, "load_failed")])
async def test_a_failed_load_makes_the_worker_unavailable(tmp_path, engine, reason):
    def factory():
        if engine is None:
            raise OSError("invented")
        return engine

    w = FaceWorker(engine_factory=factory, is_busy=lambda: None, poll_s=0.01)
    j = jobs(tmp_path, ["a.jpg"])
    with capture_logs() as logs:
        w.enqueue(j, P_RECAP)
        w.start()
        assert not await w.wait_for(j, 5.0)
    assert not w.available() and w.enqueue(j, P_RECAP) == 0
    (ev,) = [e for e in logs if e["event"] == "faces.unavailable"]
    assert ev["reason"] == reason and ev["dropped"] == 1
    await w.stop()


@pytest.mark.asyncio
async def test_outcomes_are_counted_and_stored(tmp_path):
    one = photo_result(w=40, h=30, faces=[face_at(1, 2, 30, 20, emb=unit_vec(1))])
    clip = video_result([VideoFrame(0.0, 1, face_at(1, 1, 50, 50, emb=unit_vec(2)))])
    eng = FakeEngine(photos={"face.jpg": one, "bad.jpg": None}, videos={"v.mp4": clip}, raise_on={"boom.jpg"})
    w = make(eng)
    face, bad, boom = jobs(tmp_path, ["face.jpg", "bad.jpg", "boom.jpg"])
    (vid,) = jobs(tmp_path, ["v.mp4"], kind="video")
    gone = FaceJob("photo", "svc", "room", "room/gone.jpg", tmp_path / "gone.jpg")
    every = [face, bad, boom, vid, gone]
    with capture_logs() as logs:
        w.enqueue(every, P_RECAP)
        w.start()
        assert await w.wait_for(every, 5.0)
    snap = w.snapshot()
    assert (snap["done"], snap["unreadable"], snap["failed"], snap["missing"]) == (2, 1, 1, 1)
    assert any(e["event"] == "faces.item_failed" and e["error_type"] == "RuntimeError" for e in logs)
    wanted = {("room", "room/face.jpg"): store.stamp(face.path), ("room", "room/bad.jpg"): store.stamp(bad.path)}
    rows = store.photo_rows("svc", eng.model_id, wanted)
    assert rows[("room", "room/face.jpg")].faces[0].box == (1.0, 2.0, 30.0, 20.0)
    assert not rows[("room", "room/bad.jpg")].readable
    assert store.video_rows("svc", eng.model_id, {("room", "room/v.mp4"): store.stamp(vid.path)})
    w.enqueue([face, bad], P_RECAP)
    assert await w.wait_for([face, bad], 5.0)
    assert w.snapshot()["skipped"] == 2
    await w.stop()
    assert w.snapshot()["state"] == "stopped"


@pytest.mark.asyncio
async def test_module_api(tmp_path):
    assert fw.active() is None
    a = fw.start(engine_factory=FakeEngine, is_busy=lambda: None, poll_s=0.01)
    assert fw.start() is a and fw.active() is a and a.model_id
    await fw.stop()
    assert fw.active() is None
    await fw.stop()  # no worker: a no-op
```

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_faces_worker.py`. Expect failure (`worker` missing).

- [ ] **Step 3: Implement** `backend/services/memories/faces/worker.py`:

```python
"""The face worker (spec §6.5): one daemon thread owns the models and analyses queued files.

- **One thread** (``faces``), a plain daemon ``threading.Thread`` like
  ``media_pregen``'s, so it is never joined at exit. It enters Windows
  background mode (``low_priority``), then waits for the first job and only
  then loads the engine (hashes, OpenCV, both models). A load failure makes
  the worker ``unavailable`` for the session (``faces.unavailable``,
  ``reason``, ``dropped``). Every queued and later job is dropped, and the
  recap builds without faces.
- **Priority queue**: :data:`P_PICK` < :data:`P_RECAP` < :data:`P_OSHI` <
  :data:`P_BACKGROUND` (lower first, then first queued). A file queued again
  keeps its better priority, and nothing is queued twice.
- **Pause**: before every job the predicate (default
  ``media_pregen.default_is_busy``) is asked. Its ``budget_full`` (the
  thumbnail cache) never pauses this worker. A job at :data:`P_RECAP` or
  better yields only to ``shutdown`` (the fan is waiting on it); a background
  job yields to every other reason. While paused the thread checks again
  every ``poll_s``. Each pause and resume logs ``faces.pause`` once
  (``state``, ``reason``, ``paused_ms``). A predicate that raises counts as
  not busy (``faces.busy_check_failed``).
- **Per job**: the file's stamp. A missing file is ``missing``; a fresh
  store row is ``skipped``; otherwise the file is analysed and stored (an
  unreadable file is stored as such, ``unreadable``, so it is not retried
  until it changes). An exception is ``failed`` (``faces.item_failed``,
  ``error_type``) and nothing is stored.
- **Progress**: :meth:`FaceWorker.snapshot`. When the queue runs dry,
  ``faces.batch`` logs the counts of that stretch and its ``seconds``.
- **Waiting**: :meth:`FaceWorker.wait_for` returns ``True`` when none of the
  given jobs is pending, and ``False`` when the worker is unavailable or
  stopped or the timeout passes. It polls every :data:`WAIT_POLL_S` and
  counts its polls, so it never depends on a clock.
- **Stop**: :func:`stop` (a ``_writer_stops`` hook) sets the stop flag and
  waits at most :data:`STOP_TIMEOUT_S` for the thread. A thread inside an
  analysis is abandoned (it is a daemon).

Logs carry codes, counts, priorities and durations only: never a path, a
name or an embedding (``faces.state``, ``faces.queued``, ``faces.item``
(debug), ``faces.batch``, ``faces.pause``, ``faces.unavailable``,
``faces.item_failed``, ``faces.busy_check_failed``).
"""

from __future__ import annotations

import asyncio
import heapq
import itertools
import math
import threading
import time
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import structlog

from backend.services import low_priority, shutdown_state
from backend.services.memories.faces import store
from backend.services.memories.faces.detector import (
    MODEL_ID,
    FaceEngine,
    FacesUnavailable,
    OpenCVEngine,
)

logger = structlog.get_logger(__name__)

P_PICK, P_RECAP, P_OSHI, P_BACKGROUND = 0, 1, 2, 3
POLL_PAUSED_S = 2.0
IDLE_WAIT_S = 1.0
STOP_TIMEOUT_S = 5.0
WAIT_POLL_S = 0.1
_COUNTS = ("queued", "done", "skipped", "failed", "missing", "unreadable")

JobKey = tuple[str, str, str, str]


@dataclass(frozen=True)
class FaceJob:
    """One file to analyse; ``media_file`` is service-relative with ``/``."""

    kind: Literal["photo", "video"]
    service_dir: str
    member_dir: str
    media_file: str
    path: Path

    @property
    def key(self) -> JobKey:
        return (self.kind, self.service_dir, self.member_dir, self.media_file)


def _default_is_busy() -> str | None:
    from backend.services.media_pregen import default_is_busy

    return default_is_busy()


class FaceWorker:
    """See the module docstring."""

    def __init__(
        self,
        *,
        engine_factory: Callable[[], FaceEngine] = OpenCVEngine,
        is_busy: Callable[[], str | None] = _default_is_busy,
        thread_factory: Callable[..., threading.Thread] = threading.Thread,
        poll_s: float = POLL_PAUSED_S,
    ) -> None:
        self._engine_factory = engine_factory
        self._is_busy = is_busy
        self._thread_factory = thread_factory
        self._poll_s = poll_s
        self._cv = threading.Condition()
        self._heap: list[tuple[int, int, JobKey]] = []
        self._pending: dict[JobKey, tuple[int, FaceJob]] = {}
        self._seq = itertools.count()
        self._stop = threading.Event()
        self._state = "idle"
        self._reason: str | None = None
        self._paused_at = 0.0
        self._counts: Counter[str] = Counter()
        self._batch: Counter[str] = Counter()
        self._batch_started: float | None = None
        self._model_id = MODEL_ID
        self.thread: threading.Thread | None = None

    # --- any thread -------------------------------------------------------------

    def start(self) -> None:
        if self.thread is None:
            self.thread = self._thread_factory(target=self._run, name="faces", daemon=True)
            self.thread.start()

    def available(self) -> bool:
        with self._cv:
            return self._state not in ("unavailable", "stopped")

    @property
    def model_id(self) -> str:
        return self._model_id

    def enqueue(self, jobs: Sequence[FaceJob], priority: int) -> int:
        added = 0
        with self._cv:
            if self._state in ("unavailable", "stopped"):
                return 0
            for job in jobs:
                have = self._pending.get(job.key)
                if have is not None and have[0] <= priority:
                    continue
                self._pending[job.key] = (priority, job)
                heapq.heappush(self._heap, (priority, next(self._seq), job.key))
                added += 1
            if added:
                self._counts["queued"] += added
                self._cv.notify_all()
            pending = len(self._pending)
        if added:
            logger.info("faces.queued", jobs=added, priority=priority, pending=pending)
        return added

    def pending(self, jobs: Sequence[FaceJob]) -> int:
        with self._cv:
            return sum(1 for j in jobs if j.key in self._pending)

    async def wait_for(self, jobs: Sequence[FaceJob], timeout_s: float) -> bool:
        polls = max(0, math.ceil(max(0.0, timeout_s) / WAIT_POLL_S))
        for i in range(polls + 1):
            if not self.available():
                return False
            if self.pending(jobs) == 0:
                return True
            if i < polls:
                await asyncio.sleep(WAIT_POLL_S)
        return False

    def snapshot(self) -> dict[str, Any]:
        with self._cv:
            return {
                "state": self._state,
                "paused_reason": self._reason,
                "pending": len(self._pending),
                **{k: self._counts[k] for k in _COUNTS},
            }

    async def stop(self) -> None:
        self._stop.set()
        with self._cv:
            self._cv.notify_all()
        t = self.thread
        if t is not None and t.is_alive():
            await asyncio.to_thread(t.join, STOP_TIMEOUT_S)
        with self._cv:
            self._state = "stopped"
            self._pending.clear()
            self._heap.clear()
        logger.info("faces.state", state="stopped")

    # --- the face thread --------------------------------------------------------

    def _stopping(self) -> bool:
        return self._stop.is_set() or shutdown_state.is_shutting_down()

    def _set_state(self, state: str) -> None:
        with self._cv:
            changed = state != self._state
            self._state = state
        if changed:
            logger.info("faces.state", state=state)

    def _run(self) -> None:
        low_priority.enter_background_mode()
        with self._cv:
            while not self._heap and not self._stopping():
                self._cv.wait(IDLE_WAIT_S)
        if self._stopping():
            return
        self._set_state("loading")
        try:
            engine = self._engine_factory()
            engine.load()
        except FacesUnavailable as exc:
            self._unavailable(exc.reason, None)
            return
        except Exception as exc:  # noqa: BLE001 - any load failure turns faces off
            self._unavailable("load_failed", type(exc).__name__)
            return
        self._model_id = engine.model_id
        self._set_state("running")
        while not self._stopping():
            nxt = self._next()
            if nxt is None:
                continue
            priority, job = nxt
            reason = self._pause_reason(priority)
            if reason is not None:
                self._pause(reason)
                self._stop.wait(self._poll_s)
                continue
            self._resume()
            self._process(engine, job)
            with self._cv:
                self._pending.pop(job.key, None)

    def _next(self) -> tuple[int, FaceJob] | None:
        with self._cv:
            while self._heap:
                priority, _, key = self._heap[0]
                have = self._pending.get(key)
                if have is None or have[0] != priority:
                    heapq.heappop(self._heap)  # stale: done, or queued again higher
                    continue
                return have
            self._flush_batch_locked()
            self._cv.wait(IDLE_WAIT_S)
            return None

    def _pause_reason(self, priority: int) -> str | None:
        try:
            reason = self._is_busy()
        except Exception as exc:  # noqa: BLE001 - a broken check never stops the worker
            logger.warning("faces.busy_check_failed", error_type=type(exc).__name__)
            return None
        if reason == "budget_full":
            return None
        if priority <= P_RECAP and reason != "shutdown":
            return None
        return reason

    def _pause(self, reason: str) -> None:
        if reason == self._reason:
            return
        if self._reason is None:
            self._paused_at = time.monotonic()
        self._reason = reason
        logger.info("faces.pause", state="paused", reason=reason, paused_ms=0)
        self._set_state("paused")

    def _resume(self) -> None:
        if self._reason is None:
            return
        logger.info(
            "faces.pause",
            state="resumed",
            reason=self._reason,
            paused_ms=round((time.monotonic() - self._paused_at) * 1000),
        )
        self._reason = None
        self._set_state("running")

    def _process(self, engine: FaceEngine, job: FaceJob) -> None:
        started = time.monotonic()
        st = store.stamp(job.path)
        outcome: str
        if st is None:
            outcome = "missing"
        elif store.fresh(job.kind, job.service_dir, job.member_dir, job.media_file, st, engine.model_id):
            outcome = "skipped"
        else:
            try:
                if job.kind == "photo":
                    res = engine.analyse_photo(job.path)
                    store.put_photo(job.service_dir, job.member_dir, job.media_file, st, engine.model_id, res)
                    outcome = "done" if res is not None else "unreadable"
                else:
                    vres = engine.analyse_video(job.path)
                    store.put_video(job.service_dir, job.member_dir, job.media_file, st, engine.model_id, vres)
                    outcome = "done" if vres is not None else "unreadable"
            except Exception as exc:  # noqa: BLE001 - one bad file never stops the worker
                logger.warning("faces.item_failed", kind=job.kind, error_type=type(exc).__name__)
                outcome = "failed"
        with self._cv:
            self._counts[outcome] += 1
            self._batch[outcome] += 1
            if self._batch_started is None:
                self._batch_started = started
        logger.debug(
            "faces.item", kind=job.kind, outcome=outcome,
            ms=round((time.monotonic() - started) * 1000),
        )

    def _flush_batch_locked(self) -> None:
        if not self._batch or self._batch_started is None:
            return
        logger.info(
            "faces.batch",
            **{k: self._batch[k] for k in _COUNTS[1:]},
            seconds=round(time.monotonic() - self._batch_started, 1),
        )
        self._batch.clear()
        self._batch_started = None

    def _unavailable(self, reason: str, error_type: str | None) -> None:
        with self._cv:
            dropped = len(self._pending)
            self._pending.clear()
            self._heap.clear()
            self._state = "unavailable"
        logger.warning("faces.unavailable", reason=reason, dropped=dropped, error_type=error_type)


# --- the module API ---------------------------------------------------------------

_active: FaceWorker | None = None


def start(**kwargs: Any) -> FaceWorker:
    """Create and start the app's worker (once; later calls return it)."""
    global _active
    if _active is None:
        _active = FaceWorker(**kwargs)
        _active.start()
    return _active


def active() -> FaceWorker | None:
    return _active


async def stop() -> None:
    """Stop the worker (the ``_writer_stops`` hook). A no-op when none runs."""
    global _active
    worker, _active = _active, None
    if worker is not None:
        await worker.stop()


def _reset_for_tests() -> None:
    global _active
    _active = None
```

(The test module needs `import asyncio` at the top.)

- [ ] **Step 4: Run** the test file with `--cov=backend.services.memories.faces.worker --cov-report=term-missing` (no missed line; add a test for any branch the run shows uncovered), then ruff and mypy. Run it three times in a row to check that it is not flaky: `for i in 1 2 3; do uv run pytest -q backend/tests/test_faces_worker.py || break; done`.
- [ ] **Step 5: Commit** `feat(memories): run face analysis on a background thread`

---

### Task 7: Wire faces into the recap — pool jobs, attach, 12 s wait, state, cache

**Files:**
- Modify: `backend/services/memories/people.py` (`media_rel`), `backend/services/memories/recap_inputs.py`, `backend/services/memories/recap.py`, `backend/tests/test_memories_recap_rules_version.py` (re-pin), the spec §6.5 (the wait is counted from the request's start; the `faces` states; the cache token) and §10 (the cache sentence names the token), `frontend/src/features/memories/recap/api.ts`, `slides/Cover.tsx`, `slides/kit/objpos.ts` (comments only)
- Regenerate: `frontend/src/features/memories/recap/__fixtures__/contract/recap_v7.json` (new case `faces_ready`)
- Test: `backend/tests/test_memories_recap.py` (replace `test_partial_faces_are_never_cached`; add the tests below), `backend/tests/test_memories_people.py` or the module where `media_file_for` is tested (append `media_rel`)

**Interfaces:**
- Consumes: `worker.FaceJob`, `worker.active`, `worker.P_RECAP`, `store.stamp`, `store.photo_rows`, `store.video_rows`, `store.embeddings`, `store.generation`, `identity.*`, `recap_photos.Video`.
- Produces:

```python
# people.py
def media_rel(media_file: str | None) -> str | None      # media_file_for(fact) == media_rel(fact.media_file)

# recap_inputs.py
VIDEO_POOL = 6
def period_items(own: Sequence[Item], period: Period) -> tuple[Item, ...]
def pool_photos(items: Sequence[Item], texts: Callable[[str, int], str]) -> list[Photo]       # no sizes
def pool_videos(items: Sequence[Item]) -> list[Item]                                         # newest six ★ videos
def face_jobs(service_data_dir: Path, items: Sequence[Item], load: TextLoader) -> list[FaceJob]
def face_jobs_for(service_data_dir: Path, summary: mi.MemberSummary, tagged: Sequence[Item], year: int, now: datetime) -> list[FaceJob]
@dataclass(frozen=True) class FaceData: state: str; photos: tuple[Photo, ...]; videos: tuple[Video, ...]; missing: int; identity: str; faces: int; her: int; not_her: int; dim: int
def attach_faces(service_data_dir: Path, photos: Sequence[Photo], videos: Sequence[Item], model: str | None) -> FaceData
def build_inputs(..., faces_model: str | None = None) -> tuple[SlideInputs, InputStats]
# InputStats gains (defaulted, last): faces: str = "unavailable", faces_missing: int = 0, identity: str = "off",
#   faces_counted: int = 0, her_photos: int = 0, not_her_photos: int = 0, dim_photos: int = 0, videos_scored: int = 0

# recap.py
FACE_WAIT_S = 12.0
def _face_worker() -> FaceWorker | None
def _faces_token(model: str | None) -> str              # "faces-off" or f"{model}:{store.generation()}"
_data_hash(service_data_dir, rooms, phase, now, faces_token: str) -> str
_build_sync(..., quiet_days, faces_model: str | None) -> dict
```

Rules:
- `attach_faces` with `model=None` gives `FaceData("unavailable", photos, (), 0, "off", 0, 0, 0, 0)`, and nothing is read. Otherwise it stats every pool photo and video by `media_rel`. A file that does not exist is never waited for. It reads the fresh rows, builds the background from `store.embeddings(model)` and the identity from the readable pool rows. Each photo with a readable row gets `faces = face_info(...)` and `w` / `h` from the row. Each video with a verdict whose `focus` is not `None` becomes a `Video`. `state` is `"ready"` when every existing pool file has a fresh row, else `"partial"`. `identity` is `"unknown"` when the reference is missing, else the mode.
- `build_member_recap`:
  1. `fw = _face_worker()`, then `token = _faces_token(fw.model_id if fw else None)` (in a thread), and the cache lookup with the token.
  2. On a miss, when `fw` and the tier is a recap tier: `jobs = face_jobs_for(…)` (in a thread), `fw.enqueue(jobs, P_RECAP)`, `await fw.wait_for(jobs, FACE_WAIT_S − elapsed)`, log `recap.faces_wait` (`jobs`, `ready`, `waited_ms`), then `fw = _face_worker()` again.
  3. Build with `faces_model = fw.model_id if fw else None`.
  4. A `partial` payload is not cached. Otherwise the hash is computed again with a fresh token, and the payload is stored under it.
- The payload's `faces` is `stats.faces` when inputs were built. Without inputs (quiet card) it is `"ready"` when faces are on and `"unavailable"` when off.
- `recap.build` gains `faces`, `faces_missing`, `identity`, `her_photos`, `not_her_photos`, `dim_photos`, `videos_scored`. A separate `recap.identity` event carries `mode` (`centred` / `raw` / `unknown` / `off`), `faces` (counted faces in the pool), `her` and `not_her`.

- [ ] **Step 1: Write the failing tests.** In `backend/tests/test_memories_recap.py`, delete `test_partial_faces_are_never_cached` and add:

```python
# --- faces (R3) ----------------------------------------------------------------

from backend.services.memories.faces import store as face_store
from backend.services.memories.faces import worker as face_worker
from backend.services.memories.faces.detector import VideoFrame
from backend.tests.faces_fakes import FakeEngine, face_at, photo_result, unit_vec, video_result

HER_DIR = unit_vec(100)
OTHER_DIR = unit_vec(200)
STRANGER = PHOTO_IDS[0]  # a ★ picture whose only face is someone else


def her_face(seed):
    return face_at(10, 5, 16, 16, emb=unit_vec(seed, near=HER_DIR, noise=0.04))


def faces_engine(**extra) -> FakeEngine:
    photos = {f"{pid}.jpg": photo_result(w=w, h=h, faces=[her_face(pid)]) for pid, (w, h) in IMAGE_SIZES.items()}
    photos[f"{STRANGER}.jpg"] = photo_result(
        w=40, h=30, faces=[face_at(10, 5, 16, 16, emb=unit_vec(7, near=OTHER_DIR, noise=0.04))]
    )
    return FakeEngine(photos=photos, **extra)


@pytest.fixture
async def faces_on(request):
    engine = getattr(request, "param", None) or faces_engine()
    face_store._reset_for_tests()
    w = face_worker.start(engine_factory=lambda: engine, is_busy=lambda: None, poll_s=0.01)
    yield w
    await face_worker.stop()
    face_worker._reset_for_tests()


def every_photo(payload):
    out = []
    for s in payload["slides"]:
        d = s["data"]
        out += [d["photo"]] if s["key"] == "cover" and d["photo"] else []
        out += [c["photo"] for c in d.get("film", [])]
        out += [c["photo"] for c in d.get("cells", []) if c.get("photo")]
    out += (payload["poster"] or {}).get("photos", [])
    return out


@pytest.mark.asyncio
async def test_faces_ready_fill_face_boxes_and_keep_a_stranger_out(full, faces_on):
    p = await build(full, "空野ひかり", FINAL)
    assert p["faces"] == "ready"
    picked = every_photo(p)
    assert picked and all(ph["message_id"] != STRANGER for ph in picked)
    her = [ph for ph in picked if ph["is_her"]]
    assert her and her[0]["face"] == {"x": 0.25, "y": 0.1667, "w": 0.4, "h": 0.5333}
    stars = slides_of(p)["stars"]["photos"]
    stranger = next(ph for ph in stars if ph["message_id"] == STRANGER)
    assert stranger["is_her"] is False  # a ★ tile is the fan's own pick: shown, marked


@pytest.mark.asyncio
async def test_ready_faces_are_cached_until_the_store_changes(full, faces_on):
    await build(full, "空野ひかり", FINAL)
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert {"event": "recap.cache", "outcome": "hit"}.items() <= next(
        e for e in logs if e["event"] == "recap.cache"
    ).items()
    await asyncio.to_thread(face_store.put_photo, "elsewhere", "room", "room/x.jpg", (1, 1), faces_on.model_id, None)
    with capture_logs() as logs:
        await build(full, "空野ひかり", FINAL)
    assert next(e for e in logs if e["event"] == "recap.cache")["outcome"] == "miss"


@pytest.mark.asyncio
async def test_a_paused_worker_gives_a_partial_uncached_payload_within_the_budget(full, monkeypatch):
    monkeypatch.setattr(recap, "FACE_WAIT_S", 0.3)
    face_worker.start(engine_factory=faces_engine, is_busy=lambda: "shutdown", poll_s=0.01)
    try:
        started = time.perf_counter()
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
        assert time.perf_counter() - started < 5.0
        assert p["faces"] == "partial"
        assert any(e["event"] == "recap.cache_skipped" and e["reason"] == "faces_partial" for e in logs)
        (wait,) = [e for e in logs if e["event"] == "recap.faces_wait"]
        assert wait["ready"] is False and wait["jobs"] == 12
    finally:
        await face_worker.stop()
        face_worker._reset_for_tests()


@pytest.mark.asyncio
async def test_unavailable_faces_fall_back_to_the_quality_picks(full, svc):
    plain = await build(full, "空野ひかり", FINAL)
    face_worker.start(engine_factory=lambda: FakeEngine(fail_load="model_missing"), is_busy=lambda: None, poll_s=0.01)
    try:
        with capture_logs() as logs:
            off = await build(full, "空野ひかり", PARTIAL)
            again = await build(full, "空野ひかり", FINAL)
    finally:
        await face_worker.stop()
        face_worker._reset_for_tests()
    assert off["faces"] == again["faces"] == "unavailable"
    assert [s["key"] for s in again["slides"]] == [s["key"] for s in plain["slides"]]
    assert every_photo(again) == every_photo(plain)
    assert any(e["event"] == "faces.unavailable" for e in logs)


@pytest.mark.asyncio
async def test_a_starred_video_of_her_becomes_the_cover_video(svc):
    rows = [*full_rows(), m(4000, "2026-11-03 20:00", fav=True, type_="video",
                            media_file=media_path(HIKARI, "video", "4000.mp4"))]
    write_room(svc, HIKARI, rows)
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    folder = svc / "messages" / HIKARI[0] / HIKARI[1] / "video"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "4000.mp4").write_bytes(b"invented clip bytes")
    run = [VideoFrame(k * 0.5, 1, face_at(150, 100, 100, 100, emb=unit_vec(600 + k, near=HER_DIR, noise=0.04))) for k in range(8)]
    engine = faces_engine(videos={"4000.mp4": video_result(run)})
    face_worker.start(engine_factory=lambda: engine, is_busy=lambda: None, poll_s=0.01)
    try:
        p = await build(svc, "空野ひかり", FINAL)
    finally:
        await face_worker.stop()
        face_worker._reset_for_tests()
    video = slides_of(p)["cover"]["video"]
    assert video["start"] == 0.0 and video["end"] == 4.0
    assert video["focus"] == {"x": 0.5, "y": 0.375}
    assert video["media_url"].endswith("4000.mp4")


def test_face_jobs_cover_the_pool_and_the_starred_videos(full):
    async def go():
        summary = await summary_of(full, "空野ひかり")
        tagged = await mf.get_person_facts(full, summary)
        return ri.face_jobs_for(full, summary, tagged, 2026, FINAL)

    jobs = asyncio.run(go())
    assert {j.kind for j in jobs} == {"photo"} and len(jobs) == 12
    assert all(j.service_dir == str(full) and "\\" not in j.media_file for j in jobs)
    assert jobs[0].path == full / jobs[0].media_file
```

(Add the imports the module lacks: `asyncio`, `time`, `capture_logs`, `recap_inputs as ri`, `facts as mf`. `media_path` and `m` exist already.) In the contract test, add a service and a case before `recaps = {`:

```python
    faces_svc = service("faces")
    write_room(faces_svc, HIKARI, [*full_rows(), m(4000, "2026-11-03 20:00", fav=True, type_="video",
                                                   media_file=media_path(HIKARI, "video", "4000.mp4"))])
    write_images(faces_svc, HIKARI, IMAGE_SIZES)
    write_subs(faces_svc, {"34": "2024-07-24"})
    (faces_svc / "messages" / HIKARI[0] / HIKARI[1] / "video").mkdir(parents=True, exist_ok=True)
    (faces_svc / "messages" / HIKARI[0] / HIKARI[1] / "video" / "4000.mp4").write_bytes(b"invented")
```

Then, after the `recaps` dict is built, build the case with the fake worker:

```python
    run = [VideoFrame(k * 0.5, 1, face_at(150, 100, 100, 100, emb=unit_vec(600 + k, near=HER_DIR, noise=0.04))) for k in range(8)]
    engine = faces_engine(videos={"4000.mp4": video_result(run)})
    face_worker.start(engine_factory=lambda: engine, is_busy=lambda: None, poll_s=0.01)
    try:
        recaps["faces_ready"] = await build(faces_svc, "空野ひかり", FINAL)
    finally:
        await face_worker.stop()
        face_worker._reset_for_tests()
    assert recaps["faces_ready"]["faces"] == "ready"
    assert slides_of(recaps["faces_ready"])["cover"]["video"] is not None
```

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_memories_recap.py`. Expect the new tests to fail (no `face_jobs_for`; `faces` is always `unavailable`).

- [ ] **Step 3: Implement.**

`people.py`: add `media_rel`, and make `media_file_for` call it:

```python
def media_rel(media_file: str | None) -> str | None:
    """A service-relative ``media_file`` with ``/`` separators (:func:`_media_parts`), else ``None``."""
    parts = _media_parts(media_file)
    return "/".join(parts) if parts else None


def media_file_for(fact: Fact) -> str | None:
    """The fact's service-relative ``media_file`` with ``/`` separators (:func:`media_rel`)."""
    return media_rel(fact.media_file)
```

`recap_inputs.py`: extend the module docstring with **Faces** (the pool jobs and `attach_faces`, as in the rules above), then add:

```python
from backend.services.memories.faces import identity, store
from backend.services.memories.faces.worker import FaceJob
from backend.services.memories.recap_photos import Video

VIDEO_POOL = 6  # newest ★ videos of the period scanned for the cover (§6.4)


def period_items(own: Sequence[Item], period: Period) -> tuple[Item, ...]:
    """Her own items inside the period, by ``(ts, id, member_dir)``."""
    return tuple(
        sorted(
            (i for i in own if period.start <= i[1].jst_date <= period.end),
            key=lambda i: (i[1].ts, i[1].id, i[0]),
        )
    )


def pool_photos(items: Sequence[Item], texts: Callable[[str, int], str]) -> list[Photo]:
    """§6.5 photo pool, without sizes: ``face_pool`` plus every gift picture, by ``(ts, key)``."""
    pictures = {i: p for i in items if (p := _photo(i)) is not None}
    pool = {p.key: p for p in face_pool(list(pictures.values()))}
    for (rel, f), p in pictures.items():
        if f.caption_id is not None and gift_weight(texts(rel, f.caption_id)) > 0:
            pool.setdefault(p.key, p)
    return sorted(pool.values(), key=lambda p: (p.ts, p.key))


def pool_videos(items: Sequence[Item]) -> list[Item]:
    """The newest ``VIDEO_POOL`` ★ videos with a media file, oldest first."""
    favs = [i for i in items if i[1].type == "video" and i[1].favorited and i[1].media_file]
    return sorted(favs, key=lambda i: (i[1].ts, i[1].id, i[0]))[-VIDEO_POOL:]


def face_jobs(service_data_dir: Path, items: Sequence[Item], load: TextLoader) -> list[FaceJob]:
    """The worker jobs of one member-year: the photo pool, then the ★ videos."""
    caption_keys = [(rel, f.caption_id) for rel, f in items if f.type == "picture" and f.caption_id is not None]
    by_room = _load_by_room(load, caption_keys)

    def texts(member_dir: str, mid: int) -> str:
        return by_room.get(member_dir, {}).get(mid, "")

    sd = str(service_data_dir)
    out: list[FaceJob] = []
    for p in pool_photos(items, texts):
        rel = people.media_rel(p.media_file)
        if rel is not None:
            out.append(FaceJob("photo", sd, p.key[0], rel, service_data_dir / rel))
    for member_dir, f in pool_videos(items):
        rel = people.media_rel(f.media_file)
        if rel is not None:
            out.append(FaceJob("video", sd, member_dir, rel, service_data_dir / rel))
    return out


def face_jobs_for(
    service_data_dir: Path,
    summary: mi.MemberSummary,
    tagged: Sequence[Item],
    year: int,
    now: datetime,
) -> list[FaceJob]:
    """Blocking: ``face_jobs`` of one person's year (``[]`` without a period)."""
    own = own_items(window_items(tagged, year, now))
    period = member_period(year, now, message_days(own), streak_inputs(load_subscriptions(service_data_dir), summary))
    if period is None:
        return []
    return face_jobs(service_data_dir, period_items(own, period), room_loader(service_data_dir))


@dataclass(frozen=True)
class FaceData:
    state: str  # "ready" | "partial" | "unavailable"
    photos: tuple[Photo, ...]
    videos: tuple[Video, ...]
    missing: int
    identity: str  # "centred" | "raw" | "unknown" | "off"
    faces: int
    her: int
    not_her: int
    dim: int


def _stamps(service_data_dir: Path, pairs: Iterable[tuple[str, str | None]]) -> dict[tuple[str, str], store.Stamp]:
    out: dict[tuple[str, str], store.Stamp] = {}
    for member_dir, media_file in pairs:
        rel = people.media_rel(media_file)
        if rel is None:
            continue
        st = store.stamp(service_data_dir / rel)
        if st is not None:
            out[(member_dir, rel)] = st
    return out


def attach_faces(
    service_data_dir: Path,
    photos: Sequence[Photo],
    videos: Sequence[Item],
    model: str | None,
) -> FaceData:
    """The pool with the store's faces (see the module docstring). Blocking."""
    if model is None:
        return FaceData("unavailable", tuple(photos), (), 0, "off", 0, 0, 0, 0)
    sd = str(service_data_dir)
    want_p = _stamps(service_data_dir, ((p.key[0], p.media_file) for p in photos))
    want_v = _stamps(service_data_dir, ((m, f.media_file) for m, f in videos))
    rows = store.photo_rows(sd, model, want_p)
    vrows = store.video_rows(sd, model, want_v)
    missing = len(want_p) - len(rows) + len(want_v) - len(vrows)
    bg = identity.background(*store.embeddings(model))
    ident = identity.identity_for([r for r in rows.values() if r.readable], bg)
    out: list[Photo] = []
    for p in photos:
        rel = people.media_rel(p.media_file)
        row = rows.get((p.key[0], rel)) if rel is not None else None
        if row is None or not row.readable:
            out.append(p)
            continue
        out.append(replace(p, w=row.w, h=row.h, faces=identity.face_info(row, ident)))
    vids: list[Video] = []
    for member_dir, f in videos:
        rel = people.media_rel(f.media_file)
        vrow = vrows.get((member_dir, rel)) if rel is not None else None
        verdict = identity.video_verdict(vrow, ident) if vrow is not None else None
        if verdict is not None and verdict.focus is not None and f.media_file:
            vids.append(Video((member_dir, f.id), f.jst_date, f.ts, f.media_file,
                              verdict.score, verdict.start, verdict.end, verdict.focus))
    faced = [p for p in out if p.faces is not None and p.faces.count >= 1]
    known = [p for p in faced if p.faces is not None and p.faces.her is not None]
    her = sum(1 for p in known if p.faces is not None and p.faces.her is not None and p.faces.her >= p.faces.her_min)
    return FaceData(
        "ready" if missing == 0 else "partial",
        tuple(out),
        tuple(vids),
        missing,
        ident.mode if ident.known else "unknown",
        ident.faces,
        her,
        len(known) - her,
        sum(1 for p in out if is_dim(p)),
    )
```

(Import `is_dim` from `recap_photos`, `replace` is already imported, and add `Iterable` to the `collections.abc` import.) In `build_inputs`, add the keyword `faces_model: str | None = None`. Replace the item and photo blocks with `period_items`, `pool_photos` and the existing `_sized` call, then:

```python
    fact_of = {(rel, f.id): f for rel, f in items}
    sized = [_sized(service_data_dir, p, fact_of[p.key]) for p in pool_photos(items, texts)]
    fd = attach_faces(service_data_dir, sized, pool_videos(items), faces_model)
    photos = fd.photos
```

Pass `videos=fd.videos` to `SlideInputs`, and fill the new `InputStats` fields from `fd` (`videos_scored = len(fd.videos)`).

`recap.py`: add the imports `from backend.services.memories.faces import store as face_store` and `from backend.services.memories.faces import worker as face_worker`. Delete `_faces_state`. Then add:

```python
FACE_WAIT_S = 12.0  # §6.5: the longest a recap waits for its pool, from the request's start


def _face_worker() -> face_worker.FaceWorker | None:
    fw = face_worker.active()
    return fw if fw is not None and fw.available() else None


def _faces_token(model: str | None) -> str:
    """Blocking: what the cache knows of the face store (``faces-off`` when off)."""
    if model is None:
        return "faces-off"
    try:
        return f"{model}:{face_store.generation()}"
    except sqlite3.Error as e:
        logger.warning("recap.faces_token_failed", error_type=type(e).__name__)
        return f"{model}:-"
```

`_data_hash` gains `faces_token: str` (appended to `parts`). `_build_sync` gains `faces_model: str | None`, passes it to `ri.build_inputs`, and sets `"faces": stats.faces if stats else ("ready" if faces_model else "unavailable")`. It adds the new fields to `recap.build` and logs `recap.identity` (`mode`, `faces`, `her`, `not_her`) when `stats` exists. `build_member_recap` follows the rules above:

```python
    fw = _face_worker()
    token = await asyncio.to_thread(_faces_token, fw.model_id if fw else None)
    ...  # data_hash with token, cache hit as before
    tagged = ...
    window = ...
    if fw is not None and tier_for(len(window)) in RECAP_TIERS:
        jobs = await asyncio.to_thread(ri.face_jobs_for, service_data_dir, summary, tagged, year, now)
        fw.enqueue(jobs, face_worker.P_RECAP)
        waited = time.perf_counter()
        ready = await fw.wait_for(jobs, FACE_WAIT_S - (waited - started))
        logger.info(
            "recap.faces_wait", member_id=member_id, year=year, jobs=len(jobs), ready=ready,
            waited_ms=round((time.perf_counter() - waited) * 1000),
        )
        fw = _face_worker()
    model = fw.model_id if fw else None
    payload = await asyncio.to_thread(_build_sync, ..., quiet, model)
    if payload["faces"] == "partial":
        ...  # recap.cache_skipped as before
    elif cacheable:
        token = await asyncio.to_thread(_faces_token, model)
        data_hash = await asyncio.to_thread(_data_hash, service_data_dir, rooms, phase, now, token)
        await asyncio.to_thread(_cache_put, service, person, year, data_hash, payload)
```

Update the module docstring: `faces` is computed by `recap_inputs.attach_faces`; the 12 s wait; the hash folds the faces token (generation and model). Raise `RULES_VERSION` by one and re-pin.

Spec §6.5, *Recap build never blocks on it*: say the budget is counted from the request's start; `ready` = every pool file present on disk has a fresh row; `unavailable` = no worker or the worker could not load; a quiet-card payload is `ready` when faces are on. §10 *Cache*: "the face-store state (`MODEL_ID` and the store generation, or `faces-off`)".

Frontend comments (no code): in `api.ts`, `RecapFaces` becomes "`partial` while the face worker has not finished the pool (not cached)"; on `RecapPhoto.face`, "her box (else the largest face) in fractions of the picture; null without a face or a size"; on `is_her`, "null without a face or a known identity". `Cover.tsx` line 5 becomes "`cover.video` is not drawn yet (see the R3 plan's open points)". The first sentence of `objpos.ts`'s comment becomes "Where a photo is cropped (slide reference, "objpos"): on her face box when the payload has one."

- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_memories_recap.py` twice. The first run rewrites `recap_v7.json` and fails by design; the second passes. Review the fixture diff: one new case, and `faces` is `unavailable` in every old case. Then run `uv run pytest -q backend/tests/test_memories_recap_rules_version.py backend/tests/test_memories_recap_slides.py backend/tests/test_memories_recap_photos.py`, then `uv run pytest -q backend/tests/test_memories_recap.py --cov=backend.services.memories.recap_inputs --cov=backend.services.memories.recap --cov-report=term-missing` (no new missed line). Then run the frontend: `cd frontend && npx vitest run src/features/memories/recap && npx tsc --noEmit && npm run lint; cd ..`. Expect it green (the new case renders through every slide test that iterates the cases). Then ruff and mypy.
- [ ] **Step 5: Commit** `feat(memories): choose recap photos with the face store`

---

### Task 8: Feeding the worker and its lifecycle

**Files:**
- Create: `backend/services/memories/faces/feed.py`
- Modify: `backend/main.py` (start, stop, start-up feed), `backend/services/sync_service.py` (`_refresh_memories`), spec §6.5 *Worker* (the pause rule of Decision 7, lazy loading, the season) and §10 table (rows `faces/model_files.py`, `faces/feed.py`, `faces/selfcheck.py`)
- Test: `backend/tests/test_faces_feed.py`, `backend/tests/test_sync_memories_refresh.py` (append)

**Interfaces:**
- Consumes: `worker.active`, `worker.P_OSHI`, `worker.P_BACKGROUND`, `worker.P_PICK`, `worker.FaceJob`; `recap.tier_for`, `recap.RECAP_TIERS`; `recap_inputs.window_items`, `recap_inputs.face_jobs_for`; `index.list_members`; `facts.get_person_facts`; `oshi.oshi_names`; `people.service_data_dir`, `people.person_key`, `people.media_rel`; `media_pregen.default_oshi_services`; `background_tasks.track_background_task`.
- Produces:

```python
STARTUP_DELAY_S = 60.0
def season_year(today: date) -> int | None                         # Dec → today.year, Jan → today.year − 1, else None
async def feed_service(service: str, *, now: datetime, year: int | None = None) -> int
def request_service_safely(service: str) -> None                  # loop thread; schedules feed_service; never raises
async def feed_at_startup(services: Sequence[str], *, delay_s: float = STARTUP_DELAY_S) -> int
def photo_job(service_data_dir: Path, member_dir: str, media_file: str) -> FaceJob | None
def request_photo(job: FaceJob) -> bool                            # P_PICK; False without a worker (R4's picker)
```

- [ ] **Step 1: Write the failing tests** (`backend/tests/test_faces_feed.py`):

```python
"""When the face worker is fed (spec §6.5 a–c)."""

from __future__ import annotations

from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from structlog.testing import capture_logs

from backend.services.memories.faces import feed
from backend.services.memories.faces.worker import P_BACKGROUND, P_OSHI, P_PICK, FaceJob

DEC = datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc)
JUL = datetime(2026, 7, 5, 3, 0, tzinfo=timezone.utc)


class Recorder:
    def __init__(self, ok=True):
        self.ok = ok
        self.calls: list[tuple[int, list[str]]] = []
        self.model_id = "fake-model:1"

    def available(self):
        return self.ok

    def enqueue(self, jobs, priority):
        self.calls.append((priority, [j.member_dir for j in jobs]))
        return len(jobs)


def person(name):
    return SimpleNamespace(name_norm=name, member_dirs=[name], member_ids=[name])


@pytest.fixture
def world(monkeypatch, tmp_path):
    rec = Recorder()
    monkeypatch.setattr(feed.face_worker, "active", lambda: rec)
    monkeypatch.setattr(feed.people, "service_data_dir", lambda service: tmp_path)
    monkeypatch.setattr(feed.people, "person_key", lambda s: s.name_norm)

    async def members(sdd):
        return [person("星野あおい"), person("月島ねね"), person("雲井みかん")]

    async def oshi(service):
        return {"月島ねね"}

    async def facts(sdd, s):
        return [s.name_norm]

    monkeypatch.setattr(feed.mi, "list_members", members)
    monkeypatch.setattr(feed.oshi_mod, "oshi_names", oshi)
    monkeypatch.setattr(feed.mf, "get_person_facts", facts)
    monkeypatch.setattr(feed.ri, "window_items", lambda tagged, y, now: tagged * (0 if tagged[0] == "雲井みかん" else 200))
    monkeypatch.setattr(
        feed.ri, "face_jobs_for",
        lambda sdd, s, tagged, y, now: [FaceJob("photo", str(sdd), s.name_norm, f"{s.name_norm}/1.jpg", sdd / "1.jpg")],
    )
    return rec


def test_season_year():
    assert feed.season_year(date(2026, 12, 1)) == 2026
    assert feed.season_year(date(2027, 1, 31)) == 2026
    assert feed.season_year(date(2026, 11, 30)) is None
    assert feed.season_year(date(2027, 2, 1)) is None


@pytest.mark.asyncio
async def test_oshi_first_and_only_recap_tiers(world):
    with capture_logs() as logs:
        assert await feed.feed_service("hinatazaka46", now=DEC) == 2
    assert world.calls == [(P_OSHI, ["月島ねね"]), (P_BACKGROUND, ["星野あおい"])]
    (ev,) = [e for e in logs if e["event"] == "faces.feed"]
    assert ev == {"event": "faces.feed", "service": "hinatazaka46", "year": 2026, "members": 2,
                  "jobs": 2, "outcome": "queued", "log_level": "info"}


@pytest.mark.asyncio
async def test_nothing_is_fed_off_season_or_without_a_worker(world, monkeypatch):
    assert await feed.feed_service("hinatazaka46", now=JUL) == 0
    assert await feed.feed_service("hinatazaka46", now=JUL, year=2025) == 2  # an explicit year
    world.ok = False
    assert await feed.feed_service("hinatazaka46", now=DEC) == 0
    monkeypatch.setattr(feed.face_worker, "active", lambda: None)
    assert await feed.feed_service("hinatazaka46", now=DEC) == 0


@pytest.mark.asyncio
async def test_request_service_safely_schedules_and_swallows(world, monkeypatch):
    scheduled = []
    monkeypatch.setattr(feed, "track_background_task", lambda coro, name: scheduled.append(name) or coro.close())
    feed.request_service_safely("hinatazaka46")
    assert scheduled == ["faces_feed"]

    def boom(coro, name):
        coro.close()
        raise RuntimeError("invented")

    monkeypatch.setattr(feed, "track_background_task", boom)
    with capture_logs() as logs:
        feed.request_service_safely("hinatazaka46")
    assert logs[0]["event"] == "faces.feed_failed" and logs[0]["error_type"] == "RuntimeError"


@pytest.mark.asyncio
async def test_feed_service_failures_are_logged_not_raised(world, monkeypatch):
    async def broken(sdd):
        raise OSError("invented")

    monkeypatch.setattr(feed.mi, "list_members", broken)
    with capture_logs() as logs:
        assert await feed._feed_logged("hinatazaka46") == 0
    assert logs[-1]["event"] == "faces.feed_failed"


@pytest.mark.asyncio
async def test_startup_feeds_oshi_services_first_in_season(world, monkeypatch):
    order = []

    async def fake_feed(service, *, now, year=None):
        order.append(service)
        return 1

    async def oshi_services():
        return ["sakurazaka46"]

    monkeypatch.setattr(feed, "feed_service", fake_feed)
    monkeypatch.setattr(feed, "_oshi_services", oshi_services)
    monkeypatch.setattr(feed, "_now", lambda: DEC)
    assert await feed.feed_at_startup(["hinatazaka46", "sakurazaka46"], delay_s=0) == 2
    assert order == ["sakurazaka46", "hinatazaka46"]
    monkeypatch.setattr(feed, "_now", lambda: JUL)
    assert await feed.feed_at_startup(["hinatazaka46"], delay_s=0) == 0


def test_photo_job_and_request(world, tmp_path):
    job = feed.photo_job(tmp_path, "room", "messages\\a\\b\\picture\\1.jpg")
    assert job == FaceJob("photo", str(tmp_path), "room", "messages/a/b/picture/1.jpg", tmp_path / "messages/a/b/picture/1.jpg")
    assert feed.photo_job(tmp_path, "room", "..\\escape.jpg") is None
    assert feed.request_photo(job) and world.calls[-1] == (P_PICK, ["room"])
```

Append to `backend/tests/test_sync_memories_refresh.py`:

```python
@pytest.mark.asyncio
async def test_refresh_asks_the_face_worker_for_a_feed(tmp_path, monkeypatch):
    from backend.services.memories.faces import feed

    asked: list[str] = []

    async def noop(*a):
        return 0

    monkeypatch.setattr(sync_service, "refresh_member_profiles", noop)
    monkeypatch.setattr(sync_service, "build_memory_index", noop)
    monkeypatch.setattr(sync_service, "warm_album", noop)
    monkeypatch.setattr(feed, "request_service_safely", asked.append)
    svc = SyncService("hinatazaka46")
    svc.service_data_dir = tmp_path
    await svc._refresh_memories()
    assert asked == ["hinatazaka46"]
```

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_faces_feed.py backend/tests/test_sync_memories_refresh.py`. Expect failure.

- [ ] **Step 3: Implement** `backend/services/memories/faces/feed.py`:

```python
"""When the face worker is fed (spec §6.5 a–c).

- :func:`feed_service`: the photo and video pools of every member of one
  service whose tier for the year is ``full`` or ``standard``. Oshi members
  are queued first at ``P_OSHI``, the others at ``P_BACKGROUND``.
- **Season** (:func:`season_year`, JST): Dec 1 – Jan 31. December feeds the
  current year, January the year before. Outside it nothing is fed in the
  background. A recap the fan opens is fed by ``recap.build_member_recap``
  itself at ``P_RECAP``, any time of the year.
- :func:`request_service_safely`: the sync hook (after the index build).
  :func:`feed_at_startup`: once, :data:`STARTUP_DELAY_S` after start-up,
  oshi services first.
- :func:`photo_job` / :func:`request_photo`: one photo at ``P_PICK``, for the
  poster picker's photos outside the pool (R4).

Logs carry codes and counts only: ``faces.feed`` (``service``, ``year``,
``members``, ``jobs``, ``outcome``) and ``faces.feed_failed``
(``error_type``).
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import date, datetime, timezone
from pathlib import Path

import structlog

from backend.services.background_tasks import track_background_task
from backend.services.memories import facts as mf
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.services.memories import people
from backend.services.memories import recap
from backend.services.memories import recap_inputs as ri
from backend.services.memories.faces import worker as face_worker
from backend.services.memories.faces.worker import P_BACKGROUND, P_OSHI, P_PICK, FaceJob
from backend.services.memories.selection import JST

logger = structlog.get_logger(__name__)

STARTUP_DELAY_S = 60.0


def _now() -> datetime:
    return datetime.now(timezone.utc)


def season_year(today: date) -> int | None:
    if today.month == 12:
        return today.year
    if today.month == 1:
        return today.year - 1
    return None


async def feed_service(service: str, *, now: datetime, year: int | None = None) -> int:
    """Queue the pools of one service's recap members; returns the jobs queued."""
    fw = face_worker.active()
    if fw is None or not fw.available():
        logger.info("faces.feed", service=service, outcome="off")
        return 0
    yr = year if year is not None else season_year(now.astimezone(JST).date())
    if yr is None:
        logger.info("faces.feed", service=service, outcome="off_season")
        return 0
    sdd = people.service_data_dir(service)
    summaries = await mi.list_members(sdd)
    oshi = await oshi_mod.oshi_names(service)
    queued = members = 0
    for s in sorted(summaries, key=lambda s: (s.name_norm not in oshi, people.person_key(s))):
        tagged = await mf.get_person_facts(sdd, s)
        window = await asyncio.to_thread(ri.window_items, tagged, yr, now)
        if recap.tier_for(len(window)) not in recap.RECAP_TIERS:
            continue
        jobs = await asyncio.to_thread(ri.face_jobs_for, sdd, s, tagged, yr, now)
        queued += fw.enqueue(jobs, P_OSHI if s.name_norm in oshi else P_BACKGROUND)
        members += 1
    logger.info("faces.feed", service=service, year=yr, members=members, jobs=queued, outcome="queued")
    return queued


async def _feed_logged(service: str) -> int:
    try:
        return await feed_service(service, now=_now())
    except Exception as exc:  # noqa: BLE001 - a feed never fails its caller
        logger.warning("faces.feed_failed", error_type=type(exc).__name__)
        return 0


def request_service_safely(service: str) -> None:
    """Schedule :func:`feed_service` for ``service`` (on the loop thread); never raises."""
    try:
        track_background_task(_feed_logged(service), name="faces_feed")
    except Exception as exc:  # noqa: BLE001
        logger.warning("faces.feed_failed", error_type=type(exc).__name__)


async def _oshi_services() -> list[str]:
    from backend.services.media_pregen import default_oshi_services

    return await default_oshi_services()


async def feed_at_startup(services: Sequence[str], *, delay_s: float = STARTUP_DELAY_S) -> int:
    """In season, feed every service once after ``delay_s``, oshi services first."""
    if season_year(_now().astimezone(JST).date()) is None:
        return 0
    await asyncio.sleep(delay_s)
    first = [s for s in await _oshi_services() if s in services]
    total = 0
    for service in [*first, *(s for s in services if s not in first)]:
        total += await feed_service(service, now=_now())
    return total


def photo_job(service_data_dir: Path, member_dir: str, media_file: str) -> FaceJob | None:
    rel = people.media_rel(media_file)
    if rel is None:
        return None
    return FaceJob("photo", str(service_data_dir), member_dir, rel, service_data_dir / rel)


def request_photo(job: FaceJob) -> bool:
    """Queue one photo at ``P_PICK``; ``False`` without a worker."""
    fw = face_worker.active()
    if fw is None or not fw.available():
        return False
    fw.enqueue([job], P_PICK)  # 0 when already queued at P_PICK: still accepted
    return True
```

Wiring:
- `sync_service._refresh_memories`: right after `media_pregen.request_safely(self._service)`, add:

```python
            from backend.services.memories.faces import feed as faces_feed

            faces_feed.request_service_safely(self._service)
```

  Add one sentence to its docstring.
- `backend/main.py`: next to the `media_pregen` stop hook, add `from backend.services.memories.faces import worker as face_worker` and `_writer_stops.append(face_worker.stop)`, before `drain_background_tasks`. Next to `media_pregen.start(...)`, inside the same `scheduler_allowed_in_env()` branch:

```python
        face_worker.start()
        from backend.services.memories.faces import feed as faces_feed

        track_background_task(faces_feed.feed_at_startup(get_all_services()), name="faces_feed_startup")
```

  In the `else` branch, log `logger.info("faces_worker_skipped", reason="env")`.

Check whether `feed.py` creates an import cycle (`feed` → `recap` → `recap_inputs` → `worker`): run `uv run python -c "import backend.main"`. Expect no error.

- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_faces_feed.py backend/tests/test_sync_memories_refresh.py --cov=backend.services.memories.faces.feed --cov-report=term-missing` (no missed line), then `uv run pytest -q backend/tests/test_api_*.py tests/test_startup*.py` if they exist (start-up stays green under the env gate), then ruff and mypy.
- [ ] **Step 5: Commit** `feat(memories): feed the face worker after syncs and in season`

---

### Task 9: Packaging — bundle, gates, self-check, CI

**Files:**
- Create: `backend/services/memories/faces/selfcheck.py`
- Modify: `desktop.py`, `tooling/build_windows.spec`, `tooling/windows/build_windows.py`, `tooling/windows/setup.iss` (notices next to the exe), `.github/workflows/build.yml` (test-backend: fetch step), spec §10 *Packaging*
- Test: `backend/tests/test_faces_selfcheck.py`, `tests/test_release_hygiene.py`, `tests/test_desktop_lifecycle.py`

**Interfaces:**
- Consumes: `detector.OpenCVEngine`, `detector._import_cv2`, `model_files` (loaded by path in the build scripts).
- Produces: `selfcheck.SelfCheckFailed(stage)`, `selfcheck.run(*, engine_factory: Callable[[Path], FaceEngine] | None = None) -> None`; `desktop._run_faces_self_check(argv)` (flag `--self-check-faces`, exit 0 / 1); `build_windows.fetch_face_models()`, `build_windows.verify_face_models_bundled(app_dir)`, `build_windows.run_faces_self_check(app_dir)`, `FACES_SELF_CHECK_TIMEOUT_S = 300`.

- [ ] **Step 1: Write the failing tests.** `backend/tests/test_faces_selfcheck.py`:

```python
"""--self-check-faces: the bundled stack loads and decodes a photo and an MP4."""

from __future__ import annotations

from pathlib import Path

import pytest

from backend.services.memories.faces import detector, selfcheck
from backend.tests.faces_fakes import FakeSFace, FakeYuNet


def fake_engine(tmp: Path) -> detector.OpenCVEngine:
    return detector.OpenCVEngine(
        Path("/nonexistent"),
        make_detector=lambda cv, d: FakeYuNet(None),
        make_recognizer=lambda cv, d: FakeSFace(),
        check_files=False,
        tmp_dir=tmp,
    )


def test_run_passes_with_a_working_engine():
    selfcheck.run(engine_factory=fake_engine)


def test_run_names_the_failing_stage(monkeypatch):
    monkeypatch.setattr(detector.OpenCVEngine, "analyse_video", lambda self, path: None)
    with pytest.raises(selfcheck.SelfCheckFailed) as exc:
        selfcheck.run(engine_factory=fake_engine)
    assert exc.value.stage == "video"
    monkeypatch.setattr(detector.OpenCVEngine, "analyse_photo", lambda self, path: None)
    with pytest.raises(selfcheck.SelfCheckFailed) as exc2:
        selfcheck.run(engine_factory=fake_engine)
    assert exc2.value.stage == "photo"
```

In `tests/test_desktop_lifecycle.py`, add `class TestFacesSelfCheckFlag`. It mirrors `TestUpdaterSelfCheckFlag` (no flag → nothing; success → exit 0; an exception → exit 1), monkeypatching `backend.services.memories.faces.selfcheck.run` and calling `desktop._run_faces_self_check(argv)` with `--self-check-faces`. Extend the ordering test: `names.index("_run_faces_self_check") < names.index("webview")`.

In `tests/test_release_hygiene.py`:

```python
def test_the_spec_bundles_the_face_stack():
    spec = (ROOT / "tooling" / "build_windows.spec").read_text(encoding="utf-8")
    assert "'cv2'" in spec and "'numpy'" in spec
    assert "model_files.py" in spec and "THIRD_PARTY_NOTICES.md" in spec


def test_the_build_fetches_the_models_before_pyinstaller(tmp_path, monkeypatch):
    build = _build_windows()
    calls = []
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(build, "run_command", lambda cmd, **k: calls.append(cmd))
    build.fetch_face_models()
    assert calls[0][-1] == str(tmp_path / "scripts" / "fetch_models.py")


def test_the_build_stops_without_the_face_models(tmp_path, capsys):
    app = tmp_path / "SakaDesk"
    (app / "_internal").mkdir(parents=True)
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_face_models_bundled(app)
    assert exc.value.code == 1
    assert capsys.readouterr().out.startswith("ERROR: the face models are missing or damaged")


@pytest.mark.parametrize("outcome", [1, "timeout"])
def test_the_build_stops_when_the_faces_self_check_fails(tmp_path, monkeypatch, capsys, outcome):
    build = _build_windows()

    def fake_run(cmd, **kwargs):
        if outcome == "timeout":
            raise subprocess.TimeoutExpired(cmd, kwargs["timeout"])
        return subprocess.CompletedProcess(cmd, outcome)

    monkeypatch.setattr(build.subprocess, "run", fake_run)
    with pytest.raises(SystemExit):
        build.run_faces_self_check(tmp_path)
    assert capsys.readouterr().out == "ERROR: face detection failed its self-check in the built app\n"


def test_ci_fetches_the_face_models_for_the_backend_tests():
    workflow = (ROOT / ".github" / "workflows" / "build.yml").read_text(encoding="utf-8")
    assert "uv run --no-sources python scripts/fetch_models.py" in workflow
```

Update `test_build_exe_self_checks_after_pyinstaller_and_the_bundle_gate`: monkeypatch `build.verify_face_models_bundled` to append `"faces-gate"`. The expected events gain `"faces-gate"` and `("self-check", [expected, "--self-check-faces"], 300)` after the updater self-check.

- [ ] **Step 2: Run** `uv run pytest -q backend/tests/test_faces_selfcheck.py tests/test_release_hygiene.py tests/test_desktop_lifecycle.py`. Expect failure.

- [ ] **Step 3: Implement** `backend/services/memories/faces/selfcheck.py`:

```python
"""``SakaDesk.exe --self-check-faces``: prove the packaged face stack works (spec §10).

Loads the bundled models (hashes included), runs a generated 640 × 480
photo through detection, writes a 4 s MP4 (``mp4v``, through OpenCV's FFmpeg
backend) and reads it back through the video sampler (at least 8 frames).
It touches nothing of the user's data. Raises :class:`SelfCheckFailed`
(``stage``: ``photo``, ``writer``, ``video``) or ``FacesUnavailable``.
"""

from __future__ import annotations

import tempfile
from collections.abc import Callable
from pathlib import Path

import numpy as np
from PIL import Image

from backend.services.memories.faces import detector
from backend.services.memories.faces.detector import FaceEngine


class SelfCheckFailed(Exception):
    def __init__(self, stage: str) -> None:
        super().__init__(stage)
        self.stage = stage


def _default(tmp: Path) -> FaceEngine:
    return detector.OpenCVEngine(tmp_dir=tmp)


def run(*, engine_factory: Callable[[Path], FaceEngine] | None = None) -> None:
    cv2 = detector._import_cv2()
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        engine = (engine_factory or _default)(root / "tmp")
        engine.load()
        img = root / "check.jpg"
        Image.linear_gradient("L").convert("RGB").resize((640, 480)).save(img)
        photo = engine.analyse_photo(img)
        if photo is None or (photo.w, photo.h) != (640, 480):
            raise SelfCheckFailed("photo")
        clip = root / "check.mp4"
        writer = cv2.VideoWriter(str(clip), cv2.VideoWriter_fourcc(*"mp4v"), 10.0, (320, 240))
        if not writer.isOpened():
            raise SelfCheckFailed("writer")
        for i in range(40):
            writer.write(np.full((240, 320, 3), (i * 6) % 255, np.uint8))
        writer.release()
        video = engine.analyse_video(clip)
        if video is None or len(video.frames) < 8:
            raise SelfCheckFailed("video")
```

`desktop.py`: add `_run_faces_self_check(argv)`, shaped exactly like `_run_updater_self_check` (docstring included), importing `backend.services.memories.faces.selfcheck` inside the function. Call it `_run_faces_self_check(_argv)` right after `_run_updater_self_check(_argv)`.

`tooling/build_windows.spec`, after `datas = [...]`:

```python
import importlib.util as _ilu

_mf_spec = _ilu.spec_from_file_location(
    'model_files', project_root / 'backend' / 'services' / 'memories' / 'faces' / 'model_files.py'
)
model_files = _ilu.module_from_spec(_mf_spec)
_mf_spec.loader.exec_module(model_files)
# Face models (fetched by scripts/fetch_models.py; build_windows.py fetches first).
for _name in model_files.SHA256:
    datas.append((str(project_root / 'models' / _name), model_files.BUNDLE_DIR))
# Licence texts of the bundled third-party components (installed next to the exe too).
datas.append((str(project_root / 'THIRD_PARTY_NOTICES.md'), '.'))
```

Then add `'cv2'` and `'numpy'` to `packages_to_collect`, with a comment that the face detector imports `cv2` lazily.

`tooling/windows/build_windows.py`:

```python
FACES_SELF_CHECK_TIMEOUT_S = 300


def _model_files():
    """backend/services/memories/faces/model_files.py loaded by path (stdlib only)."""
    import importlib.util

    path = PROJECT_ROOT / "backend" / "services" / "memories" / "faces" / "model_files.py"
    spec = importlib.util.spec_from_file_location("model_files", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fetch_face_models():
    """Download (or verify) the face models before PyInstaller bundles them."""
    run_command([sys.executable, str(PROJECT_ROOT / "scripts" / "fetch_models.py")], cwd=PROJECT_ROOT)


def verify_face_models_bundled(app_dir: Path) -> None:
    """Stop the build when the frozen app lacks the pinned face models."""
    mf = _model_files()
    if mf.problem(app_dir / "_internal" / mf.BUNDLE_DIR) is not None:
        sys.stdout.write(f"ERROR: the face models are missing or damaged in {app_dir.name}; run scripts/fetch_models.py.\n")
        sys.exit(1)


def run_faces_self_check(app_dir: Path) -> None:
    """Stop the build unless ``SakaDesk.exe --self-check-faces`` exits 0 in time."""
    try:
        done = subprocess.run([str(app_dir / "SakaDesk.exe"), "--self-check-faces"], timeout=FACES_SELF_CHECK_TIMEOUT_S)
        failed = done.returncode != 0
    except subprocess.TimeoutExpired:
        failed = True
    if failed:
        sys.stdout.write("ERROR: face detection failed its self-check in the built app\n")
        sys.exit(1)
    print("Face detection self-check passed")
```

`build_exe()` ends with `verify_face_models_bundled(DIST_DIR / "SakaDesk")` and `run_faces_self_check(DIST_DIR / "SakaDesk")`, after the updater checks. `main()` calls `fetch_face_models()` before `build_exe()`. The build already uses `print`; keep the file's existing style.

`tooling/windows/setup.iss` `[Files]`: add `Source: "..\..\THIRD_PARTY_NOTICES.md"; DestDir: "{app}"; Flags: ignoreversion`.

`.github/workflows/build.yml`, job `test-backend`, before "Run Tests with Coverage":

```yaml
    - name: Fetch the face models (pinned SHA-256)
      run: uv run --no-sources python scripts/fetch_models.py
```

The Windows `build` job needs no change: `build_windows.py` fetches. Run `uv run python tooling/ci/pin_actions.py --check` if the repository uses it for workflow edits (see `tests/test_pin_actions.py`).

Spec §10 *Packaging*: describe the gates (fetch before PyInstaller, the bundle gate, `--self-check-faces`) and the CI fetch.

- [ ] **Step 4: Run** `uv run pytest -q backend/tests/test_faces_selfcheck.py tests/test_release_hygiene.py tests/test_desktop_lifecycle.py tests/test_pin_actions.py --cov=backend.services.memories.faces.selfcheck --cov-report=term-missing`, then ruff (including `tooling` and `scripts`) and mypy.
- [ ] **Step 5: Commit** `build(windows): bundle the face models and prove them in the build`

---

### Task 10: Wave verification (controller)

- [ ] **Step 1:** `uv run pytest -q -p no:cacheprovider`: everything passes. The baseline is the last controller run on this branch (7,012 passed, 7 skipped at `f78d870b`), plus the new tests. With the models fetched, the integration test runs instead of being skipped.
- [ ] **Step 2:** `uv run ruff check backend scripts tooling && uv run ruff format --check backend scripts tooling && uv run python -m mypy backend/`: clean.
- [ ] **Step 3:** Coverage of the new and changed modules: `uv run pytest -q backend/tests/test_faces_*.py backend/tests/test_memories_recap*.py --cov=backend.services.memories.faces --cov=backend.services.memories.recap_photos --cov=backend.services.memories.recap_inputs --cov-report=term-missing`. Every `faces/*` module and `recap_photos` should be at 100 %, and `recap_inputs` not below its figure before the wave.
- [ ] **Step 4:** Frontend unaffected: `cd frontend && npx vitest run && npx tsc --noEmit && npm run lint; cd ..`. All green (only the regenerated fixture changed).
- [ ] **Step 5 (Windows, packaged build):** build an rc on the Windows side the way rc builds are made: `scripts\build_windows.bat` from a Windows shell. It robocopies the worktree to `%TEMP%\SakaDesk_Workspace`, builds the frontend and runs `tooling\windows\build_windows.py`, which now fetches the models, bundles, gates and self-checks. Expect "Face detection self-check passed" in the output. Record the installer's size (`(Get-Item dist\SakaDesk-0.5.0-Setup.exe).Length`) next to the last rc without faces (≈ 110 MB). Write the measured figure into spec §6 (replacing the estimate) and into the ledger.
- [ ] **Step 6 (Windows, real data, read-only):** install the rc into the verify copy (`C:\D\saka-verify`, as for rc5; the owner allows closing the live app), open the recap for the previewed members plus one `standard` member, and record:
  - the worker's first-run timing (`faces.batch` seconds and counts in the log);
  - `recap.identity` mode per member (expect `centred`);
  - `faces` = `ready` on a second open;
  - no picked cover, month tile, hero or poster photo that is near-black or shows no person. This is the controller's night-sky and plush-toy cases: note their `luma_mean` / `luma_std` from `photo_faces` (by message id, read-only SQLite query) and confirm `LUMA_MEAN_MIN` / `LUMA_STD_MIN` separate them from real photos. If they do not, change the two constants (and the spec §6.3 numbers) in a fix commit, with a test on the measured kind of values (synthetic numbers only);
  - cover videos for the members with ★ videos (at least one is expected to fall back to the photo);
  - **one member with faces switched off**: rename `models` inside the installed `_internal` for one run. Expect `faces.unavailable reason=model_missing`, a complete recap with `faces: "unavailable"`, then restore the folder;
  - a real H.264 ★ video decoded inside the bundle (`faces.batch` with `done` > 0 for a video job and a non-null `cover.video`).

  Compare the picks slide by slide with the approved previews and record any difference with the rule that explains it. Nothing from the archive is committed or logged as text.
- [ ] **Step 7:** Request a review of the wave's diff (`superpowers:requesting-code-review`) on the most capable model, do one fix round, and re-run steps 1–3. No push and no PR without the owner.

## Out of scope for R3

The three frontend pieces (Decision 1), the `photo-face` route and the pickers (R4), and the five-locale copy and the acceptance (R5). The CHANGELOG entry is written with the feature's pull request, as in R1.

---

## Self-review

### Spec coverage

| Spec | Requirement | Task |
|---|---|---|
| §6 intro | bundle the full stack; CPU only; installer size measured on the first packaged build | 1, 9, 10 (step 5) |
| §6.1 | `opencv-python-headless >=4.14,<5`, numpy; YuNet + SFace files | 1 |
| §6.1 | 320 px long side, score 0.6, NMS 0.3, top-k 50; counted ≥ 0.75 and ≥ 1.2 % | 2 |
| §6.1 | SFace embedding of counted faces, `alignCrop` on full resolution, L2-normalised | 2 |
| §6.2 | `μ` over every counted face; centred mode (≥ 3 rooms × ≥ 20) at 0.30 / 0.45; raw mode at 0.60, no bonus | 4 |
| §6.2 | her reference: solo faces (≥ 5) else all, 0.6 quantile seed, five rounds at 0.3; < 10 faces → unknown | 4 |
| §6.2 | per photo: largest face's similarity; her-box when any face passes | 4 |
| §6.3 | `q`, `base` (mode-aware), "her" pool ≥ 6, hero (with text overlap), cover, month best | 4, 5 (formula itself from R1) |
| §6.3 + controller finding | brightness / detail floor; a photo without a person never beats one with a face | 5, 10 (step 6 validation) |
| §6.4 | ★ videos (newest six), 2 fps, first 12 s, largest counted face per frame | 2, 7 |
| §6.4 | clip vote (≥ 3 face frames, ≥ 35 %), run, score, ≥ 0.3, loop window, focus | 4, 5 |
| §6.5 | store tables, recompute on size / mtime / model change, ~0.5 KB per face | 3 |
| §6.5 | pool per member and year (★, 10 best + 20 spread per month, §7.7 photos, ★ videos) | 7 (R1's `face_pool` reused) |
| §6.5 | worker: one daemon thread owns the models, priority queue, pause predicate, background priority | 6 |
| §6.5 | fed after `build_all`, at start-up in Dec 1 – Jan 31 oshi first, on recap request, for the picker | 8 (picker hook), 7 (recap) |
| §6.5 | 12 s budget; `faces: ready / partial / unavailable`; `partial` not cached | 7 |
| §6.5 | "choosing photos" stage on the entry screen | not R3: Decision 1, Open point 1 |
| §6.5 | unavailable: missing model, import error, unreadable image → breadcrumb, quality-only picks | 2, 6, 7 |
| §6.5 | privacy: embeddings local, never logged | Global Constraints; 3, 6 |
| §7 table / §7.9 / §7.11 | cover photo + video, film, month photos, letter polaroid, hero | 5, 7 |
| §8.3 | picker asks the worker for a photo outside the pool | 8 (`photo_job`, `request_photo`); route in R4 |
| §9 | `face`, `is_her`, `faces`, `cover.video`; v7 contract unchanged; contract fixture | 5, 7 |
| §10 | module table (`faces/detector`, `store`, `worker`, `identity`), cache folds the face-store state | 2, 3, 4, 6, 7 (+ `model_files`, `feed`, `selfcheck` added in 1, 8, 9) |
| §10 | packaging: `cv2` / `numpy` collected, models in `datas`, fetched with pinned SHA-256 by build and CI, notices, proof of photo and video in the bundle | 1, 9, 10 |
| §12 | breadcrumbs: identity step, worker (queued, done, skipped, failed, paused, seconds), each fallback | 2, 6, 7, 8 |
| §13 | identity maths, video vote and score, worker paths with a fake detector, 12 s and the `partial` / `unavailable` payloads, one real-model test, full coverage | 2, 3, 4, 6, 7, 10 |
| §13 | real data: one member with faces off, first-run timing, installer size | 10 |
| §14 / slip order | cover-video scan is the first thing to drop: it lives in Tasks 2 (`analyse_video`), 4 (`video_verdict`), 5 (`pick_video`) and 7 (`pool_videos`); dropping it means `pool_videos` returns `[]` and nothing else changes | 2, 4, 5, 7 |
| §15.8 | models fetched, not committed | 1 |

### Type and name consistency

- `Box` is defined in `detector` (pixels of the oriented image) and in `recap_photos` (same meaning). `store.StoredFace.box` and `FaceInfo.main_box` / `her_box` are pixels. Only `photo_json` and `VideoVerdict.focus` / `Video.focus` are fractions.
- `FaceJob(kind, service_dir, member_dir, media_file, path)` has the same field order in `worker`, `recap_inputs.face_jobs`, `feed.photo_job` and the tests. `service_dir` is always `str(service_data_dir)`, and `media_file` is always `people.media_rel(...)`.
- `store.RoomFile = (member_dir, media_file)`, keyed the same way in `attach_faces` (`_stamps`) and in `photo_rows` / `video_rows`.
- `FaceInfo(count, main_box, main_score, main_inside, her, her_box, her_min=…, her_sure=…, luma_mean=…, luma_std=…)`: built by `identity.face_info`, read by `recap_photos` (`base_score`, `_is_her`, `is_dim`, `text_overlap`) and by `recap_slides_base.photo_json`.
- `Identity.her_min` / `her_sure` are the only source of `FaceInfo.her_min` / `her_sure`. `HER` / `HER_SURE` in `recap_photos` equal `identity.HER_CENTRED` / `HER_SURE_CENTRED`, and the Task 4 test pins this.
- `Video(key, date, ts, media_file, score, start, end, focus)`: built in `recap_inputs.attach_faces`, picked by `recap_photos.pick_video`, served by `recap_slides_year.slide_cover`.
- `FaceWorker.model_id` (detector `MODEL_ID`, or the fake engine's) is the `model` argument of every store call and the prefix of `recap._faces_token`.
- `P_PICK < P_RECAP < P_OSHI < P_BACKGROUND` (0–3) in `worker`, `feed` and `recap`.
- Log events: `faces.state`, `faces.queued`, `faces.item`, `faces.batch`, `faces.pause`, `faces.unavailable`, `faces.item_failed`, `faces.busy_check_failed`, `faces.image_unreadable`, `faces.video_unreadable`, `faces.video_copied`, `faces.embed_failed`, `faces.feed`, `faces.feed_failed`, `recap.faces_wait`, `recap.identity`, `recap.faces_token_failed`, plus `recap.select` (`slide="cover_video"`). Each one is asserted in a test or emitted on a tested path.

### Open points for the controller

1. **Frontend owner (unassigned by the spec).** Three pieces consume R3's data but are in no wave of §14: (a) the §6.5 "choosing photos" stage on the entry screen while `build_member_recap` waits (frontend-only: show it when the request has been pending more than ~1 s); (b) playing `cover.video` on the cover (muted, looping `[start, end]`, cropped on `focus`; `Cover.tsx` ignores it today); (c) the `sentence` slide placing the text on the side away from her face (R2 "never flips"; the hero's `text_overlap` in Task 5 already assumes the frontend picks the better side). Proposal: R4 for (c), since it shares `fitPoster`'s side logic, and R5 for (a) and (b). Until then, `cover.video` is served but not shown.
2. **Model pins come from outside the plan.** `ZOO_COMMIT` and the two SHA-256 values in `model_files.py` (Task 1, Step 1) must be computed by the controller from the validated copies on the verify machine. If no zoo commit serves exactly those bytes, the owner decides (another commit means re-validating the thresholds).
3. **Licences and notices.** The repository has no third-party notices file today, so `THIRD_PARTY_NOTICES.md` is new and covers only the face stack. The app's other bundled dependencies (pywebview, pysaka, Playwright, Pillow, …) are not covered and should be audited separately before 0.5.0. `opencv-python-headless` ships FFmpeg (`opencv_videoio_ffmpeg*.dll`, LGPL-2.1): the notice must say so. GPL-3.0 SakaDesk is compatible, and the DLL stays a separate, replaceable file. numpy's Windows wheel bundles OpenBLAS and the GCC runtime: copy the wheel's own licence file verbatim. Someone must decide whether the installer shows the notices (Inno `InfoAfterFile`) or only installs them.
4. **Installer size.** The ≈ 200 MB in §6 is an estimate. `collect_all('numpy')` also collects numpy's tests and `f2py`. If Task 10 measures noticeably more than 200 MB, try `collect_all('numpy', filter_submodules=…)` excluding `numpy.tests` / `numpy.f2py`, and re-run the self-check.
5. **Brightness thresholds.** Settled by the controller on real data (Controller amendment 5): 40.0 and 18.0, no exemption for a dim photo of her.
6. **Prototype vs spec (spec followed).** (a) The prototype embedded every detected face (score ≥ 0.6); the spec and this plan embed only counted faces. The reference and `μ` only ever used counted faces, so the effect is minor. (b) The prototype's video frames used score ≥ 0.75 without the 1.2 % area rule; the spec says "counted", so the area rule applies to video frames too. That could shorten runs on wide shots, so check it in Task 10. (c) The prototype's "fewer than ten" test counted all detected faces; here it counts counted faces. (d) The centred-mode switch (≥ 3 rooms × ≥ 20 faces) is not in the prototype. It is spec-only and untested on real data below three rooms.
7. **EXIF orientation.** Photos are decoded with Pillow plus `exif_transpose`, so boxes and the served `w` / `h` match the browser. R1's `image_size` (header, not transposed) is still used for photos without a store row. A rotated JPEG without a row could get a crop from a transposed size until faces are ready. The message-API photos are believed to carry no orientation tag, but this was not verified.
8. **Non-ASCII paths for video.** `cv2.VideoCapture` cannot open non-ASCII paths on Windows. The fallback copies to `<LOCALAPPDATA>\SakaDesk\faces_tmp`. If the Windows user name itself is non-ASCII, that path is non-ASCII too and the video becomes `unreadable`: the cover falls back to the photo, with a breadcrumb. A later fix could use the 8.3 short path or `cv2.CAP_FFMPEG` with a UTF-8 path. Check this during Task 10 Step 6 if a test account allows.
9. **Cache churn.** The faces token folds the store-wide generation (Decision 8). While the worker fills other members' pools, each re-open of a recap rebuilds it once (~1 s). That is acceptable, but a member-scoped token (rows of her rooms plus a `μ` stamp) would avoid it if it shows in use.
10. **Urgent jobs ignore sync.** A recap request's pool is analysed during a running sync (Decision 7), so that the fan does not wait 12 s for a `partial`. That means CPU work in parallel with a sync, at background thread priority. Confirm this with the owner, or restrict urgent jobs to yield to `sync` as well.
11. **Memory after use.** The models stay loaded (~145 MB) for the rest of the session once a recap was opened (Decision 6). An idle unload (for example after 10 min without jobs) is easy to add later if the owner minds.
12. **CI network.** The backend test job now downloads ~39 MB per run from GitHub (pinned and verified). An `actions/cache` step keyed on the two SHA-256 values would remove that cost. It is not in this plan, to keep workflow edits minimal.
13. **Hermetic test guarantee.** Hermeticity rests on two habits: `backend/tests/test_faces_integration.py` is the only test that may construct `OpenCVEngine()` with its default factories, and every other test passes fake factories or `FakeEngine`. A cheap guard would be a test asserting that no other test module mentions `OpenCVEngine(` without `make_detector=`. Decide whether it is worth adding.
14. **Spec wording "video_faces (per sampled frame …)".** This plan stores one row per video with the frames packed in a BLOB (same data, one row). If the spec meant one SQL row per frame, update the spec sentence (Task 7 edits §6.5 anyway).
