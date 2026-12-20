"""Face detection and embedding for the recap's photo picks (spec §6.1, §6.4).

The only module that imports OpenCV, and only in ``_import_cv2`` (called by
:meth:`OpenCVEngine.load` and by the packaged build's ``selfcheck``).
Importing this module loads numpy and Pillow but not OpenCV (callers that
must run without numpy import it lazily), and a missing or broken OpenCV
becomes :class:`FacesUnavailable` (``import_error``).

- **Models** are created from bytes in memory, never from a path: OpenCV on
  Windows cannot open a model file under a folder whose name has non-ASCII
  characters, and the app installs per user.
- **Photos** larger than :data:`MAX_PIXELS` are not decoded (unreadable).
  Others are decoded with Pillow (EXIF orientation applied, so the boxes
  match what the browser shows; never ``cv2.imread``) and scaled to a
  :data:`DETECT_SIDE` px long side for YuNet (score threshold
  :data:`SCORE_THRESHOLD`, NMS :data:`NMS_THRESHOLD`, :data:`TOP_K`). A face
  **counts** when its score is at least :data:`COUNT_SCORE` and its box
  covers at least :data:`COUNT_AREA` of the image. Only counted faces get an
  SFace embedding (``alignCrop`` on the full-resolution image,
  L2-normalised, :data:`EMBED_DIM` floats). Boxes are in pixels of the
  oriented full image.
- **Brightness and detail**: :func:`luma` (Rec. 601 mean and standard
  deviation on 0–255) of the detection-size image, stored with the faces so
  the recap's brightness floor costs nothing extra.
- **Videos**: :data:`VIDEO_PER_SECOND` frames per second of the first
  :data:`VIDEO_SECONDS`; per frame the number of counted faces and the
  largest one. A video OpenCV cannot open by its path is copied once to
  ``<app data>/faces_tmp`` (or ``tmp_dir``) under a unique name and opened
  from there. The copy is deleted afterwards. A reported frame rate outside
  :data:`FPS_MIN`..:data:`FPS_MAX` is replaced by :data:`FALLBACK_FPS`.

:data:`MODEL_ID` names the models and these parameters. Change any of them,
or a model file (:data:`model_files.SHA256`), and bump it
(``test_faces_detector.py`` pins all three): every stored row then stops
being fresh (``store.fresh``), and the worker analyses a file again when a
recap or the feed queues it. Thread-unsafe: one engine belongs to one thread (the
face worker). Logs carry codes only: ``faces.image_unreadable``
(``error_type`` or ``reason="too_large"``), ``faces.video_unreadable``
(``reason``), ``faces.embed_failed`` (debug) and ``faces.video_copied``
(debug).
"""

from __future__ import annotations

import os
import shutil
import tempfile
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

# x, y, w, h in pixels of the oriented full image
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
FPS_MIN = 1.0  # a reported frame rate outside FPS_MIN..FPS_MAX is not believed
FPS_MAX = 240.0
MAX_PIXELS = 40_000_000  # a larger picture is not decoded
MODEL_ID = "yunet2023mar+sface2021dec:320:0.6:0.3:50:0.75:0.012:v1"
TMP_DIR = "faces_tmp"


class FacesUnavailable(Exception):
    """The face stack cannot run; ``reason`` is a log code.

    One of ``import_error``, ``model_missing``, ``model_hash``,
    ``model_unreadable`` (a model file cannot be read), ``load_failed``.
    """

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

    def load(self) -> None:
        """Make the engine ready; raises only :class:`FacesUnavailable`."""

    def analyse_photo(self, path: Path) -> PhotoFaces | None:
        """``None`` when the file is unreadable; other exceptions may escape."""

    def analyse_video(self, path: Path) -> VideoFaces | None:
        """``None`` when the file is unreadable; other exceptions may escape."""


def _import_cv2() -> Any:
    import cv2  # the one OpenCV import of the app

    return cv2


def scale_for(w: int, h: int) -> float:
    """Factor that brings the long side to :data:`DETECT_SIDE`."""
    return DETECT_SIDE / max(w, h)


def is_counted(score: float, bw: float, bh: float, w: int, h: int) -> bool:
    """§6.1: score at least :data:`COUNT_SCORE` and box at least :data:`COUNT_AREA` of the image."""
    return score >= COUNT_SCORE and bw * bh >= COUNT_AREA * w * h


def luma(bgr: np.ndarray) -> tuple[float, float]:
    """Mean and standard deviation of the Rec. 601 luma (0–255) of a BGR image."""
    px = bgr.astype(np.float64)
    y = px[..., 2] * 0.299 + px[..., 1] * 0.587 + px[..., 0] * 0.114
    return float(y.mean()), float(y.std())


def read_image(path: Path) -> np.ndarray | None:
    """The image as a BGR array with its EXIF orientation applied.

    ``None`` when it cannot be decoded or has more than :data:`MAX_PIXELS` pixels.
    """
    try:
        with Image.open(path) as im:
            if im.width * im.height > MAX_PIXELS:
                logger.info("faces.image_unreadable", reason="too_large")
                return None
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
    return cv2.FaceRecognizerSF.create(
        "onnx", _model_bytes(d, model_files.SFACE_FILE), _NO_CONFIG
    )


