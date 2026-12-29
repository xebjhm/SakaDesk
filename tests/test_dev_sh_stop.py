"""dev.sh ends only what it started (audit UPD-13).

The behaviour tests cut ``stop_started`` and its helpers out of dev.sh and run
them in bash on a pid file in ``tmp_path``. The script itself never runs, so no
real pid file, port or dev server is touched, and the only processes signalled
are short ``sleep`` children the test started. The text checks at the end guard
what cannot be run here: the ports and the order of a start.
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import subprocess
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest

from backend.services import desktop_runtime

DEV_SH = Path(__file__).resolve().parent.parent / "dev.sh"
TEXT = DEV_SH.read_text(encoding="utf-8")
CODE = "\n".join(
    line for line in TEXT.splitlines() if not line.lstrip().startswith("#")
)

needs_bash = pytest.mark.skipif(
    os.name == "nt" or not all(map(shutil.which, ("bash", "ps", "pgrep", "sleep"))),
    reason="needs a POSIX system with bash, ps, pgrep and sleep",
)

# On the fake launcher's command line, as "uvicorn backend.main:app" is on the real one.
LAUNCHER = "sakadesk-test-launcher"
# Starts a child and prints its id. On SIGTERM it leaves only once the child has
# ended, so it stays when a stop reaches the launcher but not the child.
LAUNCHER_SCRIPT = "trap 'wait; exit 0' TERM; sleep 30 & echo $!; wait"


def _function(name: str) -> str:
    """The source of one top-level function of dev.sh."""
    found = re.search(rf"^{name}\(\) \{{\n.*?^\}}\n", TEXT, re.MULTILINE | re.DOTALL)
    assert found is not None, name
    return found.group(0)


@contextmanager
def _child(*cmd: str) -> Iterator[subprocess.Popen[str]]:
    """Start a process in its own group; end and reap it whatever happens."""
    process = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, text=True, start_new_session=True
    )
    try:
        yield process
    finally:
        # Not reaped yet means the id, and the group it leads, are still ours.
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=5)
        if process.stdout is not None:
            process.stdout.close()


def _first_line(process: subprocess.Popen[str]) -> str:
    assert process.stdout is not None
    return process.stdout.readline().strip()


def _stop(
    pid_file: Path, launcher: str, child: subprocess.Popen[str], wait_s: int = 5
) -> tuple[int, str]:
    """Run dev.sh's stop_started on ``pid_file``; return its exit code and output.

    ``child`` is polled meanwhile: an ended child counts as running until its
    parent, this test, has reaped it.
    """
    functions = ("process_tree", "command_of", "stop_started")
    script = "\n".join(
        [
            f"STOP_WAIT_S={wait_s}",
            *map(_function, functions),
            'stop_started "$1" "$2" backend test.log',
        ]
    )
    stop = subprocess.Popen(
        ["bash", "-c", script, "stop", str(pid_file), launcher],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        deadline = time.monotonic() + wait_s + 10
        while stop.poll() is None and time.monotonic() < deadline:
            child.poll()
            time.sleep(0.02)
        assert stop.poll() is not None, "stop_started did not return"
        output, _ = stop.communicate()
        return stop.returncode, output
    finally:
        if stop.poll() is None:
            stop.kill()
            stop.communicate()


@needs_bash
def test_stop_ends_the_launcher_and_its_child(tmp_path):
    pid_file = tmp_path / "backend.pid"
    with _child("bash", "-c", LAUNCHER_SCRIPT, LAUNCHER) as launcher:
        worker = int(_first_line(launcher))
        pid_file.write_text(f"{launcher.pid}\n", encoding="utf-8")

        code, output = _stop(pid_file, LAUNCHER, launcher)

        assert (code, output) == (0, "")
        assert launcher.poll() == 0
        with pytest.raises(ProcessLookupError):
            os.kill(worker, 0)
        assert not pid_file.exists()


@needs_bash
def test_stop_ends_a_recorded_worker_whose_launcher_is_gone(tmp_path):
    pid_file = tmp_path / "backend.pid"
    with _child("sleep", "30") as worker:
        pid_file.write_text(f"{worker.pid} sleep 30\n", encoding="utf-8")

        code, _ = _stop(pid_file, LAUNCHER, worker)

        assert code == 0
        assert worker.poll() == -signal.SIGTERM
        assert not pid_file.exists()


@needs_bash
@pytest.mark.parametrize(
    "recorded",
    ["", " uv run uvicorn backend.main:app --port 8000", " sleep 3"],
    ids=["id only", "another command", "a shorter command"],
)
def test_stop_leaves_a_reused_id_alone(tmp_path, recorded):
    pid_file = tmp_path / "backend.pid"
    with _child("sleep", "30") as stranger:
        pid_file.write_text(f"{stranger.pid}{recorded}\n", encoding="utf-8")

        code, _ = _stop(pid_file, LAUNCHER, stranger)

        assert code == 0
        assert stranger.poll() is None
        assert not pid_file.exists()


@needs_bash
def test_stop_keeps_the_record_of_a_process_that_does_not_end(tmp_path):
    pid_file = tmp_path / "backend.pid"
    script = "trap '' TERM; echo ready; exec sleep 30"
    with _child("bash", "-c", script, LAUNCHER) as stubborn:
        assert _first_line(stubborn) == "ready"
        pid_file.write_text(f"{stubborn.pid}\n", encoding="utf-8")

        # Its command line holds "sleep 30" both before and after the exec.
        code, output = _stop(pid_file, "sleep 30", stubborn, wait_s=1)

        assert code == 1
        assert stubborn.poll() is None
        assert f"kill -9 {stubborn.pid}" in output
        record = pid_file.read_text(encoding="utf-8")
        assert record.startswith(f"{stubborn.pid} ")
        assert "sleep 30" in record


@needs_bash
def test_stop_does_not_trust_a_linked_pid_file(tmp_path):
    target = tmp_path / "elsewhere"
    pid_file = tmp_path / "backend.pid"
    pid_file.symlink_to(target)
    with _child("sleep", "30") as stranger:
        target.write_text(f"{stranger.pid} sleep 30\n", encoding="utf-8")

        code, output = _stop(pid_file, LAUNCHER, stranger)

        assert code == 1
        assert "not written by you" in output
        assert stranger.poll() is None


@needs_bash
def test_the_script_has_no_syntax_error():
    # -n reads the script without running any of it.
    checked = subprocess.run(
        ["bash", "-n", str(DEV_SH)], capture_output=True, text=True, timeout=10
    )
    assert checked.returncode == 0, checked.stderr


def _commands() -> list[str]:
    """The code lines of dev.sh, without the messages it prints."""
    lines = [line.strip() for line in CODE.splitlines()]
    return [line for line in lines if not line.startswith("echo ")]


def test_the_only_signal_in_the_script_is_the_one_in_stop_started():
    # kill anywhere in a line, also after && or a pipe; kill -0 only looks.
    signals = [
        line for line in _commands() if re.search(r"\b(p?kill(?! -0)|killall)\b", line)
    ]
    assert signals == ["kill $pids 2>/dev/null"]
    assert signals[0] in _function("stop_started")


def test_ports_are_probed_for_listeners_only():
    probes = [line for line in _commands() if re.search(r"\blsof\b", line)]
    assert probes
    assert all("-sTCP:LISTEN" in line for line in probes)


def test_stop_waits_longer_than_the_app_may_take_to_quit():
    wait = re.search(r"^STOP_WAIT_S=(\d+)$", CODE, flags=re.MULTILINE)
    assert wait is not None
    assert int(wait.group(1)) > desktop_runtime.SERVER_JOIN_TIMEOUT_S
    graceful = desktop_runtime.GRACEFUL_SHUTDOWN_TIMEOUT_S
    assert f"--timeout-graceful-shutdown {graceful} " in CODE


def test_a_start_ends_when_a_stop_or_a_port_check_fails():
    launch = CODE[CODE.index("start|restart)") : CODE.index("start_backend || exit 1")]
    assert re.search(r"if ! stop_all; then\n.*\n\s+exit 1\n", launch)
    assert "require_free_port $BACKEND_PORT backend || exit 1\n" in launch
    assert "require_free_port $FRONTEND_PORT frontend || exit 1\n" in launch
