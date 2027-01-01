"""Release hygiene guards (security audit 2026-11-13).

``frontend/public`` is copied verbatim into ``frontend/dist`` and from there
into every installer, and the packaged app serves every file in it. Only real
UI assets may live there (a real paid-message export shipped from v0.1.0 to
0.5.0). The dependency list must also not pull in unrelated PyPI projects:
``tk`` on PyPI is TensorKit, not tkinter (tkinter ships with CPython).
"""

from __future__ import annotations

import importlib.util
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parent.parent
# frontend/dist allows these plus index.html, which Vite builds from frontend/index.html.
PUBLIC_ALLOWLIST = {"logo-192.png", "logo-32.png"}


def _build_windows() -> ModuleType:
    """tooling/windows/build_windows.py (not a package) loaded by path."""
    path = ROOT / "tooling" / "windows" / "build_windows.py"
    spec = importlib.util.spec_from_file_location("build_windows", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _ui_build(dist: Path) -> Path:
    (dist / "assets").mkdir(parents=True)
    (dist / "assets" / "index-abc123.js").write_text("x", encoding="utf-8")
    for name in ("index.html", "logo-192.png", "logo-32.png"):
        (dist / name).write_text("x", encoding="utf-8")
    return dist


def _dist_name(requirement: str) -> str:
    """Distribution name of a PEP 508 requirement string."""
    head = requirement.split(";", 1)[0]
    for sep in ("[", "=", ">", "<", "~", "!", " "):
        head = head.split(sep, 1)[0]
    return head.strip().lower()


def test_frontend_public_holds_only_allowlisted_assets():
    names = {p.name for p in (ROOT / "frontend" / "public").iterdir()}
    unexpected = sorted(names - PUBLIC_ALLOWLIST)
    assert not unexpected, f"unexpected files in frontend/public: {unexpected}"


def test_no_unrelated_tk_distribution_dependency():
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    names = {_dist_name(d) for d in pyproject["project"]["dependencies"]}
    assert "tk" not in names


def test_ci_builds_through_the_dist_gate_once():
    """The dist allowlist lives in build_windows.verify_frontend_dist (tested below);
    the CI build runs that script, and no second copy of the rule exists in CI."""
    workflow = (ROOT / ".github" / "workflows" / "build.yml").read_text(
        encoding="utf-8"
    )
    assert "python tooling/windows/build_windows.py" in workflow
    assert "Verify frontend dist contents" not in workflow


def test_the_spec_ships_no_tests_and_no_debug_bootloader():
    """report-hardening #7 and #74 (audit 2026-11-13)."""
    spec = (ROOT / "tooling" / "build_windows.spec").read_text(encoding="utf-8")
    assert "debug=False" in spec and "debug=True" not in spec
    assert (
        "excludes=['backend.tests', 'PyInstaller'] + DEV_TOOL_MODULES + unused_modules"
        in spec
    )
    assert "exclude_datas=['tests/**']" in spec


def test_the_local_build_uses_the_locked_build_tools():
    """report-hardening #8 and OD-7: build.ps1 builds with the locked build group."""
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    pins = pyproject["dependency-groups"]["build"]
    assert sorted(p.split("==")[0] for p in pins) == ["pyinstaller", "pywebview"]
    assert all("==" in pin for pin in pins)
    build_ps1 = (ROOT / "build.ps1").read_text(encoding="utf-8")
    assert "'--group', 'build'" in build_ps1
    assert "'--with'" not in build_ps1


def test_the_ci_build_tools_come_from_the_locked_build_group():
    """OD-7: no `uv pip install` in CI; the build job syncs the `build` group."""
    workflow = (ROOT / ".github" / "workflows" / "build.yml").read_text(
        encoding="utf-8"
    )
    assert "uv pip install" not in workflow
    assert "uv sync --no-sources --group build" in workflow
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    locked = {p["name"]: p["version"] for p in lock["package"]}
    assert locked["pyinstaller"] == "6.13.0"
    assert locked["pywebview"] == "5.3.2"


def test_dist_allowlist_is_public_plus_index_html():
    assert _build_windows().DIST_ALLOWED_FILES == PUBLIC_ALLOWLIST | {"index.html"}


def test_verify_frontend_dist_accepts_the_ui_build(tmp_path):
    _build_windows().verify_frontend_dist(_ui_build(tmp_path / "dist"))


@pytest.mark.parametrize(
    ("name", "is_dir"),
    [
        ("mock_messages.json", False),
        ("data", True),
        ("assets", False),  # a file where the assets directory belongs
        ("index.html", True),  # a directory where index.html belongs
    ],
)
def test_verify_frontend_dist_stops_on_anything_else(tmp_path, capsys, name, is_dir):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "logo-32.png").write_text("x", encoding="utf-8")
    if is_dir:
        (dist / name).mkdir()
    else:
        (dist / name).write_text("x", encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_frontend_dist(dist)
    assert exc.value.code == 1
    error_line = capsys.readouterr().out.splitlines()[0]
    assert error_line == f"ERROR: unexpected entries in frontend/dist: {name}"


def test_build_exe_checks_dist_before_bundling(tmp_path, monkeypatch):
    build = _build_windows()
    dist = _ui_build(tmp_path / "frontend" / "dist")
    (dist / "mock_messages.json").write_text("[]", encoding="utf-8")
    calls: list = []
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(build, "run_command", lambda *a, **k: calls.append(a))
    with pytest.raises(SystemExit):
        build.build_exe()
    assert calls == []


def test_ci_runs_the_security_e2e_specs_before_building():
    """Plan D2 Decision 11: CSP / eval, launch token and entry flow in a real browser."""
    workflow = (ROOT / ".github" / "workflows" / "build.yml").read_text(
        encoding="utf-8"
    )
    assert "\n  e2e:\n" in workflow
    for spec in (
        "e2e/csp.spec.ts",
        "e2e/launch-auth.spec.ts",
        "e2e/entry-flow.spec.ts",
    ):
        assert spec in workflow
    assert "needs: [lint, test-backend, test-frontend, e2e]" in workflow
    assert "SAKADESK_E2E_UV_RUN: uv run --no-sources" in workflow
    assert "SAKADESK_DATA_DIR=" in workflow


def test_the_build_stops_without_the_update_signature_checker(tmp_path, capsys):
    """Plan E: cryptography is imported lazily, so only this gate catches a packaging slip."""
    app = tmp_path / "SakaDesk"
    (app / "_internal").mkdir(parents=True)
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_update_verifier_bundled(app)
    assert exc.value.code == 1
    assert capsys.readouterr().out.startswith("ERROR: the update signature checker")


def test_the_build_accepts_a_bundled_signature_checker(tmp_path):
    bindings = (
        tmp_path / "SakaDesk" / "_internal" / "cryptography" / "hazmat" / "bindings"
    )
    bindings.mkdir(parents=True)
    (bindings / "_rust.pyd").write_bytes(b"x")
    _build_windows().verify_update_verifier_bundled(tmp_path / "SakaDesk")


def test_build_exe_checks_the_bundle_after_pyinstaller(tmp_path, monkeypatch):
    build = _build_windows()
    _ui_build(tmp_path / "frontend" / "dist")
    calls: list = []
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(build, "DIST_DIR", tmp_path / "dist")
    monkeypatch.setattr(build, "run_command", lambda *a, **k: calls.append(a))
    with pytest.raises(SystemExit):
        build.build_exe()
    assert len(calls) == 1  # PyInstaller ran, then the bundle gate stopped the build


def _bundle(tmp_path):
    bindings = (
        tmp_path
        / "dist"
        / "SakaDesk"
        / "_internal"
        / "cryptography"
        / "hazmat"
        / "bindings"
    )
    bindings.mkdir(parents=True)
    (bindings / "_rust.pyd").write_bytes(b"x")


def _patch_build(build, monkeypatch, tmp_path, events):
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(build, "DIST_DIR", tmp_path / "dist")
    monkeypatch.setattr(
        build, "run_command", lambda *a, **k: events.append("pyinstaller")
    )


def test_build_exe_self_checks_after_pyinstaller_and_the_bundle_gate(
    tmp_path, monkeypatch
):
    """OD-6 and R3 Task 9: PyInstaller, then each bundle gate before its self-check."""
    build = _build_windows()
    _ui_build(tmp_path / "frontend" / "dist")
    _bundle(tmp_path)
    events: list = []
    _patch_build(build, monkeypatch, tmp_path, events)
    real_gate = build.verify_update_verifier_bundled
    monkeypatch.setattr(
        build,
        "verify_update_verifier_bundled",
        lambda app: (events.append("gate"), real_gate(app))[1],
    )
    monkeypatch.setattr(
        build, "verify_face_models_bundled", lambda app: events.append("faces-gate")
    )
    monkeypatch.setattr(
        build, "verify_notices_bundled", lambda app: events.append("notices-gate")
    )
    monkeypatch.setattr(
        build, "verify_licenses_bundled", lambda app: events.append("licenses-gate")
    )
    monkeypatch.setattr(
        build, "verify_bundle_is_lean", lambda app: events.append("lean-gate")
    )

    def fake_run(cmd, **kwargs):
        events.append(("self-check", cmd, kwargs["timeout"]))
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(build.subprocess, "run", fake_run)
    build.build_exe()
    expected = str(tmp_path / "dist" / "SakaDesk" / "SakaDesk.exe")
    assert events == [
        "pyinstaller",
        "gate",
        ("self-check", [expected, "--self-check-updater"], 120),
        "faces-gate",
        "notices-gate",
        "licenses-gate",
        "lean-gate",
        ("self-check", [expected, "--self-check-faces"], 300),
    ]


@pytest.mark.parametrize("outcome", [1, "timeout"])
def test_the_build_stops_when_the_updater_self_check_fails(
    tmp_path, monkeypatch, capsys, outcome
):
    build = _build_windows()

    def fake_run(cmd, **kwargs):
        if outcome == "timeout":
            raise subprocess.TimeoutExpired(cmd, kwargs["timeout"])
        return subprocess.CompletedProcess(cmd, outcome)

    monkeypatch.setattr(build.subprocess, "run", fake_run)
    with pytest.raises(SystemExit) as exc:
        build.run_updater_self_check(tmp_path)
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the update signature checker failed its self-check in the built app\n"
    )


