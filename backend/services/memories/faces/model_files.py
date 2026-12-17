"""The two face model files (spec §6.1, §10): names, sources, pinned hashes, place.

The models are not committed. ``scripts/fetch_models.py`` downloads them
from the OpenCV model zoo at :data:`ZOO_COMMIT` into :func:`model_dir` and
checks :data:`SHA256` (the digests of the files the thresholds of §6 were
validated with). The Windows build bundles the two files, by name, as
``models`` (``tooling/build_windows.spec``); ``tooling/windows/build_windows.py``
checks their hashes in the built app. The detector calls :func:`problem` before
loading, so a missing or damaged file makes faces ``unavailable`` instead
of failing later. Standard library only: the build script and the
PyInstaller spec load this file by path; the fetch script imports it as a
package (``backend.services.memories.faces.model_files``).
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
