"""--self-check-faces: the bundled stack loads and decodes a photo and an MP4."""

from __future__ import annotations

import tempfile
from pathlib import Path

import pytest

from backend.services.memories.faces import detector, selfcheck
from backend.tests.faces_fakes import FakeSFace, FakeYuNet, photo_result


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


def test_a_photo_of_the_wrong_size_fails_the_photo_stage(monkeypatch):
    monkeypatch.setattr(
        detector.OpenCVEngine,
        "analyse_photo",
        lambda self, path: photo_result(w=320, h=240),
    )
    with pytest.raises(selfcheck.SelfCheckFailed) as exc:
        selfcheck.run(engine_factory=fake_engine)
    assert exc.value.stage == "photo"


def test_a_writer_that_cannot_open_fails_the_writer_stage(monkeypatch):
    real = detector._import_cv2()

    class _Closed:
        def __init__(self, *args: object) -> None:
            pass

        def isOpened(self) -> bool:  # noqa: N802 - OpenCV's name
            return False

    class _Cv2:
        """The real OpenCV, except for a writer that never opens."""

        VideoWriter = _Closed

        def __getattr__(self, name: str) -> object:
            return getattr(real, name)

    monkeypatch.setattr(selfcheck.detector, "_import_cv2", _Cv2)
    with pytest.raises(selfcheck.SelfCheckFailed) as exc:
        selfcheck.run(engine_factory=fake_engine)
    assert exc.value.stage == "writer"


def test_a_failed_load_escapes_as_faces_unavailable():
    def broken(tmp: Path) -> detector.OpenCVEngine:
        return detector.OpenCVEngine(
            Path("/nonexistent"),
            make_detector=lambda cv, d: FakeYuNet(None),
            make_recognizer=lambda cv, d: FakeSFace(),
            check_files=True,
            tmp_dir=tmp,
        )

    with pytest.raises(detector.FacesUnavailable) as exc:
        selfcheck.run(engine_factory=broken)
    assert exc.value.reason == "model_missing"


def test_it_works_under_a_non_ascii_folder_and_leaves_nothing(monkeypatch, tmp_path):
    """An account or install folder with CJK and emoji in its name (amendment 1)."""
    base = tmp_path / "ユーザー 用户 😀"
    base.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(base))
    seen: list[Path] = []

    def recording(tmp: Path) -> detector.OpenCVEngine:
        seen.append(tmp)
        return fake_engine(tmp)

    selfcheck.run(engine_factory=recording)
    assert seen and seen[0].is_relative_to(base)
    assert list(base.iterdir()) == []  # the temporary folder is gone


def test_the_default_engine_reads_the_bundled_models_and_writes_only_in_tmp(
    tmp_path,
):
    engine = selfcheck._default(tmp_path / "t")
    assert isinstance(engine, detector.OpenCVEngine)
    assert engine._dir == detector.model_files.model_dir()
    assert engine._tmp_dir == tmp_path / "t"
    assert engine._check_files is True


def test_a_broken_opencv_import_is_faces_unavailable(monkeypatch):
    def broken() -> object:
        raise ImportError("invented: DLL load failed")

    monkeypatch.setattr(selfcheck.detector, "_import_cv2", broken)
    with pytest.raises(detector.FacesUnavailable) as exc:
        selfcheck.run(engine_factory=fake_engine)
    assert exc.value.reason == "import_error"