def test_the_build_continues_when_the_updater_self_check_passes(tmp_path, monkeypatch):
    build = _build_windows()
    monkeypatch.setattr(
        build.subprocess, "run", lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0)
    )
    build.run_updater_self_check(tmp_path)


def test_sakadesk_requires_the_pysaka_with_contained_downloads_and_quiet_syncs():
    """Plan E: pysaka 0.4.9 coerces ids, contains downloads and checks media URLs;
    0.4.10 also leaves messages.json untouched by a sync that changes nothing, so
    the chat ETag survives it (acceptance F-1). 0.5.0 has the names the sync, blog
    and sign-in code imports (``BlogListError``, ``BlogDetailError``,
    ``SkippedPost``, ``CredentialStoreError``, ``SyncManager.given_up_media``,
    ``SyncManager.sync_state_problem``). 0.5.1 has ``MediaRun`` and
    ``SyncManager.settle_media_run``, which the media phase of a sync uses. 0.5.2
    drops the ``platform`` argument of ``Client``, which SakaDesk never passed.
    0.5.3 has what an interrupted sync continues with and what names its failures
    (``StorageFullError``, ``MediaCursorTracker``, ``SyncManager.save_owed_media``,
    ``load_owed_media``, ``clear_owed_media``, the ``on_failure`` argument of
    ``BrowserAuth.login``); it is the version the lock and a developer's editable
    checkout resolve to."""
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert "pysaka==0.5.3" in pyproject["project"]["dependencies"]


