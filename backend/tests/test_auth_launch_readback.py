"""The 0.5.0 launch scenario: four expired services renewed at once.

One service's save is followed by a read that returns the session from before
the renewal (transient form), or the store keeps the old session until it is
written again (persistent form). ``get_status()`` must report all four
authenticated either way, start no cooldown and log no
``session_renew_still_expired``; a later ``renew_expired`` must find the
renewed token and not refresh a second time.
"""

from unittest.mock import AsyncMock, patch

import pytest
from structlog.testing import capture_logs

from backend.services import session_alert, session_store
from backend.services.auth_service import AuthService
from backend.tests.test_session_store import NOW, FakeTM, jwt, stale

SERVICES = ["hinatazaka46", "nogizaka46", "sakurazaka46", "yodel"]
OLD = {s: jwt(NOW - 1800, f"{s}-old") for s in SERVICES}
NEW = {s: jwt(NOW + 3600, f"{s}-new") for s in SERVICES}
AFFECTED = "nogizaka46"


class FakeClient:
    """Stands in for pysaka's Client: a refresh rotates token and cookie in place."""

    refreshes: list[str] = []

    def __init__(self, group, access_token, cookies=None, auth_dir=None, **_):
        self.group = group
        self.access_token = access_token
        self.refresh_token = None
        self.cookies = cookies

    async def refresh_access_token(self, session):
        service = self.group.value
        FakeClient.refreshes.append(service)
        self.access_token = NEW[service]
        self.cookies["session"] = f"{service}-rotated"
        return True


class StaleAfterSaveTM(FakeTM):
    """The first read after ``AFFECTED``'s save returns the previous session."""

    def save_session(self, group, access_token, refresh_token=None, cookies=None):
        before = self.data.get(group, {}).get("access_token")
        super().save_session(group, access_token, refresh_token, cookies)
        if group == AFFECTED and before == OLD[AFFECTED] and not self.reads.get(group):
            self.reads[group] = [stale(OLD[AFFECTED])]


@pytest.fixture
def live():
    FakeClient.refreshes = []
    with (
        patch("backend.services.auth_service.is_test_mode", return_value=False),
        patch("backend.services.auth_service.Client", FakeClient),
        patch.object(
            session_alert,
            "_load_settings",
            AsyncMock(return_value={"notifications_enabled": True, "language": "en"}),
        ),
        patch.object(session_alert, "send_login_alert", AsyncMock(return_value=True)),
        patch.object(session_alert.desktop_bridge, "set_tray_alert"),
        patch.object(session_alert, "schedule_refresh"),
    ):
        yield


def _seed(tm: FakeTM) -> FakeTM:
    for s in SERVICES:
        tm.put(s, OLD[s], cookies={"session": f"{s}-cookie"})
    return tm


async def _launch(tm: FakeTM):
    svc = AuthService()
    with (
        patch("backend.services.auth_service.get_token_manager", return_value=tm),
        capture_logs() as logs,
    ):
        status = await svc.get_status()
    return svc, status, logs


def _assert_all_renewed(status, logs):
    for s in SERVICES:
        entry = status["services"][s]
        assert entry["authenticated"] is True, (s, entry)
        assert entry.get("token_expired") is None
        assert session_alert.renew_block_reason(s) is None, s
    assert not [e for e in logs if e["event"] == "session_renew_still_expired"]
    assert sorted(FakeClient.refreshes) == sorted(SERVICES)


@pytest.mark.asyncio
async def test_transient_stale_read_after_save_still_reports_authenticated(live):
    tm = _seed(StaleAfterSaveTM())
    svc, status, logs = await _launch(tm)
    _assert_all_renewed(status, logs)
    assert status["services"][AFFECTED]["expires_at"] == int(NOW + 3600)


@pytest.mark.asyncio
async def test_lost_write_is_healed_and_not_refreshed_again(live):
    tm = _seed(FakeTM())
    tm.drop_saves[AFFECTED] = 1  # the store keeps the old session until rewritten
    svc, status, logs = await _launch(tm)
    _assert_all_renewed(status, logs)
    assert tm.data[AFFECTED]["access_token"] == NEW[AFFECTED]
    with patch("backend.services.auth_service.get_token_manager", return_value=tm):
        outcome = await svc.renew_expired(AFFECTED)
    assert outcome == "not_expired"
    assert FakeClient.refreshes.count(AFFECTED) == 1


