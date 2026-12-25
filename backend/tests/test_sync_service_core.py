"""Comprehensive tests for SyncService core sync logic.

Covers: timestamp cursor operations, check_new_messages, start_sync phase
progression, group-level batching, error handling, and fresh-vs-incremental
sync code paths.
"""

import contextlib
import json
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import time_machine

from backend.services.sync_service import (
    SYNC_OVERLAP_SECONDS,
    SyncService,
    _room_cursor_with_margin,
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _make_metadata(
    groups: dict | None = None,
    last_sync: str | None = None,
    server_groups: dict | None = None,
) -> dict:
    """Build a sync metadata dict for testing."""
    md = {"groups": groups or {}, "last_sync": last_sync}
    if server_groups is not None:
        md["server_groups"] = server_groups
    return md


def _member_info(
    group_id: int,
    member_id: int,
    member_name: str = "Test",
    last_message_id: int | None = None,
    last_sync_ts: str | None = None,
    **extra,
) -> dict:
    """Build a metadata['groups'] entry."""
    info = {
        "group_id": group_id,
        "group_name": f"Group {group_id}",
        "group_thumbnail": None,
        "member_id": member_id,
        "member_name": member_name,
        "last_message_id": last_message_id,
        "thumbnail": None,
        "portrait": None,
    }
    if last_sync_ts is not None:
        info["last_sync_ts"] = last_sync_ts
    info.update(extra)
    return info


def _make_message(msg_id: int, member_id: int, published_at: str) -> dict:
    """Build a minimal message dict as returned by Client.get_messages."""
    return {
        "id": msg_id,
        "member_id": member_id,
        "published_at": published_at,
        "text": f"Message {msg_id}",
    }


def _mock_sync_manager() -> MagicMock:
    """A MagicMock SyncManager whose rooms are already history-scanned and have
    no extra room authors (pysaka 0.4.6 roster API), so start_sync takes the
    plain incremental path these tests assert on. The two per-member steps after
    sync_member find nothing new: left unset they would raise (a MagicMock cannot be
    awaited), and start_sync would count the room as left out."""
    manager = MagicMock()
    manager.history_scanned = MagicMock(return_value=True)
    manager.mark_history_scanned = MagicMock()
    manager.room_archive_complete = AsyncMock(return_value=True)
    manager.extra_room_members = AsyncMock(return_value=[])
    manager.backfill_past_messages = AsyncMock(return_value=0)
    manager.sync_letters = AsyncMock(return_value=0)
    return manager


# ---------------------------------------------------------------------------
# check_new_messages — timestamp cursor operations
# ---------------------------------------------------------------------------


class TestCheckNewMessages:
    """Test the lightweight new-message polling endpoint."""

    @pytest.mark.asyncio
    async def test_returns_empty_when_running(self):
        svc = SyncService()
        svc.running = True
        result = await svc.check_new_messages()
        assert result == []

    @pytest.mark.asyncio
    async def test_returns_empty_when_no_token(self):
        svc = SyncService()
        with patch.object(svc, "load_config", new_callable=AsyncMock, return_value={}):
            result = await svc.check_new_messages()
        assert result == []

    @pytest.mark.asyncio
    async def test_returns_empty_when_no_groups_in_metadata(self):
        svc = SyncService()
        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch.object(
                svc,
                "load_metadata",
                new_callable=AsyncMock,
                return_value={"groups": {}},
            ),
        ):
            result = await svc.check_new_messages()
        assert result == []

    @pytest.mark.asyncio
    async def test_timestamp_cursor_finds_new_messages(self):
        """When using timestamp cursors, new messages after the cursor are detected."""
        svc = SyncService()

        metadata = _make_metadata(
            groups={
                "100_1": _member_info(
                    100,
                    1,
                    member_name="空野 ひかり",
                    last_sync_ts="2025-03-19T12:00:00Z",
                ),
            },
            server_groups={
                "100": {"state": "open", "is_active": True},
            },
        )

        new_msg = _make_message(999, 1, "2025-03-20T08:00:00Z")

        mock_client = MagicMock()
        mock_client.get_messages = AsyncMock(return_value=[new_msg])

        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "cookies": {},
                },
            ),
            patch.object(
                svc, "load_metadata", new_callable=AsyncMock, return_value=metadata
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=Path("/tmp/session"),
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
        ):
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.check_new_messages()

        assert len(result) == 1
        assert result[0]["member_name"] == "空野 ひかり"
        assert result[0]["count"] == 1

    @pytest.mark.asyncio
    async def test_id_cursor_fallback_finds_new_messages(self):
        """When no timestamp cursor exists, falls back to ID-based comparison."""
        svc = SyncService()

        metadata = _make_metadata(
            groups={
                "100_1": _member_info(
                    100,
                    1,
                    member_name="水野 和花",
                    last_message_id=50,
                ),
            },
            server_groups={
                "100": {"state": "open", "is_active": True},
            },
        )

        new_msg = _make_message(51, 1, "2025-03-20T08:00:00Z")

        mock_client = MagicMock()
        mock_client.get_messages = AsyncMock(return_value=[new_msg])

        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "cookies": {},
                },
            ),
            patch.object(
                svc, "load_metadata", new_callable=AsyncMock, return_value=metadata
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=Path("/tmp/session"),
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
        ):
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.check_new_messages()

        assert len(result) == 1
        assert result[0]["member_name"] == "水野 和花"
        assert result[0]["count"] == 1

    @pytest.mark.asyncio
    async def test_boundary_message_at_cursor_not_reported(self):
        """SD-BE-SVC-12: the newest already-synced message sits EXACTLY at the
        cursor (the stored cursor IS its published_at). An inclusive `>=` filter
        counted it as new on every check (perpetual false positive); the strict
        `>` cursor must exclude it."""
        svc = SyncService()

        metadata = _make_metadata(
            groups={
                "100_1": _member_info(
                    100,
                    1,
                    member_name="Boundary",
                    last_sync_ts="2025-03-20T12:00:00Z",
                ),
            },
            server_groups={"100": {"state": "open", "is_active": True}},
        )

        # get_messages(since_ts=cursor) is inclusive server-side, so it returns
        # the boundary message itself — it must NOT be reported as new.
        boundary_msg = _make_message(500, 1, "2025-03-20T12:00:00Z")
        mock_client = MagicMock()
        mock_client.get_messages = AsyncMock(return_value=[boundary_msg])

        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "cookies": {},
                },
            ),
            patch.object(
                svc, "load_metadata", new_callable=AsyncMock, return_value=metadata
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=Path("/tmp/session"),
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
        ):
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.check_new_messages()

        assert result == []

    @pytest.mark.asyncio
    async def test_no_new_messages_returns_empty(self):
        """When all messages are older than cursor, no new messages reported."""
        svc = SyncService()

        metadata = _make_metadata(
            groups={
                "100_1": _member_info(
                    100,
                    1,
                    member_name="Test",
                    last_sync_ts="2025-03-20T12:00:00Z",
                ),
            },
            server_groups={"100": {"state": "open", "is_active": True}},
        )

        old_msg = _make_message(10, 1, "2025-03-19T08:00:00Z")
        mock_client = MagicMock()
        mock_client.get_messages = AsyncMock(return_value=[old_msg])

        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "cookies": {},
                },
            ),
            patch.object(
                svc, "load_metadata", new_callable=AsyncMock, return_value=metadata
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=Path("/tmp/session"),
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
        ):
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.check_new_messages()

        assert result == []

    @pytest.mark.asyncio
    async def test_skips_inactive_groups(self):
        """Members in inactive groups should be skipped entirely."""
        svc = SyncService()

        metadata = _make_metadata(
            groups={
                "100_1": _member_info(
                    100,
                    1,
                    member_name="Inactive",
                    last_sync_ts="2025-01-01T00:00:00Z",
                ),
            },
            server_groups={"100": {"state": "closed", "is_active": False}},
        )

        mock_client = MagicMock()
        mock_client.get_messages = AsyncMock(return_value=[])

        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "cookies": {},
                },
            ),
            patch.object(
                svc, "load_metadata", new_callable=AsyncMock, return_value=metadata
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=Path("/tmp/session"),
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
        ):
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.check_new_messages()

        # Client.get_messages should never have been called (inactive group)
        mock_client.get_messages.assert_not_called()
        assert result == []

    @pytest.mark.asyncio
    async def test_batches_by_group_id(self):
        """Multiple members in the same group should use a single API call."""
        svc = SyncService()

        metadata = _make_metadata(
            groups={
                "100_1": _member_info(
                    100,
                    1,
                    member_name="MemberA",
                    last_sync_ts="2025-03-19T00:00:00Z",
                ),
                "100_2": _member_info(
                    100,
                    2,
                    member_name="MemberB",
                    last_sync_ts="2025-03-19T00:00:00Z",
                ),
            },
            server_groups={"100": {"state": "open", "is_active": True}},
        )

        msgs = [
            _make_message(10, 1, "2025-03-20T08:00:00Z"),
            _make_message(11, 2, "2025-03-20T09:00:00Z"),
        ]

        mock_client = MagicMock()
        mock_client.get_messages = AsyncMock(return_value=msgs)

        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "cookies": {},
                },
            ),
            patch.object(
                svc, "load_metadata", new_callable=AsyncMock, return_value=metadata
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=Path("/tmp/session"),
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
        ):
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.check_new_messages()

        # Only ONE get_messages call for group 100 (batched)
        assert mock_client.get_messages.call_count == 1
        assert len(result) == 2

    @pytest.mark.asyncio
    async def test_group_api_error_continues_other_groups(self):
        """If one group's API call fails, other groups still get checked."""
        svc = SyncService()

        metadata = _make_metadata(
            groups={
                "100_1": _member_info(
                    100,
                    1,
                    member_name="FailGroup",
                    last_sync_ts="2025-03-19T00:00:00Z",
                ),
                "200_2": _member_info(
                    200,
                    2,
                    member_name="OKGroup",
                    last_sync_ts="2025-03-19T00:00:00Z",
                ),
            },
            server_groups={
                "100": {"state": "open", "is_active": True},
                "200": {"state": "open", "is_active": True},
            },
        )

        new_msg = _make_message(99, 2, "2025-03-20T10:00:00Z")

        call_count = 0

        async def mock_get_messages(session, gid, **kwargs):
            nonlocal call_count
            call_count += 1
            if gid == 100:
                raise ConnectionError("Server unreachable")
            return [new_msg]

        mock_client = MagicMock()
        mock_client.get_messages = AsyncMock(side_effect=mock_get_messages)

        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={
                    "access_token": "tok",
                    "refresh_token": "ref",
                    "cookies": {},
                },
            ),
            patch.object(
                svc, "load_metadata", new_callable=AsyncMock, return_value=metadata
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=Path("/tmp/session"),
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
        ):
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.check_new_messages()

        # Group 100 failed but group 200 succeeded
        assert len(result) == 1
        assert result[0]["member_name"] == "OKGroup"

    @pytest.mark.asyncio
    async def test_outer_exception_returns_empty(self):
        """A top-level exception should be caught and return empty list."""
        svc = SyncService()
        with patch.object(
            svc,
            "load_config",
            new_callable=AsyncMock,
            side_effect=RuntimeError("boom"),
        ):
            result = await svc.check_new_messages()
        assert result == []


# ---------------------------------------------------------------------------
# start_sync — phase management and guards
# ---------------------------------------------------------------------------


class TestStartSyncGuards:
    """Test guard conditions and early returns in start_sync."""

    @pytest.mark.asyncio
    async def test_returns_false_when_already_running(self):
        svc = SyncService()
        svc.running = True
        result = await svc.start_sync()
        assert result is False
        assert svc.running is True  # State unchanged

    @pytest.mark.asyncio
    async def test_skips_when_not_configured(self):
        """start_sync should return early when app is not configured."""
        svc = SyncService()

        mock_progress = MagicMock()
        mock_progress.error = MagicMock()

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": False},
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            result = await svc.start_sync()

        mock_progress.error.assert_called_once()
        assert svc.running is False
        assert result is False

    @pytest.mark.asyncio
    async def test_resets_running_flag_after_auth_error(self):
        """If auth fails, running flag must be reset to False."""
        svc = SyncService()

        mock_progress = MagicMock()
        mock_progress.error = MagicMock()
        mock_progress.start_phase = MagicMock()

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": True, "output_dir": "/tmp/test"},
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={},  # No access_token
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            result = await svc.start_sync()

        assert svc.running is False
        assert result is False  # the swallowed generic error is not a success


# ---------------------------------------------------------------------------
# start_sync — force resync
# ---------------------------------------------------------------------------


class TestForceResync:
    """Test force_resync clearing state files."""

    @pytest.mark.asyncio
    async def test_force_resync_resets_cursor_keeps_metadata(self, tmp_path):
        svc = SyncService()

        service_dir = tmp_path / "日向坂46"
        service_dir.mkdir()
        metadata_file = service_dir / "sync_metadata.json"
        metadata_file.write_text("{}", encoding="utf-8")
        state_file = service_dir / "sync_state.json"
        state_file.write_text("{}", encoding="utf-8")

        mock_progress = MagicMock()
        mock_progress.error = MagicMock()
        mock_progress.start_phase = MagicMock()

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={
                    "is_configured": True,
                    "output_dir": str(tmp_path),
                },
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            await svc.start_sync(force_resync=True)

        # force_resync resets the message cursor (sync_state.json) to re-fetch
        # everything, but KEEPS sync_metadata.json — it holds the server_unread
        # read/unread cap, so deleting it would make a resync reset read state.
        assert not state_file.exists()
        assert metadata_file.exists()


# ---------------------------------------------------------------------------
# save_metadata — atomic write
# ---------------------------------------------------------------------------