# --- R3 Task 9: the face stack in the Windows build -------------------------


def test_the_spec_bundles_the_face_stack():
    spec = (ROOT / "tooling" / "build_windows.spec").read_text(encoding="utf-8")
    assert "'cv2'" in spec and "'numpy'" in spec
    assert "model_files.py" in spec and "THIRD_PARTY_NOTICES.md" in spec


def _spec_analysis(
    monkeypatch, canned: dict | None = None, toc: dict | None = None
) -> dict:
    """Run tooling/build_windows.spec with PyInstaller stubbed; return Analysis' kwargs.

    ``canned`` gives ``collect_all``'s answer per package (datas, binaries,
    hiddenimports); ``toc`` the ``datas`` / ``binaries`` the stub Analysis
    reports, as hooks would add them. The result also has ``collected`` (the
    packages asked for) and ``collect`` (what COLLECT was handed).
    """
    hooks = ModuleType("PyInstaller.utils.hooks")
    collected: list[str] = []

    def collect_all(pkg, **kwargs):
        collected.append(pkg)
        datas, binaries, hidden = (canned or {}).get(pkg, ([], [], []))
        return list(datas), list(binaries), list(hidden)

    hooks.collect_all = collect_all  # type: ignore[attr-defined]
    for name in ("PyInstaller", "PyInstaller.utils"):
        monkeypatch.setitem(sys.modules, name, ModuleType(name))
    monkeypatch.setitem(sys.modules, "PyInstaller.utils.hooks", hooks)
    seen: dict = {}

    def analysis(scripts, **kwargs):
        seen.update(kwargs)
        return SimpleNamespace(
            pure=[],
            zipped_data=[],
            scripts=[],
            zipfiles=[],
            binaries=list((toc or {}).get("binaries", [])),
            datas=list((toc or {}).get("datas", [])),
        )

    namespace = {
        "SPECPATH": str(ROOT / "tooling"),
        "Analysis": analysis,
        "PYZ": lambda *a, **k: None,
        "EXE": lambda *a, **k: None,
        "COLLECT": lambda *a, **k: seen.update(collect=a),
    }
    path = ROOT / "tooling" / "build_windows.spec"
    exec(compile(path.read_text(encoding="utf-8"), str(path), "exec"), namespace)
    seen["collected"] = collected
    return seen


def test_the_spec_bundles_the_two_models_by_name_and_the_notices(monkeypatch):
    """Never a pattern: an interrupted download leaves a .part file in models/."""
    from backend.services.memories.faces import model_files as mf

    seen = _spec_analysis(monkeypatch)
    models = ROOT / "models"
    face_datas = [d for d in seen["datas"] if Path(d[0]).parent == models]
    assert face_datas == [
        (str(models / mf.YUNET_FILE), mf.BUNDLE_DIR),
        (str(models / mf.SFACE_FILE), mf.BUNDLE_DIR),
    ]
    assert (str(ROOT / "THIRD_PARTY_NOTICES.md"), ".") in seen["datas"]
    assert not any("*" in src for src, _ in seen["datas"])
    assert {"cv2", "numpy"} <= set(seen["collected"])
    spec = (ROOT / "tooling" / "build_windows.spec").read_text(encoding="utf-8")
    assert "*.onnx" not in spec and "'models' / '*'" not in spec


def test_the_build_fetches_the_models_before_pyinstaller(tmp_path, monkeypatch):
    build = _build_windows()
    calls = []
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(build, "run_command", lambda cmd, **k: calls.append(cmd))
    build.fetch_face_models()
    assert calls[0][-1] == str(tmp_path / "scripts" / "fetch_models.py")


def test_main_fetches_then_builds_then_packs(monkeypatch):
    build = _build_windows()
    events: list[str] = []
    monkeypatch.setattr(build, "fetch_face_models", lambda: events.append("fetch"))
    monkeypatch.setattr(
        build, "generate_third_party_licenses", lambda: events.append("licences")
    )
    monkeypatch.setattr(build, "build_exe", lambda: events.append("exe"))
    monkeypatch.setattr(build, "build_installer", lambda: events.append("installer"))
    monkeypatch.setattr(build, "get_version", lambda: "1.2.3")
    build.main()
    assert events == ["fetch", "licences", "exe", "installer"]


def test_the_model_files_module_is_loaded_by_path():
    from backend.services.memories.faces import model_files as mf

    loaded = _build_windows()._model_files()
    assert loaded.SHA256 == mf.SHA256 and loaded.BUNDLE_DIR == mf.BUNDLE_DIR


def test_the_build_stops_without_the_face_models(tmp_path, capsys):
    app = tmp_path / "SakaDesk"
    (app / "_internal").mkdir(parents=True)
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_face_models_bundled(app)
    assert exc.value.code == 1
    assert capsys.readouterr().out.startswith(
        "ERROR: the face models are missing or damaged"
    )


def test_the_build_accepts_bundled_face_models(tmp_path, monkeypatch):
    build = _build_windows()
    asked: list[Path] = []
    fake = SimpleNamespace(
        BUNDLE_DIR="models", problem=lambda d: asked.append(d) or None
    )
    monkeypatch.setattr(build, "_model_files", lambda: fake)
    build.verify_face_models_bundled(tmp_path / "SakaDesk")
    assert asked == [tmp_path / "SakaDesk" / "_internal" / "models"]


def _notices_bundle(tmp_path: Path, text: str | None) -> Path:
    app = tmp_path / "SakaDesk"
    (app / "_internal").mkdir(parents=True)
    if text is not None:
        (app / "_internal" / "THIRD_PARTY_NOTICES.md").write_text(
            text, encoding="utf-8"
        )
    return app


