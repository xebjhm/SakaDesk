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
    assert (
        set(mf.SHA256)
        == set(mf.FOLDERS)
        == set(mf.LICENCES)
        == {
            mf.YUNET_FILE,
            mf.SFACE_FILE,
        }
    )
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


def test_fetch_script_adds_the_repository_to_sys_path(monkeypatch):
    monkeypatch.setattr(sys, "path", [p for p in sys.path if p != str(ROOT)])
    _fetch()
    assert str(ROOT) in sys.path
