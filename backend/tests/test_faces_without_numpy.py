"""The app starts and serves recaps when numpy cannot be imported (faces off).

Each case runs in a fresh interpreter. The blocker is a meta-path finder that
fails every import of ``numpy`` for real (a quarantined or half-replaced
numpy on a fan's PC), as the cv2 tests in ``test_faces_detector.py`` do for
OpenCV.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

BLOCK_NUMPY = """
import sys

class _NoNumpy:
    def find_spec(self, name, path=None, target=None):
        if name == "numpy" or name.startswith("numpy."):
            raise ModuleNotFoundError("numpy is blocked for this test")
        return None

sys.meta_path.insert(0, _NoNumpy())
try:
    import numpy  # noqa: F401
except ModuleNotFoundError:
    pass
else:
    sys.exit(3)  # the blocker did not work
"""


def run(code: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-c", code],
        cwd=ROOT,
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )


def test_the_app_imports_without_numpy():
    done = run(BLOCK_NUMPY + "import backend.main\n")
    assert done.returncode == 0, done.stderr[-2000:]


def test_the_recap_face_steps_without_numpy_are_off_and_raise_nothing_else():
    """``recap._face_worker`` fails as an import; ``attach_faces`` without a worker is off."""
    code = BLOCK_NUMPY + (
        "from pathlib import Path\n"
        "from backend.services.memories import recap, recap_inputs\n"
        "try:\n"
        "    recap._face_worker()\n"
        "except ModuleNotFoundError:\n"
        "    pass\n"
        "else:\n"
        "    sys.exit(4)\n"
        "fd = recap_inputs.attach_faces(Path('.'), [], [], None)\n"
        "sys.exit(0 if (fd.state, fd.identity) == ('unavailable', 'off') else 5)\n"
    )
    done = run(code)
    assert done.returncode == 0, done.stderr[-2000:]


def test_importing_the_memories_api_does_not_import_numpy():
    code = (
        "import sys; import backend.api.memories; "
        "sys.exit(1 if 'numpy' in sys.modules else 0)"
    )
    done = run(code)
    assert done.returncode == 0, done.stderr[-2000:]