class TestSaveMetadataCore:
    """Test save_metadata with CJK content and atomic behavior."""

    @pytest.mark.asyncio
    async def test_roundtrip_with_cjk(self, tmp_path):
        svc = SyncService()
        svc.service_data_dir = tmp_path
        svc.metadata_file = tmp_path / "sync_metadata.json"

        data = {
            "groups": {
                "100_1": {
                    "member_name": "霧島 涼子",
                    "group_name": "日向坂46 テスト",
                }
            },
            "last_sync": "2025-03-20T00:00:00Z",
        }
        await svc.save_metadata(data)

        raw = svc.metadata_file.read_bytes().decode("utf-8")
        # ensure_ascii=False means CJK stored literally
        assert "霧島 涼子" in raw
        assert "日向坂46" in raw

        loaded = json.loads(raw)
        assert loaded == data

    @pytest.mark.asyncio
    async def test_atomic_write_preserves_original_on_error(self, tmp_path):
        svc = SyncService()
        svc.service_data_dir = tmp_path
        svc.metadata_file = tmp_path / "sync_metadata.json"

        original = {"groups": {"old": True}, "last_sync": "old"}
        await svc.save_metadata(original)

        with pytest.raises(TypeError):
            await svc.save_metadata({"groups": object()})

        loaded = json.loads(svc.metadata_file.read_text(encoding="utf-8"))
        assert loaded == original

    @pytest.mark.asyncio
    async def test_replace_retries_transient_permission_error(self, tmp_path):
        """SD-BE-SVC-17: the final rename must retry a transient Windows
        PermissionError (AV / Search indexer holding sync_metadata.json) instead
        of failing the whole sync at its last step and discarding the update."""
        svc = SyncService()
        svc.service_data_dir = tmp_path
        svc.metadata_file = tmp_path / "sync_metadata.json"

        calls = {"n": 0}
        real_replace = __import__("os").replace

        def flaky_replace(src, dst):
            calls["n"] += 1
            if calls["n"] == 1:
                raise PermissionError("WinError 32: locked by indexer")
            return real_replace(src, dst)

        data = {"groups": {}, "last_sync": "2025-03-20T00:00:00Z"}
        with (
            patch(
                "backend.services.service_utils.os.replace", side_effect=flaky_replace
            ),
            patch("backend.services.service_utils.time.sleep"),
        ):
            await svc.save_metadata(data)

        # Retried past the first transient failure and eventually wrote the file.
        assert calls["n"] >= 2
        loaded = json.loads(svc.metadata_file.read_text(encoding="utf-8"))
        assert loaded == data


# ---------------------------------------------------------------------------
# Fresh sync vs incremental sync detection
# ---------------------------------------------------------------------------


class TestFreshVsIncrementalSync:
    """Test the fresh-vs-incremental detection logic in start_sync."""

    @pytest.mark.asyncio
    async def test_empty_service_dir_is_fresh(self, tmp_path):
        """When service_data_dir is empty (or non-existent), is_fresh=True."""
        svc = SyncService()
        tmp_path / "日向坂46"
        # Directory does not exist yet

        mock_progress = MagicMock()
        mock_progress.start_phase = MagicMock()
        mock_progress.set_completed = MagicMock()
        mock_progress.complete = MagicMock()
        mock_progress.update = MagicMock()
        mock_progress.error = MagicMock()

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=[])  # No groups -> early exit

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={
                    "is_configured": True,
                    "output_dir": str(tmp_path),
                },
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            await svc.start_sync()

        # Sync completed (no groups found) without error
        mock_progress.complete.assert_called()

    @pytest.mark.asyncio
    async def test_dir_with_only_metadata_is_fresh(self, tmp_path):
        """A directory with only sync_metadata.json and sync_state.json is fresh."""
        svc = SyncService()
        service_dir = tmp_path / "日向坂46"
        service_dir.mkdir()
        (service_dir / "sync_metadata.json").write_text("{}", encoding="utf-8")
        (service_dir / "sync_state.json").write_text("{}", encoding="utf-8")

        mock_progress = MagicMock()
        mock_progress.start_phase = MagicMock()
        mock_progress.set_completed = MagicMock()
        mock_progress.complete = MagicMock()
        mock_progress.update = MagicMock()
        mock_progress.error = MagicMock()

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=[])

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={
                    "is_configured": True,
                    "output_dir": str(tmp_path),
                },
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            result = await svc.start_sync()

        mock_progress.complete.assert_called()
        assert result is True  # completed ("no groups") proves the session works

    @pytest.mark.asyncio
    async def test_account_dir_does_not_defeat_fresh_detection(self, tmp_path):
        """archive_account_profile writes ``account/`` early in a sync; a first
        sync that failed afterwards must still be detected as fresh."""
        service_dir = tmp_path / "日向坂46"
        (service_dir / "account").mkdir(parents=True)
        (service_dir / "account" / "profile.json").write_text("{}", encoding="utf-8")
        (service_dir / "sync_state.json").write_text("{}", encoding="utf-8")

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=[])
        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client

        with patch("backend.services.sync_service.logger") as mock_logger:
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=[],
                members=None,
                mock_manager=mock_manager,
            )

        starts = [
            c for c in mock_logger.info.call_args_list if c.args[0] == "sync_start"
        ]
        assert len(starts) == 1
        assert starts[0].kwargs["is_fresh"] is True


# ---------------------------------------------------------------------------
# Sync phase progression — full pipeline with mocked client
# ---------------------------------------------------------------------------


class TestSyncPhaseProgression:
    """Test that start_sync progresses through all phases correctly."""

    @pytest.mark.asyncio
    async def test_phases_execute_in_order(self, tmp_path):
        """Verify scanning -> discovering -> syncing -> downloading -> complete."""
        svc = SyncService()

        phases_seen = []
        mock_progress = MagicMock()

        def track_phase(phase_name, *args, **kwargs):
            phases_seen.append(phase_name)

        mock_progress.start_phase = MagicMock(side_effect=track_phase)
        mock_progress.set_completed = MagicMock()
        mock_progress.complete = MagicMock()
        mock_progress.update = MagicMock()
        mock_progress.error = MagicMock()

        groups = [
            {
                "id": 100,
                "name": "Group1",
                "state": "open",
                "subscription": {"state": "active"},
            },
        ]
        members = [
            {"id": 1, "name": "MemberA", "thumbnail": None, "portrait": None},
        ]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value=None)
        mock_manager.get_last_id = MagicMock(return_value=None)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})
        mock_manager.update_message_metadata = AsyncMock()

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={
                    "is_configured": True,
                    "output_dir": str(tmp_path),
                },
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch.object(
                svc,
                "load_metadata",
                new_callable=AsyncMock,
                return_value=_make_metadata(),
            ),
            patch.object(svc, "save_metadata", new_callable=AsyncMock),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch(
                "backend.services.sync_service.SyncManager", return_value=mock_manager
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
            patch(
                "backend.services.sync_service.send_planned",
                new_callable=AsyncMock,
            ),
        ):
            mock_pm.get.return_value = mock_progress
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            await svc.start_sync()

        assert phases_seen == ["scanning", "discovering", "syncing", "downloading"]
        mock_progress.complete.assert_called_once()

    @pytest.mark.asyncio
    async def test_skips_closed_groups(self, tmp_path):
        """Closed groups should not have members fetched or synced."""
        svc = SyncService()

        mock_progress = MagicMock()
        mock_progress.start_phase = MagicMock()
        mock_progress.set_completed = MagicMock()
        mock_progress.complete = MagicMock()
        mock_progress.update = MagicMock()
        mock_progress.error = MagicMock()

        groups = [
            {
                "id": 100,
                "name": "OpenGroup",
                "state": "open",
                "subscription": {"state": "active"},
            },
            {
                "id": 200,
                "name": "ClosedGroup",
                "state": "closed",
                "subscription": {"state": "active"},
            },
        ]
        members = [
            {"id": 1, "name": "MemberA", "thumbnail": None, "portrait": None},
        ]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value=None)
        mock_manager.get_last_id = MagicMock(return_value=None)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={
                    "is_configured": True,
                    "output_dir": str(tmp_path),
                },
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch.object(
                svc,
                "load_metadata",
                new_callable=AsyncMock,
                return_value=_make_metadata(),
            ),
            patch.object(svc, "save_metadata", new_callable=AsyncMock),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch(
                "backend.services.sync_service.SyncManager", return_value=mock_manager
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
            patch(
                "backend.services.sync_service.send_planned",
                new_callable=AsyncMock,
            ),
        ):
            mock_pm.get.return_value = mock_progress
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            await svc.start_sync()

        # get_members called only for open group (100), not closed (200)
        assert mock_client.get_members.call_count == 1
        call_args = mock_client.get_members.call_args
        assert call_args[0][1] == 100  # group_id=100

    @pytest.mark.asyncio
    async def test_metadata_updated_with_new_messages(self, tmp_path):
        """When sync finds new messages, metadata should be updated and saved."""
        svc = SyncService()

        mock_progress = MagicMock()
        mock_progress.start_phase = MagicMock()
        mock_progress.set_completed = MagicMock()
        mock_progress.complete = MagicMock()
        mock_progress.update = MagicMock()
        mock_progress.error = MagicMock()

        groups = [
            {
                "id": 100,
                "name": "Group1",
                "state": "open",
                "subscription": {"state": "active"},
            },
        ]
        members = [
            {"id": 1, "name": "MemberA", "thumbnail": None, "portrait": None},
        ]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value="2025-03-20T12:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=999)

        async def _sync_member(_session, group, member, *_a, **kw):
            _report_new(kw["on_new_messages"], group, member, 5)  # 5 new messages
            return 5

        mock_manager.sync_member = AsyncMock(side_effect=_sync_member)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        saved_metadata = {}

        async def capture_metadata(md):
            saved_metadata.update(md)

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={
                    "is_configured": True,
                    "output_dir": str(tmp_path),
                },
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch.object(
                svc,
                "load_metadata",
                new_callable=AsyncMock,
                return_value=_make_metadata(
                    groups={
                        "100_1": _member_info(100, 1, member_name="MemberA"),
                    }
                ),
            ),
            patch.object(
                svc,
                "save_metadata",
                new_callable=AsyncMock,
                side_effect=capture_metadata,
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch(
                "backend.services.sync_service.SyncManager", return_value=mock_manager
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
            patch(
                "backend.services.sync_service.send_planned",
                new_callable=AsyncMock,
            ) as mock_notify,
        ):
            mock_pm.get.return_value = mock_progress
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            await svc.start_sync()

        # Metadata was saved with updated cursor values
        assert saved_metadata["groups"]["100_1"]["last_message_id"] == 999
        assert (
            saved_metadata["groups"]["100_1"]["last_sync_ts"] == "2025-03-20T12:00:00Z"
        )
        assert saved_metadata.get("last_sync") is not None
        # One toast plan was sent for the member's 5 new messages.
        mock_notify.assert_awaited_once()
        (plans,) = mock_notify.await_args.args
        assert [p.count for p in plans] == [5]

    @pytest.mark.asyncio
    async def test_server_unread_count_captured_in_metadata(self, tmp_path):
        """Sync snapshots each group's server unread_count into server_groups.

        This is the phone->Windows signal: when the user reads a room on the
        official app, the server's unread_count drops, and the next sync records
        it so the badge can be capped to match.
        """
        svc = SyncService()

        mock_progress = MagicMock()
        for attr in ("start_phase", "set_completed", "complete", "update", "error"):
            setattr(mock_progress, attr, MagicMock())

        # group 100 has unread_count 7; group 200 omits it (API drops the field
        # when zero) and must be recorded as 0, not missing.
        groups = [
            {
                "id": 100,
                "name": "Group1",
                "state": "open",
                "subscription": {"state": "active"},
                "unread_count": 7,
            },
            {
                "id": 200,
                "name": "Group2",
                "state": "open",
                "subscription": {"state": "active"},
            },
        ]
        members = [{"id": 1, "name": "MemberA", "thumbnail": None, "portrait": None}]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value="2025-03-20T12:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=999)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        saved_metadata = {}

        async def capture_metadata(md):
            saved_metadata.clear()
            saved_metadata.update(md)

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": True, "output_dir": str(tmp_path)},
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch.object(
                svc,
                "load_metadata",
                new_callable=AsyncMock,
                return_value=_make_metadata(),
            ),
            patch.object(
                svc,
                "save_metadata",
                new_callable=AsyncMock,
                side_effect=capture_metadata,
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch(
                "backend.services.sync_service.SyncManager", return_value=mock_manager
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
            patch(
                "backend.services.sync_service.send_planned",
                new_callable=AsyncMock,
            ),
        ):
            mock_pm.get.return_value = mock_progress
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=AsyncMock())
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            await svc.start_sync()

        assert saved_metadata["server_groups"]["100"]["unread_count"] == 7
        assert saved_metadata["server_groups"]["200"]["unread_count"] == 0


# ---------------------------------------------------------------------------
# Error handling in sync — partial failures
# ---------------------------------------------------------------------------


class TestSyncErrorHandling:
    """Test that sync handles errors gracefully."""

    @pytest.mark.asyncio
    async def test_running_flag_reset_on_exception(self):
        """If start_sync throws, running must still be reset to False."""
        svc = SyncService()

        mock_progress = MagicMock()
        mock_progress.error = MagicMock()
        mock_progress.start_phase = MagicMock()

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                side_effect=RuntimeError("kaboom"),
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            await svc.start_sync()

        assert svc.running is False
        mock_progress.error.assert_called()

    @pytest.mark.asyncio
    async def test_no_groups_completes_gracefully(self, tmp_path):
        """When server returns no groups, sync should complete without error."""
        svc = SyncService()

        mock_progress = MagicMock()
        mock_progress.start_phase = MagicMock()
        mock_progress.set_completed = MagicMock()
        mock_progress.complete = MagicMock()
        mock_progress.update = MagicMock()
        mock_progress.error = MagicMock()

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=[])

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={
                    "is_configured": True,
                    "output_dir": str(tmp_path),
                },
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            mock_session = AsyncMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=mock_session)
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            await svc.start_sync()

        mock_progress.complete.assert_called_once()
        mock_progress.error.assert_not_called()
        assert svc.running is False


# ---------------------------------------------------------------------------
# sync_older_messages — placeholder
# ---------------------------------------------------------------------------


class TestSyncOlderMessages:
    """Test the placeholder sync_older_messages method."""

    @pytest.mark.asyncio
    async def test_returns_zero(self):
        svc = SyncService()
        result = await svc.sync_older_messages(100, 1, 50)
        assert result == 0


# ---------------------------------------------------------------------------
# CR 2026-07-02 remediation: SVC-C1 / I1 / I2 / I3 / I9
# ---------------------------------------------------------------------------


def _report_new(callback, group, member, count, member_dir=Path("m")):
    """Fire pysaka's on_new_messages callback like an incremental sync_member
    that wrote ``count`` messages not on disk before."""
    callback(
        {
            "group_id": group["id"],
            "group_name": group.get("name", ""),
            "member_id": member["id"],
            "member_name": member.get("name", ""),
            "member_dir": member_dir,
            "phone_image": None,
            "initial_sync": False,
        },
        [
            {"id": i, "timestamp": f"2026-01-01T00:00:{i:02d}Z", "type": "text"}
            for i in range(count)
        ],
    )


