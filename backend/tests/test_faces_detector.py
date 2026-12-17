"""Face detector (spec §6.1, §6.4) with fake models: real OpenCV, no ONNX file."""

from __future__ import annotations

import re
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image
from structlog.testing import capture_logs

from backend.services.memories.faces import detector, model_files
from backend.tests.faces_fakes import FakeSFace, FakeYuNet, yrow

PINNED = (
    "yunet2023mar+sface2021dec:320:0.6:0.3:50:0.75:0.012:v1",
    (320, 0.6, 0.3, 50, 0.75, 0.012, 128, 12.0, 2),
)


def engine(rows, rec=None, tmp=None) -> detector.OpenCVEngine:
    e = detector.OpenCVEngine(
        Path("/nonexistent-models"),
        make_detector=lambda cv, d: FakeYuNet(rows),
        make_recognizer=lambda cv, d: rec or FakeSFace(),
        check_files=False,
        tmp_dir=tmp,
    )
    e.load()
    return e


def jpeg(path: Path, size=(640, 480), colour=(100, 100, 100)) -> Path:
    Image.new("RGB", size, colour).save(path, quality=95)
    return path


def write_clip(path: Path, frames=30, fps=10.0, size=(64, 48)) -> Path:
    w = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), fps, size)
    assert w.isOpened()
    for i in range(frames):
        w.write(np.full((size[1], size[0], 3), (i * 7) % 255, np.uint8))
    w.release()
    return path


def test_model_id_is_pinned_with_its_parameters():
    params = (
        detector.DETECT_SIDE,
        detector.SCORE_THRESHOLD,
        detector.NMS_THRESHOLD,
        detector.TOP_K,
        detector.COUNT_SCORE,
        detector.COUNT_AREA,
        detector.EMBED_DIM,
        detector.VIDEO_SECONDS,
        detector.VIDEO_PER_SECOND,
    )
    assert (detector.MODEL_ID, params) == PINNED, "bump MODEL_ID with any parameter"


def test_counted_rule_and_scale():
    assert detector.is_counted(0.75, 120, 100, 1000, 1000)  # 1.2 %
    assert not detector.is_counted(0.74, 500, 500, 1000, 1000)
    assert not detector.is_counted(0.9, 100, 100, 1000, 1000)  # 1.0 %
    assert detector.scale_for(640, 480) == 0.5
    assert detector.scale_for(64, 48) == 5.0


def test_luma_mean_and_std():
    assert detector.luma(np.full((4, 4, 3), 50, np.uint8)) == (50.0, 0.0)
    half = np.zeros((2, 2, 3), np.uint8)
    half[0] = 255
    mean, std = detector.luma(half)
    assert mean == pytest.approx(127.5) and std == pytest.approx(127.5)


def test_read_image_applies_exif_orientation(tmp_path):
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90° on display
    path = tmp_path / "rot.jpg"
    Image.new("RGB", (40, 20), (10, 20, 30)).save(path, exif=exif)
    img = detector.read_image(path)
    assert img is not None and img.shape == (40, 20, 3)


def test_read_image_unreadable_logs_a_code(tmp_path):
    path = tmp_path / "x.jpg"
    path.write_text("not an image ☀️", encoding="utf-8")
    with capture_logs() as logs:
        assert detector.read_image(path) is None
    assert logs == [
        {
            "event": "faces.image_unreadable",
            "error_type": "UnidentifiedImageError",
            "log_level": "info",
        }
    ]


def test_photo_keeps_counted_faces_in_full_image_pixels(tmp_path):
    rows = [
        yrow(40, 30, 64, 64, 0.9),  # -> 80, 60, 128, 128: counted
        yrow(2, 2, 8, 8, 0.95),  # -> 16 x 16: under 1.2 %
        yrow(100, 100, 60, 60, 0.7),  # under 0.75
    ]
    res = engine(rows).analyse_photo(jpeg(tmp_path / "p.jpg"))
    assert res is not None and (res.w, res.h) == (640, 480)
    assert res.luma_mean == pytest.approx(100.0, abs=1.5)
    assert res.luma_std < 2.0
    (f,) = res.faces
    assert f.box == (80.0, 60.0, 128.0, 128.0)
    assert f.score == pytest.approx(0.9)
    assert f.emb.shape == (128,) and float(np.linalg.norm(f.emb)) == pytest.approx(1.0)
    assert f.emb[0] > f.emb[1]  # the fake vector encodes x = 80


