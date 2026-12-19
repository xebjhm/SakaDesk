"""Hermetic stand-ins for the face models: no ONNX file, no real photo, no real face."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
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
from backend.services.memories.faces.worker import FaceWorker


def stop_workers(workers: Iterable[FaceWorker], join_s: float = 5.0) -> None:
    """Stop each worker's thread and join it (the root conftest's teardown).

    Works on the workers themselves, whatever the module's singleton holds
    by then (another fixture may have reset it).
    """
    for w in {id(w): w for w in workers}.values():
        w._stop.set()
        with w._cv:
            w._cv.notify_all()
        if w.thread is not None:
            w.thread.join(join_s)


def unit_vec(
    seed: int, *, near: np.ndarray | None = None, noise: float = 0.0
) -> np.ndarray:
    """A unit 128-vector: random by ``seed``, or ``near`` plus seeded noise."""
    rng = np.random.default_rng(seed)
    v = (
        rng.normal(size=EMBED_DIM)
        if near is None
        else near + noise * rng.normal(size=EMBED_DIM)
    )
    return (v / np.linalg.norm(v)).astype(np.float32)


def face_at(
    x: float, y: float, w: float, h: float, *, emb: np.ndarray, score: float = 0.9
) -> DetectedFace:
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
    loaded: bool = False

    def load(self) -> None:
        self.loads += 1
        self.loaded = False
        if self.fail_load is not None:
            raise FacesUnavailable(self.fail_load)
        self.loaded = True

    def _ready(self) -> None:
        if not self.loaded:
            raise RuntimeError("load() was not called")

    def analyse_photo(self, path: Path) -> PhotoFaces | None:
        self._ready()
        self.seen.append(path.name)
        if path.name in self.raise_on:
            raise RuntimeError("invented failure")
        return self.photos.get(path.name, photo_result())

    def analyse_video(self, path: Path) -> VideoFaces | None:
        self._ready()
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