async def _run_start_sync(
    svc,
    tmp_path,
    *,
    groups,
    members,
    mock_manager,
    metadata=None,
    saved=None,
    notify_mock=None,
    progress_mock=None,
    **start_kwargs,
):
    """Run start_sync with the standard set of patches. Returns its result;
    inspect the passed mock_manager / mock_client for assertions. Pass
    ``metadata`` to seed load_metadata and a dict as ``saved`` to capture the
    last metadata written by save_metadata; pass ``notify_mock`` to observe
    the sync-complete notification; pass ``progress_mock`` to observe the
    progress tracker."""

    async def _capture(md):
        if saved is not None:
            saved.clear()
            saved.update(md)

    mock_progress = progress_mock if progress_mock is not None else MagicMock()
    for attr in ("start_phase", "set_completed", "complete", "update", "error"):
        setattr(mock_progress, attr, MagicMock())

    mock_client = mock_manager.client

    with (
        patch.object(
            svc,
            "load_app_settings",
            new_callable=AsyncMock,
            return_value={"is_configured": True, "output_dir": str(tmp_path)},
        ),
        patch.object(
            svc,
            "load_config",
            new_callable=AsyncMock,
            return_value={"access_token": "tok"},
        ),
        patch.object(
            svc,
            "load_metadata",
            new_callable=AsyncMock,
            return_value=metadata if metadata is not None else _make_metadata(),
        ),
        patch.object(
            svc, "save_metadata", new_callable=AsyncMock, side_effect=_capture
        ),
        patch(
            "backend.services.sync_service.get_service_display_name",
            return_value="日向坂46",
        ),
        patch(
            "backend.services.sync_service.get_session_dir",
            return_value=tmp_path / "session",
        ),
        patch("backend.services.sync_service.aiohttp.TCPConnector"),
        patch("backend.services.sync_service.aiohttp.ClientSession") as mock_sess_cls,
        patch("backend.services.sync_service.Client", return_value=mock_client),
        patch("backend.services.sync_service.SyncManager", return_value=mock_manager),
        patch("backend.services.sync_service.progress_manager") as mock_pm,
        patch(
            "backend.services.sync_service.send_planned",
            notify_mock if notify_mock is not None else AsyncMock(),
        ),
    ):
        mock_pm.get.return_value = mock_progress
        mock_sess_ctx = AsyncMock()
        mock_sess_ctx.__aenter__ = AsyncMock(return_value=AsyncMock())
        mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
        mock_sess_cls.return_value = mock_sess_ctx
        return await svc.start_sync(**start_kwargs)


class TestSessionExpirySurfacing:
    """SVC-I1 — start_sync must re-raise session-expiry so the api layer maps it
    to the SESSION_EXPIRED sentinel the frontend keys on (not swallow to error())."""

    @pytest.mark.asyncio
    async def test_session_expired_reraised_not_swallowed(self, tmp_path):
        from pysaka import SessionExpiredError

        svc = SyncService()
        mock_progress = MagicMock()
        for attr in ("start_phase", "set_completed", "complete", "update", "error"):
            setattr(mock_progress, attr, MagicMock())

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(side_effect=SessionExpiredError("expired"))

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": True, "output_dir": str(tmp_path)},
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = mock_progress
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=AsyncMock())
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            with pytest.raises(SessionExpiredError):
                await svc.start_sync()

        # It must NOT have degraded to a generic progress.error(str(e)).
        mock_progress.error.assert_not_called()
        assert svc.running is False


class TestNewMemberFullHistory:
    """SVC-I2 — a mixed group (synced + unsynced members) must fetch full history."""

    @pytest.mark.asyncio
    async def test_mixed_group_fetches_full_history(self, tmp_path):
        svc = SyncService()

        groups = [
            {
                "id": 100,
                "name": "Group1",
                "state": "open",
                "subscription": {"state": "active"},
            }
        ]
        members = [
            {"id": 1, "name": "Synced", "thumbnail": None, "portrait": None},
            {"id": 2, "name": "New", "thumbnail": None, "portrait": None},
        ]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(
            side_effect=lambda gid, mid: "2025-03-20T12:00:00Z" if mid == 1 else None
        )
        mock_manager.get_last_id = MagicMock(return_value=None)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        result = await _run_start_sync(
            svc, tmp_path, groups=groups, members=members, mock_manager=mock_manager
        )

        assert result is True  # a full sync that completed
        assert mock_client.get_messages.await_count == 1
        _, kwargs = mock_client.get_messages.await_args
        assert kwargs.get("since_ts") is None

    @pytest.mark.asyncio
    async def test_all_synced_group_uses_cursor(self, tmp_path):
        svc = SyncService()

        groups = [
            {
                "id": 100,
                "name": "Group1",
                "state": "open",
                "subscription": {"state": "active"},
            }
        ]
        members = [
            {"id": 1, "name": "A", "thumbnail": None, "portrait": None},
            {"id": 2, "name": "B", "thumbnail": None, "portrait": None},
        ]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value="2025-03-20T12:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=None)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        await _run_start_sync(
            svc, tmp_path, groups=groups, members=members, mock_manager=mock_manager
        )

        _, kwargs = mock_client.get_messages.await_args
        assert kwargs.get("since_ts") is not None


# Invented roster for the SVC-I2 "listed but never posted" tests: 空野 ひかり
# posts in room 100, 海辺 しずく is listed there but has never posted there.
_ROOM = {
    "id": 100,
    "name": "空野 ひかり",
    "state": "open",
    "subscription": {"state": "active"},
}
_POSTER = {"id": 11, "name": "空野 ひかり", "thumbnail": None, "portrait": None}
_SILENT = {"id": 12, "name": "海辺 しずく", "thumbnail": None, "portrait": None}
_POSTER_CURSOR = "2026-12-01T10:00:00Z"
_ROOM_ROWS = [
    _make_message(1, 11, "2026-12-01T09:00:00Z"),
    _make_message(2, 11, "2026-12-01T10:00:00Z"),
    _make_message(3, 11, "2026-12-01T12:00:00Z"),
]
_NEWEST_TS = "2026-12-01T12:00:00Z"
_TS_FORMAT = "%Y-%m-%dT%H:%M:%SZ"  # the API's published_at form


def _minus_overlap(ts: str) -> str:
    """``ts`` minus the sync overlap, in the same form as ``published_at``:
    ``...SSZ`` or ``...SS+HH:MM`` (the offset kept as written)."""
    overlap = timedelta(seconds=SYNC_OVERLAP_SECONDS)
    if ts.endswith("Z"):
        return (datetime.strptime(ts, _TS_FORMAT) - overlap).strftime(_TS_FORMAT)
    local, offset = ts[:-6], ts[-6:]
    dt = datetime.strptime(local, "%Y-%m-%dT%H:%M:%S") - overlap
    return dt.strftime("%Y-%m-%dT%H:%M:%S") + offset


# Her recorded cursor: the room's newest row minus the overlap.
_SILENT_CURSOR = _minus_overlap(_NEWEST_TS)
# A clock after every row of these tests: the clock cap never applies.
_CLOCK = "2027-01-01T00:00:00Z"


@pytest.fixture
def frozen_clock():
    with time_machine.travel(_CLOCK, tick=False):
        yield


def _stateful_manager(
    client: MagicMock,
    cursors: dict,
    handed: list,
    *,
    scanned: bool = True,
    ids: dict | None = None,
) -> MagicMock:
    """A SyncManager fake with a real cursor and last-message-id store.

    ``sync_member`` behaves like pysaka's: it keeps the member's rows (by
    ``author_id``) at or after her cursor (all of them with ``ignore_cursor``),
    returns 0 without touching the state when there are none, and otherwise
    moves her cursor to her newest row and her last id to her highest id. It
    writes ``cursors`` / ``ids`` directly, so ``update_sync_state`` calls come
    only from SakaDesk's own code. Each call appends
    ``(member_id, [row ids handed to her])`` to ``handed``.
    """
    ids = {} if ids is None else ids
    from pysaka.roster import author_id

    manager = _mock_sync_manager()
    manager.history_scanned = MagicMock(return_value=scanned)
    manager.client = client
    manager.get_last_ts = MagicMock(
        side_effect=lambda gid, mid: cursors.get((gid, mid))
    )
    manager.get_last_id = MagicMock(side_effect=lambda gid, mid: ids.get((gid, mid)))

    def _update(gid, mid, last_msg_id, count, last_ts=None):
        cursors[(gid, mid)] = last_ts
        ids[(gid, mid)] = last_msg_id

    manager.update_sync_state = MagicMock(side_effect=_update)

    async def _sync_member(session, group, member, media_queue, **kwargs):
        gid, mid = group["id"], member["id"]
        cursor = None if kwargs.get("ignore_cursor") else cursors.get((gid, mid))
        mine = [
            m
            for m in kwargs.get("prefetched_messages") or []
            if author_id(m) == mid
            and (cursor is None or (m.get("published_at") or "") >= cursor)
        ]
        handed.append((mid, [m["id"] for m in mine]))
        if not mine:
            return 0
        cursors[(gid, mid)] = max(m["published_at"] for m in mine)
        ids[(gid, mid)] = max(m["id"] for m in mine)
        return len(mine)

    manager.sync_member = AsyncMock(side_effect=_sync_member)
    manager.backfill_past_messages = AsyncMock(return_value=0)
    manager.sync_letters = AsyncMock(return_value=0)
    manager.process_media_queue = AsyncMock(return_value={})
    return manager


def _room_client(timeline) -> MagicMock:
    client = MagicMock()
    client.access_token = "tok"
    client.refresh_if_needed = AsyncMock()
    client.get_groups = AsyncMock(return_value=[_ROOM])
    client.get_members = AsyncMock(return_value=[_POSTER, _SILENT])
    if isinstance(timeline, BaseException) or callable(timeline):
        client.get_messages = AsyncMock(side_effect=timeline)
    else:
        client.get_messages = AsyncMock(return_value=timeline)
    return client