@pytest.mark.parametrize("text", [None, "an older notice"])
def test_the_build_stops_without_the_notices(tmp_path, capsys, text):
    app = _notices_bundle(tmp_path, text)
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_notices_bundled(app)
    assert exc.value.code == 1
    assert capsys.readouterr().out.startswith(
        "ERROR: THIRD_PARTY_NOTICES.md is missing or out of date"
    )


def test_the_build_accepts_the_bundled_notices(tmp_path):
    source = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    _build_windows().verify_notices_bundled(_notices_bundle(tmp_path, source))


@pytest.mark.parametrize("outcome", [1, "timeout"])
def test_the_build_stops_when_the_faces_self_check_fails(
    tmp_path, monkeypatch, capsys, outcome
):
    build = _build_windows()

    def fake_run(cmd, **kwargs):
        if outcome == "timeout":
            raise subprocess.TimeoutExpired(cmd, kwargs["timeout"])
        return subprocess.CompletedProcess(cmd, outcome)

    monkeypatch.setattr(build.subprocess, "run", fake_run)
    with pytest.raises(SystemExit):
        build.run_faces_self_check(tmp_path)
    assert capsys.readouterr().out == (
        "ERROR: face detection failed its self-check in the built app\n"
    )


def test_the_build_continues_when_the_faces_self_check_passes(
    tmp_path, monkeypatch, capsys
):
    build = _build_windows()
    monkeypatch.setattr(
        build.subprocess, "run", lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0)
    )
    build.run_faces_self_check(tmp_path)
    assert capsys.readouterr().out == "Face detection self-check passed\n"


def test_the_installer_puts_the_notices_next_to_the_exe_without_a_page():
    """Amendment 6: installed next to the exe; the installer shows no extra page."""
    iss = (ROOT / "tooling" / "windows" / "setup.iss").read_text(encoding="utf-8")
    assert (
        'Source: "..\\..\\THIRD_PARTY_NOTICES.md"; DestDir: "{app}"; '
        "Flags: ignoreversion" in iss.splitlines()
    )
    for page in ("LicenseFile", "InfoBeforeFile", "InfoAfterFile"):
        assert page not in iss


def test_ci_fetches_the_face_models_for_the_backend_tests():
    workflow = (ROOT / ".github" / "workflows" / "build.yml").read_text(
        encoding="utf-8"
    )
    assert "uv run --no-sources python scripts/fetch_models.py" in workflow


def _steps(job: str) -> list[str]:
    """The job's steps, each as its text from ``- name:`` / ``- uses:`` to the next."""
    return ["    - " + s for s in re.split(r"\n    - ", job)[1:]]


def test_ci_restores_then_fetches_then_checks_the_face_models_before_the_tests():
    """Amendment 7 as refined after review: actions/cache keyed on model_files.py,
    then the plain fetch on every run (it downloads nothing when both hashes match
    and repairs a damaged cached file), then --check, then the tests."""
    workflow = (ROOT / ".github" / "workflows" / "build.yml").read_text(
        encoding="utf-8"
    )
    job = workflow.split("\n  test-backend:\n", 1)[1].split("\n  test-frontend:\n")[0]
    steps = _steps(job)

    def index(marker: str) -> int:
        found = [i for i, s in enumerate(steps) if marker in s]
        assert len(found) == 1, marker
        return found[0]

    cache = index("uses: actions/cache@")
    fetch = index("run: uv run --no-sources python scripts/fetch_models.py\n")
    check = index("scripts/fetch_models.py --check")
    tests = index("name: Run Tests with Coverage")
    assert cache < fetch < check < tests
    assert re.search(r"uses: actions/cache@[0-9a-f]{40} # v\d", steps[cache])
    assert "path: models/*.onnx" in steps[cache]
    assert (
        "key: face-models-${{ hashFiles('backend/services/memories/faces/"
        "model_files.py') }}" in steps[cache]
    )
    for i in (fetch, check):
        assert "if:" not in steps[i]


def test_a_failed_fetch_ends_the_build_with_one_line(tmp_path, monkeypatch, capsys):
    build = _build_windows()

    def failing(cmd, **kwargs):
        raise subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(build, "run_command", failing)
    with pytest.raises(SystemExit) as exc:
        build.fetch_face_models()
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the face models could not be fetched; see the line above.\n"
    )


def test_the_slow_marker_is_registered():
    """tests/test_startup.py marks a test slow; an unregistered marker only warns."""
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    markers = pyproject["tool"]["pytest"]["ini_options"]["markers"]
    assert "slow" in [m.split(":")[0].strip() for m in markers]


# --- R5 Task 8: a lean bundle, the dev gallery, the licence list -------------


def _slashed(dest: str) -> str:
    return dest.replace("\\", "/")


def test_the_spec_leaves_out_the_parts_of_numpy_and_opencv_the_app_never_loads(
    monkeypatch,
):
    canned = {
        "cv2": (
            [
                ("/site/cv2/data/haarcascade_eye.xml", "cv2/data"),
                ("/site/cv2/config.py", "cv2"),
            ],
            [("/site/cv2/opencv_videoio_ffmpeg.dll", "cv2")],
            ["cv2.data", "cv2.typing"],
        ),
        "numpy": (
            [
                ("/site/numpy/_core/tests/data/x.csv", "numpy\\_core\\tests\\data"),
                ("/site/numpy/f2py/src/fortranobject.c", "numpy/f2py/src"),
                ("/site/numpy/_core/include/numpy/x.h", "numpy/_core/include/numpy"),
            ],
            [
                ("/site/numpy/_core/_multiarray_tests.pyd", "numpy/_core"),
                ("/site/numpy/linalg/tests/x.pyd", "numpy/linalg/tests"),
            ],
            [
                "numpy._core._multiarray_tests",
                "numpy.testing",
                "numpy.testing._private.utils",
                "numpy.linalg",
                "numpy._core.tests.test_api",
                "numpy.tests",
                "numpy.f2py",
                "numpy.f2py.crackfortran",
            ],
        ),
    }
    seen = _spec_analysis(monkeypatch, canned)
    dests = {_slashed(d) for _, d in [*seen["datas"], *seen["binaries"]]}
    assert {"cv2", "numpy/_core", "numpy/_core/include/numpy"} <= dests
    assert "cv2/data" not in dests
    assert not any(d.startswith("numpy/") and "tests" in d.split("/") for d in dests)
    assert not any(d.startswith("numpy/f2py") for d in dests)
    hidden = set(seen["hiddenimports"])
    kept = {
        "numpy._core._multiarray_tests",
        "numpy.testing",
        "numpy.testing._private.utils",
        "numpy.linalg",
        "cv2.data",
        "cv2.typing",
    }
    dropped = {
        "numpy._core.tests.test_api",
        "numpy.tests",
        "numpy.f2py",
        "numpy.f2py.crackfortran",
    }
    assert kept <= hidden and not hidden & dropped
    assert {"backend.tests", *dropped} <= set(seen["excludes"])
    assert not set(seen["excludes"]) & kept


