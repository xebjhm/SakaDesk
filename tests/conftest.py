import pytest
from fastapi.testclient import TestClient
from unittest.mock import MagicMock, patch
import sys
from pathlib import Path

# Add project root to sys.path
sys.path.append(str(Path(__file__).parent.parent))

# MOCK WEBVIEW BEFORE IMPORTING DESKTOP/BACKEND
# This prevents Tkinter/GTK/QT from trying to initialize
sys.modules["webview"] = MagicMock()

# Mock pysaka module with get_auth_dir that returns a real Path
# Note: pysaka is a real installed package, we just mock specific parts
# We need to mock pysaka.logging to prevent actual logging configuration
sys.modules["pysaka.logging"] = MagicMock()

# Set up get_auth_dir for shared browser session tests
_test_auth_dir = Path.home() / ".local" / "share" / "pysaka" / "auth_data"
_test_auth_dir.mkdir(parents=True, exist_ok=True)

# Patch pysaka.get_auth_dir at import time
import pysaka as real_pysaka  # noqa: E402

real_pysaka.get_auth_dir = lambda: _test_auth_dir

from backend.main import app  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_session_store():
    """session_store remembers saved sessions per process; never leak them between tests."""
    from backend.services import session_store

    session_store._reset_for_tests()
    yield
    session_store._reset_for_tests()


@pytest.fixture
def client():
    """Sync client for simple API tests."""
    return TestClient(app)


@pytest.fixture
def mock_webview():
    """Mock the pywebview module."""
    with patch("backend.main.webview") as mock:
        yield mock
