"""Tests for backend/api/sync.py - Sync endpoints."""

import pytest
from unittest.mock import AsyncMock, MagicMock, patch


@pytest.fixture
def mock_sync_service():
    """Mock the SyncService returned by get_sync_service."""
    mock_service = MagicMock()
    mock_service.running = False
    mock_service.start_sync = AsyncMock()

    with patch("backend.api.sync.get_sync_service", return_value=mock_service):
        yield mock_service


@pytest.mark.asyncio
async def test_start_sync_triggers_task(client, mock_sync_service):
    """Test start sync endpoint creates background task."""

    with patch("backend.api.sync.run_sync_task", new=AsyncMock()) as mock_run:
        response = client.post("/api/sync/start?service=hinatazaka46")

    assert response.status_code == 200
    assert response.json() == {
        "status": "started",
        "service": "hinatazaka46",
        "position": None,
    }
    # The coordinator owns the job: its task is registered on the service.
    assert mock_sync_service._task is not None
    mock_run.assert_called_once_with("hinatazaka46", True, False)


@pytest.mark.asyncio
async def test_start_sync_already_running(client, mock_sync_service):
    """Test 400 error when the coordinator is already running this service's sync."""
    from backend.services.sync_coordinator import SyncJob, get_coordinator

    get_coordinator()._running = SyncJob("hinatazaka46")

    response = client.post("/api/sync/start?service=hinatazaka46")

    assert response.status_code == 400
    assert "already running" in response.json()["detail"]
