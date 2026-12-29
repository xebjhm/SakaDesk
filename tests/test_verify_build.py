"""scripts/verify_build.py and build_windows.bat: isolation and the installer build.

Nothing here starts the app, npm or a build: processes are recorded, not run.
"""

from __future__ import annotations

import importlib.util
import subprocess
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def vb() -> ModuleType:
    """scripts/verify_build.py (not a package) loaded by path."""
    spec = importlib.util.spec_from_file_location(
        "verify_build", ROOT / "scripts" / "verify_build.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_isolated_env_keeps_the_app_inside_the_trial_folder(vb, monkeypatch, tmp_path):
    monkeypatch.setenv("SAKADESK_DATA_DIR", "/real/プロフィール")
    monkeypatch.setenv("SAKADESK_TEST_MODE", "true")
    monkeypatch.setenv("PYSAKA_SOMETHING", "1")
    monkeypatch.setenv("KEPT", "推し🌸")

    env = vb.isolated_env(tmp_path)

    for name in (
        "SAKADESK_DATA_DIR",
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "XDG_DATA_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
    ):
        assert Path(env[name]).is_relative_to(tmp_path), name
    assert env["SAKADESK_DISABLE_AUTO_SYNC"] == "1"
    assert env["PYTHON_KEYRING_BACKEND"] == "keyring.backends.null.Keyring"
    assert "SAKADESK_TEST_MODE" not in env
    assert "PYSAKA_SOMETHING" not in env
    assert env["KEPT"] == "推し🌸"


class _FakeServer:
    """Stands in for the started server; records how it was started and ended."""

    started: list[_FakeServer] = []

    def __init__(self, cmd, **kwargs) -> None:
        self.env = kwargs.get("env")
        self.terminated = False
        _FakeServer.started.append(self)

    def poll(self) -> int | None:
        return None

    def terminate(self) -> None:
        self.terminated = True

    def wait(self, timeout: float | None = None) -> int:
        return 0


def test_health_check_starts_the_server_on_a_temporary_profile(vb, monkeypatch):
    monkeypatch.setattr(_FakeServer, "started", [])
    monkeypatch.setattr(subprocess, "Popen", _FakeServer)
    monkeypatch.setattr(vb, "health_answers", lambda port: True)
    monkeypatch.setenv("SAKADESK_DATA_DIR", "/real/profile")

    assert vb.test_health_endpoint() is True

    (server,) = _FakeServer.started
    assert server.env is not None
    data_dir = Path(server.env["SAKADESK_DATA_DIR"])
    assert data_dir != Path("/real/profile")
    assert data_dir.parent.name.startswith("sakadesk-verify-")
    assert server.terminated
    assert not data_dir.parent.exists()


def test_import_check_runs_on_a_temporary_profile(vb, monkeypatch):
    envs = []

    def run_command(cmd, **kwargs):
        envs.append(kwargs.get("env"))
        return 0, "", ""

    monkeypatch.setattr(vb, "run_command", run_command)

    assert vb.test_python_imports() is True

    assert envs
    for env in envs:
        assert env is not None
        assert "sakadesk-verify-" in env["SAKADESK_DATA_DIR"]


def test_frontend_build_starts_npm_by_its_full_path(vb, monkeypatch, tmp_path):
    dist = tmp_path / "frontend" / "dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_text("<html></html>", encoding="utf-8")
    commands = []

    def run_command(cmd, **kwargs):
        commands.append(cmd)
        return 0, "", ""

    monkeypatch.setattr(vb, "get_project_root", lambda: tmp_path)
    monkeypatch.setattr(vb, "run_command", run_command)
    monkeypatch.setattr("shutil.which", lambda name: f"C:\\node\\{name}.cmd")

    assert vb.test_frontend_build() is True

    assert commands == [
        ["C:\\node\\npm.cmd", "ci"],
        ["C:\\node\\npm.cmd", "run", "build"],
    ]


@pytest.mark.parametrize(
    ("system", "python", "uv", "reason"),
    [
        ("Linux", (3, 12), "uv", "needs Windows"),
        ("Darwin", (3, 12), "uv", "needs Windows"),
        ("Windows", (3, 14), "uv.exe", "needs Python 3.12"),
        ("Windows", (3, 12), None, "needs uv"),
    ],
)
def test_installer_build_is_refused_where_it_cannot_work(
    vb, system, python, uv, reason
):
    assert reason in vb.installer_refusal(system, python, uv)


def test_installer_build_is_allowed_on_windows_with_python_312(vb):
    assert vb.installer_refusal("Windows", (3, 12), "uv.exe") is None


def test_build_flag_stops_before_any_check_when_refused(vb, monkeypatch, capsys):
    monkeypatch.setattr("sys.argv", ["verify_build.py", "--build"])
    monkeypatch.setattr(vb, "is_wsl_path", lambda: False)
    monkeypatch.setattr(vb, "installer_refusal", lambda *_: "not here")
    for check in ("test_frontend_build", "test_python_imports", "test_pytest"):
        monkeypatch.setattr(vb, check, lambda: pytest.fail("a check ran"))

    with pytest.raises(SystemExit) as stopped:
        vb.main()

    assert stopped.value.code == 2
    assert "ERROR: not here" in capsys.readouterr().out


def test_installer_build_uses_the_locked_build_group(vb):
    command = vb.installer_command("uv.exe", Path("build_windows.py"))
    assert command[:2] == ["uv.exe", "run"]
    assert command[command.index("--group") + 1] == "build"
    assert command[-2:] == ["python", "build_windows.py"]


def test_batch_build_uses_the_locked_build_group():
    text = (ROOT / "scripts" / "build_windows.bat").read_text(encoding="utf-8")
    assert "uv add" not in text
    assert "uv run --group build python tooling/windows/build_windows.py" in text


def test_a_trial_folder_that_stays_behind_is_named(vb, monkeypatch, tmp_path, capsys):
    class Stuck:
        """A TemporaryDirectory whose removal fails."""

        def __init__(self, **kwargs) -> None:
            pass

        def __enter__(self) -> str:
            return str(tmp_path)

        def __exit__(self, *exc) -> None:
            pass

    monkeypatch.setattr("tempfile.TemporaryDirectory", Stuck)

    with vb.trial_folder() as trial:
        assert trial == tmp_path

    assert str(tmp_path) in capsys.readouterr().out


def test_pytest_step_passes_no_exported_data_folder(vb, monkeypatch):
    envs = []

    def run_command(cmd, **kwargs):
        envs.append(kwargs.get("env"))
        return 0, "1 passed", ""

    monkeypatch.setenv("SAKADESK_DATA_DIR", "/real/profile")
    monkeypatch.setattr(vb, "run_command", run_command)

    assert vb.test_pytest() is True

    (env,) = envs
    assert env is not None
    assert "SAKADESK_DATA_DIR" not in env


@pytest.mark.parametrize(
    ("exit_code", "installer_exists", "passed"),
    [(0, True, True), (0, False, False), (1, True, False)],
)
def test_installer_step_needs_a_clean_exit_and_the_installer(
    vb, monkeypatch, tmp_path, exit_code, installer_exists, passed
):
    script = tmp_path / "tooling" / "windows" / "build_windows.py"
    script.parent.mkdir(parents=True)
    script.touch()
    (tmp_path / "pyproject.toml").write_text(
        '[project]\nversion = "9.8.7"\n', encoding="utf-8"
    )
    (tmp_path / "dist").mkdir()
    if installer_exists:
        (tmp_path / "dist" / "SakaDesk-9.8.7-Setup.exe").touch()
    commands = []

    def run(cmd, **kwargs):
        commands.append(cmd)
        return subprocess.CompletedProcess(cmd, exit_code)

    monkeypatch.setattr(vb, "get_project_root", lambda: tmp_path)
    monkeypatch.setattr(subprocess, "run", run)

    assert vb.build_windows_installer("uv.exe") is passed
    assert commands == [vb.installer_command("uv.exe", script)]
