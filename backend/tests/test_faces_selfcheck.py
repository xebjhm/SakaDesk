"""--self-check-faces: the bundled stack loads and decodes a photo and an MP4."""

from __future__ import annotations

import tempfile
from pathlib import Path

import numpy as np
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


@pytest.fixture(autouse=True)
def _temp_in_tmp_path(monkeypatch, tmp_path):
    """Every temporary folder of the check lives under this test's ``tmp_path``."""
    base = tmp_path / "temp"
    base.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(base))
    return base


def test_run_passes_with_a_working_engine(_temp_in_tmp_path):
    selfcheck.run(engine_factory=fake_engine)
    assert list(_temp_in_tmp_path.iterdir()) == []


def test_the_clip_leaves_room_for_dropped_samples(monkeypatch):
    """60 frames at 10 fps, sampled twice a second: 12 samples for a floor of 8."""
    real = detector.OpenCVEngine.analyse_video
    counts: list[int] = []

    def counting(self, path):
        result = real(self, path)
        counts.append(len(result.frames))
        return result

    monkeypatch.setattr(detector.OpenCVEngine, "analyse_video", counting)
    selfcheck.run(engine_factory=fake_engine)
    assert counts == [12]
    assert selfcheck.MIN_VIDEO_FRAMES == 8


def _cv2_with_writer(writer_cls: type) -> object:
    real = detector._import_cv2()

    class _Cv2:
        """The real OpenCV, except for the writer."""

        VideoWriter = writer_cls

        def __getattr__(self, name: str) -> object:
            return getattr(real, name)

    return _Cv2()


def test_the_writer_asks_for_ffmpeg_and_refuses_another_backend(monkeypatch):
    real = detector._import_cv2()
    calls: list[tuple] = []

    class _Msmf:
        def __init__(self, *args: object) -> None:
            calls.append(args)
            self.released = False

        def isOpened(self) -> bool:  # noqa: N802 - OpenCV's name
            return True

        def getBackendName(self) -> str:  # noqa: N802 - OpenCV's name
            return "MSMF"

        def release(self) -> None:
            self.released = True

    cv2 = _cv2_with_writer(_Msmf)
    monkeypatch.setattr(selfcheck.detector, "_import_cv2", lambda: cv2)
    with pytest.raises(selfcheck.SelfCheckFailed) as exc:
        selfcheck.run(engine_factory=fake_engine)
    assert exc.value.stage == "writer"
    assert len(calls) == 1 and calls[0][1] == real.CAP_FFMPEG


def test_the_writer_is_released_when_a_write_fails(monkeypatch):
    writers: list = []

    class _Breaks:
        def __init__(self, *args: object) -> None:
            self.released = False
            writers.append(self)

        def isOpened(self) -> bool:  # noqa: N802 - OpenCV's name
            return True

        def getBackendName(self) -> str:  # noqa: N802 - OpenCV's name
            return "FFMPEG"

        def write(self, frame: object) -> None:
            raise RuntimeError("invented: disk full")

        def release(self) -> None:
            self.released = True

    cv2 = _cv2_with_writer(_Breaks)
    monkeypatch.setattr(selfcheck.detector, "_import_cv2", lambda: cv2)
    with pytest.raises(RuntimeError):
        selfcheck.run(engine_factory=fake_engine)
    assert [w.released for w in writers] == [True]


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
    class _Closed:
        def __init__(self, *args: object) -> None:
            pass

        def isOpened(self) -> bool:  # noqa: N802 - OpenCV's name
            return False

        def release(self) -> None:
            pass

    cv2 = _cv2_with_writer(_Closed)
    monkeypatch.setattr(selfcheck.detector, "_import_cv2", lambda: cv2)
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


class _Vector(FakeSFace):
    """A recognizer whose one answer is ``vec`` (or that raises)."""

    def __init__(self, vec=None, *, fail: bool = False) -> None:
        super().__init__(fail=fail)
        self.vec = vec
        self.rows: list = []

    def alignCrop(self, img, row):  # noqa: N802 - OpenCV's name
        self.rows.append((img.shape, tuple(float(v) for v in row)))
        return super().alignCrop(img, row)

    def feature(self, crop):
        if self.vec is None:
            return super().feature(crop)
        return np.asarray(self.vec, dtype=np.float32).reshape(1, -1)


def engine_with(rec: FakeSFace):
    def factory(tmp: Path) -> detector.OpenCVEngine:
        return detector.OpenCVEngine(
            Path("/nonexistent"),
            make_detector=lambda cv, d: FakeYuNet(None),
            make_recognizer=lambda cv, d: rec,
            check_files=False,
            tmp_dir=tmp,
        )

    return factory


def test_the_recognizer_runs_once_on_the_probe_row():
    rec = _Vector()
    selfcheck.run(engine_factory=engine_with(rec))
    # FakeYuNet(None) finds no face: the probe is the recognizer's only pass
    ((shape, row),) = rec.rows
    assert shape == (480, 640, 3) and row == pytest.approx(selfcheck.PROBE_ROW)


def _bad(dim: int, value: float) -> np.ndarray:
    v = np.ones(dim, np.float32)
    v[0] = value
    return v


@pytest.mark.parametrize(
    "rec",
    [
        _Vector(fail=True),  # cv2.error
        _Vector(_bad(detector.EMBED_DIM, np.nan)),
        _Vector(_bad(detector.EMBED_DIM, np.inf)),
        _Vector(np.zeros(detector.EMBED_DIM, np.float32)),
        _Vector(np.ones(detector.EMBED_DIM - 1, np.float32)),
        _Vector(np.zeros(0, np.float32)),
    ],
    ids=["raises", "nan", "inf", "zero", "short", "empty"],
)
def test_a_bad_embedding_fails_the_embed_stage(rec):
    with pytest.raises(selfcheck.SelfCheckFailed) as exc:
        selfcheck.run(engine_factory=engine_with(rec))
    assert exc.value.stage == "embed"


def test_an_unreadable_probe_photo_fails_the_embed_stage(monkeypatch):
    monkeypatch.setattr(detector, "read_image", lambda path: None)
    monkeypatch.setattr(
        detector.OpenCVEngine,
        "analyse_photo",
        lambda self, path: photo_result(w=640, h=480),
    )
    with pytest.raises(selfcheck.SelfCheckFailed) as exc:
        selfcheck.run(engine_factory=fake_engine)
    assert exc.value.stage == "embed"
