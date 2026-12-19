"""The real models on generated media (spec §13): skipped until scripts/fetch_models.py ran."""

from __future__ import annotations

import shutil
import sys
import tempfile

import cv2
import numpy as np
import pytest
from PIL import Image

from backend.services.memories.faces import detector, model_files, selfcheck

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


def test_real_models_load_from_a_folder_with_non_ascii_characters(tmp_path):
    """Amendment 1: both models are created from memory, never from the path."""
    folder = tmp_path / "ユーザー 用户"
    folder.mkdir()
    for name in model_files.SHA256:
        shutil.copyfile(model_files.model_dir() / name, folder / name)
    eng = detector.OpenCVEngine(folder, tmp_dir=tmp_path / "t")
    eng.load()
    img = tmp_path / "g.jpg"
    Image.new("RGB", (320, 240), (90, 90, 90)).save(img)
    assert eng.analyse_photo(img) is not None


def test_the_self_check_passes_on_the_real_models():
    """What ``SakaDesk.exe --self-check-faces`` runs, from the source tree."""
    selfcheck.run()


def test_the_self_check_passes_from_a_non_ascii_install_and_temp_folder(
    monkeypatch, tmp_path
):
    """An app installed, and a temp folder, under CJK and emoji (amendment 1)."""
    app = tmp_path / "アプリ 应用 😀"
    (app / model_files.BUNDLE_DIR).mkdir(parents=True)
    for name in model_files.SHA256:
        shutil.copyfile(
            model_files.model_dir() / name, app / model_files.BUNDLE_DIR / name
        )
    temp = tmp_path / "一時 临时 🎞"
    temp.mkdir()
    monkeypatch.setattr(sys, "_MEIPASS", str(app), raising=False)
    monkeypatch.setattr(tempfile, "tempdir", str(temp))
    assert model_files.model_dir() == app / model_files.BUNDLE_DIR
    selfcheck.run()
    assert list(temp.iterdir()) == []
