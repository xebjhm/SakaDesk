"""``SakaDesk.exe --self-check-faces``: prove the packaged face stack works (spec §10).

Loads the bundled models (hashes included), runs a generated 640 × 480
photo through detection, writes a 4 s MP4 (``mp4v``, through OpenCV's FFmpeg
backend) and reads it back through the video sampler (at least 8 frames).
It touches nothing of the user's data: it reads only the bundled model files
and writes only inside a fresh temporary folder, which it removes. Raises
:class:`SelfCheckFailed` (``stage``: ``photo``, ``writer``, ``video``) or
``FacesUnavailable``.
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
    """A stage of the self-check failed; ``stage`` names it."""

    def __init__(self, stage: str) -> None:
        super().__init__(stage)
        self.stage = stage


def _default(tmp: Path) -> FaceEngine:
    """The real engine on the bundled models; a video copy would go to ``tmp``."""
    return detector.OpenCVEngine(tmp_dir=tmp)


def run(*, engine_factory: Callable[[Path], FaceEngine] | None = None) -> None:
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
        clip = root / "check.mp4"
        writer = cv2.VideoWriter(
            str(clip), cv2.VideoWriter_fourcc(*"mp4v"), 10.0, (320, 240)
        )
        if not writer.isOpened():
            raise SelfCheckFailed("writer")
        for i in range(40):
            writer.write(np.full((240, 320, 3), (i * 6) % 255, np.uint8))
        writer.release()
        video = engine.analyse_video(clip)
        if video is None or len(video.frames) < 8:
            raise SelfCheckFailed("video")
