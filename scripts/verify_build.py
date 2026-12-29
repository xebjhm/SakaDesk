#!/usr/bin/env python3
"""
Build verification script for SakaDesk.

Verifies that the application can be built and runs correctly on the current platform.

Usage:
    uv run python scripts/verify_build.py           # Full verification (build + test)
    uv run python scripts/verify_build.py --quick   # Skip slow tests
    uv run --python 3.12 python scripts/verify_build.py --build
        # Also create the Windows installer (Windows and Inno Setup only;
        # refused with exit code 2 anywhere it cannot be built)

Cross-platform support:
    - On Linux/WSL: Runs tests directly
    - On Windows with WSL path: Triggers build_windows.bat (copies to temp, builds natively)
    - On Windows native: Runs tests directly

Tests:
    1. Frontend builds successfully
    2. Python backend imports work
    3. pytest tests pass
    4. Application health endpoint responds

The import and health checks load the app with a temporary profile
(isolated_env), never the developer's own data, settings or sign-ins.
"""

import http.client
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

# How long the health check waits for the server to answer.
HEALTH_TIMEOUT_S = 60

# The Python the installer is built with (pythonnet does not support 3.14).
BUILD_PYTHON = (3, 12)


def get_project_root() -> Path:
    """Get path to project root."""
    return Path(__file__).parent.parent


def is_wsl_path() -> bool:
    """Check if we're running on Windows but accessing a WSL path."""
    if platform.system() != "Windows":
        return False
    project_path = str(get_project_root())
    return "wsl.localhost" in project_path or "wsl$" in project_path


def run_windows_build_from_wsl() -> int:
    """
    When running from Windows against WSL path, trigger the batch script
    which copies to Windows temp and builds natively.
    """
    print("=" * 60)
    print("  Cross-platform build detected")
    print("=" * 60)
    print()
    print("  Running Windows Python against WSL project.")
    print("  Triggering build_windows.bat to copy and build natively...")
    print()

    project_root = get_project_root()
    batch_script = project_root / "scripts" / "build_windows.bat"

    if not batch_script.exists():
        print(f"ERROR: build_windows.bat not found at {batch_script}")
        return 1

    # Run the batch script
    try:
        result = subprocess.run([str(batch_script)], shell=True, cwd=str(project_root))
        return result.returncode
    except Exception as e:
        print(f"ERROR: Failed to run build script: {e}")
        return 1


def check_environment() -> bool:
    """Check if we're running in a valid environment (non-WSL-path case)."""
    project_root = get_project_root()

    # Check if pyproject.toml exists (we're in project root)
    if not (project_root / "pyproject.toml").exists():
        print("ERROR: pyproject.toml not found. Run from project root.")
        return False

    # Check if .venv exists or uv is available
    venv_path = project_root / ".venv"
    if not venv_path.exists():
        print("WARNING: .venv not found. Run 'uv sync' first to install dependencies.")

    return True


def env_without_app_settings() -> dict[str, str]:
    """This environment without any exported SakaDesk or pysaka setting."""
    return {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith(("SAKADESK_", "PYSAKA_"))
    }


@contextmanager
def trial_folder() -> Iterator[Path]:
    """A temporary folder for a trial run, removed afterwards.

    On Windows a process that just ended can hold a file for a moment longer;
    a folder that could not be removed is named instead of left silently.
    """
    with tempfile.TemporaryDirectory(
        prefix="sakadesk-verify-", ignore_cleanup_errors=True
    ) as name:
        yield Path(name)
    if Path(name).exists():
        print(f"   ⚠️  Could not remove the temporary folder, delete it: {name}")


def isolated_env(trial: Path) -> dict[str, str]:
    """An environment in which the app sees only the temporary folder ``trial``.

    The app data folder, the home folder (default output folder, pysaka's
    browser session) and the per-user config folders all point into ``trial``.
    The OS credential store is replaced by keyring's null backend, so no stored
    sign-in or API key is readable, and the background workers stay off.
    """
    home = trial / "home"
    home.mkdir(parents=True, exist_ok=True)
    env = env_without_app_settings()
    for name in (
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "XDG_DATA_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
    ):
        env[name] = str(home)
    env["SAKADESK_DATA_DIR"] = str(trial / "data")
    env["SAKADESK_DISABLE_AUTO_SYNC"] = "1"
    env["PYTHON_KEYRING_BACKEND"] = "keyring.backends.null.Keyring"
    return env