def test_the_spec_excludes_f2py_even_when_nothing_collected_it(monkeypatch):
    assert "numpy.f2py" in _spec_analysis(monkeypatch)["excludes"]


def test_the_spec_leaves_out_numpys_packaging_hook(monkeypatch):
    """numpy's own PyInstaller hook imports PyInstaller: neither belongs in the app."""
    canned = {
        "numpy": (
            [
                ("/site/numpy/_pyinstaller/hook-numpy.py", "numpy/_pyinstaller"),
                ("/site/numpy/linalg/x.py", "numpy/linalg"),
            ],
            [("/site/numpy/_pyinstaller/x.pyd", "numpy\\_pyinstaller")],
            [
                "numpy.linalg",
                "numpy._pyinstaller",
                "numpy._pyinstaller.hook-numpy",
                "numpy._pyinstaller.tests.test_pyinstaller",
            ],
        ),
    }
    seen = _spec_analysis(monkeypatch, canned)
    dests = {_slashed(d) for _, d in [*seen["datas"], *seen["binaries"]]}
    assert "numpy/linalg" in dests
    assert not any(d.startswith("numpy/_pyinstaller") for d in dests)
    dropped = {
        "numpy._pyinstaller",
        "numpy._pyinstaller.hook-numpy",
        "numpy._pyinstaller.tests.test_pyinstaller",
    }
    assert "numpy.linalg" in seen["hiddenimports"]
    assert not set(seen["hiddenimports"]) & dropped
    assert dropped <= set(seen["excludes"])


def test_the_spec_excludes_the_hook_folder_and_the_packager_by_default(monkeypatch):
    excludes = _spec_analysis(monkeypatch)["excludes"]
    assert "numpy._pyinstaller" in excludes
    assert "PyInstaller" in excludes
    assert "backend.tests" in excludes


def test_the_spec_excludes_the_developer_tools_and_what_pulled_them_in(monkeypatch):
    excludes = _spec_analysis(monkeypatch)["excludes"]
    tools = {
        "mypy",
        "pytest",
        "_pytest",
        "numpy.typing.mypy_plugin",
        "pydantic.mypy",
        "pydantic.v1.mypy",
        "keyring.testing",
    }
    assert tools <= set(excludes)
    # Run-time packages that only look like the tools stay in.
    assert not {"mypy_extensions", "setuptools", "keyring", "pydantic"} & set(excludes)


def test_the_module_table_gate_names_every_tool_the_spec_excludes(monkeypatch):
    build = _build_windows()
    excludes = set(_spec_analysis(monkeypatch)["excludes"])
    assert {"mypy", "pytest", "_pytest", "PyInstaller"} <= set(build.FORBIDDEN_MODULES)
    assert set(build.FORBIDDEN_MODULES) <= excludes


def test_the_build_stops_on_the_mypy_folder(tmp_path, capsys):
    app = _lean_bundle(tmp_path, "mypy/typeshed")
    with pytest.raises(SystemExit) as exc:
        _lean(app)
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the bundle holds the mypy type checker's folder (_internal/mypy); "
        "check the excludes in the PyInstaller spec.\n"
    )


def test_the_lean_gate_names_every_finding_before_it_stops(tmp_path, capsys):
    """Two findings at once: the mypy folder does not hide the unused numpy part,
    and neither hides the module table's finding."""
    app = _lean_bundle(tmp_path, "mypy/typeshed", "numpy/f2py")
    with pytest.raises(SystemExit) as exc:
        _lean(app, _module_table(tmp_path, *_CLEAN_MODULES, "pytest"))
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the bundle compiles modules the app must not ship: "
        "pytest; check the excludes in the PyInstaller spec.\n"
        "ERROR: the bundle holds unused parts of numpy or OpenCV: "
        "numpy/f2py; check the filters in the PyInstaller spec.\n"
        "ERROR: the bundle holds the mypy type checker's folder (_internal/mypy); "
        "check the excludes in the PyInstaller spec.\n"
    )


def test_the_spec_passes_hidden_imports_sorted_and_once(monkeypatch):
    canned = {
        "fastapi": ([], [], ["zeta.mod", "alpha.mod", "mid.mod"]),
        "starlette": ([], [], ["mid.mod", "beta.mod", "alpha.mod"]),
    }
    hidden = _spec_analysis(monkeypatch, canned)["hiddenimports"]
    assert hidden == sorted(set(hidden))
    assert {"alpha.mod", "beta.mod", "mid.mod", "zeta.mod"} <= set(hidden)