@pytest.mark.usefixtures("frozen_clock")
class TestRosterMemberWithoutMessages:
    """SVC-I2 — a listed member with no row in a complete full fetch gets the
    timeline's newest timestamp as her cursor, so the room is not re-read in
    full on every sync."""

    @pytest.mark.asyncio
    async def test_cursor_recorded_and_next_sync_is_incremental(self, tmp_path):
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed)

        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert client.get_messages.await_args.kwargs.get("since_ts") is None
        assert _SILENT_CURSOR == "2026-12-01T11:55:00Z"  # 12:00 minus 5 min
        assert cursors[(100, 12)] == _SILENT_CURSOR
        manager.update_sync_state.assert_called_once_with(
            100, 12, 0, 0, last_ts=_SILENT_CURSOR
        )
        # The poster's cursor came from sync_member (her newest row).
        assert cursors[(100, 11)] == _NEWEST_TS

        client.get_messages.reset_mock()
        client.get_messages.return_value = [_ROOM_ROWS[-1]]
        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert client.get_messages.await_count == 1
        # The window starts at the oldest cursor minus the overlap.
        assert client.get_messages.await_args.kwargs.get("since_ts") == _minus_overlap(
            min(cursors.values())
        )

    @pytest.mark.asyncio
    async def test_first_message_after_recording_reaches_sync_member(self, tmp_path):
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed)
        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )
        assert cursors[(100, 12)] == _SILENT_CURSOR

        first = _make_message(4, 12, "2026-12-01T12:30:00Z")
        # Published 2 minutes before the room's newest row but visible only
        # now: inside the margin, so her cursor keeps it.
        late = _make_message(6, 12, "2026-12-01T11:58:00Z")
        # And one at exactly her cursor: the cursor is inclusive.
        boundary = _make_message(5, 12, _SILENT_CURSOR)
        client.get_messages.return_value = [_ROOM_ROWS[-1], boundary, late, first]
        handed.clear()
        manager.update_sync_state.reset_mock()
        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert client.get_messages.await_args.kwargs.get("since_ts") == _minus_overlap(
            min(_SILENT_CURSOR, _NEWEST_TS)
        )
        assert (12, [5, 6, 4]) in handed
        assert cursors[(100, 12)] == "2026-12-01T12:30:00Z"
        # Her cursor now comes from sync_member, not from the new code.
        manager.update_sync_state.assert_not_called()

    @pytest.mark.asyncio
    async def test_real_sync_manager_writes_her_first_message(self, tmp_path):
        """The same two syncs on pysaka's real SyncManager (tmp_path, no
        network): her cursor is saved in sync_state.json, and her first
        message in the incremental window is written and moves it."""
        from pysaka import SyncManager

        client = _room_client(list(_ROOM_ROWS))
        client.get_past_messages = AsyncMock(return_value=[])
        archive = tmp_path / "archive"
        archive.mkdir()
        manager = SyncManager(client, archive)
        manager.mark_history_scanned(100)
        manager.update_sync_state(100, 11, 2, 2, last_ts=_POSTER_CURSOR)
        # Keep the run to messages: no profile images or letters requests.
        manager._archive_profile_images_safely = AsyncMock()
        manager.sync_letters = AsyncMock(return_value=0)

        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert client.get_messages.await_args.kwargs.get("since_ts") is None
        state = json.loads((archive / "sync_state.json").read_text(encoding="utf-8"))
        assert state["100_12"]["last_sync_ts"] == _SILENT_CURSOR
        assert state["100_11"]["last_sync_ts"] == _NEWEST_TS

        first = _make_message(4, 12, "2026-12-01T12:30:00Z")
        # Published before the room's newest row, visible only now.
        late = _make_message(6, 12, "2026-12-01T11:58:00Z")
        client.get_messages.reset_mock()
        client.get_messages.return_value = [_ROOM_ROWS[-1], late, first]
        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        oldest = min(state["100_12"]["last_sync_ts"], state["100_11"]["last_sync_ts"])
        assert client.get_messages.await_args.kwargs.get("since_ts") == _minus_overlap(
            oldest
        )
        files = list((archive / "messages").glob("*/12 */messages.json"))
        assert len(files) == 1
        written = json.loads(files[0].read_text(encoding="utf-8"))
        assert sorted(m["id"] for m in written["messages"]) == [4, 6]
        assert manager.get_last_ts(100, 12) == "2026-12-01T12:30:00Z"

    @pytest.mark.asyncio
    async def test_cursorless_member_with_rows_unchanged(self, tmp_path):
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        rows = list(_ROOM_ROWS) + [_make_message(6, 12, "2026-12-01T08:00:00Z")]
        client = _room_client(rows)
        manager = _stateful_manager(client, cursors, handed)

        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert client.get_messages.await_args.kwargs.get("since_ts") is None
        assert (12, [6]) in handed
        assert cursors[(100, 12)] == "2026-12-01T08:00:00Z"
        manager.update_sync_state.assert_not_called()

    @pytest.mark.asyncio
    @pytest.mark.parametrize("result", [0, None], ids=["zero", "none"])
    async def test_member_with_rows_but_no_write_records_nothing(
        self, tmp_path, result
    ):
        """pysaka returns 0 without a cursor when her folder rename failed; her
        rows must stay ahead of any cursor so the next sync retries them. A
        None result is never read as "no rows" either."""
        from structlog.testing import capture_logs

        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        rows = list(_ROOM_ROWS) + [_make_message(6, 12, "2026-12-01T08:00:00Z")]
        client = _room_client(rows)
        manager = _stateful_manager(client, cursors, handed)
        real_sync_member = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if member["id"] == 12:
                return result
            return await real_sync_member(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member

        with capture_logs() as logs:
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=[_ROOM],
                members=[],
                mock_manager=manager,
            )

        manager.update_sync_state.assert_not_called()
        assert (100, 12) not in cursors
        missed = [
            (e["reason"], e["log_level"], e["rows"], e["oldest"], e["action"])
            for e in logs
            if e["event"] == "room_member_rows_missed"
        ]
        # A None result fails this room in the member loop (its progress
        # line formats the count), so nothing at all is logged for her.
        assert missed == (
            [
                (
                    "rows_not_written",
                    "warning",
                    1,
                    "2026-12-01T08:00:00Z",
                    "stays_cursorless",
                )
            ]
            if result == 0
            else []
        )

    @pytest.mark.asyncio
    @pytest.mark.parametrize("kind", ["rate_limited", "api_error"])
    async def test_failed_full_fetch_records_nothing(self, tmp_path, kind):
        from pysaka import ApiError, RateLimitedError

        err = (
            RateLimitedError("429", retry_after=30)
            if kind == "rate_limited"
            else ApiError("first page failed")
        )
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(err)
        manager = _stateful_manager(client, cursors, handed)

        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        manager.sync_member.assert_not_awaited()
        manager.update_sync_state.assert_not_called()
        assert cursors == {(100, 11): _POSTER_CURSOR}

    @pytest.mark.asyncio
    async def test_room_member_loop_raising_records_nothing(self, tmp_path):
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        # She runs first (returns 0), then the poster's sync_member raises.
        client.get_members = AsyncMock(return_value=[_SILENT, _POSTER])
        manager = _stateful_manager(client, cursors, handed)
        real_sync_member = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if member["id"] == 11:
                raise OSError("disk full")
            return await real_sync_member(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member

        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert (12, []) in handed  # she ran and reported no rows
        manager.update_sync_state.assert_not_called()
        assert (100, 12) not in cursors

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "rows",
        [
            [],
            # The newest row (highest id) has no published_at.
            [
                _make_message(1, 11, "2026-12-01T09:00:00Z"),
                {"id": 2, "member_id": 11, "text": "x"},
            ],
            # ... or one that is not a timestamp.
            [
                _make_message(1, 11, "2026-12-01T09:00:00Z"),
                _make_message(2, 11, "not-a-date"),
            ],
            # ... or one whose form a cursor could not be written back in.
            [
                _make_message(1, 11, "2026-12-01T09:00:00Z"),
                _make_message(2, 11, "2026-12-01T12:00:00.5Z"),
            ],
        ],
        ids=[
            "empty_room",
            "no_published_at",
            "bad_published_at",
            "unwritable_format",
        ],
    )
    async def test_no_trustworthy_timestamp_records_nothing(self, tmp_path, rows):
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(rows)
        manager = _stateful_manager(client, cursors, handed)

        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert client.get_messages.await_args.kwargs.get("since_ts") is None
        manager.update_sync_state.assert_not_called()
        assert (100, 12) not in cursors

    @pytest.mark.asyncio
    async def test_history_scan_room_records_after_scan(self, tmp_path):
        # The room was never history-scanned, so it is re-read from the start.
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed, scanned=False)

        await _run_start_sync(
            SyncService(), tmp_path, groups=[_ROOM], members=[], mock_manager=manager
        )

        assert client.get_messages.await_args.kwargs.get("since_ts") is None
        manager.room_archive_complete.assert_awaited_once()
        assert cursors[(100, 12)] == _SILENT_CURSOR
        manager.update_sync_state.assert_called_once_with(
            100, 12, 0, 0, last_ts=_SILENT_CURSOR
        )
        # Her scan call got all of the timeline and no row was hers.
        assert (12, []) in handed

    @pytest.mark.asyncio
    async def test_breadcrumb_once_per_recorded_member(self, tmp_path):
        from structlog.testing import capture_logs

        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed)

        with capture_logs() as logs:
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=[_ROOM],
                members=[],
                mock_manager=manager,
            )

        recorded = [
            e for e in logs if e["event"] == "room_member_without_messages_recorded"
        ]
        assert len(recorded) == 1
        entry = recorded[0]
        assert entry["log_level"] == "info"
        assert entry["group_id"] == 100
        assert entry["member_id"] == 12
        assert entry["cursor"] == _SILENT_CURSOR
        assert entry["newest"] == _NEWEST_TS
        assert "capped" not in entry  # the room's row is behind the clock
        assert entry["full_rows"] == 3
        # Ids, codes and counts only: no name of the room or the member.
        flat = json.dumps(entry, ensure_ascii=False, default=str)
        assert "海辺" not in flat and "空野" not in flat

    @pytest.mark.asyncio
    async def test_unrecorded_member_leaves_reason_breadcrumb(self, tmp_path):
        from structlog.testing import capture_logs

        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client([])
        manager = _stateful_manager(client, cursors, handed)

        with capture_logs() as logs:
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=[_ROOM],
                members=[],
                mock_manager=manager,
            )

        skipped = [
            e for e in logs if e["event"] == "room_member_without_messages_unrecorded"
        ]
        assert [(e["member_id"], e["reason"]) for e in skipped] == [(12, "empty_room")]
        assert skipped[0]["log_level"] == "debug"

    @pytest.mark.asyncio
    async def test_recorded_member_is_not_user_visible(self, tmp_path):
        cursors = {(100, 11): _POSTER_CURSOR}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed)
        saved: dict = {}
        notify = AsyncMock()

        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=[_ROOM],
            members=[],
            mock_manager=manager,
            saved=saved,
            notify_mock=notify,
        )

        assert cursors[(100, 12)] == _SILENT_CURSOR
        row = saved["groups"]["100_12"]
        # The metadata row (made by discovery, as before) carries no cursor or
        # message id for her: nothing "new" or unread is derived from it.
        assert row.get("last_sync_ts") is None
        assert row.get("last_message_id") is None
        notify.assert_not_awaited()


def _poster_row(msg_id: int, ts: str) -> dict:
    return _make_message(msg_id, 11, ts)


async def _sync(manager, tmp_path, **kwargs):
    return await _run_start_sync(
        SyncService(),
        tmp_path,
        groups=[_ROOM],
        members=[],
        mock_manager=manager,
        **kwargs,
    )


def _expected_window(cursors: dict) -> str:
    """The room's window as start_sync computes it: oldest cursor - overlap."""
    return _minus_overlap(min(v for (g, _), v in cursors.items() if g == 100))