def run_command(
    cmd: list[str],
    cwd: Path | None = None,
    timeout: int = 120,
    check: bool = True,
    env: dict[str, str] | None = None,
) -> tuple[int, str, str]:
    """Run command and return (returncode, stdout, stderr).

    ``env`` replaces the inherited environment when given.
    """
    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            cwd=cwd,
            env=env,
        )
        if check and result.returncode != 0:
            print(f"   Command failed: {' '.join(cmd)}")
            print(f"   stderr: {result.stderr[:500]}")
        return result.returncode, result.stdout, result.stderr
    except subprocess.TimeoutExpired:
        return -1, "", "Command timed out"
    except Exception as e:
        return -1, "", str(e)


def find_free_port() -> int:
    """Find a free port on localhost."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port: int = sock.getsockname()[1]
    sock.close()
    return port


def test_frontend_build() -> bool:
    """Test that frontend builds successfully."""
    print("📋 Testing frontend build...")
    project_root = get_project_root()
    frontend_dir = project_root / "frontend"

    if not frontend_dir.exists():
        print("   ❌ Frontend directory not found")
        return False

    # The full path: on Windows npm is npm.cmd, which a bare "npm" does not start.
    npm = shutil.which("npm")
    if npm is None:
        print("   ❌ npm not found on PATH")
        return False

    # Check if node_modules exists, if not install
    if not (frontend_dir / "node_modules").exists():
        print("   📦 Installing npm dependencies...")
        code, _, stderr = run_command([npm, "ci"], cwd=frontend_dir, timeout=180)
        if code != 0:
            print(f"   ❌ npm ci failed: {stderr[:200]}")
            return False

    # Build frontend
    print("   🔨 Building frontend...")
    code, _, stderr = run_command([npm, "run", "build"], cwd=frontend_dir, timeout=120)
    if code != 0:
        print("   ❌ Frontend build failed")
        return False

    # Verify dist exists
    if not (frontend_dir / "dist" / "index.html").exists():
        print("   ❌ Frontend build output not found")
        return False

    print("   ✅ Frontend builds successfully")
    return True


def test_python_imports() -> bool:
    """Test that all Python imports work."""
    print("📋 Testing Python imports...")
    project_root = get_project_root()

    imports_to_test = [
        "fastapi",
        "uvicorn",
        "pysaka",
        "keyring",
        "structlog",
        "backend.main",
        "backend.api.auth",
        "backend.api.content",
        "backend.api.sync",
        "backend.api.settings",
        "backend.services.platform",
        "backend.services.auth_service",
        "backend.services.sync_service",
    ]

    failed = []
    # Importing backend.main already creates its data folder and log file.
    with trial_folder() as trial:
        env = isolated_env(trial)
        for module in imports_to_test:
            code, _, stderr = run_command(
                [sys.executable, "-c", f"import {module}"],
                cwd=project_root,
                check=False,
                env=env,
            )
            if code != 0:
                failed.append(module)

    if failed:
        print(f"   ❌ Failed imports: {', '.join(failed)}")
        return False

    print(f"   ✅ All {len(imports_to_test)} imports work")
    return True


def test_pytest() -> bool:
    """Run pytest tests."""
    print("📋 Running pytest...")
    project_root = get_project_root()

    code, stdout, stderr = run_command(
        [sys.executable, "-m", "pytest", "-v", "--tb=short"],
        cwd=project_root,
        timeout=300,
        check=False,
        # conftest.py picks a temporary data folder only when none is exported.
        env=env_without_app_settings(),
    )

    # Count passed/failed from output
    if "passed" in stdout:
        # Extract summary line
        for line in stdout.split("\n"):
            if "passed" in line or "failed" in line:
                print(f"   {line.strip()}")
                break

    if code != 0:
        print("   ❌ Some tests failed")
        return False

    print("   ✅ All tests passed")
    return True


def health_answers(port: int) -> bool:
    """True when ``GET /health`` on this local port answers ``{"status": "ok"}``."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        conn.request("GET", "/health")
        response = conn.getresponse()
        return response.status == 200 and json.loads(response.read()) == {
            "status": "ok"
        }
    except (OSError, http.client.HTTPException, ValueError):
        return False
    finally:
        conn.close()


def test_health_endpoint() -> bool:
    """Test that the application starts and responds to health check.

    The server gets a temporary profile (``isolated_env``), and only the
    process started here is stopped.
    """
    print("📋 Testing health endpoint...")
    project_root = get_project_root()

    # Find a free port
    port = find_free_port()

    with trial_folder() as trial:
        # A file, not a pipe: nobody drains a pipe while we poll.
        log_path = trial / "server.log"
        with open(log_path, "w", encoding="utf-8") as log:
            server_process = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "backend.main:app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "--log-level",
                    "error",
                ],
                cwd=project_root,
                env=isolated_env(trial),
                stdout=log,
                stderr=subprocess.STDOUT,
            )

        try:
            deadline = time.monotonic() + HEALTH_TIMEOUT_S
            while time.monotonic() < deadline:
                if server_process.poll() is not None:
                    output = log_path.read_text(encoding="utf-8", errors="replace")
                    print(f"   ❌ Server failed to start: {output[-500:]}")
                    return False
                if health_answers(port):
                    print("   ✅ Health endpoint responds correctly")
                    return True
                time.sleep(0.5)
            print(f"   ❌ No healthy answer within {HEALTH_TIMEOUT_S} s")
            return False
        finally:
            # Stop the server
            server_process.terminate()
            try:
                server_process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server_process.kill()
                server_process.wait()


