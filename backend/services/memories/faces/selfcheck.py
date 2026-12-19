"""``SakaDesk.exe --self-check-faces``: prove the packaged face stack works (spec §10).

Loads the bundled models (hashes included), runs a generated 640 × 480
photo through detection, runs the recognizer once on a synthetic face row
of that photo (no picture of a person: :data:`PROBE_ROW`) and requires a
finite, non-zero vector of :data:`detector.EMBED_DIM` values, writes a 6 s
MP4 (``mp4v``) with a writer that asks for OpenCV's FFmpeg backend and fails
unless that backend opened it, and reads the clip back through the video
sampler, with the app's own default backend (at least
:data:`MIN_VIDEO_FRAMES` samples of the ones it holds: :data:`CLIP_FRAMES`
frames at :data:`CLIP_FPS`, sampled twice a second). It touches nothing of
the user's data: it reads only the bundled model files and writes only
inside a fresh temporary folder, which it removes. Raises
:class:`SelfCheckFailed` (``stage``: ``photo``, ``embed``, ``writer``,
``video``) or ``FacesUnavailable``.
"""

from __future__ import annotations

import tempfile
from collections.abc import Callable
from pathlib import Path

import numpy as np
from PIL import Image

from backend.services.memories.faces import detector


CLIP_FPS = 10.0
CLIP_FRAMES = 60  # 6 s: 12 samples at the sampler's 2 per second
MIN_VIDEO_FRAMES = 8  # leaves room for a decoder that drops the last frames
# A YuNet row in the 640 x 480 probe photo: box, five landmarks, score.
PROBE_ROW = (
    (220.0, 140.0, 200.0, 200.0)
    + (270.0, 210.0, 370.0, 210.0, 320.0, 260.0, 280.0, 300.0, 360.0, 300.0)
    + (0.99,)
)


class SelfCheckFailed(Exception):
    """A stage of the self-check failed; ``stage`` names it."""

    def __init__(self, stage: str) -> None:
        super().__init__(stage)
        self.stage = stage


def _embed_probe(engine: detector.OpenCVEngine, img: Path) -> None:
    """One recognizer pass on :data:`PROBE_ROW`; ``SelfCheckFailed("embed")`` if bad."""
    pixels = detector.read_image(img)
    if pixels is None:
        raise SelfCheckFailed("embed")
    try:
        vec = engine.embed(pixels, np.asarray(PROBE_ROW, dtype=np.float32))
    except Exception as exc:  # noqa: BLE001 - cv2.error or a broken model
        raise SelfCheckFailed("embed") from exc
    norm = float(np.linalg.norm(vec)) if vec.size else 0.0
    if vec.shape != (detector.EMBED_DIM,) or not np.isfinite(norm) or not norm > 0:
        raise SelfCheckFailed("embed")


def _default(tmp: Path) -> detector.OpenCVEngine:
    """The real engine on the bundled models; a video copy would go to ``tmp``."""
    return detector.OpenCVEngine(tmp_dir=tmp)


def run(
    *, engine_factory: Callable[[Path], detector.OpenCVEngine] | None = None
) -> None:
    """Run the check; ``engine_factory`` gets the folder for video copies."""
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        engine = (engine_factory or _default)(root / "tmp")
        engine.load()  # imports OpenCV first: a broken import is FacesUnavailable
        cv2 = detector._import_cv2()
        img = root / "check.jpg"
        Image.linear_gradient("L").convert("RGB").resize((640, 480)).save(img)
        photo = engine.analyse_photo(img)
        if photo is None or (photo.w, photo.h) != (640, 480):
            raise SelfCheckFailed("photo")
        _embed_probe(engine, img)
        clip = root / "check.mp4"
        writer = cv2.VideoWriter(
            str(clip),
            cv2.CAP_FFMPEG,
            cv2.VideoWriter_fourcc(*"mp4v"),
            CLIP_FPS,
            (320, 240),
        )
        try:
            if not writer.isOpened() or writer.getBackendName() != "FFMPEG":
                raise SelfCheckFailed("writer")
            for i in range(CLIP_FRAMES):
                writer.write(np.full((240, 320, 3), (i * 4) % 255, np.uint8))
        finally:
            writer.release()  # an open handle would keep the temporary folder
        video = engine.analyse_video(clip)
        if video is None or len(video.frames) < MIN_VIDEO_FRAMES:
            raise SelfCheckFailed("video")