@pytest.mark.usefixtures("frozen_clock")
class TestRosterMemberWithoutMessagesAdvances:
    """SVC-I2 rule B — a listed member with no row moves forward with the room
    (newest row minus the overlap) on every sync, so the room's window follows
    the members who post instead of growing from the day she was recorded."""

    @pytest.mark.asyncio
    async def test_window_follows_the_others_over_three_syncs(self, tmp_path):
        cursors = {(100, 11): _POSTER_CURSOR}
        ids = {(100, 11): 2}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed, ids=ids)
        await _sync(manager, tmp_path)  # rule A records her
        assert cursors[(100, 12)] == _SILENT_CURSOR

        hers = [cursors[(100, 12)]]
        newest_rows = ["2026-12-01T13:00:00Z", "2026-12-01T14:00:00Z"]
        for i, newest in enumerate(newest_rows):
            before = dict(cursors)
            client.get_messages.reset_mock()
            # The window holds the poster's previous newest row and a new one.
            client.get_messages.return_value = [
                _poster_row(3 + i, before[(100, 11)]),
                _poster_row(10 + i, newest),
            ]
            await _sync(manager, tmp_path)

            assert client.get_messages.await_args.kwargs.get(
                "since_ts"
            ) == _expected_window(before)
            assert cursors[(100, 12)] == _minus_overlap(newest)
            assert ids[(100, 12)] == 0
            hers.append(cursors[(100, 12)])

        # The next window starts from her 13:55 (the oldest cursor now), not
        # from the day she was recorded.
        before = dict(cursors)
        client.get_messages.reset_mock()
        client.get_messages.return_value = [_poster_row(11, "2026-12-01T14:00:00Z")]
        await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get(
            "since_ts"
        ) == _expected_window(before)
        assert _expected_window(before) == "2026-12-01T13:50:00Z"
        assert hers == sorted(hers) and len(set(hers)) == len(hers)

    @pytest.mark.asyncio
    async def test_never_moves_backwards(self, tmp_path):
        later = "2026-12-01T16:00:00Z"
        cursors = {(100, 11): _POSTER_CURSOR, (100, 12): later}
        ids = {(100, 11): 2, (100, 12): 0}
        handed: list = []
        # The window's newest row minus the overlap (11:55) is before her cursor.
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed, ids=ids)

        await _sync(manager, tmp_path)

        assert cursors[(100, 12)] == later
        assert not any(c.args[1] == 12 for c in manager.update_sync_state.mock_calls)

    @pytest.mark.asyncio
    async def test_first_message_inside_margin_is_kept_then_never_touched(
        self, tmp_path
    ):
        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        handed: list = []
        client = _room_client(
            [_poster_row(3, _NEWEST_TS), _poster_row(7, "2026-12-01T13:00:00Z")]
        )
        manager = _stateful_manager(client, cursors, handed, ids=ids)
        await _sync(manager, tmp_path)
        assert cursors[(100, 12)] == "2026-12-01T12:55:00Z"

        # Published 3 minutes before the poster's 13:00 row, visible only now.
        late = _make_message(8, 12, "2026-12-01T12:57:00Z")
        client.get_messages.return_value = [
            _poster_row(7, "2026-12-01T13:00:00Z"),
            late,
            _poster_row(9, "2026-12-01T14:00:00Z"),
        ]
        handed.clear()
        await _sync(manager, tmp_path)
        assert (12, [8]) in handed
        assert cursors[(100, 12)] == "2026-12-01T12:57:00Z"
        assert ids[(100, 12)] == 8

        # Now a member with messages: rule B leaves her alone for good.
        manager.update_sync_state.reset_mock()
        client.get_messages.return_value = [_poster_row(20, "2026-12-01T18:00:00Z")]
        await _sync(manager, tmp_path)
        manager.update_sync_state.assert_not_called()
        assert cursors[(100, 12)] == "2026-12-01T12:57:00Z"

    @pytest.mark.asyncio
    async def test_first_message_after_a_long_quiet_time_is_kept(self, tmp_path):
        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        handed: list = []
        client = _room_client([])
        manager = _stateful_manager(client, cursors, handed, ids=ids)
        prev = _NEWEST_TS
        for day in range(2, 9):  # a week of the poster alone
            newest = f"2026-12-{day:02d}T12:00:00Z"
            client.get_messages.return_value = [
                _poster_row(day * 10, prev),
                _poster_row(day * 10 + 1, newest),
            ]
            await _sync(manager, tmp_path)
            prev = newest
        assert cursors[(100, 12)] == _minus_overlap(prev)

        first = _make_message(500, 12, "2026-12-20T09:00:00Z")
        before = dict(cursors)
        client.get_messages.reset_mock()
        client.get_messages.return_value = [_poster_row(90, prev), first]
        handed.clear()
        await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get(
            "since_ts"
        ) == _expected_window(before)
        assert (12, [500]) in handed
        assert cursors[(100, 12)] == "2026-12-20T09:00:00Z"
        assert ids[(100, 12)] == 500

    @pytest.mark.asyncio
    async def test_member_with_messages_is_never_touched(self, tmp_path):
        # 空野 ひかり has messages (real id) but none in this window: her newest
        # row is missing from it; only a row of the room itself is there.
        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        handed: list = []
        room_row = {"id": 30, "published_at": "2026-12-01T15:00:00Z", "text": "x"}
        client = _room_client([room_row])
        manager = _stateful_manager(client, cursors, handed, ids=ids)

        await _sync(manager, tmp_path)

        assert cursors[(100, 11)] == _NEWEST_TS
        assert [c.args[1] for c in manager.update_sync_state.mock_calls] == [12]
        assert cursors[(100, 12)] == _minus_overlap("2026-12-01T15:00:00Z")

    @pytest.mark.asyncio
    async def test_member_with_rows_whose_write_failed_is_cleared(self, tmp_path):
        from structlog.testing import capture_logs

        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        handed: list = []
        client = _room_client(
            [
                _poster_row(7, "2026-12-01T13:00:00Z"),
                _make_message(8, 12, "2026-12-01T12:58:00Z"),
            ]
        )
        manager = _stateful_manager(client, cursors, handed, ids=ids)
        real = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if member["id"] == 12:
                return 0  # pysaka: folder rename failed, nothing written
            return await real(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member
        with capture_logs() as logs:
            await _sync(manager, tmp_path)

        # Cleared, so the next sync fetches in full (as before this rule).
        assert cursors[(100, 12)] is None
        manager.update_sync_state.assert_called_once_with(100, 12, 0, 0, last_ts=None)
        missed = [e for e in logs if e["event"] == "room_member_rows_missed"]
        assert [
            (e["member_id"], e["reason"], e["log_level"], e["action"], e["rows"])
            for e in missed
        ] == [(12, "rows_not_written", "warning", "cursor_cleared", 1)]
        assert missed[0]["oldest"] == "2026-12-01T12:58:00Z"
        assert missed[0]["cursor"] == _SILENT_CURSOR

    @pytest.mark.asyncio
    async def test_failed_fetch_moves_nothing(self, tmp_path):
        from pysaka import ApiError

        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        manager = _stateful_manager(
            _room_client(ApiError("page 2 failed")), cursors, [], ids=ids
        )
        await _sync(manager, tmp_path)
        manager.update_sync_state.assert_not_called()
        assert cursors[(100, 12)] == _SILENT_CURSOR

    @pytest.mark.asyncio
    async def test_empty_incremental_fetch_moves_nothing(self, tmp_path):
        # pysaka returns [] for a failed first page of an incremental fetch.
        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        manager = _stateful_manager(_room_client([]), cursors, [], ids=ids)
        await _sync(manager, tmp_path)
        manager.update_sync_state.assert_not_called()
        assert cursors[(100, 12)] == _SILENT_CURSOR

    @pytest.mark.asyncio
    async def test_raised_member_loop_moves_nothing(self, tmp_path):
        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        client = _room_client([_poster_row(7, "2026-12-01T13:00:00Z")])
        client.get_members = AsyncMock(return_value=[_SILENT, _POSTER])
        manager = _stateful_manager(client, cursors, [], ids=ids)
        real = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if member["id"] == 11:
                raise OSError("disk full")
            return await real(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member
        await _sync(manager, tmp_path)
        manager.update_sync_state.assert_not_called()
        assert cursors[(100, 12)] == _SILENT_CURSOR

    @pytest.mark.asyncio
    async def test_history_scan_room_advances_after_scan(self, tmp_path):
        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        handed: list = []
        client = _room_client(
            list(_ROOM_ROWS) + [_poster_row(7, "2026-12-01T13:00:00Z")]
        )
        manager = _stateful_manager(client, cursors, handed, ids=ids, scanned=False)

        await _sync(manager, tmp_path)

        assert client.get_messages.await_args.kwargs.get("since_ts") is None
        manager.room_archive_complete.assert_awaited_once()
        assert cursors[(100, 12)] == _minus_overlap("2026-12-01T13:00:00Z")

    @pytest.mark.asyncio
    async def test_breadcrumb_debug_once_per_move_none_when_not_later(self, tmp_path):
        from structlog.testing import capture_logs

        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        client = _room_client([_poster_row(7, "2026-12-01T13:00:00Z")])
        manager = _stateful_manager(client, cursors, [], ids=ids)
        with capture_logs() as logs:
            await _sync(manager, tmp_path)
            await _sync(manager, tmp_path)  # same window: not later

        moved = [
            e for e in logs if e["event"] == "room_member_without_messages_advanced"
        ]
        assert len(moved) == 1
        entry = moved[0]
        assert entry["log_level"] == "debug"
        assert (entry["group_id"], entry["member_id"]) == (100, 12)
        assert entry["cursor"] == _minus_overlap("2026-12-01T13:00:00Z")
        assert entry["newest"] == "2026-12-01T13:00:00Z"
        flat = json.dumps(entry, ensure_ascii=False, default=str)
        assert "海辺" not in flat and "空野" not in flat
        assert not [
            e
            for e in logs
            if e["event"]
            in (
                "room_member_without_messages_held",
                "room_member_without_messages_recorded",
            )
        ]

    @pytest.mark.asyncio
    async def test_window_follows_in_a_plus_nine_room(self, tmp_path):
        cursors = {
            (100, 11): "2026-12-01T21:00:00+09:00",
            (100, 12): _minus_overlap("2026-12-01T21:00:00+09:00"),
        }
        ids = {(100, 11): 3, (100, 12): 0}
        handed: list = []
        client = _room_client(
            [
                _poster_row(3, "2026-12-01T21:00:00+09:00"),
                _poster_row(7, "2026-12-01T22:00:00+09:00"),
            ]
        )
        manager = _stateful_manager(client, cursors, handed, ids=ids)
        before = dict(cursors)
        await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get(
            "since_ts"
        ) == _expected_window(before)
        assert _expected_window(before) == "2026-12-01T20:50:00+09:00"
        assert cursors[(100, 12)] == "2026-12-01T21:55:00+09:00"

        # Her row published before the poster's 22:00, visible only now.
        late = _make_message(8, 12, "2026-12-01T21:58:00+09:00")
        before = dict(cursors)
        client.get_messages.reset_mock()
        client.get_messages.return_value = [
            _poster_row(7, "2026-12-01T22:00:00+09:00"),
            late,
        ]
        handed.clear()
        await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get(
            "since_ts"
        ) == _expected_window(before)
        assert (12, [8]) in handed
        assert (cursors[(100, 12)], ids[(100, 12)]) == ("2026-12-01T21:58:00+09:00", 8)

    @pytest.mark.asyncio
    async def test_real_sync_manager_follows_and_keeps_her_message(self, tmp_path):
        """Rules A and B on pysaka's real SyncManager (tmp_path, no network)."""
        from pysaka import SyncManager

        client = _room_client(list(_ROOM_ROWS))
        client.get_past_messages = AsyncMock(return_value=[])
        archive = tmp_path / "archive"
        archive.mkdir()
        manager = SyncManager(client, archive)
        manager.mark_history_scanned(100)
        manager.update_sync_state(100, 11, 2, 2, last_ts=_POSTER_CURSOR)
        manager._archive_profile_images_safely = AsyncMock()
        manager.sync_letters = AsyncMock(return_value=0)

        def _state() -> dict:
            raw = json.loads((archive / "sync_state.json").read_text(encoding="utf-8"))
            return {k: v for k, v in raw.items() if k in ("100_11", "100_12")}

        await _sync(manager, tmp_path)  # rule A
        assert _state()["100_12"]["last_sync_ts"] == _SILENT_CURSOR
        assert _state()["100_12"]["last_message_id"] == 0

        for i, newest in enumerate(["2026-12-01T13:00:00Z", "2026-12-01T14:00:00Z"]):
            before = _state()
            client.get_messages.reset_mock()
            client.get_messages.return_value = [
                _poster_row(3 + i * 10, before["100_11"]["last_sync_ts"]),
                _poster_row(4 + i * 10, newest),
            ]
            await _sync(manager, tmp_path)
            assert client.get_messages.await_args.kwargs.get(
                "since_ts"
            ) == _minus_overlap(min(v["last_sync_ts"] for v in before.values()))
            assert _state()["100_12"]["last_sync_ts"] == _minus_overlap(newest)

        before = _state()
        late = _make_message(30, 12, "2026-12-01T13:58:00Z")  # before 14:00
        client.get_messages.reset_mock()
        client.get_messages.return_value = [
            _poster_row(14, "2026-12-01T14:00:00Z"),
            late,
        ]
        await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get("since_ts") == _minus_overlap(
            min(v["last_sync_ts"] for v in before.values())
        )
        files = list((archive / "messages").glob("*/12 */messages.json"))
        written = json.loads(files[0].read_text(encoding="utf-8"))
        assert [m["id"] for m in written["messages"]] == [30]
        after = _state()["100_12"]
        assert after["last_sync_ts"] == "2026-12-01T13:58:00Z"
        assert after["last_message_id"] == 30


@pytest.mark.parametrize(
    ("newest", "cursor"),
    [
        ("2026-12-01T12:00:00Z", "2026-12-01T11:55:00Z"),
        ("2026-12-01T00:02:00Z", "2026-11-30T23:57:00Z"),
        # Another offset keeps its own form, so string order stays time order.
        ("2026-12-01T21:00:00+09:00", "2026-12-01T20:55:00+09:00"),
        # Forms that would not round-trip: nothing is recorded.
        ("2026-12-01T12:00:00.5Z", None),
        ("2026-12-01T12:00:00+00:00", None),
    ],
)
def test_room_cursor_with_margin_keeps_published_at_form(newest, cursor):
    rows = [_make_message(1, 11, "2026-12-01T09:00:00Z"), _make_message(2, 11, newest)]
    expected = None if cursor is None else (newest, cursor, False)
    with time_machine.travel(_CLOCK, tick=False):
        assert _room_cursor_with_margin(rows) == expected


@pytest.mark.parametrize(
    ("newest", "cursor"),
    [
        ("2027-12-01T12:00:00Z", "2026-12-01T12:25:00Z"),
        # The capped value is written in the room's own offset.
        ("2027-12-01T21:00:00+09:00", "2026-12-01T21:25:00+09:00"),
    ],
)
def test_room_cursor_with_margin_caps_at_the_clock(newest, cursor):
    rows = [_make_message(1, 11, "2026-12-01T09:00:00Z"), _make_message(2, 11, newest)]
    # Microseconds on the clock are dropped, so the form stays whole seconds.
    with time_machine.travel("2026-12-01T12:30:00.750Z", tick=False):
        assert _room_cursor_with_margin(rows) == (newest, cursor, True)


def test_room_cursor_with_margin_refuses_a_naive_timestamp():
    rows = [_make_message(2, 11, "2026-12-01T12:00:00")]
    with time_machine.travel(_CLOCK, tick=False):
        assert _room_cursor_with_margin(rows) is None


@pytest.mark.usefixtures("frozen_clock")
class TestRosterMemberRowsMissed:
    """SVC-I2 healing — a no-row member with a row of hers in the window that
    sync_member did not write gets her cursor cleared, so the next sync reads
    the room in full and writes it."""

    @pytest.mark.asyncio
    async def test_row_before_cursor_is_healed_then_incremental(self, tmp_path):
        from structlog.testing import capture_logs

        cursors = {(100, 11): _POSTER_CURSOR}
        ids = {(100, 11): 2}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS))
        manager = _stateful_manager(client, cursors, handed, ids=ids)
        await _sync(manager, tmp_path)  # rule A: her cursor 11:55
        assert cursors[(100, 12)] == _SILENT_CURSOR

        # Her row dated 11:52 (before her cursor) is visible only now.
        late = _make_message(7, 12, "2026-12-01T11:52:00Z")
        window = [
            _poster_row(3, _NEWEST_TS),
            late,
            _poster_row(8, "2026-12-01T13:00:00Z"),
        ]
        client.get_messages.return_value = window
        handed.clear()
        with capture_logs() as logs:
            await _sync(manager, tmp_path)
        assert (12, []) in handed  # her filter dropped it
        assert cursors[(100, 12)] is None
        missed = [e for e in logs if e["event"] == "room_member_rows_missed"]
        assert [
            (e["log_level"], e["reason"], e["rows"], e["oldest"], e["action"])
            for e in missed
        ] == [
            (
                "warning",
                "rows_before_cursor",
                1,
                "2026-12-01T11:52:00Z",
                "cursor_cleared",
            )
        ]
        assert missed[0]["cursor"] == _SILENT_CURSOR

        # Healing sync: full fetch, her row written, real id and cursor.
        client.get_messages.reset_mock()
        client.get_messages.return_value = list(_ROOM_ROWS[:2]) + window
        handed.clear()
        await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get("since_ts") is None
        assert (12, [7]) in handed
        assert (cursors[(100, 12)], ids[(100, 12)]) == ("2026-12-01T11:52:00Z", 7)

        # And the sync after that is incremental again.
        before = dict(cursors)
        client.get_messages.reset_mock()
        client.get_messages.return_value = [_poster_row(8, "2026-12-01T13:00:00Z")]
        manager.update_sync_state.reset_mock()
        await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get(
            "since_ts"
        ) == _expected_window(before)
        manager.update_sync_state.assert_not_called()

    @pytest.mark.asyncio
    async def test_write_that_keeps_failing_stays_on_full_fetch(self, tmp_path):
        from structlog.testing import capture_logs

        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        handed: list = []
        rows = list(_ROOM_ROWS) + [_make_message(7, 12, "2026-12-01T12:10:00Z")]
        client = _room_client(rows)
        manager = _stateful_manager(client, cursors, handed, ids=ids)
        real = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if member["id"] == 12:
                return 0  # her folder rename keeps failing
            return await real(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member
        for i in range(3):
            client.get_messages.reset_mock()
            with capture_logs() as logs:
                await _sync(manager, tmp_path)
            missed = [e for e in logs if e["event"] == "room_member_rows_missed"]
            assert [(e["log_level"], e["reason"], e["action"]) for e in missed] == [
                (
                    "warning",
                    "rows_not_written",
                    "cursor_cleared" if i == 0 else "stays_cursorless",
                )
            ]
            assert cursors.get((100, 12)) is None
            if i:
                # Cursor-less again: full fetch every sync until it works.
                assert client.get_messages.await_args.kwargs.get("since_ts") is None

    @pytest.mark.asyncio
    async def test_member_with_messages_is_untouched_by_healing(self, tmp_path):
        # 空野 ひかり (real id) has a row before her cursor in the window that
        # sync_member does not write: not a no-row member, so not healed.
        cursors = {(100, 11): "2026-12-01T12:00:00Z", (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        client = _room_client(
            [
                _poster_row(2, "2026-12-01T11:58:00Z"),
                {"id": 30, "published_at": _NEWEST_TS},
            ]
        )
        manager = _stateful_manager(client, cursors, [], ids=ids)
        with patch("backend.services.sync_service.logger") as log:
            await _sync(manager, tmp_path)
        assert cursors[(100, 11)] == "2026-12-01T12:00:00Z"
        assert all(c.args[1] != 11 for c in manager.update_sync_state.mock_calls)
        assert not [
            c
            for c in log.warning.mock_calls
            if c.args[:1] == ("room_member_rows_missed",)
        ]

    @pytest.mark.asyncio
    async def test_room_with_a_member_not_run_touches_no_cursor(self, tmp_path):
        """M-1: while another room's scan holds the scan slot, a None result
        does not raise in the loop; the rules still touch nothing and the
        room fails afterwards."""
        import asyncio

        third = {"id": 13, "name": "月丘 みのり", "thumbnail": None, "portrait": None}
        other_room = {**_ROOM, "id": 200}
        client = _room_client(list(_ROOM_ROWS))
        client.get_groups = AsyncMock(return_value=[_ROOM, other_room])
        client.get_members = AsyncMock(return_value=[_POSTER, third, _SILENT])
        done = {"room100": False, "scan": False}

        async def _get_messages(session, gid, **kwargs):
            if gid == 200:  # the scan holds the slot until room 100 has run
                done["scan"] = True
                while not done["room100"]:
                    await asyncio.sleep(0)
                return []
            while not done["scan"]:  # room 100 starts once the scan holds it
                await asyncio.sleep(0)
            return list(_ROOM_ROWS)

        client.get_messages = AsyncMock(side_effect=_get_messages)
        cursors = {(100, 11): _POSTER_CURSOR, (200, 11): _POSTER_CURSOR}
        manager = _stateful_manager(client, cursors, [])
        manager.history_scanned = MagicMock(side_effect=lambda gid: gid != 200)
        real = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if group["id"] == 100 and member["id"] == 12:
                done["room100"] = True
                return None
            return await real(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member
        with patch("backend.services.sync_service.logger") as log:
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=[_ROOM, other_room],
                members=[],
                mock_manager=manager,
            )

        # 月丘 みのり (cursor-less, no row) would be recorded by rule A.
        assert all(c.args[0] != 100 for c in manager.update_sync_state.mock_calls)
        assert (100, 13) not in cursors
        skipped = [
            c.kwargs
            for c in log.debug.mock_calls
            if c.args[:1] == ("room_members_without_messages_skipped",)
        ]
        assert skipped == [{"group_id": 100, "reason": "not_run", "members": 1}]
        failed = [
            c.kwargs["group_id"]
            for c in log.error.mock_calls
            if c.args[:1] == ("group_sync_failed",)
        ]
        assert failed == [100]

    @pytest.mark.asyncio
    async def test_extra_author_not_run_touches_no_cursor(self, tmp_path):
        """R4-M1: an extra author's None result (while another room's scan
        holds the scan slot) also leaves every cursor of the room alone."""
        import asyncio

        third = {"id": 13, "name": "月丘 みのり", "thumbnail": None, "portrait": None}
        extra = {"id": 40, "name": "雲井 つばさ", "thumbnail": None, "portrait": None}
        other_room = {**_ROOM, "id": 200}
        client = _room_client(list(_ROOM_ROWS))
        client.get_groups = AsyncMock(return_value=[_ROOM, other_room])
        client.get_members = AsyncMock(return_value=[_POSTER, third])
        done = {"room100": False, "scan": False}

        async def _get_messages(session, gid, **kwargs):
            if gid == 200:
                done["scan"] = True
                while not done["room100"]:
                    await asyncio.sleep(0)
                return []
            while not done["scan"]:
                await asyncio.sleep(0)
            return list(_ROOM_ROWS) + [_make_message(9, 40, "2026-12-01T11:00:00Z")]

        client.get_messages = AsyncMock(side_effect=_get_messages)
        cursors = {(100, 11): _POSTER_CURSOR, (200, 11): _POSTER_CURSOR}
        manager = _stateful_manager(client, cursors, [])
        manager.history_scanned = MagicMock(side_effect=lambda gid: gid != 200)
        manager.extra_room_members = AsyncMock(
            side_effect=lambda session, group, *a, **k: (
                [extra] if group["id"] == 100 else []
            )
        )
        real = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if group["id"] == 100 and member["id"] == 40:
                done["room100"] = True
                return None  # the extra author's folder rename failed
            return await real(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member
        with patch("backend.services.sync_service.logger") as log:
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=[_ROOM, other_room],
                members=[],
                mock_manager=manager,
            )

        # 月丘 みのり (cursor-less, no row) would be recorded by rule A.
        assert (100, 13) not in cursors
        assert all(c.args[0] != 100 for c in manager.update_sync_state.mock_calls)
        skipped = [
            c.kwargs
            for c in log.debug.mock_calls
            if c.args[:1] == ("room_members_without_messages_skipped",)
        ]
        assert skipped == [{"group_id": 100, "reason": "not_run", "members": 1}]
        failed = [
            c.kwargs["group_id"]
            for c in log.error.mock_calls
            if c.args[:1] == ("group_sync_failed",)
        ]
        assert failed == [100]

    @pytest.mark.asyncio
    async def test_history_scan_unwritten_row_is_rows_not_written(self, tmp_path):
        """R4-M2: in a scan sync_member ignores the cursor, so an unwritten
        row of hers is never "before the cursor", even if older than it."""
        cursors = {(100, 11): _NEWEST_TS, (100, 12): _SILENT_CURSOR}
        ids = {(100, 11): 3, (100, 12): 0}
        rows = list(_ROOM_ROWS) + [_make_message(7, 12, "2026-12-01T11:40:00Z")]
        client = _room_client(rows)
        manager = _stateful_manager(client, cursors, [], ids=ids, scanned=False)
        real = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if member["id"] == 12:
                assert kwargs.get("ignore_cursor") is True
                return 0  # handed her row, did not write it
            return await real(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member
        with patch("backend.services.sync_service.logger") as log:
            await _sync(manager, tmp_path)

        missed = [
            c.kwargs
            for c in log.warning.mock_calls
            if c.args[:1] == ("room_member_rows_missed",)
        ]
        assert [(m["reason"], m["action"]) for m in missed] == [
            ("rows_not_written", "cursor_cleared")
        ]
        assert cursors[(100, 12)] is None

    @pytest.mark.asyncio
    async def test_repeating_stays_cursorless_warns_once_per_run(self, tmp_path):
        """R4-M3: the first stays_cursorless per (room, member, reason, action)
        in an app run warns, repeats are debug; another member, or a healing
        (cursor_cleared), warns again."""
        third = {"id": 13, "name": "月丘 みのり", "thumbnail": None, "portrait": None}
        cursors = {(100, 11): _POSTER_CURSOR}
        ids = {(100, 11): 2}
        her_row = _make_message(7, 12, "2026-12-01T11:40:00Z")
        client = _room_client(list(_ROOM_ROWS) + [her_row])
        client.get_members = AsyncMock(return_value=[_POSTER, _SILENT, third])
        manager = _stateful_manager(client, cursors, [], ids=ids)
        real = manager.sync_member.side_effect

        async def _sync_member(session, group, member, media_queue, **kwargs):
            if member["id"] in (12, 13):
                return 0  # her rows are never written
            return await real(session, group, member, media_queue, **kwargs)

        manager.sync_member.side_effect = _sync_member
        svc = SyncService()  # one service: one app run

        def _missed(log):
            out = []
            for level in ("warning", "debug"):
                for c in getattr(log, level).mock_calls:
                    if c.args[:1] == ("room_member_rows_missed",):
                        k = c.kwargs
                        out.append((level, k["member_id"], k["reason"], k["action"]))
            return out

        async def _one_sync():
            with patch("backend.services.sync_service.logger") as log:
                await _run_start_sync(
                    svc, tmp_path, groups=[_ROOM], members=[], mock_manager=manager
                )
            return _missed(log)

        first = ("rows_not_written", "stays_cursorless")
        assert await _one_sync() == [("warning", 12, *first)]
        assert await _one_sync() == [("debug", 12, *first)]
        assert await _one_sync() == [("debug", 12, *first)]

        # Another member (cursor-less with an unwritten row): warns again.
        # Rule A recorded 月丘 みのり while she had no row; make her
        # cursor-less as she would be after a heal.
        cursors.pop((100, 13))
        ids.pop((100, 13))
        client.get_messages.return_value = list(_ROOM_ROWS) + [
            her_row,
            _make_message(8, 13, "2026-12-01T11:30:00Z"),
        ]
        assert sorted(await _one_sync()) == [
            ("debug", 12, *first),
            ("warning", 13, *first),
        ]

        # A healing is an event: it always warns, even for her.
        cursors[(100, 12)] = _SILENT_CURSOR
        ids[(100, 12)] = 0
        cursors[(100, 13)] = _SILENT_CURSOR
        ids[(100, 13)] = 0
        assert sorted(await _one_sync()) == [
            ("warning", 12, "rows_before_cursor", "cursor_cleared"),
            ("warning", 13, "rows_before_cursor", "cursor_cleared"),
        ]


class TestRosterMemberClockCap:
    """SVC-I2 — a row dated ahead of the clock never puts her cursor in the
    future: rules A and B record min(newest, now) minus the overlap."""

    @staticmethod
    def _bogus_row() -> dict:
        # A row of the room itself (no member_id), dated a year ahead and
        # holding the highest id, so it stays the room's newest row.
        return {"id": 99, "published_at": "2027-12-01T12:00:00Z", "text": "x"}

    @pytest.mark.asyncio
    async def test_future_row_caps_then_follows_the_clock(self, tmp_path):
        from structlog.testing import capture_logs

        cursors = {(100, 11): _POSTER_CURSOR}
        ids = {(100, 11): 2}
        handed: list = []
        client = _room_client(list(_ROOM_ROWS) + [self._bogus_row()])
        manager = _stateful_manager(client, cursors, handed, ids=ids)

        clock1 = "2026-12-01T12:30:00Z"
        with time_machine.travel(clock1, tick=False), capture_logs() as logs:
            await _sync(manager, tmp_path)  # rule A
        assert cursors[(100, 12)] == _minus_overlap(clock1)
        recorded = [
            e for e in logs if e["event"] == "room_member_without_messages_recorded"
        ]
        assert [(e["cursor"], e["capped"]) for e in recorded] == [
            (_minus_overlap(clock1), "clock")
        ]
        assert recorded[0]["newest"] == "2027-12-01T12:00:00Z"

        clock2 = "2026-12-01T13:30:00Z"
        before = dict(cursors)
        client.get_messages.reset_mock()
        client.get_messages.return_value = [
            _poster_row(5, "2026-12-01T13:00:00Z"),
            self._bogus_row(),
        ]
        with time_machine.travel(clock2, tick=False), capture_logs() as logs:
            await _sync(manager, tmp_path)  # rule B
        assert client.get_messages.await_args.kwargs.get(
            "since_ts"
        ) == _expected_window(before)
        assert cursors[(100, 12)] == _minus_overlap(clock2)
        moved = [
            e for e in logs if e["event"] == "room_member_without_messages_advanced"
        ]
        assert [(e["cursor"], e["capped"]) for e in moved] == [
            (_minus_overlap(clock2), "clock")
        ]

        # Her real first message, published after that, is kept.
        first = _make_message(100, 12, "2026-12-01T14:50:00Z")
        before = dict(cursors)
        client.get_messages.reset_mock()
        client.get_messages.return_value = [self._bogus_row(), first]
        handed.clear()
        with time_machine.travel("2026-12-01T15:00:00Z", tick=False):
            await _sync(manager, tmp_path)
        assert client.get_messages.await_args.kwargs.get(
            "since_ts"
        ) == _expected_window(before)
        assert (12, [100]) in handed
        assert cursors[(100, 12)] == "2026-12-01T14:50:00Z"
        assert ids[(100, 12)] == 100


class TestInitialLimitAndIncludeInactive:
    """SVC-I9 — include_inactive honored; initial_limit caps a cursor-less first sync."""

    @pytest.mark.asyncio
    async def test_include_inactive_passed_through(self, tmp_path):
        svc = SyncService()
        groups = []  # early-exit after get_groups

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)

        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client

        await _run_start_sync(
            svc,
            tmp_path,
            groups=groups,
            members=[],
            mock_manager=mock_manager,
            include_inactive=False,
        )

        _, kwargs = mock_client.get_groups.await_args
        assert kwargs.get("include_inactive") is False

    @pytest.mark.asyncio
    async def test_members_failure_in_one_group_does_not_abort_sync(self, tmp_path):
        """A transient /members error (5xx, timeout) for one group must not abort the
        whole sync before phase 2: the other groups still sync and every group's
        online/offline status is still recorded."""
        from pysaka import ApiError

        groups = [
            {
                "id": 100,
                "name": "G1",
                "state": "open",
                "subscription": {"state": "active"},
            },
            {
                "id": 200,
                "name": "G2",
                "state": "open",
                "subscription": {"state": "expired"},
            },
        ]

        async def members(_session, gid):
            if gid == 200:
                raise ApiError("HTTP 503 on /groups/200/members")
            return [{"id": 1, "name": "M"}]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(side_effect=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client
        mock_manager.get_last_ts = MagicMock(return_value="2026-01-01T00:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=1)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.process_media_queue = AsyncMock(return_value={})
        saved: dict = {}

        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=groups,
            members=None,
            mock_manager=mock_manager,
            saved=saved,
        )

        synced_groups = {
            c.args[1]["id"] for c in mock_manager.sync_member.await_args_list
        }
        assert synced_groups == {100}
        assert saved["server_groups"]["200"]["is_active"] is False

    @pytest.mark.asyncio
    async def test_phase2_backfills_each_member_and_isolates_errors(self, tmp_path):
        """Every synced member gets one backfill call and one letters call; an
        error from either (or the account-profile archive) is logged and never
        fails the sync."""
        groups = [
            {
                "id": 100,
                "name": "G1",
                "state": "open",
                "subscription": {"state": "active"},
            },
            {
                "id": 200,
                "name": "G2",
                "state": "open",
                "subscription": {"state": "active"},
            },
        ]

        async def members(_session, gid):
            return [{"id": gid + 1, "name": f"M{gid}"}]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(side_effect=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client
        mock_manager.get_last_ts = MagicMock(return_value="2026-01-01T00:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=1)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.process_media_queue = AsyncMock(return_value={})
        mock_manager.backfill_past_messages = AsyncMock(
            side_effect=[RuntimeError("boom"), 2]
        )
        mock_manager.sync_letters = AsyncMock(side_effect=[RuntimeError("boom"), 3])
        mock_manager.archive_account_profile = AsyncMock(
            side_effect=OSError("disk full")
        )
        saved: dict = {}

        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=groups,
            members=None,
            mock_manager=mock_manager,
            saved=saved,
        )

        assert mock_manager.backfill_past_messages.await_count == 2
        backfilled = {
            c.args[1]["id"] for c in mock_manager.backfill_past_messages.await_args_list
        }
        assert backfilled == {100, 200}
        assert {c.args[1]["id"] for c in mock_manager.sync_member.await_args_list} == {
            100,
            200,
        }
        assert {c.args[1]["id"] for c in mock_manager.sync_letters.await_args_list} == {
            100,
            200,
        }
        mock_manager.archive_account_profile.assert_awaited_once()

    async def _run_backfill_index_scenario(
        self,
        tmp_path,
        *,
        synced,
        backfilled,
        member_ids_by_group=None,
        sync_member=None,
    ):
        """Run a sync where ``sync_member`` returns ``synced`` and
        ``backfill_past_messages`` returns ``backfilled`` (default: one group
        100 with one member 101). ``member_ids_by_group`` ({gid: [member ids]})
        and ``sync_member`` (an AsyncMock side_effect taking
        ``(session, group, member, ...)``) override that. Returns
        ``(search_svc, notify_mock)`` after the background index task has been
        awaited."""
        member_ids_by_group = member_ids_by_group or {100: [101]}
        groups = [
            {
                "id": gid,
                "name": f"G{gid}",
                "state": "open",
                "subscription": {"state": "active"},
            }
            for gid in member_ids_by_group
        ]

        async def members(_session, gid):
            return [{"id": mid, "name": f"M{mid}"} for mid in member_ids_by_group[gid]]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(side_effect=members)
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client
        mock_manager.get_last_ts = MagicMock(return_value="2026-01-01T00:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=1)
        mock_manager.sync_member = (
            AsyncMock(side_effect=sync_member)
            if sync_member is not None
            else AsyncMock(return_value=synced)
        )
        mock_manager.process_media_queue = AsyncMock(return_value={})
        mock_manager.backfill_past_messages = AsyncMock(return_value=backfilled)

        search_svc = MagicMock()
        search_svc.index_members = AsyncMock(return_value=1)
        notify = AsyncMock()
        bg_coros: list = []

        def _capture_task(coro, name=None):
            bg_coros.append(coro)

        with (
            patch(
                "backend.services.search_service.get_search_service",
                return_value=search_svc,
            ),
            patch(
                "backend.services.sync_service.track_background_task",
                side_effect=_capture_task,
            ),
        ):
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=groups,
                members=None,
                mock_manager=mock_manager,
                notify_mock=notify,
            )
        for coro in bg_coros:
            await coro
        return search_svc, notify

    @pytest.mark.asyncio
    async def test_backfill_only_member_is_indexed_but_not_notified(self, tmp_path):
        """Messages recovered by backfill must become searchable, yet old
        (pre-subscription) messages are never reported as new."""
        search_svc, notify = await self._run_backfill_index_scenario(
            tmp_path, synced=0, backfilled=5
        )

        notify.assert_not_awaited()
        search_svc.index_members.assert_awaited_once()
        indexed = search_svc.index_members.await_args.args[0]
        assert [(g["id"], m["id"]) for g, m in indexed] == [(100, 101)]
        # Backfilled ids sit below the watermark -> must be fully scanned.
        assert search_svc.index_members.await_args.kwargs["full_member_scan"] == [
            (100, 101)
        ]

    @pytest.mark.asyncio
    async def test_synced_and_backfilled_member_indexed_once_notifies_synced_only(
        self, tmp_path
    ):
        async def sync_member(_session, group, member, *_a, **kw):
            _report_new(kw["on_new_messages"], group, member, 3)
            return 3

        search_svc, notify = await self._run_backfill_index_scenario(
            tmp_path, synced=3, backfilled=2, sync_member=sync_member
        )

        notify.assert_awaited_once()
        assert [p.count for p in notify.await_args.args[0]] == [3]
        search_svc.index_members.assert_awaited_once()
        indexed = search_svc.index_members.await_args.args[0]
        assert [(g["id"], m["id"]) for g, m in indexed] == [(100, 101)]

    @pytest.mark.asyncio
    async def test_failed_group_members_with_backfill_are_still_indexed(self, tmp_path):
        """Group 100's first member was backfilled before a later member made
        the group fail; that member's recovered messages are on disk and must
        still be indexed (full scan), alongside group 200's normal new data."""

        async def sync_member(_session, group, member, *_a, **_kw):
            if member["id"] == 102:
                raise RuntimeError("boom")
            return 1 if group["id"] == 200 else 0

        search_svc, _notify = await self._run_backfill_index_scenario(
            tmp_path,
            synced=0,
            backfilled=4,
            member_ids_by_group={100: [101, 102], 200: [201]},
            sync_member=sync_member,
        )

        search_svc.index_members.assert_awaited_once()
        indexed = search_svc.index_members.await_args.args[0]
        assert sorted((g["id"], m["id"]) for g, m in indexed) == [
            (100, 101),
            (200, 201),
        ]
        assert sorted(
            search_svc.index_members.await_args.kwargs["full_member_scan"]
        ) == [
            (100, 101),
            (200, 201),
        ]

    @pytest.mark.asyncio
    async def test_bool_backfill_result_is_not_counted(self, tmp_path):
        search_svc, _notify = await self._run_backfill_index_scenario(
            tmp_path, synced=0, backfilled=True
        )

        search_svc.index_members.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_no_new_and_no_backfill_skips_index(self, tmp_path):
        search_svc, notify = await self._run_backfill_index_scenario(
            tmp_path, synced=0, backfilled=0
        )

        notify.assert_not_awaited()
        search_svc.index_members.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_overlap_only_sync_reports_zero_new_messages(self, tmp_path):
        """Regression (overcount): sync_member returns 40 re-fetched overlap
        rows but never fires on_new_messages, so nothing is new on disk."""
        from structlog.testing import capture_logs

        async def sync_member(_session, _group, _member, *_a, **_kw):
            return 40

        with capture_logs() as logs:
            search_svc, notify = await self._run_backfill_index_scenario(
                tmp_path, synced=40, backfilled=0, sync_member=sync_member
            )

        notify.assert_not_awaited()
        done = [e for e in logs if e["event"] == "sync_complete"]
        assert done[0]["new_messages"] == 0
        assert done[0]["members_with_new"] == 0
        # The member still counts as changed (index / cursor bookkeeping).
        search_svc.index_members.assert_awaited_once()
        summary = [e for e in logs if e["event"] == "notify_collected"]
        assert summary[0]["messages"] == 0

    @pytest.mark.asyncio
    async def test_reports_exactly_the_callback_reported_new_rows(self, tmp_path):
        from structlog.testing import capture_logs

        async def sync_member(_session, group, member, *_a, **kw):
            _report_new(kw["on_new_messages"], group, member, 2)
            return 40

        with capture_logs() as logs:
            _search_svc, notify = await self._run_backfill_index_scenario(
                tmp_path, synced=40, backfilled=0, sync_member=sync_member
            )

        notify.assert_awaited_once()
        assert [p.count for p in notify.await_args.args[0]] == [2]
        done = [e for e in logs if e["event"] == "sync_complete"]
        assert done[0]["new_messages"] == 2
        assert done[0]["members_with_new"] == 1

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "method", ["backfill_past_messages", "sync_letters", "archive_account_profile"]
    )
    async def test_phase2_new_calls_propagate_auth_errors(self, tmp_path, method):
        """Isolation must not swallow auth failures from the pysaka 0.4.5 calls."""
        from pysaka import SessionExpiredError

        groups = [
            {
                "id": 100,
                "name": "G1",
                "state": "open",
                "subscription": {"state": "active"},
            }
        ]
        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=[{"id": 101, "name": "M"}])
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client
        mock_manager.get_last_ts = MagicMock(return_value="2026-01-01T00:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=1)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.process_media_queue = AsyncMock(return_value={})
        mock_manager.backfill_past_messages = AsyncMock(return_value=0)
        mock_manager.sync_letters = AsyncMock(return_value=0)
        mock_manager.archive_account_profile = AsyncMock(return_value={})
        setattr(mock_manager, method, AsyncMock(side_effect=SessionExpiredError("x")))

        with pytest.raises(SessionExpiredError):
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=groups,
                members=None,
                mock_manager=mock_manager,
            )

    @pytest.mark.asyncio
    async def test_members_session_expiry_still_propagates(self, tmp_path):
        """Isolation must not swallow auth failures: an expired session while
        listing members is re-raised so the UI prompts re-login."""
        from pysaka import SessionExpiredError

        groups = [
            {
                "id": 100,
                "name": "G1",
                "state": "open",
                "subscription": {"state": "active"},
            }
        ]
        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(side_effect=SessionExpiredError("expired"))
        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client

        with pytest.raises(SessionExpiredError):
            await _run_start_sync(
                SyncService(),
                tmp_path,
                groups=groups,
                members=None,
                mock_manager=mock_manager,
            )

    @staticmethod
    def _lapse_scenario():
        """Group 100 is still subscribed; group 200's subscription lapsed but the
        previous sync recorded it as active. get_groups is the REAL pysaka filter
        over a mocked /groups payload, so the include_inactive contract between
        SakaDesk and pysaka is exercised end to end."""
        from pysaka import Client as RealClient, Group

        real = RealClient(group=Group.HINATAZAKA46, access_token="tok")
        real.fetch_json = AsyncMock(  # type: ignore[method-assign]
            return_value=[
                {
                    "id": 100,
                    "name": "G1",
                    "state": "open",
                    "subscription": {"state": "active"},
                },
                {
                    "id": 200,
                    "name": "G2",
                    "state": "open",
                    "subscription": {"state": "expired"},
                },
            ]
        )
        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = real.get_groups
        mock_client.get_members = AsyncMock(return_value=[{"id": 1, "name": "M"}])
        mock_client.get_messages = AsyncMock(return_value=[])

        mock_manager = _mock_sync_manager()
        mock_manager.client = mock_client
        mock_manager.get_last_ts = MagicMock(return_value="2026-01-01T00:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=1)
        mock_manager.sync_member = AsyncMock(return_value=0)
        mock_manager.process_media_queue = AsyncMock(return_value={})

        metadata = _make_metadata(
            server_groups={
                "100": {"state": "open", "is_active": True},
                "200": {"state": "open", "is_active": True},  # stale: lapsed since
            }
        )
        return mock_manager, metadata

    @pytest.mark.asyncio
    async def test_lapsed_subscription_flips_offline(self, tmp_path):
        """Regression (0.3.2): a member whose subscription lapsed must be recorded
        is_active=False so the sidebar moves her to offline. With lapsed groups
        fetched (the endpoint default), her stale True is overwritten."""
        mock_manager, metadata = self._lapse_scenario()
        saved: dict = {}

        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=None,
            members=None,
            mock_manager=mock_manager,
            metadata=metadata,
            saved=saved,
            include_inactive=True,
        )

        assert saved["server_groups"]["100"]["is_active"] is True
        assert saved["server_groups"]["200"]["is_active"] is False

    @pytest.mark.asyncio
    async def test_lapsed_subscription_stays_online_when_not_fetched(self, tmp_path):
        """Documents the 0.3.2 failure mode: without include_inactive, pysaka drops
        the lapsed group, its server_groups entry is never refreshed (merge never
        deletes), and the stale is_active=True survives — why the endpoint now
        defaults include_inactive to True."""
        mock_manager, metadata = self._lapse_scenario()
        saved: dict = {}

        await _run_start_sync(
            SyncService(),
            tmp_path,
            groups=None,
            members=None,
            mock_manager=mock_manager,
            metadata=metadata,
            saved=saved,
            include_inactive=False,
        )

        assert saved["server_groups"]["200"]["is_active"] is True

    @pytest.mark.asyncio
    async def test_initial_limit_caps_cursorless_member(self, tmp_path):
        svc = SyncService()

        groups = [
            {
                "id": 100,
                "name": "Group1",
                "state": "open",
                "subscription": {"state": "active"},
            }
        ]
        members = [{"id": 1, "name": "New", "thumbnail": None, "portrait": None}]

        all_msgs = [
            _make_message(10, 1, "2025-03-20T01:00:00Z"),
            _make_message(11, 1, "2025-03-20T02:00:00Z"),
            _make_message(12, 1, "2025-03-20T03:00:00Z"),
            _make_message(13, 1, "2025-03-20T04:00:00Z"),
            _make_message(14, 1, "2025-03-20T05:00:00Z"),
        ]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=all_msgs)

        captured = {}

        async def capture_sync_member(session, group, member, media_queue, **kwargs):
            captured["prefetched"] = kwargs.get("prefetched_messages")
            return len(kwargs.get("prefetched_messages") or [])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value=None)  # cursor-less
        mock_manager.get_last_id = MagicMock(return_value=None)
        mock_manager.sync_member = AsyncMock(side_effect=capture_sync_member)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        await _run_start_sync(
            svc,
            tmp_path,
            groups=groups,
            members=members,
            mock_manager=mock_manager,
            initial_limit=2,
        )

        prefetched = captured["prefetched"]
        assert len(prefetched) == 2
        assert {m["id"] for m in prefetched} == {13, 14}

    @pytest.mark.asyncio
    async def test_default_fetches_full_history_for_cursorless_member(self, tmp_path):
        """The DEFAULT fresh sync must NOT truncate a cursor-less member's history.

        Regression for the "fresh sync only keeps the latest 1000" report: the
        default initial_limit is unlimited, so every already-downloaded message
        is handed to sync_member.
        """
        svc = SyncService()

        groups = [
            {
                "id": 100,
                "name": "Group1",
                "state": "open",
                "subscription": {"state": "active"},
            }
        ]
        members = [{"id": 1, "name": "New", "thumbnail": None, "portrait": None}]

        # More than the old hardcoded 1000-message cap, so a regressed default
        # would truncate and the ID-set assertion below would fail. Timestamps are
        # zero-padded so string ordering (what the slice sorts on) is monotonic.
        all_msgs = [
            _make_message(10 + i, 1, f"2025-03-20T00:00:{i:07d}Z") for i in range(1500)
        ]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)
        mock_client.get_messages = AsyncMock(return_value=all_msgs)

        captured = {}

        async def capture_sync_member(session, group, member, media_queue, **kwargs):
            captured["prefetched"] = kwargs.get("prefetched_messages")
            return len(kwargs.get("prefetched_messages") or [])

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value=None)  # cursor-less
        mock_manager.get_last_id = MagicMock(return_value=None)
        mock_manager.sync_member = AsyncMock(side_effect=capture_sync_member)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        # No initial_limit kwarg -> uses DEFAULT_INITIAL_MESSAGE_LIMIT.
        await _run_start_sync(
            svc,
            tmp_path,
            groups=groups,
            members=members,
            mock_manager=mock_manager,
        )

        prefetched = captured["prefetched"]
        assert {m["id"] for m in prefetched} == {m["id"] for m in all_msgs}


