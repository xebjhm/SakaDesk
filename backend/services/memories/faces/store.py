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
- ``video_faces``: ``w``, ``h``, ``fps``, ``frames`` and ``"rows"``: per
  sampled frame :data:`FRAME_FLOATS` float32 (``t, n, x, y, w, h, score``
  and the largest face's embedding; zeros when the frame has no counted
  face). An unreadable video has no rows.
- ``face_meta``: ``generation``, raised by exactly 1 by every write. It
  starts at a random number when the meta row is first created, so a
  database file that was deleted and rebuilt never walks through the
  numbers an earlier file used (the number keys the embedding memo and
  the recap's cache token). The recap cache and the identity background
  use it to see that the store changed.

Values are stored as little-endian float32: a box or score comes back as the
nearest float32 and a frame's ``t`` is rounded to hundredths on the way out.
Any change of a blob's layout must change ``detector.MODEL_ID``, because the
model string is the only version a row carries.

A row whose blob does not hold exactly its count of records (``n`` for a photo,
``frames`` for a video) is malformed. :func:`fresh` answers ``False`` for it, so the worker
analyses the file again and the write replaces it; the readers skip it and
leave one ``faces.store_skipped`` warning (``kind`` and a count, nothing
else). Rows that :func:`embeddings` leaves out because they lie under
another output folder are counted in one ``faces.store_other_folder``
(info, ``rows``) each time its memo is filled, when there are any.

Rebuildable cache data: the embeddings never leave this file and are never
logged. Blocking (SQLite): call it from a worker thread. Every function may
raise ``sqlite3.Error`` (a locked or damaged database); callers treat that as
"faces unavailable".
"""

from __future__ import annotations

import contextlib
import math
import secrets
import sqlite3
import types
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np
import structlog

from backend.services.memories import index as mi
from backend.services.memories.faces.detector import (
    EMBED_DIM,
    Box,
    DetectedFace,
    PhotoFaces,
    VideoFaces,
    VideoFrame,
)

logger = structlog.get_logger(__name__)

FACE_FLOATS = 5 + EMBED_DIM
FRAME_FLOATS = 7 + EMBED_DIM
Stamp = tuple[int, int]
RoomFile = tuple[str, str]
Kind = Literal["photo", "video"]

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
    frames INTEGER NOT NULL, "rows" BLOB NOT NULL,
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


_memo: dict[
    tuple[str, str | None], tuple[int, np.ndarray, Mapping[tuple[str, str], int]]
] = {}


def _reset_for_tests() -> None:
    _memo.clear()


def _connect() -> sqlite3.Connection:
    conn = mi._connect()
    conn.executescript(_SCHEMA)
    if (
        conn.execute("SELECT 1 FROM face_meta WHERE key='generation'").fetchone()
        is None
    ):
        with conn:
            conn.execute(
                "INSERT OR IGNORE INTO face_meta(key, value) VALUES('generation', ?)",
                (secrets.randbits(53),),
            )
    return conn


def _skipped(kind: Kind, rows: int) -> None:
    """One breadcrumb for rows a reader left out (no folder, file or content)."""
    if rows:
        logger.warning("faces.store_skipped", kind=kind, rows=rows)


def read_stamp(path: Path) -> tuple[Stamp | None, str | None]:
    """``(stamp, error_type)`` of a file: ``((size, mtime_ns), None)``;
    ``(None, None)`` when it does not exist (``FileNotFoundError``, or
    ``NotADirectoryError`` for a path below a file); ``(None, <class name>)``
    when its ``stat`` raised any other ``OSError`` (e.g. a locked file)."""
    try:
        st = path.stat()
    except (FileNotFoundError, NotADirectoryError):
        return None, None
    except OSError as e:
        return None, type(e).__name__
    return (st.st_size, st.st_mtime_ns), None


def stamp(path: Path) -> Stamp | None:
    """``(size, mtime_ns)`` of a file, ``None`` when it does not exist or cannot be read."""
    return read_stamp(path)[0]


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
            rows.append(
                np.concatenate([[fr.t, fr.n, 0, 0, 0, 0, 0], np.zeros(EMBED_DIM)])
            )
        else:
            rows.append(np.concatenate([[fr.t, fr.n], _row(fr.face)]))
    return np.asarray(rows, dtype="<f4").reshape(-1, FRAME_FLOATS).tobytes()


def unpack_frames(blob: bytes) -> tuple[StoredFrame, ...]:
    a = np.frombuffer(blob, dtype="<f4").reshape(-1, FRAME_FLOATS)
    out = []
    for r in a:
        n = int(round(float(r[1])))
        out.append(
            StoredFrame(round(float(r[0]), 2), n, _stored(r[2:]) if n > 0 else None)
        )
    return tuple(out)


def _bump(c: sqlite3.Connection) -> None:
    c.execute("UPDATE face_meta SET value = value + 1 WHERE key='generation'")


def put_photo(
    service_dir: str,
    member_dir: str,
    media_file: str,
    st: Stamp,
    model: str,
    result: PhotoFaces | None,
) -> None:
    """Store one photo's result and raise the generation.

    ``None`` means "this file cannot be read": it is remembered until the
    file or the model changes, so pass it only for that, never for a missing
    model, an unavailable engine or a cancelled job.
    """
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
            "INSERT OR REPLACE INTO photo_faces(service_dir, member_dir, media_file, "
            "size, mtime_ns, model, w, h, n, luma_mean, luma_std, faces) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                service_dir,
                member_dir,
                media_file,
                st[0],
                st[1],
                model,
                w,
                h,
                n,
                lm,
                ls,
                blob,
            ),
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
    """Store one video's sampled frames and raise the generation.

    ``None`` means "this file cannot be read": it is remembered until the
    file or the model changes, so pass it only for that, never for a missing
    model, an unavailable engine or a cancelled job. A frame rate that is not
    finite and positive is stored as ``0.0``.
    """
    if result is None:
        w = h = 0
        fps = 0.0
        frames: Sequence[VideoFrame] = ()
    else:
        w, h, fps, frames = result.w, result.h, result.fps, result.frames
        if not (math.isfinite(fps) and fps > 0):
            fps = 0.0
    with contextlib.closing(_connect()) as c, c:
        c.execute(
            "INSERT OR REPLACE INTO video_faces(service_dir, member_dir, media_file, "
            'size, mtime_ns, model, w, h, fps, frames, "rows") '
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                service_dir,
                member_dir,
                media_file,
                st[0],
                st[1],
                model,
                w,
                h,
                fps,
                len(frames),
                pack_frames(frames),
            ),
        )
        _bump(c)


def _photo_ok(n: int, blob: bytes) -> bool:
    return len(blob) == n * FACE_FLOATS * 4


def _video_ok(frames: int, blob: bytes) -> bool:
    return len(blob) == frames * FRAME_FLOATS * 4


def fresh(
    kind: Kind,
    service_dir: str,
    member_dir: str,
    media_file: str,
    st: Stamp,
    model: str,
) -> bool:
    """True when a well-formed row exists for this file, its current stamp and ``model``."""
    if kind == "photo":
        sql = "SELECT size, mtime_ns, model, n, length(faces) FROM photo_faces "
        size_of = FACE_FLOATS
    else:
        sql = 'SELECT size, mtime_ns, model, frames, length("rows") FROM video_faces '
        size_of = FRAME_FLOATS
    with contextlib.closing(_connect()) as c:
        row = c.execute(
            sql + "WHERE service_dir=? AND member_dir=? AND media_file=?",
            (service_dir, member_dir, media_file),
        ).fetchone()
    return (
        row is not None
        and (row[0], row[1]) == st
        and row[2] == model
        and row[4] == row[3] * size_of * 4
    )


def _rooms(wanted: Mapping[RoomFile, Stamp]) -> list[str]:
    return sorted({m for m, _ in wanted})


def photo_rows(
    service_dir: str, model: str, wanted: Mapping[RoomFile, Stamp]
) -> dict[RoomFile, PhotoRow]:
    """The fresh rows of ``wanted`` (keys whose stored stamp equals the given one).

    In ``(member_dir, media_file)`` order (the reference depends on it). A
    malformed row is left out and counted in one ``faces.store_skipped``.
    Takes the row-read lock (``index.row_reads``).
    """
    out: dict[RoomFile, PhotoRow] = {}
    skipped = 0
    with mi.row_reads(), contextlib.closing(_connect()) as c:
        for member_dir in _rooms(wanted):
            for media_file, size, mtime, w, h, n, lm, ls, blob in c.execute(
                "SELECT media_file, size, mtime_ns, w, h, n, luma_mean, luma_std, faces "
                "FROM photo_faces WHERE service_dir=? AND member_dir=? AND model=? "
                "ORDER BY media_file",
                (service_dir, member_dir, model),
            ):
                key = (member_dir, media_file)
                if wanted.get(key) != (size, mtime):
                    continue
                if not _photo_ok(n, blob):
                    skipped += 1
                    continue
                out[key] = PhotoRow(
                    member_dir, media_file, w, h, lm, ls, unpack_faces(blob)
                )
    _skipped("photo", skipped)
    return out


def video_rows(
    service_dir: str, model: str, wanted: Mapping[RoomFile, Stamp]
) -> dict[RoomFile, VideoRow]:
    """The fresh video rows of ``wanted``, in ``(member_dir, media_file)`` order.

    A malformed row is left out and counted in one ``faces.store_skipped``.
    Takes the row-read lock (``index.row_reads``).
    """
    out: dict[RoomFile, VideoRow] = {}
    skipped = 0
    with mi.row_reads(), contextlib.closing(_connect()) as c:
        for member_dir in _rooms(wanted):
            for media_file, size, mtime, w, h, fps, frames, blob in c.execute(
                'SELECT media_file, size, mtime_ns, w, h, fps, frames, "rows" '
                "FROM video_faces WHERE service_dir=? AND member_dir=? AND model=? "
                "ORDER BY media_file",
                (service_dir, member_dir, model),
            ):
                key = (member_dir, media_file)
                if wanted.get(key) != (size, mtime):
                    continue
                if not _video_ok(frames, blob):
                    skipped += 1
                    continue
                out[key] = VideoRow(
                    member_dir, media_file, w, h, fps, unpack_frames(blob)
                )
    _skipped("video", skipped)
    return out


def generation() -> int:
    """The store's write counter: it grows by exactly 1 per write.

    It starts at a random number (see the module docstring), so only
    differences between two readings mean anything.
    """
    with contextlib.closing(_connect()) as c:
        row = c.execute("SELECT value FROM face_meta WHERE key='generation'").fetchone()
    return int(row[0])


def embeddings(
    model: str, parent: str | None = None
) -> tuple[np.ndarray, Mapping[tuple[str, str], int]]:
    """The embeddings of the photos' counted faces for ``model``, and the counts per room.

    Only photos contribute (a video's faces are not part of the matrix). With
    ``parent``, only rows whose ``service_dir`` lies directly in that folder
    (the current output folder) are read; rows left behind under an earlier
    output folder are not (when there are any, one
    ``faces.store_other_folder`` with their count as ``rows``, each time the
    memo is filled). The rows are ordered by ``(service_dir,
    member_dir, media_file)``, so each room's rows are contiguous and
    ``rooms`` lists the rooms in matrix order. Memoised per ``(model,
    parent)`` until the next write (the generation). Rows of another model
    and malformed rows are left out (the latter counted in one
    ``faces.store_skipped``). The matrix and the mapping are read-only.
    Takes the row-read lock (``index.row_reads``) for the read.
    """
    gen = generation()
    hit = _memo.get((model, parent))
    if hit is not None and hit[0] == gen:
        return hit[1], hit[2]
    parts: list[np.ndarray] = []
    rooms: dict[tuple[str, str], int] = {}
    skipped = elsewhere = 0
    inside: dict[str, bool] = {}
    with mi.row_reads(), contextlib.closing(_connect()) as c:
        for service_dir, member_dir, n, blob in c.execute(
            "SELECT service_dir, member_dir, n, faces FROM photo_faces "
            "WHERE model=? AND n > 0 ORDER BY service_dir, member_dir, media_file",
            (model,),
        ):
            if parent is not None:
                if service_dir not in inside:
                    inside[service_dir] = str(Path(service_dir).parent) == parent
                if not inside[service_dir]:
                    elsewhere += 1
                    continue
            if not _photo_ok(n, blob):
                skipped += 1
                continue
            a = np.frombuffer(blob, dtype="<f4").reshape(-1, FACE_FLOATS)
            parts.append(a[:, 5:])
            key = (service_dir, member_dir)
            rooms[key] = rooms.get(key, 0) + len(a)
    _skipped("photo", skipped)
    if elsewhere:
        logger.info("faces.store_other_folder", rows=elsewhere)
    emb = (
        np.vstack(parts).astype(np.float32, copy=False)
        if parts
        else np.zeros((0, EMBED_DIM), np.float32)
    )
    emb.setflags(write=False)
    frozen = types.MappingProxyType(rooms)
    _memo[(model, parent)] = (gen, emb, frozen)
    return emb, frozen
