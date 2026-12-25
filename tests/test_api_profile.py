"""Tests for backend/api/profile.py - User profile endpoint."""

from unittest.mock import patch, MagicMock, AsyncMock

import pytest
from fastapi.testclient import TestClient

from backend.main import app


@pytest.fixture
def client():
    """Create test client."""
    return TestClient(app)


class TestProfileEndpoint:
    """Test GET /api/profile endpoint."""

    def test_returns_cached_nickname(self, client):
        """Endpoint should return cached nickname from settings (per-service)."""
        mock_config = {"user_nicknames": {"hinatazaka46": "TestUser"}}

        with patch(
            "backend.api.profile._store_load",
            new_callable=AsyncMock,
            return_value=mock_config,
        ):
            response = client.get("/api/profile?service=hinatazaka46")

        assert response.status_code == 200
        data = response.json()
        assert data["nickname"] == "TestUser"

    def test_returns_error_when_not_authenticated(self, client):
        """Endpoint should return error when no auth token."""
        mock_tm = MagicMock()
        mock_tm.load_session.return_value = None

        with patch(
            "backend.api.profile._store_load", new_callable=AsyncMock, return_value={}
        ):
            with patch("backend.api.profile.get_token_manager", return_value=mock_tm):
                response = client.get("/api/profile?service=hinatazaka46")

        assert response.status_code == 200
        data = response.json()
        assert data["error"] == "not_signed_in"
        assert data["nickname"] is None

    def test_returns_error_for_invalid_service(self, client):
        """Endpoint should return error for invalid service."""
        response = client.get("/api/profile?service=invalid_service")
        assert response.status_code == 200
        data = response.json()
        assert data["error"] is not None
        assert data["nickname"] is None

    def test_requires_service_param(self, client):
        """Endpoint should require service parameter."""
        response = client.get("/api/profile")
        # FastAPI returns 422 for missing required query param
        assert response.status_code == 422


class TestProfileRefresh:
    """Test POST /api/profile/refresh endpoint."""

    def test_refresh_without_a_sign_in_keeps_the_nickname(self, client):
        """Refresh without a sign-in writes nothing, so the cached nickname stays."""
        original_config = {
            "user_nicknames": {
                "hinatazaka46": "OldNickname",
                "sakurazaka46": "OtherNickname",
            }
        }
        captured_config = {}

        async def mock_update(updater):
            """Simulate atomic read-modify-write."""
            import copy

            config = copy.deepcopy(original_config)
            updater(config)
            captured_config.update(config)
            return config

        mock_tm = MagicMock()
        mock_tm.load_session.return_value = None

        with patch("backend.api.profile._store_update", side_effect=mock_update):
            with patch(
                "backend.api.profile._store_load",
                new_callable=AsyncMock,
                return_value=original_config,
            ):
                with patch(
                    "backend.api.profile.get_token_manager", return_value=mock_tm
                ):
                    response = client.post("/api/profile/refresh?service=hinatazaka46")

        assert response.status_code == 200

        # Nothing was written: the updater never ran, both nicknames are as before
        assert captured_config == {}
        assert original_config["user_nicknames"] == {
            "hinatazaka46": "OldNickname",
            "sakurazaka46": "OtherNickname",
        }

    def test_refresh_requires_service_param(self, client):
        """Refresh should require service parameter."""
        response = client.post("/api/profile/refresh")
        # FastAPI returns 422 for missing required query param
        assert response.status_code == 422