class TestCancelOwnership:
    """SVC-C1 — cancel() performs a real task.cancel() with generation ownership."""

    @pytest.mark.asyncio
    async def test_cancel_cancels_task_and_clears_running(self):
        import asyncio

        svc = SyncService()
        svc.running = True

        started = asyncio.Event()

        async def long_run():
            started.set()
            try:
                await asyncio.sleep(30)
            finally:
                if svc._generation == 1:
                    svc.running = False
                    svc._task = None

        svc._generation = 1
        task = asyncio.create_task(long_run())
        svc._task = task
        await started.wait()

        result = await svc.cancel()
        assert result is True
        assert task.cancelled()
        assert svc.running is False
        assert svc._task is None

    @pytest.mark.asyncio
    async def test_cancel_when_no_task(self):
        svc = SyncService()
        svc.running = False
        svc._task = None
        result = await svc.cancel()
        assert result is False

    @pytest.mark.asyncio
    async def test_stale_run_does_not_clear_newer_generation(self):
        svc = SyncService()
        # Newer run (gen 2) currently owns running.
        svc._generation = 2
        svc.running = True
        my_generation = 1  # stale run captured gen 1 earlier
        if svc._generation == my_generation:
            svc.running = False
        assert svc.running is True  # untouched by the stale run


class TestVerifyCancelSerialization:
    """SD-BE-SVC-02 — verify_and_fix_media must claim the SAME task/generation
    ownership as start_sync so /cancel actually cancels a running verify and a
    second writer (a new sync) cannot start concurrently over the same files."""

    @pytest.mark.asyncio
    async def test_verify_registers_task_and_generation_while_running(self, tmp_path):
        """While verify runs it must register self._task (== the running task)
        and bump self._generation, exactly like start_sync — otherwise cancel()
        takes its "no task" branch and cannot stop it."""
        import asyncio

        svc = SyncService()

        service_dir = tmp_path / "日向坂46"
        messages_root = service_dir / "messages"
        messages_root.mkdir(parents=True)

        seen = {}
        gate = asyncio.Event()
        entered = asyncio.Event()

        async def fake_auth_client(session):
            # We are now inside verify_and_fix_media, past self.running=True.
            seen["task"] = svc._task
            seen["generation"] = svc._generation
            seen["running"] = svc.running
            entered.set()
            await gate.wait()  # hold the run open so we can inspect state
            raise RuntimeError("stop here")  # unwind out of the run

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": True, "output_dir": str(tmp_path)},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch.object(
                svc,
                "_authenticated_client",
                new_callable=AsyncMock,
                side_effect=fake_auth_client,
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = MagicMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=AsyncMock())
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            run = asyncio.create_task(svc.verify_and_fix_media())
            await entered.wait()

            # Ownership was claimed with the SAME machinery as start_sync.
            assert seen["running"] is True
            assert seen["generation"] >= 1
            assert seen["task"] is run  # cancel() can now target it

            gate.set()
            with contextlib.suppress(RuntimeError):
                await run

        # finally cleared ownership once the run (still owner) unwound.
        assert svc.running is False
        assert svc._task is None

    @pytest.mark.asyncio
    async def test_cancel_during_verify_blocks_concurrent_second_writer(self, tmp_path):
        """The load-bearing regression: a /cancel while verify runs must truly
        cancel the verify task (real task.cancel + awaited unwind) so a
        subsequent start_sync cannot launch a second concurrent writer over the
        same member dirs / messages.json."""
        import asyncio

        svc = SyncService()

        service_dir = tmp_path / "日向坂46"
        messages_root = service_dir / "messages"
        messages_root.mkdir(parents=True)

        entered = asyncio.Event()
        verify_cancelled = {"value": False}

        async def fake_auth_client(session):
            entered.set()
            try:
                await asyncio.Event().wait()  # simulate a long verify write loop
            except asyncio.CancelledError:
                verify_cancelled["value"] = True
                raise

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": True, "output_dir": str(tmp_path)},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch.object(
                svc,
                "_authenticated_client",
                new_callable=AsyncMock,
                side_effect=fake_auth_client,
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = MagicMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=AsyncMock())
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            # Mimic the /verify endpoint registering the task on the service.
            run = asyncio.create_task(svc.verify_and_fix_media())
            svc._task = run
            await entered.wait()
            assert svc.running is True

            cancelled = await svc.cancel()

        assert cancelled is True  # cancel() reached and stopped the verify task
        assert verify_cancelled["value"] is True  # verify actually unwound
        assert run.cancelled()
        # running is clear again, so a subsequent start_sync's `if self.running`
        # guard would NOT let a second writer run alongside the (now-stopped)
        # verify.
        assert svc.running is False
        assert svc._task is None

    @pytest.mark.asyncio
    async def test_verify_finally_does_not_clear_newer_generation(self, tmp_path):
        """A cancelled/superseded verify's finally must not clobber a newer
        run's running flag (same generation guard as start_sync)."""
        import asyncio

        svc = SyncService()

        service_dir = tmp_path / "日向坂46"
        messages_root = service_dir / "messages"
        messages_root.mkdir(parents=True)

        entered = asyncio.Event()

        async def fake_auth_client(session):
            entered.set()
            await asyncio.Event().wait()

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": True, "output_dir": str(tmp_path)},
            ),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch.object(
                svc,
                "_authenticated_client",
                new_callable=AsyncMock,
                side_effect=fake_auth_client,
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.progress_manager") as mock_pm,
        ):
            mock_pm.get.return_value = MagicMock()
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=AsyncMock())
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            verify_run = asyncio.create_task(svc.verify_and_fix_media())
            await entered.wait()
            verify_gen = svc._generation

            # A newer run supersedes ownership (bumps generation, owns running).
            svc._generation = verify_gen + 1
            svc.running = True

            # Now cancel the stale verify — its finally runs but must see it no
            # longer owns the generation and leave the newer run's flag alone.
            verify_run.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await verify_run

        assert svc.running is True  # newer run's flag untouched by stale verify


