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


def fresh(
    kind: Kind,
    service_dir: str,
    member_dir: str,
    media_file: str,
    st: Stamp,
    model: str,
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
                    out[key] = PhotoRow(
                        member_dir, media_file, w, h, lm, ls, unpack_faces(blob)
                    )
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
                    out[key] = VideoRow(
                        member_dir, media_file, w, h, fps, unpack_frames(blob)
                    )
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
    emb = (
        np.vstack(parts).astype(np.float32)
        if parts
        else np.zeros((0, EMBED_DIM), np.float32)
    )
    _memo[model] = (gen, emb, rooms)
    return emb, rooms
