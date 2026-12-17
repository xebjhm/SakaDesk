"""Face detector (spec §6.1, §6.4) with fake models: real OpenCV, no ONNX file."""

from __future__ import annotations

import re
import subprocess
import sys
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
    (320, 0.6, 0.3, 50, 0.75, 0.012, 128, 12.0, 2, 40_000_000, 1.0, 240.0, 30.0),
    {  # the model files' digests: a changed file needs a new MODEL_ID too
        "face_detection_yunet_2023mar.onnx": (
            "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
        ),
        "face_recognition_sface_2021dec.onnx": (
            "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79"
        ),
    },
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


def _no_model(cv, d):
    raise AssertionError("a test engine must not build a real model")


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
        detector.MAX_PIXELS,
        detector.FPS_MIN,
        detector.FPS_MAX,
        detector.FALLBACK_FPS,
    )
    pinned = (detector.MODEL_ID, params, model_files.SHA256)
    assert pinned == PINNED, "bump MODEL_ID with any parameter or model file"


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
        detector.OpenCVEngine(
            tmp_path, make_detector=_no_model, make_recognizer=_no_model
        ).load()
    assert e1.value.reason == "import_error"
    monkeypatch.undo()
    with pytest.raises(detector.FacesUnavailable) as e2:
        detector.OpenCVEngine(
            tmp_path, make_detector=_no_model, make_recognizer=_no_model
        ).load()  # empty dir
    assert e2.value.reason == "model_missing"

    def boom(cv, d):
        raise cv2.error("invented")

    eng = detector.OpenCVEngine(
        tmp_path, make_detector=boom, make_recognizer=_no_model, check_files=False
    )
    with pytest.raises(detector.FacesUnavailable) as e3:
        eng.load()
    assert e3.value.reason == "load_failed"
    with pytest.raises(RuntimeError):
        detector.OpenCVEngine(
            tmp_path, make_detector=_no_model, make_recognizer=_no_model
        ).analyse_photo(tmp_path / "x.jpg")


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
    detector.OpenCVEngine(
        folder,
        make_detector=detector._yunet,
        make_recognizer=detector._sface,
        check_files=False,
    ).load()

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
    """Amendment 4: no other test module constructs an engine without both fakes."""
    tests = Path(__file__).resolve().parent
    offenders = []
    for path in sorted(tests.rglob("*.py")):
        if path.name == "test_faces_integration.py":
            continue
        text = path.read_text(encoding="utf-8")
        for m in re.finditer(r"(?<![`\w])OpenCVEngine\(", text):
            depth, end = 1, m.end()
            while depth and end < len(text):
                depth += (text[end] == "(") - (text[end] == ")")
                end += 1
            call = text[m.end() : end]
            if "make_detector=" not in call or "make_recognizer=" not in call:
                offenders.append(f"{path.name}@{m.start()}")
    assert offenders == []


def test_runtime_guard_refuses_the_real_models_outside_the_integration_test():
    """The conftest guard fires on every route to the bundled files (default factories)."""
    defaults = detector.OpenCVEngine.__init__.__kwdefaults__
    for factory in (defaults["make_detector"], defaults["make_recognizer"]):
        with pytest.raises(BaseException, match="hermetic guard"):
            factory(RecordingCv2(), model_files.model_dir())


# --- review fixes -------------------------------------------------------------


def test_luma_uses_rec601_weights_on_bgr():
    blue = np.array([[[255, 0, 0]]], np.uint8)  # BGR: pure blue
    red = np.array([[[0, 0, 255]]], np.uint8)
    green = np.array([[[0, 255, 0]]], np.uint8)
    assert detector.luma(blue) == (pytest.approx(0.114 * 255), 0.0)
    assert detector.luma(green) == (pytest.approx(0.587 * 255), 0.0)
    assert detector.luma(red) == (pytest.approx(0.299 * 255), 0.0)


def test_read_image_returns_bgr(tmp_path):
    path = tmp_path / "red.png"
    Image.new("RGB", (4, 4), (255, 0, 0)).save(path)
    img = detector.read_image(path)
    assert img is not None and img[0, 0].tolist() == [0, 0, 255]