def test_the_spec_keeps_names_that_only_look_like_numpys_hook(monkeypatch):
    """Only ``numpy._pyinstaller`` right under numpy is numpy's hook folder."""
    look_alike = [
        "numpy._pyinstaller_like",
        "other._pyinstaller.hook-x",
        "numpy.lib._pyinstaller",
    ]
    canned = {
        "numpy": (
            [
                ("/site/numpy/_pyinstaller_like/x.py", "numpy/_pyinstaller_like"),
                ("/site/other/_pyinstaller/x.py", "other/_pyinstaller"),
                ("/site/numpy/lib/_pyinstaller/x.py", "numpy/lib/_pyinstaller"),
            ],
            [],
            look_alike,
        ),
    }
    seen = _spec_analysis(monkeypatch, canned)
    dests = {_slashed(d) for _, d in seen["datas"]}
    assert {
        "numpy/_pyinstaller_like",
        "other/_pyinstaller",
        "numpy/lib/_pyinstaller",
    } <= dests
    assert set(look_alike) <= set(seen["hiddenimports"])
    assert not set(seen["excludes"]) & set(look_alike)


def test_the_spec_filters_what_hooks_add_after_analysis(monkeypatch):
    toc = {
        "datas": [
            ("cv2/data/haarcascade_eye.xml", "/site/a.xml", "DATA"),
            ("cv2/config.py", "/site/config.py", "DATA"),
            ("numpy/random/tests/data/x.csv", "/site/x.csv", "DATA"),
        ],
        "binaries": [
            ("numpy\\_core\\_multiarray_tests.cp312-win_amd64.pyd", "/a", "EXTENSION"),
            ("numpy\\f2py\\x.pyd", "/b", "EXTENSION"),
        ],
    }
    seen = _spec_analysis(monkeypatch, toc=toc)
    _exe, binaries, _zipfiles, datas = seen["collect"]
    assert [e[0] for e in datas] == ["cv2/config.py"]
    assert [e[0] for e in binaries] == [
        "numpy\\_core\\_multiarray_tests.cp312-win_amd64.pyd"
    ]


def test_the_spec_filter_keeps_a_tests_path_that_is_not_numpys(monkeypatch):
    """The filter is anchored at numpy: another package's ``tests`` folder ships."""
    toc = {
        "datas": [
            ("otherpkg/tests/data/x.json", "/site/x.json", "DATA"),
            ("tests/x.txt", "/site/t.txt", "DATA"),
            ("otherpkg\\numpy\\tests\\y.json", "/site/y.json", "DATA"),
        ],
        "binaries": [("otherpkg\\tests\\z.pyd", "/site/z.pyd", "EXTENSION")],
    }
    seen = _spec_analysis(monkeypatch, toc=toc)
    _exe, binaries, _zipfiles, datas = seen["collect"]
    assert [e[0] for e in datas] == [e[0] for e in toc["datas"]]
    assert [e[0] for e in binaries] == ["otherpkg\\tests\\z.pyd"]


# The PYZ module table as PyInstaller writes it: (archive path, [(name, source, type), ...]).
_CLEAN_MODULES = (
    "backend.main",
    "numpy",
    "numpy.testing",
    "cv2",
    "playwright._impl.__pyinstaller",
    "playwright._impl.__pyinstaller.hook-playwright.sync_api",
    "PyInstallerLike",
    "numpy._pyinstaller_like",
    "mypy_extensions",
    "pytest_like",
)


def _module_table(tmp_path: Path, *names: str) -> Path:
    toc = tmp_path / "PYZ-00.toc"
    entries = [(n, f"/site/{n.replace('.', '/')}.py", "PYMODULE") for n in names]
    toc.write_text(repr(("/build/PYZ-00.pyz", entries)), encoding="utf-8")
    return toc


def _lean_bundle(tmp_path: Path, *extra: str) -> Path:
    app = tmp_path / "SakaDesk"
    for rel in ("cv2", "numpy/_core", "numpy/testing", *extra):
        (app / "_internal" / rel).mkdir(parents=True, exist_ok=True)
    (app / "_internal" / "cv2" / "cv2.pyd").write_bytes(b"x")
    return app


def _lean(app: Path, table: Path | None = None) -> None:
    """``verify_bundle_is_lean`` with a clean module table beside the bundle unless given."""
    table = table or _module_table(app.parent, *_CLEAN_MODULES)
    _build_windows().verify_bundle_is_lean(app, table)


def test_the_build_accepts_a_lean_bundle(tmp_path):
    _lean(_lean_bundle(tmp_path))
    # An empty cv2/data (a hook may put its __init__.py there) holds no cascade file.
    _lean(_lean_bundle(tmp_path / "b", "cv2/data"))


def test_the_module_table_gate_reads_the_table_pyinstaller_writes_for_the_spec():
    build = _build_windows()
    assert build.PYZ_TOC == ROOT / "build" / "build_windows" / "PYZ-00.toc"


def test_the_module_table_gate_accepts_a_clean_table(tmp_path):
    _build_windows().verify_pyz_is_lean(_module_table(tmp_path, *_CLEAN_MODULES))


@pytest.mark.parametrize(
    "forbidden",
    [
        "PyInstaller",
        "PyInstaller.building.api",
        "numpy._pyinstaller",
        "numpy._pyinstaller.hook-numpy",
        "mypy",
        "mypy.plugins.default",
        "pytest",
        "_pytest.config",
    ],
)
def test_the_module_table_gate_stops_on_a_module_the_app_must_not_ship(
    tmp_path, capsys, forbidden
):
    table = _module_table(tmp_path, *_CLEAN_MODULES, forbidden)
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_pyz_is_lean(table)
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the bundle compiles modules the app must not ship: "
        f"{forbidden}; check the excludes in the PyInstaller spec.\n"
    )