class OpenCVEngine:
    """YuNet + SFace through OpenCV (see the module docstring).

    ``make_detector`` / ``make_recognizer`` build the two models from
    ``(cv2 module, model folder)``; tests replace them. ``check_files=False``
    skips the :func:`model_files.problem` check. ``tmp_dir`` is where a video
    is copied when OpenCV cannot open it by its path (default
    ``<app data>/faces_tmp``).
    """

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
        # A failed (re)load, at any step, leaves the engine not ready and frees the old models.
        self._cv2 = self._det = self._rec = None
        try:
            cv2 = _import_cv2()
        except Exception as exc:  # noqa: BLE001 - ImportError, a broken DLL, anything
            raise FacesUnavailable("import_error") from exc
        if self._check_files:
            try:
                bad = model_files.problem(self._dir)
            except OSError as exc:
                raise FacesUnavailable("model_unreadable") from exc
            if bad is not None:
                raise FacesUnavailable(bad)
        try:
            det = self._make_detector(cv2, self._dir)
            rec = self._make_recognizer(cv2, self._dir)
        except Exception as exc:  # noqa: BLE001 - cv2.error, OSError
            raise FacesUnavailable("load_failed") from exc
        cv2.setNumThreads(1)
        self._det, self._rec, self._cv2 = det, rec, cv2

    def _ready(self) -> Any:
        if self._cv2 is None:
            raise RuntimeError("OpenCVEngine.load() was not called")
        return self._cv2

    def _small(self, cv2: Any, img: np.ndarray) -> np.ndarray:
        h, w = img.shape[:2]
        k = scale_for(w, h)
        size = (max(1, round(w * k)), max(1, round(h * k)))
        small: np.ndarray = cv2.resize(img, size, interpolation=cv2.INTER_AREA)
        return small

    def _faces(
        self, cv2: Any, img: np.ndarray, small: np.ndarray
    ) -> list[DetectedFace]:
        h, w = img.shape[:2]
        sx = small.shape[1] / w  # the small image's real factor per axis
        sy = small.shape[0] / h
        self._det.setInputSize((small.shape[1], small.shape[0]))
        _, rows = self._det.detect(small)
        out: list[DetectedFace] = []
        if rows is None:
            return out
        for raw in rows:
            row = np.asarray(raw, dtype=np.float32).copy()
            row[0:14:2] /= sx  # x, w and the landmarks' x
            row[1:14:2] /= sy  # y, h and the landmarks' y
            x, y, bw, bh = (float(v) for v in row[:4])
            score = float(row[14])
            if not is_counted(score, bw, bh, w, h):
                continue
            try:
                emb = self.embed(img, row)
            except cv2.error as exc:
                logger.debug("faces.embed_failed", error_type=type(exc).__name__)
                continue
            norm = float(np.linalg.norm(emb))
            if emb.shape != (EMBED_DIM,) or not np.isfinite(norm) or not norm > 0:
                logger.debug("faces.embed_failed", error_type="bad_vector")
                continue
            out.append(DetectedFace((x, y, bw, bh), score, emb / norm))
        return out

    def embed(self, img: np.ndarray, row: np.ndarray) -> np.ndarray:
        """The raw SFace vector (flat ``float32``, not checked) of one face row.

        ``row`` is a YuNet row in ``img``'s pixels (box, five landmarks,
        score). May raise ``cv2.error``. Used by the analysis and by the
        packaged self-check's embed probe.
        """
        self._ready()
        return np.asarray(
            self._rec.feature(self._rec.alignCrop(img, row)), dtype=np.float32
        ).reshape(-1)

    def analyse_photo(self, path: Path) -> PhotoFaces | None:
        """Counted faces, size and luma of a photo; ``None`` when it cannot be decoded."""
        cv2 = self._ready()
        img = read_image(path)
        if img is None:
            return None
        small = self._small(cv2, img)
        mean, std = luma(small)
        h, w = img.shape[:2]
        faces = tuple(self._faces(cv2, img, small))
        return PhotoFaces(w, h, round(mean, 2), round(std, 2), faces)

    def analyse_video(self, path: Path) -> VideoFaces | None:
        """Sampled frames of a video's first seconds; ``None`` when it cannot be read."""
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
        tmp_dir = (
            self._tmp_dir if self._tmp_dir is not None else get_app_data_dir() / TMP_DIR
        )
        suffix = path.suffix.lower() if path.suffix.isascii() else ".mp4"
        tmp: Path | None = None
        try:
            tmp_dir.mkdir(parents=True, exist_ok=True)
            fd, name = tempfile.mkstemp(dir=tmp_dir, prefix="clip-", suffix=suffix)
            os.close(fd)
            tmp = Path(name)
            shutil.copyfile(path, tmp)
        except OSError as exc:
            if tmp is not None:
                tmp.unlink(missing_ok=True)
            logger.info(
                "faces.video_unreadable", reason="copy", error_type=type(exc).__name__
            )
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
        if not FPS_MIN <= fps <= FPS_MAX:  # also NaN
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
                    small = self._small(cv2, img)
                    found = self._faces(cv2, img, small)
                    main = max(found, key=lambda f: f.box[2] * f.box[3], default=None)
                    frames.append(VideoFrame(round(i / fps, 2), len(found), main))
            i += 1
        if not frames:
            logger.info("faces.video_unreadable", reason="no_frames")
            return None
        return VideoFaces(w, h, round(fps, 2), tuple(frames))