def test_exif_orientation_moves_pixels_the_right_way(tmp_path):
    exif = Image.Exif()
    exif[0x0112] = 6  # display rotated 90 degrees clockwise
    src = Image.new("RGB", (40, 20), (0, 0, 0))
    src.putpixel((0, 0), (255, 0, 0))  # top-left corner
    path = tmp_path / "rot.png"
    src.save(path, exif=exif)
    img = detector.read_image(path)
    assert img is not None and img.shape == (40, 20, 3)
    assert img[0, 19].tolist() == [0, 0, 255]  # top-left -> top-right
    assert img[0, 0].tolist() == [0, 0, 0]


def test_load_reports_an_unreadable_model_file(tmp_path, monkeypatch):
    for name in model_files.SHA256:
        (tmp_path / name).write_bytes(b"x")

    def locked(path):
        raise PermissionError("invented lock")

    monkeypatch.setattr(model_files, "sha256_of", locked)
    eng = detector.OpenCVEngine(
        tmp_path, make_detector=_no_model, make_recognizer=_no_model
    )
    with pytest.raises(detector.FacesUnavailable) as e:
        eng.load()
    assert e.value.reason == "model_unreadable"


def test_non_finite_embeddings_are_bad_vectors(tmp_path):
    class NanSFace(FakeSFace):
        def feature(self, crop):
            v = super().feature(crop)
            v[0, 2] = float("nan")
            return v

    with capture_logs() as logs:
        res = engine([yrow(40, 30, 64, 64, 0.9)], NanSFace()).analyse_photo(
            jpeg(tmp_path / "p.jpg")
        )
    assert res is not None and res.faces == ()
    assert [e["error_type"] for e in logs if e["event"] == "faces.embed_failed"] == [
        "bad_vector"
    ]


def test_video_copy_has_a_unique_name_and_a_partial_copy_is_removed(
    tmp_path, monkeypatch
):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    seen: list[Path] = []
    real_copy = detector.shutil.copyfile

    def copy_twice_then_fail(src, dst):
        seen.append(Path(dst))
        if len(seen) == 3:
            Path(dst).write_bytes(b"partial")
            raise OSError("invented disk full")
        return real_copy(src, dst)

    monkeypatch.setattr(detector.shutil, "copyfile", copy_twice_then_fail)
    eng = engine([], tmp=tmp_path / "t")
    assert eng.analyse_video(bad) is None
    assert eng.analyse_video(bad) is None
    assert len({p.name for p in seen[:2]}) == 2
    with capture_logs() as logs:
        assert eng.analyse_video(bad) is None  # the third copy fails half-way
    assert any(e.get("reason") == "copy" for e in logs)
    assert list((tmp_path / "t").iterdir()) == []


def test_a_failed_reload_leaves_the_engine_not_ready(tmp_path):
    state = {"fail": False}

    def make_rec(cv, d):
        if state["fail"]:
            raise cv2.error("invented")
        return FakeSFace()

    eng = detector.OpenCVEngine(
        tmp_path,
        make_detector=lambda cv, d: FakeYuNet([]),
        make_recognizer=make_rec,
        check_files=False,
    )
    eng.load()
    assert eng.analyse_photo(jpeg(tmp_path / "p.jpg")) is not None
    state["fail"] = True
    with pytest.raises(detector.FacesUnavailable):
        eng.load()
    with pytest.raises(RuntimeError):
        eng.analyse_photo(jpeg(tmp_path / "p.jpg"))
    assert (eng._det, eng._rec, eng._cv2) == (None, None, None)  # old models freed


def test_a_reload_that_fails_at_the_import_leaves_the_engine_not_ready(
    tmp_path, monkeypatch
):
    eng = engine([])
    assert eng.analyse_photo(jpeg(tmp_path / "p.jpg")) is not None

    def broken():
        raise ImportError("no cv2")

    monkeypatch.setattr(detector, "_import_cv2", broken)
    with pytest.raises(detector.FacesUnavailable) as e:
        eng.load()
    assert e.value.reason == "import_error"
    with pytest.raises(RuntimeError):
        eng.analyse_photo(tmp_path / "p.jpg")
    assert (eng._det, eng._rec, eng._cv2) == (None, None, None)