@pytest.mark.parametrize(
    "text, why",
    [
        (None, "is missing or unreadable"),
        ("('/build/PYZ-00.pyz', [('x', ", "is missing or unreadable"),
        ("__import__('os').getcwd()", "is missing or unreadable"),
        ("('/build/PYZ-00.pyz', [])", "lists no module"),
        (
            "('/build/PYZ-00.pyz', [('ok', '/s/ok.py', 'PYMODULE'),"
            " (None, '/s/x.py', 'PYMODULE')])",
            "has 1 entry whose module name is not a string",
        ),
        (
            "('/build/PYZ-00.pyz', [(7, None, 'PYMODULE'), (b'x', '/s/x.py', None)])",
            "has 2 entries whose module name is not a string",
        ),
    ],
    ids=["missing", "truncated", "not-a-literal", "empty", "bad-name", "bad-names"],
)
def test_the_module_table_gate_stops_when_the_table_cannot_be_checked(
    tmp_path, capsys, text, why
):
    table = tmp_path / "PYZ-00.toc"
    if text is not None:
        table.write_text(text, encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_pyz_is_lean(table)
    assert exc.value.code == 1
    out = capsys.readouterr().out
    assert out.startswith(f"ERROR: the module table PYZ-00.toc {why}")


def test_the_module_table_gate_names_an_entry_whose_source_is_not_a_string(
    tmp_path, capsys
):
    # PyInstaller writes strings, but an entry with a None source still names a module.
    table = tmp_path / "PYZ-00.toc"
    entries = [("backend.main", "/s/main.py", "PYMODULE"), ("pytest", None, None)]
    table.write_text(repr(("/build/PYZ-00.pyz", entries)), encoding="utf-8")
    with pytest.raises(SystemExit):
        _build_windows().verify_pyz_is_lean(table)
    assert "must not ship: pytest;" in capsys.readouterr().out


def test_the_lean_gate_checks_the_module_table_too(tmp_path):
    app = _lean_bundle(tmp_path)
    with pytest.raises(SystemExit):
        _lean(app, _module_table(tmp_path, *_CLEAN_MODULES, "PyInstaller.utils"))


@pytest.mark.parametrize(
    "extra, named",
    [
        ("cv2/data", "cv2/data/*.xml"),
        ("numpy/_core/tests", "numpy/_core/tests"),
        ("numpy/f2py", "numpy/f2py"),
        ("numpy/_pyinstaller", "numpy/_pyinstaller"),
    ],
)
def test_the_build_stops_on_unused_parts_of_numpy_or_opencv(
    tmp_path, capsys, extra, named
):
    app = _lean_bundle(tmp_path, extra)
    if extra == "cv2/data":
        (app / "_internal" / extra / "haarcascade_eye.xml").write_text(
            "<x/>", encoding="utf-8"
        )
    with pytest.raises(SystemExit) as exc:
        _lean(app)
    assert exc.value.code == 1
    out = capsys.readouterr().out
    assert out.startswith("ERROR: the bundle holds unused parts of numpy or OpenCV: ")
    assert named in out


_NO_CV2 = (
    "ERROR: the bundle has no _internal/cv2 folder; "
    "without OpenCV the app cannot detect faces in photos.\n"
)
_NO_NUMPY = (
    "ERROR: the bundle has no _internal/numpy folder; "
    "without numpy OpenCV cannot load and the face data cannot be read or "
    "written, so faces are neither detected nor matched.\n"
)


@pytest.mark.parametrize(
    "gone, out",
    [
        ("cv2", _NO_CV2),
        ("numpy", _NO_NUMPY),
        ("both", _NO_CV2 + _NO_NUMPY),
    ],
)
def test_the_build_stops_when_the_bundle_lacks_numpy_or_opencv(
    tmp_path, capsys, gone, out
):
    """Each missing folder has its own line, saying what breaks without it."""
    app = _lean_bundle(tmp_path)
    for name in ("cv2", "numpy") if gone == "both" else (gone,):
        shutil.rmtree(app / "_internal" / name)
    with pytest.raises(SystemExit) as exc:
        _lean(app)
    assert exc.value.code == 1
    assert capsys.readouterr().out == out


def test_the_build_stops_when_the_ui_build_holds_the_dev_gallery(tmp_path, capsys):
    dist = _ui_build(tmp_path / "dist")
    (dist / "assets" / "DesignPage-abc123.js").write_text(
        'x("data-testid","recap-gallery-single")', encoding="utf-8"
    )
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_no_dev_gallery(dist)
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the UI build contains the dev-only recap gallery "
        "(DesignPage-abc123.js); it must stay behind import.meta.env.DEV.\n"
    )


def test_the_build_accepts_a_ui_build_without_the_dev_gallery(tmp_path):
    _build_windows().verify_no_dev_gallery(_ui_build(tmp_path / "dist"))


@pytest.mark.parametrize("assets", ["missing", "no-scripts"])
def test_the_dev_gallery_gate_stops_when_there_is_no_script_to_search(
    tmp_path, capsys, assets
):
    dist = _ui_build(tmp_path / "dist")
    shutil.rmtree(dist / "assets")
    if assets == "no-scripts":
        (dist / "assets").mkdir()
        (dist / "assets" / "index-abc123.css").write_text("x", encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_no_dev_gallery(dist)
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the UI build has no scripts in assets/; "
        "the dev gallery check cannot run.\n"
    )


def test_the_dev_gallery_marker_is_in_the_page_it_guards():
    """The gate greps the UI build for a string: it must exist in the gallery's source."""
    gallery = ROOT / "frontend/src/features/memories/recap/SlideGallery.tsx"
    marker = _build_windows().DEV_GALLERY_MARKERS[0]
    assert marker in gallery.read_text(encoding="utf-8")
    main = (ROOT / "frontend/src/shell/main.tsx").read_text(encoding="utf-8")
    assert "import.meta.env.DEV && isDesignView" in main


def test_build_exe_checks_the_ui_build_for_the_dev_gallery_before_bundling(
    tmp_path, monkeypatch
):
    build = _build_windows()
    dist = _ui_build(tmp_path / "frontend" / "dist")
    (dist / "assets" / "index-abc123.js").write_text(
        "recap-gallery-single", encoding="utf-8"
    )
    calls: list = []
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(build, "run_command", lambda *a, **k: calls.append(a))
    with pytest.raises(SystemExit):
        build.build_exe()
    assert calls == []