@pytest.mark.asyncio
async def test_write_lost_twice_is_corrected_by_the_status_read(live):
    """The read-back retry does not heal it; ``load`` corrects the status read."""
    tm = _seed(FakeTM())
    tm.drop_saves[AFFECTED] = 2
    svc, status, logs = await _launch(tm)
    _assert_all_renewed(status, logs)
    readbacks = [
        e
        for e in logs
        if e["event"] == "credential_readback" and e["service"] == AFFECTED
    ]
    assert [e["log_level"] for e in readbacks[:2]] == ["warning", "error"]
    (stale_event,) = [
        e
        for e in logs
        if e["event"] == "credential_store_stale" and e["service"] == AFFECTED
    ]
    assert stale_event["read_is"] == "previous"
    assert tm.data[AFFECTED]["access_token"] == NEW[AFFECTED]  # written back
    with patch("backend.services.auth_service.get_token_manager", return_value=tm):
        assert await svc.renew_expired(AFFECTED) == "not_expired"
    assert FakeClient.refreshes.count(AFFECTED) == 1


@pytest.mark.asyncio
async def test_renewed_session_that_reads_expired_keeps_the_cooldown(live):
    """Clock skew: the renewed token itself is expired; cooldown + warning stay."""
    skewed = jwt(NOW - 5, "skewed")
    tm = _seed(FakeTM())

    async def refresh(self, session):
        FakeClient.refreshes.append(self.group.value)
        self.access_token = skewed
        return True

    svc = AuthService()
    with (
        patch.object(FakeClient, "refresh_access_token", refresh),
        patch("backend.services.auth_service.get_token_manager", return_value=tm),
        capture_logs() as logs,
    ):
        status = await svc.get_status(AFFECTED)
    assert status["token_expired"] is True
    assert session_alert.renew_block_reason(AFFECTED) == "cooldown"
    (warning,) = [e for e in logs if e["event"] == "session_renew_still_expired"]
    assert warning["expires_at"] == int(NOW - 5)


@pytest.mark.parametrize("invalidate_all", [False, True])
def test_a_read_from_before_a_save_does_not_fill_the_cache(invalidate_all):
    """A status read that read the store before a save must not cache the old session."""
    import threading

    from backend.services import auth_service as auth_mod
    from backend.services import session_store

    service = AFFECTED
    tm = _seed(FakeTM())
    svc = AuthService()
    read_done = threading.Event()
    saved = threading.Event()
    real_load = session_store.load

    def slow_load(name, *, tm=None):
        value = real_load(name, tm=tm)
        read_done.set()
        assert saved.wait(timeout=5)
        return value

    def renew_elsewhere():
        assert read_done.wait(timeout=5)
        session_store.save(service, NEW[service], None, {"session": "c"}, tm=tm)
        svc._invalidate_session_cache(None if invalidate_all else service)
        saved.set()

    with (
        patch("backend.services.auth_service.get_token_manager", return_value=tm),
        patch.object(auth_mod.session_store, "load", slow_load),
    ):
        other = threading.Thread(target=renew_elsewhere)
        other.start()
        first = svc._load_session_cached(service)
        other.join()
    assert (
        first is not None and first["access_token"] == OLD[service]
    )  # returned anyway
    assert service not in svc._session_cache
    with patch("backend.services.auth_service.get_token_manager", return_value=tm):
        again = svc._load_session_cached(service)
    assert again is not None and again["access_token"] == NEW[service]


class _PoppedBetween(dict):
    """A cache whose entry is popped between the membership test and the
    lookup (an invalidate in another thread): ``in`` says yes, ``[]`` raises."""

    def __contains__(self, key):
        return True

    def __getitem__(self, key):
        raise KeyError(key)


def test_a_pop_between_check_and_lookup_reads_the_store():
    """The warm path is one lookup: an entry popped by another thread's
    invalidate is a miss (the store is read), never a ``KeyError``."""
    service = AFFECTED
    tm = _seed(FakeTM())
    svc = AuthService()
    svc._session_cache = _PoppedBetween()
    with patch("backend.services.auth_service.get_token_manager", return_value=tm):
        session = svc._load_session_cached(service)
    assert session is not None and session["access_token"] == OLD[service]


def test_a_cached_missing_session_is_served_from_the_cache():
    """A cached ``None`` (no stored session) is a warm answer, not a miss."""
    svc = AuthService()
    svc._session_cache[AFFECTED] = None
    with patch.object(
        session_store,
        "load",
        side_effect=AssertionError("the store must not be read"),
    ):
        assert svc._load_session_cached(AFFECTED) is None
