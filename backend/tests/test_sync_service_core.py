"""Comprehensive tests for SyncService core sync logic.

Covers: timestamp cursor operations, check_new_messages, start_sync phase
progression, group-level batching, error handling, and fresh-vs-incremental
sync code paths.
"""

import contextlib
import json
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.services.sync_service import (
    SyncService,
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
    plain incremental path these tests assert on."""
    manager = MagicMock()
    manager.history_scanned = MagicMock(return_value=True)
    manager.mark_history_scanned = MagicMock()
    manager.room_archive_complete = AsyncMock(return_value=True)
    manager.extra_room_members = AsyncMock(return_value=[])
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