def test_importing_the_detector_does_not_import_cv2():
    """The conftest guard imports it for every test: it must stay cheap."""
    root = Path(__file__).resolve().parents[2]
    code = (
        "import sys; import backend.services.memories.faces.detector; "
        "sys.exit(1 if 'cv2' in sys.modules else 0)"
    )
    done = subprocess.run([sys.executable, "-c", code], cwd=root, check=False)
    assert done.returncode == 0


@pytest.mark.parametrize(
    "fps", [detector.FPS_MIN / 2, detector.FPS_MAX * 2, float("inf")]
)
def test_frame_rate_outside_the_sane_range_uses_the_fallback(fps):
    cap = ScriptedCapture(fps, [True, False], [True])
    res = engine([])._sample(cv2, cap)
    assert res is not None and res.fps == detector.FALLBACK_FPS


@pytest.mark.parametrize("fps", [detector.FPS_MIN, detector.FPS_MAX])
def test_frame_rate_at_the_range_edges_is_kept(fps):
    cap = ScriptedCapture(fps, [True, False], [True])
    res = engine([])._sample(cv2, cap)
    assert res is not None and res.fps == fps


def test_scaling_is_per_axis(tmp_path):
    # 1000 x 333 -> small 320 x 107: sx = 0.32, sy = 107 / 333
    img = jpeg(tmp_path / "w.jpg", size=(1000, 333))
    res = engine([yrow(32, 10.7, 64, 21.4, 0.9)]).analyse_photo(img)
    assert res is not None
    x, y, w, h = res.faces[0].box
    assert (x, w) == (pytest.approx(100.0, rel=1e-5), pytest.approx(200.0, rel=1e-5))
    assert (y, h) == (
        pytest.approx(10.7 / (107 / 333), rel=1e-5),
        pytest.approx(21.4 / (107 / 333), rel=1e-5),
    )


def test_too_large_a_picture_is_unreadable(tmp_path, monkeypatch):
    monkeypatch.setattr(detector, "MAX_PIXELS", 100)
    big = jpeg(tmp_path / "big.jpg", size=(20, 20))
    with capture_logs() as logs:
        assert engine([]).analyse_photo(big) is None
    assert {
        "event": "faces.image_unreadable",
        "reason": "too_large",
        "log_level": "info",
    } in logs
    ok = jpeg(tmp_path / "ok.jpg", size=(10, 10))
    assert engine([]).analyse_photo(ok) is not None


def test_the_size_is_checked_before_the_pixels_are_decoded(tmp_path, monkeypatch):
    monkeypatch.setattr(detector, "MAX_PIXELS", 100)

    def decoded(im):
        raise AssertionError("pixels were decoded for a too large picture")

    monkeypatch.setattr(detector.ImageOps, "exif_transpose", decoded)
    assert detector.read_image(jpeg(tmp_path / "big.jpg", size=(20, 20))) is None


def test_the_detector_input_size_is_width_then_height(tmp_path):
    yunet = FakeYuNet([])
    e = detector.OpenCVEngine(
        Path("/nonexistent-models"),
        make_detector=lambda cv, d: yunet,
        make_recognizer=lambda cv, d: FakeSFace(),
        check_files=False,
    )
    e.load()
    e.analyse_photo(jpeg(tmp_path / "p.jpg"))  # 640 x 480
    assert yunet.sizes == [(320, 240)]


def test_fake_engine_refuses_to_analyse_before_a_successful_load(tmp_path):
    from backend.tests.faces_fakes import FakeEngine

    fake = FakeEngine()
    with pytest.raises(RuntimeError):
        fake.analyse_photo(tmp_path / "a.jpg")
    with pytest.raises(RuntimeError):
        fake.analyse_video(tmp_path / "a.mp4")
    fake.load()
    assert fake.analyse_photo(tmp_path / "a.jpg") is not None
    failing = FakeEngine(fail_load="load_failed")
    with pytest.raises(detector.FacesUnavailable):
        failing.load()
    with pytest.raises(RuntimeError):
        failing.analyse_photo(tmp_path / "a.jpg")