def test_no_detection_and_bad_embeddings_give_no_face(tmp_path):
    img = jpeg(tmp_path / "p.jpg")
    assert engine(None).analyse_photo(img).faces == ()
    row = [yrow(40, 30, 64, 64, 0.9)]
    with capture_logs() as logs:
        assert engine(row, FakeSFace(fail=True)).analyse_photo(img).faces == ()
        assert engine(row, FakeSFace(zero=True)).analyse_photo(img).faces == ()
    assert [e["error_type"] for e in logs if e["event"] == "faces.embed_failed"] == [
        "error",
        "bad_vector",
    ]


def test_unreadable_photo_is_none(tmp_path):
    bad = tmp_path / "bad.jpg"
    bad.write_bytes(b"\x00\x01")
    assert engine([]).analyse_photo(bad) is None


def test_load_failures_are_reasons(monkeypatch, tmp_path):
    def broken():
        raise ImportError("no cv2")

    monkeypatch.setattr(detector, "_import_cv2", broken)
    with pytest.raises(detector.FacesUnavailable) as e1:
        detector.OpenCVEngine(tmp_path).load()
    assert e1.value.reason == "import_error"
    monkeypatch.undo()
    with pytest.raises(detector.FacesUnavailable) as e2:
        detector.OpenCVEngine(tmp_path).load()  # empty dir
    assert e2.value.reason == "model_missing"

    def boom(cv, d):
        raise cv2.error("invented")

    eng = detector.OpenCVEngine(tmp_path, make_detector=boom, check_files=False)
    with pytest.raises(detector.FacesUnavailable) as e3:
        eng.load()
    assert e3.value.reason == "load_failed"
    with pytest.raises(RuntimeError):
        detector.OpenCVEngine(tmp_path).analyse_photo(tmp_path / "x.jpg")


def test_video_two_frames_per_second_with_the_largest_face(tmp_path):
    clip = write_clip(tmp_path / "c.avi")  # 30 frames at 10 fps
    res = engine([yrow(50, 50, 100, 100, 0.9), yrow(0, 0, 40, 40, 0.9)]).analyse_video(
        clip
    )
    assert res is not None and (res.w, res.h, res.fps) == (64, 48, 10.0)
    assert [f.t for f in res.frames] == [0.0, 0.5, 1.0, 1.5, 2.0, 2.5]
    assert all(f.n == 2 for f in res.frames)
    assert res.frames[0].face is not None
    assert res.frames[0].face.box == (10.0, 10.0, 20.0, 20.0)


def test_video_stops_after_twelve_seconds(tmp_path, monkeypatch):
    monkeypatch.setattr(detector, "VIDEO_SECONDS", 1.0)
    res = engine([]).analyse_video(write_clip(tmp_path / "c.avi"))
    assert [f.t for f in res.frames] == [0.0, 0.5, 1.0]
    assert all(f.n == 0 and f.face is None for f in res.frames)


def test_video_is_copied_when_its_path_cannot_be_opened(tmp_path, monkeypatch):
    real = cv2
    clip = write_clip(tmp_path / "動画.avi")

    class Proxy:
        def __getattr__(self, name):
            return getattr(real, name)

        def VideoCapture(self, p):  # noqa: N802 - OpenCV's name
            return real.VideoCapture(
                str(tmp_path / "missing.avi") if "動画" in p else p
            )

    monkeypatch.setattr(detector, "_import_cv2", lambda: Proxy())
    with capture_logs() as logs:
        res = engine([], tmp=tmp_path / "t").analyse_video(clip)
    assert res is not None and len(res.frames) == 6
    assert list((tmp_path / "t").iterdir()) == []  # the copy is gone
    assert any(e["event"] == "faces.video_copied" for e in logs)