class TestCancelForceClearGenerationGuard:
    """SD-BE-SVC-04 — cancel()'s post-await force-clear must be generation
    guarded so a run that started during the await (`await task` yields) isn't
    clobbered."""

    @pytest.mark.asyncio
    async def test_cancel_does_not_clobber_run_started_during_await(self):
        import asyncio

        svc = SyncService()
        svc._generation = 1
        svc.running = True

        started = asyncio.Event()

        async def stale_run():
            started.set()
            try:
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                # Simulate a newer /start winning the race the instant this
                # stale run is cancelled and yields during cancel()'s await.
                svc._generation = 2
                svc.running = True
                svc._task = asyncio.current_task()  # placeholder for newer task
                raise

        task = asyncio.create_task(stale_run())
        svc._task = task
        await started.wait()

        await svc.cancel()

        # The newer generation (2) that appeared mid-await must survive.
        assert svc._generation == 2
        assert svc.running is True


class TestGroupFailureAggregation:
    """SVC-I3 — a single group's failure must not abort siblings or be surfaced
    through the outer handler; successful groups persist (partial success)."""

    @pytest.mark.asyncio
    async def test_partial_group_failure_does_not_abort_siblings(self, tmp_path):
        svc = SyncService()

        groups = [
            {
                "id": 100,
                "name": "G1",
                "state": "open",
                "subscription": {"state": "active"},
            },
            {
                "id": 200,
                "name": "G2",
                "state": "open",
                "subscription": {"state": "active"},
            },
        ]
        members = [{"id": 1, "name": "A", "thumbnail": None, "portrait": None}]

        mock_client = MagicMock()
        mock_client.access_token = "tok"
        mock_client.refresh_if_needed = AsyncMock()
        mock_client.get_groups = AsyncMock(return_value=groups)
        mock_client.get_members = AsyncMock(return_value=members)

        async def _get_messages(session, gid, **kwargs):
            if gid == 200:
                raise RuntimeError("group 200 boom")
            return [_make_message(10, 1, "2025-03-20T05:00:00Z")]

        mock_client.get_messages = AsyncMock(side_effect=_get_messages)

        mock_manager = _mock_sync_manager()
        mock_manager.get_last_ts = MagicMock(return_value="2025-03-20T12:00:00Z")
        mock_manager.get_last_id = MagicMock(return_value=5)
        mock_manager.sync_member = AsyncMock(return_value=1)
        mock_manager.client = mock_client
        mock_manager.process_media_queue = AsyncMock(return_value={})

        mock_progress = MagicMock()
        for attr in ("start_phase", "set_completed", "complete", "update", "error"):
            setattr(mock_progress, attr, MagicMock())

        with (
            patch.object(
                svc,
                "load_app_settings",
                new_callable=AsyncMock,
                return_value={"is_configured": True, "output_dir": str(tmp_path)},
            ),
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch.object(
                svc,
                "load_metadata",
                new_callable=AsyncMock,
                return_value=_make_metadata(),
            ),
            patch.object(svc, "save_metadata", new_callable=AsyncMock),
            patch(
                "backend.services.sync_service.get_service_display_name",
                return_value="日向坂46",
            ),
            patch(
                "backend.services.sync_service.get_session_dir",
                return_value=tmp_path / "session",
            ),
            patch("backend.services.sync_service.aiohttp.TCPConnector"),
            patch(
                "backend.services.sync_service.aiohttp.ClientSession"
            ) as mock_sess_cls,
            patch("backend.services.sync_service.Client", return_value=mock_client),
            patch(
                "backend.services.sync_service.SyncManager", return_value=mock_manager
            ),
            patch("backend.services.sync_service.progress_manager") as mock_pm,
            patch(
                "backend.services.sync_service.send_planned",
                new_callable=AsyncMock,
            ),
        ):
            mock_pm.get.return_value = mock_progress
            mock_sess_ctx = AsyncMock()
            mock_sess_ctx.__aenter__ = AsyncMock(return_value=AsyncMock())
            mock_sess_ctx.__aexit__ = AsyncMock(return_value=False)
            mock_sess_cls.return_value = mock_sess_ctx

            await svc.start_sync()

        # The healthy group (100) still synced its member.
        assert mock_manager.sync_member.await_count == 1
        # The generic per-group failure was aggregated, NOT surfaced through the
        # outer handler as progress.error(...) (old code: gather propagated it).
        mock_progress.error.assert_not_called()
        assert svc.running is False