def installer_refusal(
    system: str, python: tuple[int, int], uv: str | None
) -> str | None:
    """Why ``--build`` cannot build an installer here, or None when it can.

    The build runs ``uv run --python 3.12`` on the project's environment. From
    another Python that would replace the environment this script runs in.
    """
    if system != "Windows":
        return "--build needs Windows: the installer cannot be built on this system."
    if python != BUILD_PYTHON:
        return (
            "--build needs Python 3.12. Run: "
            "uv run --python 3.12 python scripts/verify_build.py --build"
        )
    if uv is None:
        return "--build needs uv on PATH: https://docs.astral.sh/uv/"
    return None


def installer_command(uv: str, build_script: Path) -> list[str]:
    """The installer build with the locked ``build`` group (as build.ps1 and CI)."""
    return [
        uv,
        "run",
        "--python",
        "3.12",
        "--group",
        "build",
        "python",
        str(build_script),
    ]


def build_windows_installer(uv: str) -> bool:
    """Build the Windows installer (requires Inno Setup).

    Call it only when ``installer_refusal`` returned None.
    """
    print("📋 Building Windows installer...")
    project_root = get_project_root()

    build_script = project_root / "tooling" / "windows" / "build_windows.py"
    if not build_script.exists():
        print("   ❌ Build script not found")
        return False

    # Not captured: the build prints its errors to stdout and takes minutes.
    result = subprocess.run(installer_command(uv, build_script), cwd=project_root)

    if result.returncode != 0:
        print(f"   ❌ Installer build failed (exit {result.returncode})")
        return False

    # Check if installer was created (name matches setup.iss OutputBaseFilename)
    import tomllib

    try:
        with open(project_root / "pyproject.toml", "rb") as f:
            version = tomllib.load(f)["project"]["version"]
    except Exception:
        version = "0.1.0"
    installer_path = project_root / "dist" / f"SakaDesk-{version}-Setup.exe"
    if installer_path.exists():
        size_mb = installer_path.stat().st_size / 1024 / 1024
        print(f"   ✅ Installer created: {installer_path.name} ({size_mb:.1f} MB)")
        return True
    else:
        print(f"   ❌ Installer not found: {installer_path.name}")
        return False


def main():
    args = sys.argv[1:]
    quick_mode = "--quick" in args
    build_mode = "--build" in args

    print("=" * 50)
    print("  SakaDesk Build Verification")
    print("=" * 50)
    print(f"  Platform: {platform.system()} {platform.machine()}")
    print(f"  Python:   {sys.version.split()[0]}")
    print(f"  Mode:     {'Quick' if quick_mode else 'Full'}")
    print("=" * 50)
    print()

    # Handle cross-platform case: Windows Python accessing WSL path
    # Trigger the batch script which copies to temp and builds natively
    if is_wsl_path():
        sys.exit(run_windows_build_from_wsl())

    # Say so before the long checks when the installer cannot be built here
    uv = shutil.which("uv")
    if build_mode:
        refusal = installer_refusal(platform.system(), sys.version_info[:2], uv)
        if refusal is not None:
            print(f"ERROR: {refusal}")
            sys.exit(2)

    # Check environment for normal execution
    if not check_environment():
        sys.exit(1)

    results = []

    # Always run these
    results.append(("Frontend build", test_frontend_build()))
    results.append(("Python imports", test_python_imports()))

    if not quick_mode:
        results.append(("Pytest", test_pytest()))
        results.append(("Health endpoint", test_health_endpoint()))

    if build_mode and uv is not None:
        results.append(("Windows installer", build_windows_installer(uv)))

    # Summary
    print()
    print("=" * 50)
    print("  Summary")
    print("=" * 50)

    all_passed = True
    for name, passed in results:
        status = "✅" if passed else "❌"
        print(f"  {status} {name}")
        if not passed:
            all_passed = False

    print()
    if all_passed:
        print("🎉 All verifications passed!")
        sys.exit(0)
    else:
        print("⚠️  Some verifications failed")
        sys.exit(1)


if __name__ == "__main__":
    main()