def test_unreadable_video_is_none(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    with capture_logs() as logs:
        assert engine([], tmp=tmp_path / "t").analyse_video(bad) is None
    assert {
        "event": "faces.video_unreadable",
        "reason": "open",
        "log_level": "info",
    } in logs


# --- extra coverage and the controller amendments -------------------------------


class RecordingCv2:
    """A fake ``cv2`` that records what ``create`` was given."""

    class _Factory:
        def __init__(self, calls: list) -> None:
            self.calls = calls

        def create(self, *args):
            self.calls.append(args)
            return object()

    def __init__(self) -> None:
        self.calls: dict[str, list] = {"yunet": [], "sface": []}
        self.FaceDetectorYN = self._Factory(self.calls["yunet"])
        self.FaceRecognizerSF = self._Factory(self.calls["sface"])
        self.threads: list[int] = []

    def setNumThreads(self, n: int) -> None:  # noqa: N802 - OpenCV's name
        self.threads.append(n)


def test_models_are_created_from_bytes_never_from_a_path(tmp_path, monkeypatch):
    """Amendment 1: ``create("onnx", <buffer>, <empty>, ...)`` and no ``str`` path."""
    yunet = b"yunet-bytes \x00\x01"
    sface = b"sface-bytes \xff"
    folder = tmp_path / "ユーザー"
    folder.mkdir()
    (folder / model_files.YUNET_FILE).write_bytes(yunet)
    (folder / model_files.SFACE_FILE).write_bytes(sface)
    fake = RecordingCv2()
    monkeypatch.setattr(detector, "_import_cv2", lambda: fake)
    detector.OpenCVEngine(folder, check_files=False).load()

    (y_args,) = fake.calls["yunet"]
    (s_args,) = fake.calls["sface"]
    for args, data in ((y_args, yunet), (s_args, sface)):
        assert args[0] == "onnx"
        assert isinstance(args[1], np.ndarray) and args[1].dtype == np.uint8
        assert args[1].tobytes() == data
        assert isinstance(args[2], np.ndarray) and args[2].size == 0
        assert not any(isinstance(a, (str, Path)) for a in args[1:])
    assert y_args[3:] == (
        (detector.DETECT_SIDE, detector.DETECT_SIDE),
        detector.SCORE_THRESHOLD,
        detector.NMS_THRESHOLD,
        detector.TOP_K,
    )
    assert fake.threads == [1]


def test_default_tmp_dir_is_under_the_app_data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(detector, "get_app_data_dir", lambda: tmp_path / "data")
    bad = tmp_path / "動画.mp4"
    bad.write_bytes(b"not a video")
    assert engine([]).analyse_video(bad) is None
    assert (tmp_path / "data" / detector.TMP_DIR).is_dir()
    assert list((tmp_path / "data" / detector.TMP_DIR).iterdir()) == []


def test_video_copy_failure_is_none(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    blocker = tmp_path / "blocker"
    blocker.write_text("a file, not a folder", encoding="utf-8")
    with capture_logs() as logs:
        assert engine([], tmp=blocker / "t").analyse_video(bad) is None
    assert any(
        e["event"] == "faces.video_unreadable" and e["reason"] == "copy" for e in logs
    )


class ScriptedCapture:
    """A ``cv2.VideoCapture`` stand-in: ``grabs`` decides each ``grab``."""

    def __init__(self, fps: float, grabs: list[bool], frame_ok: list[bool]) -> None:
        self.fps = fps
        self._grabs = iter(grabs)
        self._frame_ok = iter(frame_ok)

    def get(self, prop: int) -> float:
        return self.fps

    def grab(self) -> bool:
        return next(self._grabs)

    def retrieve(self) -> tuple[bool, np.ndarray | None]:
        if next(self._frame_ok):
            return True, np.zeros((48, 64, 3), np.uint8)
        return False, None


def test_video_without_a_frame_rate_uses_the_fallback():
    # fps NaN -> 30 fps, step 15: frames 0 (unreadable), 15 (ok), 30 (unreadable)
    cap = ScriptedCapture(float("nan"), [True] * 31 + [False], [False, True, False])
    res = engine([])._sample(cv2, cap)
    assert res is not None and res.fps == detector.FALLBACK_FPS
    assert [f.t for f in res.frames] == [0.5]


def test_video_with_no_readable_frame_is_none():
    cap = ScriptedCapture(10.0, [True, False], [False])
    with capture_logs() as logs:
        assert engine([])._sample(cv2, cap) is None
    assert {
        "event": "faces.video_unreadable",
        "reason": "no_frames",
        "log_level": "info",
    } in logs


def test_hermetic_guard_only_the_integration_test_builds_a_real_engine():
    """Amendment 4: no other test module constructs ``OpenCVEngine(`` without fakes."""
    tests = Path(__file__).resolve().parent
    offenders = []
    for path in sorted(tests.rglob("*.py")):
        if path.name == "test_faces_integration.py":
            continue
        text = path.read_text(encoding="utf-8")
        for m in re.finditer(r"OpenCVEngine\(", text):
            depth, end = 1, m.end()
            while depth and end < len(text):
                depth += (text[end] == "(") - (text[end] == ")")
                end += 1
            if "make_detector=" not in text[m.end() : end]:
                offenders.append(f"{path.name}@{m.start()}")
    # this module's own deliberate real-engine constructions (the load-failure
    # and recording tests) pass ``check_files=False`` or fail before any model
    # is loaded; they are allowed by name below.
    assert [o for o in offenders if not o.startswith("test_faces_detector.py")] == []