def _licenses_bundle(tmp_path: Path, text: str | None) -> Path:
    app = tmp_path / "SakaDesk"
    (app / "_internal").mkdir(parents=True)
    if text is not None:
        (app / "_internal" / "THIRD_PARTY_LICENSES.txt").write_text(
            text, encoding="utf-8"
        )
    return app


@pytest.mark.parametrize("text", [None, "an older list"])
def test_the_build_stops_without_the_generated_licences(
    tmp_path, monkeypatch, capsys, text
):
    build = _build_windows()
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    (tmp_path / "THIRD_PARTY_LICENSES.txt").write_text("the list", encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        build.verify_licenses_bundled(_licenses_bundle(tmp_path / "dist", text))
    assert exc.value.code == 1
    assert capsys.readouterr().out.startswith(
        "ERROR: THIRD_PARTY_LICENSES.txt is missing or out of date"
    )


def test_the_build_stops_when_the_licences_were_never_generated(
    tmp_path, monkeypatch, capsys
):
    build = _build_windows()
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    with pytest.raises(SystemExit):
        build.verify_licenses_bundled(_licenses_bundle(tmp_path / "dist", "x"))
    assert capsys.readouterr().out.startswith(
        "ERROR: THIRD_PARTY_LICENSES.txt is missing or out of date"
    )


def test_the_build_accepts_the_bundled_licences(tmp_path, monkeypatch):
    build = _build_windows()
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    (tmp_path / "THIRD_PARTY_LICENSES.txt").write_text("the list", encoding="utf-8")
    build.verify_licenses_bundled(_licenses_bundle(tmp_path / "dist", "the list"))


def test_the_build_writes_the_licences_with_the_build_interpreter(
    tmp_path, monkeypatch
):
    build = _build_windows()
    calls = []
    monkeypatch.setattr(build, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(build, "run_command", lambda cmd, **k: calls.append(cmd))
    build.generate_third_party_licenses()
    assert calls == [
        [
            sys.executable,
            str(tmp_path / "tooling" / "third_party.py"),
            "--out",
            str(tmp_path / "THIRD_PARTY_LICENSES.txt"),
        ]
    ]


def test_a_failed_licence_run_ends_the_build_with_one_line(monkeypatch, capsys):
    build = _build_windows()

    def fail(cmd, **kwargs):
        raise subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(build, "run_command", fail)
    with pytest.raises(SystemExit) as exc:
        build.generate_third_party_licenses()
    assert exc.value.code == 1
    assert capsys.readouterr().out == (
        "ERROR: the third-party licence list could not be written; "
        "see the line above.\n"
    )


def test_the_spec_bundles_the_generated_licences(monkeypatch):
    seen = _spec_analysis(monkeypatch)
    assert (str(ROOT / "THIRD_PARTY_LICENSES.txt"), ".") in seen["datas"]


def test_the_installer_puts_the_licences_next_to_the_exe():
    iss = (ROOT / "tooling" / "windows" / "setup.iss").read_text(encoding="utf-8")
    assert (
        'Source: "..\\..\\THIRD_PARTY_LICENSES.txt"; DestDir: "{app}"; '
        "Flags: ignoreversion" in iss.splitlines()
    )


def test_the_generated_licences_are_not_tracked():
    ignore = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert "/THIRD_PARTY_LICENSES.txt" in ignore
    listed = subprocess.run(
        ["git", "ls-files", "THIRD_PARTY_LICENSES.txt"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    assert listed.stdout == ""


def test_the_notices_point_at_the_full_licence_list():
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert "THIRD_PARTY_LICENSES.txt" in notices.split("## ")[0]


# --- 0.5.1 H9: a second gallery marker, the newer output helper ----------------


@pytest.mark.parametrize(
    "script",
    [
        'const NAMED=["空野 ひかり","雲井 つばさ"]',  # a gallery fixture, as written
        'const NAMED=["\\u96F2\\u4E95 \\u3064\\u3070\\u3055"]',  # ASCII-escaped
        'const NAMED=["\\u96f2\\u4e95 \\u3064\\u3070\\u3055"]',
    ],
)
def test_the_build_stops_on_a_gallery_fixture_without_the_gallery_page(
    tmp_path, capsys, script
):
    """The roster fixtures (``openingRoster.ts``, ``personalVariants.ts``) hold
    an invented name nothing else in the UI uses: imported without the gallery
    page they still stop the build."""
    dist = _ui_build(tmp_path / "dist")
    (dist / "assets" / "index-abc123.js").write_text(script, encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        _build_windows().verify_no_dev_gallery(dist)
    assert exc.value.code == 1
    assert "(index-abc123.js)" in capsys.readouterr().out


def test_the_gallery_roster_marker_is_only_in_dev_gallery_fixtures():
    build = _build_windows()
    name = build.DEV_GALLERY_MARKERS[1]
    src = ROOT / "frontend" / "src"
    holders = sorted(
        p.relative_to(src).as_posix()
        for p in src.rglob("*.ts*")
        if ".test." not in p.name and name in p.read_text(encoding="utf-8")
    )
    assert holders == [
        "features/memories/recap/__fixtures__/openingRoster.ts",
        "features/memories/recap/personal/personalVariants.ts",
    ]


def test_the_dist_and_self_check_gates_write_through_stdout(tmp_path, capsys):
    """``verify_frontend_dist`` and ``run_updater_self_check`` use
    ``sys.stdout.write`` like the newer gates, never ``print``."""
    import ast

    build = _build_windows()
    tree = ast.parse(Path(build.__file__).read_text(encoding="utf-8"))
    for fn in ast.walk(tree):
        if isinstance(fn, ast.FunctionDef) and fn.name in (
            "verify_frontend_dist",
            "run_updater_self_check",
        ):
            calls = [
                n.func.id
                for n in ast.walk(fn)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
            ]
            assert "print" not in calls, fn.name