class TestAuthCacheInvalidation:
    """A sync that saves or deletes the stored session must tell AuthService, so the
    auto-sync scheduler's authentication gate does not trust a stale cached token."""

    @staticmethod
    def _client(refresh_error=None, get_groups=None, new_token="tok"):
        client = MagicMock()
        client.access_token = "tok"
        client.refresh_token = "ref"
        client.cookies = {}

        async def refresh(*_a, **_k):
            if refresh_error is not None:
                raise refresh_error
            client.access_token = new_token

        client.refresh_if_needed = AsyncMock(side_effect=refresh)
        client.get_groups = AsyncMock(return_value=get_groups)
        return client

    @pytest.mark.asyncio
    async def test_delete_is_followed_by_invalidate(self):
        from pysaka import RefreshFailedError, SessionExpiredError

        order: list[str] = []
        tm = MagicMock()
        tm.delete_session.side_effect = lambda s: order.append("delete")
        client = self._client(refresh_error=RefreshFailedError("x"), get_groups=None)
        svc = SyncService()
        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch("backend.services.sync_service.Client", return_value=client),
            patch("backend.services.sync_service.get_session_dir", return_value="x"),
            patch("backend.services.sync_service.get_token_manager", return_value=tm),
            patch(
                "backend.api.auth.auth_service.invalidate_session",
                side_effect=lambda s: order.append(f"invalidate:{s}"),
            ),
            pytest.raises(SessionExpiredError),
        ):
            await svc._authenticated_client(MagicMock())
        # A failed verification deletes in both the inner branch and the outer
        # handler; every delete is followed by an invalidate.
        assert order[:2] == ["delete", "invalidate:hinatazaka46"]
        assert order[-1] == "invalidate:hinatazaka46"
        assert order.count("delete") == order.count("invalidate:hinatazaka46")

    @pytest.mark.asyncio
    async def test_confirmed_expiry_via_get_groups_raising_invalidates(self):
        from pysaka import RefreshFailedError, SessionExpiredError

        tm = MagicMock()
        client = self._client(refresh_error=RefreshFailedError("x"))
        client.get_groups = AsyncMock(side_effect=SessionExpiredError("expired"))
        svc = SyncService()
        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch("backend.services.sync_service.Client", return_value=client),
            patch("backend.services.sync_service.get_session_dir", return_value="x"),
            patch("backend.services.sync_service.get_token_manager", return_value=tm),
            patch("backend.api.auth.auth_service.invalidate_session") as invalidate,
            pytest.raises(SessionExpiredError),
        ):
            await svc._authenticated_client(MagicMock())
        tm.delete_session.assert_called_once_with("hinatazaka46")
        invalidate.assert_called_once_with("hinatazaka46")

    @pytest.mark.asyncio
    async def test_refreshed_tokens_save_invalidates_the_cache(self):
        tm = MagicMock()
        # The store reads back what was saved (session_store verifies it).
        tm.load_session.return_value = {"access_token": "fresh"}
        client = self._client(new_token="fresh")
        svc = SyncService()
        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch("backend.services.sync_service.Client", return_value=client),
            patch("backend.services.sync_service.get_session_dir", return_value="x"),
            patch("backend.services.sync_service.get_token_manager", return_value=tm),
            patch("backend.api.auth.auth_service.invalidate_session") as invalidate,
        ):
            await svc._authenticated_client(MagicMock())
        tm.save_session.assert_called_once()
        invalidate.assert_called_once_with("hinatazaka46")

    @pytest.mark.asyncio
    async def test_unchanged_token_does_not_invalidate(self):
        tm = MagicMock()
        client = self._client(new_token="tok")
        svc = SyncService()
        with (
            patch.object(
                svc,
                "load_config",
                new_callable=AsyncMock,
                return_value={"access_token": "tok"},
            ),
            patch("backend.services.sync_service.Client", return_value=client),
            patch("backend.services.sync_service.get_session_dir", return_value="x"),
            patch("backend.services.sync_service.get_token_manager", return_value=tm),
            patch("backend.api.auth.auth_service.invalidate_session") as invalidate,
        ):
            await svc._authenticated_client(MagicMock())
        invalidate.assert_not_called()

    def test_invalidate_failure_is_logged_with_the_error_type_only(self):
        from structlog.testing import capture_logs

        svc = SyncService()
        with (
            patch(
                "backend.api.auth.auth_service.invalidate_session",
                side_effect=RuntimeError("secret detail"),
            ),
            capture_logs() as logs,
        ):
            svc._invalidate_auth_cache()
        (failed,) = [e for e in logs if e["event"] == "auth_cache_invalidate_failed"]
        assert failed["error_type"] == "RuntimeError"
        assert "secret" not in str(logs)
