"""backend.services.session_store: one serialised, verified session store.

The fake token manager below stands in for pysaka's ``TokenManager``: it
keeps sessions in a dict and can be scripted to return a stale value on a
read, or to drop a write, the two forms seen at launch in 0.5.0.
"""

import base64
import copy
import hashlib
import json
import threading
import time
from typing import Any, Callable, Optional

import pytest
from pysaka.credentials import CredentialStoreError
from structlog.testing import capture_logs

from backend.services import session_store

H = "hinatazaka46"
N = "nogizaka46"
S = "sakurazaka46"
Y = "yodel"


def _b64(obj: dict) -> str:
    raw = json.dumps(obj).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def jwt(exp: float, tag: str) -> str:
    """A token whose payload carries ``exp`` (pysaka parses it unverified)."""
    return f"{_b64({'alg': 'none'})}.{_b64({'exp': int(exp), 'jti': tag})}.sig"


NOW = time.time()
OLD = jwt(NOW - 1800, "old")
NEW = jwt(NOW + 3600, "new")
NEWER = jwt(NOW + 7200, "newer")


def fp(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()[:8]


class FakeTM:
    """In-memory TokenManager. ``reads[group]`` scripts the next load results;
    ``drop_saves[group]`` counts writes to ignore (a lost write);
    ``trouble[group]`` is the reason the store has for not reading an entry:
    ``load_session`` then answers None and the strict calls raise, like pysaka."""

    def __init__(self) -> None:
        self.data: dict[str, dict[str, Any]] = {}
        self.reads: dict[str, list[Callable[[], Optional[dict]]]] = {}
        self.drop_saves: dict[str, int] = {}
        self.saves: list[str] = []
        self.loads: list[str] = []
        self.deletes: list[str] = []
        self.trouble: dict[str, str] = {}

    def save_session(self, group, access_token, refresh_token=None, cookies=None):
        self.saves.append(group)
        if self.drop_saves.get(group, 0) > 0:
            self.drop_saves[group] -= 1
            return
        self.data[group] = copy.deepcopy(
            {
                "access_token": access_token,
                "refresh_token": refresh_token,
                "cookies": cookies,
            }
        )

    def load_session(self, group):
        self.loads.append(group)
        scripted = self.reads.get(group)
        if scripted:
            return scripted.pop(0)()
        if group in self.trouble:
            return None
        return copy.deepcopy(self.data.get(group))

    def load_session_strict(self, group):
        if group in self.trouble:
            raise CredentialStoreError(self.trouble[group], "StoreError")
        return copy.deepcopy(self.data.get(group))

    def delete_session(self, group):
        self.deletes.append(group)
        self.data.pop(group, None)

    def delete_session_strict(self, group):
        self.deletes.append(group)
        if group in self.trouble:
            raise CredentialStoreError(self.trouble[group], "StoreError")
        return self.data.pop(group, None) is not None

    def put(self, group: str, token: str, cookies: Optional[dict] = None) -> None:
        """Seed the store as if another program wrote it."""
        self.data[group] = {
            "access_token": token,
            "refresh_token": None,
            "cookies": cookies if cookies is not None else {"session": "c"},
        }


def stale(token: str) -> Callable[[], dict]:
    return lambda: {
        "access_token": token,
        "refresh_token": None,
        "cookies": {"session": "c"},
    }


@pytest.fixture
def tm() -> FakeTM:
    return FakeTM()


def _events(logs, name):
    return [e for e in logs if e["event"] == name]


# --- save and read-back -----------------------------------------------------


def test_clean_save_reads_back_once_and_logs_debug(tm):
    with capture_logs() as logs:
        session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    assert tm.saves == [H]
    assert tm.loads == [H]
    (event,) = _events(logs, "credential_readback")
    assert event["log_level"] == "debug"
    assert event["match"] is True
    assert event["attempt"] == 1
    assert event["fp_saved"] == fp(NEW)


def test_readback_mismatch_once_is_healed_by_a_second_save(tm):
    tm.put(H, OLD)
    tm.drop_saves[H] = 1
    with capture_logs() as logs:
        session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    assert tm.saves == [H, H]
    assert tm.data[H]["access_token"] == NEW
    first, second = _events(logs, "credential_readback")
    assert first["log_level"] == "warning"
    assert first["match"] is False and first["attempt"] == 1
    assert first["fp_read"] == fp(OLD)
    assert second["match"] is True and second["attempt"] == 2
    assert second["log_level"] == "info"


def test_readback_mismatch_twice_logs_error_and_memory_wins(tm):
    tm.put(H, OLD)
    tm.drop_saves[H] = 2
    with capture_logs() as logs:
        session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    assert tm.saves == [H, H]
    events = _events(logs, "credential_readback")
    assert [e["log_level"] for e in events] == ["warning", "error"]
    assert events[-1]["match"] is False
    # The store still holds the old token; the remembered session is the truth.
    loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW


def test_save_failure_propagates(tm):
    def boom(*a, **k):
        raise OSError("store unavailable")

    tm.save_session = boom  # type: ignore[method-assign]
    with pytest.raises(OSError):
        session_store.save(H, NEW, tm=tm, login=True)
    with pytest.raises(OSError):  # nothing to keep: no access token
        session_store.save(H, None, tm=tm)


# --- load corrections -------------------------------------------------------


def test_load_without_memory_returns_the_read(tm):
    tm.put(H, OLD)
    loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == OLD


def test_stale_read_is_corrected_and_written_back(tm):
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    tm.reads[H] = [stale(OLD)]
    with capture_logs() as logs:
        loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW
    (event,) = _events(logs, "credential_store_stale")
    assert event["log_level"] == "warning"
    assert event["fp_read"] == fp(OLD)
    assert event["fp_saved"] == fp(NEW)
    assert "seconds_since_save" in event
    # Written back once, with its read-back.
    assert tm.saves == [H, H]
    assert tm.data[H]["access_token"] == NEW
    assert _events(logs, "credential_readback")[-1]["match"] is True


def test_newer_token_from_elsewhere_is_adopted(tm):
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    tm.put(H, NEWER)
    with capture_logs() as logs:
        loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEWER
    assert tm.saves == [H]  # never written back over a newer store
    assert _events(logs, "credential_store_adopted")
    # Remembered now: a later stale read of NEW is corrected to NEWER.
    tm.reads[H] = [stale(NEW)]
    again = session_store.load(H, tm=tm)
    assert again is not None and again["access_token"] == NEWER


def test_same_expiry_other_token_is_adopted(tm):
    same_exp = jwt(NOW + 3600, "other")
    session_store.save(H, NEW, tm=tm)
    tm.put(H, same_exp)
    loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == same_exp
    assert tm.saves == [H]


def test_missing_read_is_not_resurrected(tm):
    session_store.save(H, NEW, tm=tm)
    tm.data.pop(H)
    with capture_logs() as logs:
        assert session_store.load(H, tm=tm) is None
    (event,) = _events(logs, "credential_store_missing")
    assert event["log_level"] == "info"
    assert tm.saves == [H]  # nothing written back
    # Forgotten: a later stale read is returned as is.
    tm.put(H, OLD)
    loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == OLD


@pytest.mark.parametrize("side", ["read", "remembered"])
def test_unparseable_expiry_is_left_alone(tm, side):
    if side == "remembered":
        session_store.save(H, "opaque-token", tm=tm)
        tm.put(H, OLD)
        expected = OLD
    else:
        session_store.save(H, NEW, tm=tm)
        tm.put(H, "opaque-token")
        expected = "opaque-token"
    with capture_logs() as logs:
        loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == expected
    assert tm.saves == [H]
    (event,) = _events(logs, "credential_store_differs")
    assert event["reason"] == "unparseable_expiry"


def test_returned_dicts_are_copies(tm):
    cookies = {"session": "c"}
    session_store.save(H, NEW, None, cookies, tm=tm)
    cookies["session"] = "changed-by-caller"
    tm.reads[H] = [stale(OLD)]
    first = session_store.load(H, tm=tm)
    assert first is not None
    assert first["cookies"] == {"session": "c"}
    first["cookies"]["session"] = "mutated"  # pysaka's Client does this
    first["access_token"] = "mutated"
    tm.reads[H] = [stale(OLD)]
    second = session_store.load(H, tm=tm)
    assert second is not None
    assert second["access_token"] == NEW
    assert second["cookies"] == {"session": "c"}


def test_delete_forgets(tm):
    session_store.save(H, NEW, tm=tm)
    session_store.delete(H, tm=tm)
    assert tm.deletes == [H]
    tm.put(H, OLD)
    loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == OLD


# --- read_is ----------------------------------------------------------------


def test_read_is_previous(tm):
    tm.put(H, OLD)
    session_store.load(H, tm=tm)  # the process holds OLD
    tm.drop_saves[H] = 2
    with capture_logs() as logs:
        session_store.save(H, NEW, tm=tm)
    first = _events(logs, "credential_readback")[0]
    assert first["read_is"] == "previous"


def test_read_is_other_service(tm):
    other = jwt(NOW + 3500, "other-service")
    session_store.save(S, other, tm=tm)
    tm.put(H, OLD)
    session_store.load(H, tm=tm)
    tm.reads[H] = [stale(other)]
    with capture_logs() as logs:
        session_store.save(H, NEW, tm=tm)
    first = _events(logs, "credential_readback")[0]
    assert first["read_is"] == "other_service"


def test_read_is_other_service_previous_token(tm):
    """The value another service held before its own save counts too."""
    other_old = jwt(NOW - 900, "other-old")
    tm.put(S, other_old)
    session_store.load(S, tm=tm)
    session_store.save(S, jwt(NOW + 3500, "other-new"), tm=tm)
    session_store.save(H, NEW, tm=tm)
    tm.reads[H] = [stale(other_old)]
    with capture_logs() as logs:
        session_store.load(H, tm=tm)
    (event,) = _events(logs, "credential_store_stale")
    assert event["read_is"] == "other_service"


def test_read_is_unknown(tm):
    session_store.save(H, NEW, tm=tm)
    tm.reads[H] = [stale(jwt(NOW - 60, "never-seen"))]
    with capture_logs() as logs:
        session_store.load(H, tm=tm)
    (event,) = _events(logs, "credential_store_stale")
    assert event["read_is"] == "unknown"


def test_stale_read_of_own_previous_is_previous(tm):
    tm.put(H, OLD)
    session_store.load(H, tm=tm)
    session_store.save(H, NEW, tm=tm)
    tm.reads[H] = [stale(OLD)]
    with capture_logs() as logs:
        session_store.load(H, tm=tm)
    (event,) = _events(logs, "credential_store_stale")
    assert event["read_is"] == "previous"
    assert event["read_exp"] < event["remembered_exp"]


# --- breadcrumbs carry no secret -------------------------------------------

ALLOWED_FIELDS = {
    "event",
    "log_level",
    "service",
    "attempt",
    "match",
    "saved_exp",
    "read_exp",
    "remembered_exp",
    "seconds_since_save",
    "seconds_since_adopt",
    "has_cookies",
    "fp_saved",
    "fp_read",
    "read_is",
    "reason",
    "error_type",
    "failures",
    "count",
}


def test_no_secret_in_any_logged_field(tm):
    secret_cookie = "cookie-value-must-not-leak"
    tokens = [OLD, NEW, NEWER, "opaque-token"]
    with capture_logs() as logs:
        tm.put(H, OLD, cookies={"session": secret_cookie})
        session_store.load(H, tm=tm)
        tm.drop_saves[H] = 2
        session_store.save(H, NEW, None, {"session": secret_cookie}, tm=tm)
        tm.reads[H] = [stale(OLD)]
        session_store.load(H, tm=tm)
        tm.put(H, NEWER, cookies={"session": secret_cookie})
        session_store.load(H, tm=tm)
        tm.put(H, "opaque-token")
        session_store.load(H, tm=tm)
        tm.data.pop(H)
        session_store.load(H, tm=tm)
        session_store.delete(H, tm=tm)
    store_events = [e for e in logs if e["event"].startswith("credential_")]
    assert {e["event"] for e in store_events} >= {
        "credential_readback",
        "credential_store_stale",
        "credential_store_adopted",
        "credential_store_differs",
        "credential_store_missing",
    }
    for event in store_events:
        assert set(event) <= ALLOWED_FIELDS, set(event) - ALLOWED_FIELDS
        for value in event.values():
            text = str(value)
            assert secret_cookie not in text
            for token in tokens:
                assert token not in text


# --- concurrency ------------------------------------------------------------


class OverlapDetectingTM(FakeTM):
    """Fails the test if two store calls ever overlap (the lock is missing)."""

    def __init__(self) -> None:
        super().__init__()
        self._active = 0
        self._guard = threading.Lock()
        self.overlaps = 0

    def _enter(self):
        with self._guard:
            self._active += 1
            if self._active > 1:
                self.overlaps += 1
        time.sleep(0.0005)  # widen the window (worker threads, not async code)

    def _leave(self):
        with self._guard:
            self._active -= 1

    def save_session(self, *a, **k):
        self._enter()
        try:
            super().save_session(*a, **k)
        finally:
            self._leave()

    def load_session(self, group):
        self._enter()
        try:
            return super().load_session(group)
        finally:
            self._leave()

    def load_session_strict(self, group):
        self._enter()
        try:
            return super().load_session_strict(group)
        finally:
            self._leave()


def test_eight_threads_four_services_end_consistent():
    tm = OverlapDetectingTM()
    services = [H, N, S, Y]
    final: dict[str, str] = {}
    errors: list[BaseException] = []

    def worker(index: int) -> None:
        service = services[index % 4]
        try:
            for round_ in range(15):
                token = jwt(NOW + 3600 + round_, f"{service}-{index}-{round_}")
                if index < 4:
                    session_store.save(service, token, None, {"session": "c"}, tm=tm)
                    final[service] = token
                loaded = session_store.load(service, tm=tm)
                assert loaded is None or loaded["access_token"].count(".") == 2
        except BaseException as e:  # pragma: no cover - surfaced below
            errors.append(e)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert tm.overlaps == 0
    for service in services:
        loaded = session_store.load(service, tm=tm)
        assert loaded is not None
        assert loaded["access_token"] == final[service]
        assert tm.data[service]["access_token"] == final[service]


def test_credential_lock_is_the_store_lock(tm):
    """Other credential-store callers (the translation key) share the lock."""
    with session_store.credential_lock():
        acquired = session_store._LOCK.acquire(blocking=False)
    assert acquired is False


def test_translation_key_store_calls_hold_the_store_lock():
    from unittest.mock import MagicMock, patch

    from backend.api import translation

    held: list[bool] = []
    store = MagicMock()

    def record(*_a, **_k):
        held.append(session_store._LOCK.locked())
        return {"api_key": "k"}  # no provider recorded: a read, then a write

    store.load.side_effect = record
    store.save.side_effect = record
    store.delete.side_effect = record
    manager = MagicMock(store=store)
    with (
        patch.object(translation, "get_token_manager", return_value=manager),
        patch.object(translation, "_invalidate_key_status_cache"),
    ):
        translation._save_api_key("k", "gemini")
        translation._load_api_key()
        translation._stored_key_provider("gemini")
        translation._delete_api_key()
    assert held == [True] * 5
    assert not session_store._LOCK.locked()


def test_load_error_propagates_and_keeps_memory(tm):
    session_store.save(H, NEW, tm=tm)

    def boom(group):
        raise RuntimeError("store unavailable")

    real_load = tm.load_session
    tm.load_session = boom  # type: ignore[method-assign]
    with pytest.raises(RuntimeError):
        session_store.load(H, tm=tm)
    tm.load_session = real_load  # type: ignore[method-assign]
    tm.reads[H] = [stale(OLD)]
    loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW


def test_readback_error_does_not_fail_the_save(tm):
    calls = {"n": 0}
    real_load = tm.load_session

    def flaky(group):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("read-back failed")
        return real_load(group)

    tm.load_session = flaky  # type: ignore[method-assign]
    with capture_logs() as logs:
        session_store.save(H, NEW, tm=tm)
    assert _events(logs, "credential_readback_failed")[0]["reason"] == "RuntimeError"
    assert [e["attempt"] for e in _events(logs, "credential_readback")] == [1, 2]
    assert tm.saves == [H, H]


# --- a store write that fails -------------------------------------------------


class FailingSaves(FakeTM):
    """``fail_on`` lists the 1-based save calls that raise."""

    def __init__(self, fail_on: tuple[int, ...]) -> None:
        super().__init__()
        self.fail_on = fail_on
        self.save_calls = 0

    def save_session(self, group, access_token, refresh_token=None, cookies=None):
        self.save_calls += 1
        if self.save_calls in self.fail_on:
            raise OSError("store write failed")
        super().save_session(group, access_token, refresh_token, cookies)


def _assert_no_secret(events):
    for event in events:
        assert set(event) <= ALLOWED_FIELDS, set(event) - ALLOWED_FIELDS
        for value in event.values():
            for token in (OLD, NEW, NEWER):
                assert token not in str(value)


def test_failing_writeback_during_stale_correction_returns_the_remembered_session():
    tm = FailingSaves(fail_on=(2,))  # save 1 = the renewal, save 2 = the write-back
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    tm.reads[H] = [stale(OLD)]
    with capture_logs() as logs:
        loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW
    (event,) = _events(logs, "credential_writeback_failed")
    assert event["log_level"] == "warning"
    assert event["service"] == H and event["error_type"] == "OSError"
    _assert_no_secret(logs)
    # Still remembered: the next stale read is corrected again.
    tm.reads[H] = [stale(OLD)]
    again = session_store.load(H, tm=tm)
    assert again is not None and again["access_token"] == NEW


def test_failing_retry_write_does_not_fail_the_save():
    tm = FailingSaves(fail_on=(2,))  # save 1 is lost, save 2 (the retry) raises
    tm.put(H, OLD)
    tm.drop_saves[H] = 1
    with capture_logs() as logs:
        session_store.save(H, NEW, None, {"session": "c"}, tm=tm)  # returns normally
    (event,) = _events(logs, "credential_retry_write_failed")
    assert event["log_level"] == "warning"
    assert event["service"] == H and event["error_type"] == "OSError"
    _assert_no_secret(logs)
    loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW


def test_failing_first_write_propagates_and_remembers_nothing_new():
    tm = FailingSaves(fail_on=(2,))
    session_store.save(H, NEW, tm=tm)
    with pytest.raises(OSError):
        session_store.save(H, NEWER, tm=tm, login=True)
    # The remembered session is still the earlier save: a read of it is not "stale".
    assert tm.data[H]["access_token"] == NEW
    with capture_logs() as logs:
        loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == NEW
    assert not [e for e in logs if e["event"].startswith("credential_store_")]


# --- the token this process replaced ------------------------------------------


@pytest.mark.parametrize("delta", [0, 600])
def test_read_of_the_replaced_token_is_stale_whatever_its_expiry(tm, delta):
    """A renewal that does not extend the expiry still wins over the token it replaced."""
    replaced = jwt(NOW + 3600 + delta, "replaced")
    renewed = jwt(NOW + 3600, "renewed")
    tm.put(H, replaced)
    session_store.load(H, tm=tm)  # the process holds the token it will replace
    session_store.save(H, renewed, None, {"session": "c"}, tm=tm)
    tm.reads[H] = [stale(replaced)]
    with capture_logs() as logs:
        loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == renewed
    (event,) = _events(logs, "credential_store_stale")
    assert event["read_is"] == "previous"
    assert event["read_exp"] >= event["remembered_exp"]
    assert tm.data[H]["access_token"] == renewed  # written back
    assert not _events(logs, "credential_store_adopted")


def test_unknown_token_with_equal_expiry_is_still_adopted(tm):
    renewed = jwt(NOW + 3600, "renewed")
    elsewhere = jwt(NOW + 3600, "elsewhere")
    tm.put(H, jwt(NOW - 60, "replaced"))
    session_store.load(H, tm=tm)
    session_store.save(H, renewed, tm=tm)
    tm.put(H, elsewhere)
    with capture_logs() as logs:
        loaded = session_store.load(H, tm=tm)
    assert loaded is not None and loaded["access_token"] == elsewhere
    assert _events(logs, "credential_store_adopted")


def test_breadcrumb_after_an_adopted_read_says_time_since_adopting(tm):
    session_store.save(H, NEW, tm=tm)
    tm.put(H, NEWER)
    session_store.load(H, tm=tm)  # adopted, not saved by this process
    tm.reads[H] = [stale(OLD)]
    with capture_logs() as logs:
        session_store.load(H, tm=tm)
    (event,) = _events(logs, "credential_store_stale")
    assert "seconds_since_adopt" in event
    assert "seconds_since_save" not in event


def test_translation_key_read_modify_write_holds_the_lock_once():
    import contextlib
    from unittest.mock import MagicMock, patch

    from backend.api import translation

    entries: list[str] = []

    @contextlib.contextmanager
    def counting_lock():
        entries.append("enter")
        with session_store.credential_lock():
            yield

    store = MagicMock()
    store.load.return_value = {"api_key": "k"}  # no provider recorded yet
    manager = MagicMock(store=store)
    with (
        patch.object(translation, "get_token_manager", return_value=manager),
        patch.object(translation, "credential_lock", counting_lock),
    ):
        assert translation._stored_key_provider("gemini") == "gemini"
    store.save.assert_called_once()
    assert entries == ["enter"]


# --- a store write that keeps failing ----------------------------------------


class AlwaysFailingWrites(FakeTM):
    """Every save raises while ``failing`` is set."""

    def __init__(self) -> None:
        super().__init__()
        self.failing = False

    def save_session(self, group, access_token, refresh_token=None, cookies=None):
        if self.failing:
            self.saves.append(group)
            raise OSError("store write failed")
        super().save_session(group, access_token, refresh_token, cookies)


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_a_write_that_keeps_failing_logs_once_per_interval(monkeypatch):
    """Every stale read still tries the write-back, but the warning is logged
    at most once per service per interval, with the failures since the last
    line; the first failure and the first success after it always log."""
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    interval = session_store.WRITE_FAILURE_LOG_INTERVAL_S
    tm = AlwaysFailingWrites()
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)  # the renewal
    tm.failing = True

    def stale_load() -> None:
        tm.reads[H] = [stale(OLD)]
        loaded = session_store.load(H, tm=tm)
        assert loaded is not None and loaded["access_token"] == NEW

    with capture_logs() as logs:
        stale_load()  # the first failure: logged
        for _ in range(5):
            clock.now += 60
            stale_load()  # inside the interval: tried, not logged
        clock.now += interval
        stale_load()  # past the interval: logged with the count
    assert tm.saves.count(H) == 1 + 7  # every load tried the write again
    lines = _events(logs, "credential_writeback_failed")
    assert [e["failures"] for e in lines] == [1, 6]
    assert all(e["log_level"] == "warning" and e["service"] == H for e in lines)
    assert not _events(logs, "credential_write_recovered")
    _assert_no_secret(logs)

    tm.failing = False
    with capture_logs() as logs:
        stale_load()  # the write-back succeeds: always logged
        tm.reads[H] = [stale(OLD)]
        session_store.load(H, tm=tm)  # a clean write again: nothing more
    (recovered,) = _events(logs, "credential_write_recovered")
    assert recovered["log_level"] == "info"
    assert recovered["service"] == H and recovered["failures"] == 7
    assert not _events(logs, "credential_writeback_failed")
    _assert_no_secret(logs)


def test_the_failure_count_is_kept_per_service(monkeypatch):
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    tm = AlwaysFailingWrites()
    for service in (H, N):
        session_store.save(service, NEW, None, {"session": "c"}, tm=tm)
    tm.failing = True
    with capture_logs() as logs:
        for service in (H, N, H, N):
            tm.reads[service] = [stale(OLD)]
            session_store.load(service, tm=tm)
    lines = _events(logs, "credential_writeback_failed")
    assert [(e["service"], e["failures"]) for e in lines] == [(H, 1), (N, 1)]


def test_a_failing_retry_write_is_counted_and_its_recovery_logged(monkeypatch):
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    tm = FailingSaves(fail_on=(2,))  # save 1 is lost, save 2 (the retry) raises
    tm.put(H, OLD)
    tm.drop_saves[H] = 1
    with capture_logs() as logs:
        session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    (line,) = _events(logs, "credential_retry_write_failed")
    assert line["failures"] == 1
    with capture_logs() as logs:
        session_store.save(H, NEWER, None, {"session": "c"}, tm=tm)
    (recovered,) = _events(logs, "credential_write_recovered")
    assert recovered["service"] == H and recovered["failures"] == 1


def test_a_store_that_keeps_reading_stale_warns_once_per_interval(monkeypatch):
    """``credential_store_stale`` shares the rule: the first line, then at most
    one per service per interval with the count since the last line."""
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    interval = session_store.WRITE_FAILURE_LOG_INTERVAL_S
    tm = AlwaysFailingWrites()
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    tm.failing = True
    with capture_logs() as logs:
        for _ in range(6):
            tm.reads[H] = [stale(OLD)]
            session_store.load(H, tm=tm)
            clock.now += 60
        clock.now += interval
        tm.reads[H] = [stale(OLD)]
        session_store.load(H, tm=tm)
    lines = _events(logs, "credential_store_stale")
    assert [e["count"] for e in lines] == [1, 6]
    assert all(e["log_level"] == "warning" and e["service"] == H for e in lines)
    _assert_no_secret(logs)


def test_one_events_line_never_silences_anothers_first_line(monkeypatch):
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    # save 1 is lost, save 2 (its retry) raises, save 3 (a write-back) raises
    tm = FailingSaves(fail_on=(2, 3))
    tm.put(H, OLD)
    tm.drop_saves[H] = 1
    with capture_logs() as logs:
        session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
        clock.now += 60  # well inside the interval
        tm.reads[H] = [stale(OLD)]
        session_store.load(H, tm=tm)  # its write-back fails too
    assert [e["failures"] for e in _events(logs, "credential_retry_write_failed")] == [
        1
    ]
    assert [e["failures"] for e in _events(logs, "credential_writeback_failed")] == [1]


def test_after_a_recovery_each_throttled_event_logs_its_first_line_at_once(
    monkeypatch,
):
    """The recovery line ends the streak: inside the same interval a new
    stale read and a new failed write-back are logged again, each with 1."""
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    tm = AlwaysFailingWrites()
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    with capture_logs() as logs:
        tm.failing = True
        tm.reads[H] = [stale(OLD)]
        session_store.load(H, tm=tm)  # stale, and its write-back fails
        clock.now += 60
        tm.failing = False
        session_store.save(H, NEWER, None, {"session": "c"}, tm=tm)  # recovers
        clock.now += 60  # still well inside the interval
        tm.failing = True
        tm.reads[H] = [stale(NEW)]
        session_store.load(H, tm=tm)
    assert [e["failures"] for e in _events(logs, "credential_write_recovered")] == [1]
    assert [e["count"] for e in _events(logs, "credential_store_stale")] == [1, 1]
    assert [e["failures"] for e in _events(logs, "credential_writeback_failed")] == [
        1,
        1,
    ]
    _assert_no_secret(logs)


# --- held-back stale lines are never lost ---------------------------------------


def _corrected_stale_reads(tm, clock, n):
    """``n`` stale reads of ``H`` a minute apart, each corrected by a write-back
    that succeeds (so no recovery line starts the event afresh)."""
    for _ in range(n):
        tm.reads[H] = [stale(OLD)]
        loaded = session_store.load(H, tm=tm)
        assert loaded is not None and loaded["access_token"] == NEW
        clock.now += 60


@pytest.mark.parametrize("call", ["load", "save", "delete"])
def test_held_back_stale_reads_are_logged_by_the_next_call_after_the_interval(
    monkeypatch, tm, call
):
    """A stale read corrected without a failed write keeps the event throttled;
    when no stale read follows, the next credential-store call of the service
    after the interval logs what was held back, as one line with the count."""
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    interval = session_store.WRITE_FAILURE_LOG_INTERVAL_S
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    with capture_logs() as logs:
        _corrected_stale_reads(tm, clock, 4)  # the first logged, three held back
        session_store.load(H, tm=tm)  # a clean read inside the interval: nothing
        session_store.load(N, tm=tm)  # another service: nothing of H's
    assert [e["count"] for e in _events(logs, "credential_store_stale")] == [1]
    clock.now += interval
    with capture_logs() as logs:
        session_store.load(N, tm=tm)  # another service still logs nothing of H's
        if call == "load":
            session_store.load(H, tm=tm)
        elif call == "save":
            session_store.save(H, NEWER, None, {"session": "c"}, tm=tm)
        else:
            session_store.delete(H, tm=tm)
        session_store.load(H, tm=tm)  # written once
    (line,) = _events(logs, "credential_store_stale")
    assert line["service"] == H and line["count"] == 3 and line["reason"] == "held"
    assert line["log_level"] == "warning"
    _assert_no_secret(logs)


def test_held_back_stale_reads_ride_on_the_next_stale_line(monkeypatch, tm):
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    interval = session_store.WRITE_FAILURE_LOG_INTERVAL_S
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    with capture_logs() as logs:
        _corrected_stale_reads(tm, clock, 3)
        clock.now += interval
        _corrected_stale_reads(tm, clock, 1)  # due: this one and the two held
    lines = _events(logs, "credential_store_stale")
    assert [(e["count"], e.get("reason")) for e in lines] == [(1, None), (3, None)]


def test_a_recovery_logs_the_stale_reads_it_would_forget(monkeypatch):
    """A recovery starts every event afresh; the stale reads held back until
    then are logged first, inside the interval too."""
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    tm = AlwaysFailingWrites()
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    with capture_logs() as logs:
        tm.failing = True
        for _ in range(3):  # stale, and each write-back fails
            tm.reads[H] = [stale(OLD)]
            session_store.load(H, tm=tm)
            clock.now += 60
        tm.failing = False
        session_store.save(H, NEWER, None, {"session": "c"}, tm=tm)  # recovers
    lines = _events(logs, "credential_store_stale")
    assert [(e["count"], e.get("reason")) for e in lines] == [(1, None), (2, "held")]
    (recovered,) = _events(logs, "credential_write_recovered")
    assert recovered["failures"] == 3
    _assert_no_secret(logs)


def test_a_stale_read_after_the_held_line_still_gets_its_detail_line(monkeypatch, tm):
    """The held line does not restart the interval: a stale read just after
    it is logged with its details (at most two lines per interval)."""
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    interval = session_store.WRITE_FAILURE_LOG_INTERVAL_S
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    _corrected_stale_reads(tm, clock, 3)  # the first logged, two held back
    clock.now += interval
    with capture_logs() as logs:
        session_store.load(H, tm=tm)  # the held line
        clock.now += 1
        _corrected_stale_reads(tm, clock, 1)  # its own line, with details
        _corrected_stale_reads(tm, clock, 1)  # inside the interval: held
    lines = _events(logs, "credential_store_stale")
    assert [(e["count"], e.get("reason")) for e in lines] == [(2, "held"), (1, None)]
    assert "read_exp" in lines[1] and "read_is" in lines[1]
    _assert_no_secret(logs)


def test_a_call_that_raises_still_ends_with_the_held_line(monkeypatch, tm):
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    interval = session_store.WRITE_FAILURE_LOG_INTERVAL_S
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm)
    _corrected_stale_reads(tm, clock, 3)
    clock.now += interval

    def broken():
        raise OSError("store read failed")

    tm.reads[H] = [broken]
    with capture_logs() as logs, pytest.raises(OSError):
        session_store.load(H, tm=tm)
    (line,) = _events(logs, "credential_store_stale")
    assert (line["count"], line["reason"]) == (2, "held")


# --- a renewed session the store refuses --------------------------------------


def _refused_renewal(tm: AlwaysFailingWrites) -> None:
    """The store holds OLD (read by the app); the renewal to NEW is refused."""
    tm.put(H, OLD)
    session_store.load(H, tm=tm)
    tm.failing = True
    session_store.save(H, NEW, None, {"session": "新"}, tm=tm)


def _token(session: Optional[dict]) -> Optional[str]:
    return session["access_token"] if session else None


def test_a_refused_renewal_is_kept_used_and_written_later():
    tm = AlwaysFailingWrites()
    with capture_logs() as logs:
        _refused_renewal(tm)
        for _ in range(3):
            loaded = session_store.load(H, tm=tm)
            assert _token(loaded) == NEW
            assert loaded is not None and loaded["cookies"] == {"session": "新"}
    assert tm.saves == [H] * 4  # the renewal, then once per read
    (kept,) = _events(logs, "credential_save_kept_in_memory")
    assert kept["log_level"] == "warning" and kept["error_type"] == "OSError"
    _assert_no_secret(logs)

    tm.failing = False
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
    assert tm.data[H]["access_token"] == NEW
    (recovered,) = _events(logs, "credential_write_recovered")
    assert recovered["failures"] == 4
    # Stored now: a store that is empty later means signed out, as ever.
    tm.data.pop(H)
    assert session_store.load(H, tm=tm) is None


def test_two_refused_renewals_never_fall_back_to_the_first_token():
    """The store still holds the token from two renewals ago. Its expiry is no
    help here (the service can replace a token early), only its fingerprint."""
    tm = AlwaysFailingWrites()
    tm.put(H, NEWER)
    session_store.load(H, tm=tm)
    tm.failing = True
    for token in (OLD, NEW):
        session_store.save(H, token, tm=tm)
    assert _token(session_store.load(H, tm=tm)) == NEW


def test_a_refused_renewal_outlives_a_store_that_cannot_be_read():
    tm = AlwaysFailingWrites()
    _refused_renewal(tm)
    tm.data.clear()  # pysaka answers None when the entry cannot be read
    assert _token(session_store.load(H, tm=tm)) == NEW

    def boom(group):
        raise RuntimeError("store unavailable")

    tm.load_session = boom  # type: ignore[method-assign]
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
    (line,) = _events(logs, "credential_read_failed")
    assert line["error_type"] == "RuntimeError"


def test_a_refused_renewal_gives_way_to_a_newer_stored_session_and_to_a_delete():
    tm = AlwaysFailingWrites()
    _refused_renewal(tm)
    tm.put(H, NEWER)  # e.g. a new login by the CLI
    assert _token(session_store.load(H, tm=tm)) == NEWER

    tm = AlwaysFailingWrites()
    session_store._reset_for_tests()
    _refused_renewal(tm)
    session_store.delete(H, tm=tm)
    assert session_store.load(H, tm=tm) is None


def test_the_renewals_save_keeps_the_pair_the_store_refused(monkeypatch):
    from types import SimpleNamespace

    from backend.services import auth_service

    tm = AlwaysFailingWrites()
    tm.put(H, OLD)
    tm.failing = True
    monkeypatch.setattr(auth_service, "get_token_manager", lambda: tm)
    svc = auth_service.AuthService()
    svc._load_token_for_renewal(H)
    client = SimpleNamespace(access_token=NEW, refresh_token=None, cookies={"s": "c"})
    assert svc._save_refreshed(H, client) > 0  # type: ignore[arg-type]
    assert svc._get_service_auth_status(H)["authenticated"] is True


def test_a_failed_delete_keeps_the_renewed_session_that_only_memory_holds():
    """The store still answers with the token it replaced; that one is used up."""
    tm = AlwaysFailingWrites()
    _refused_renewal(tm)
    real_delete = tm.delete_session
    tm.delete_session = lambda group: None  # type: ignore[method-assign]
    with capture_logs() as logs:
        session_store.delete(H, tm=tm)
    assert _events(logs, "credential_delete_kept")
    assert _token(session_store.load(H, tm=tm)) == NEW

    tm.delete_session = real_delete  # type: ignore[method-assign]
    session_store.delete(H, tm=tm)
    assert session_store.load(H, tm=tm) is None


def test_a_removed_service_refuses_a_late_renewal_until_the_next_login(tm):
    session_store.save(H, NEW, tm=tm)
    session_store.delete(H, tm=tm)
    session_store.mark_removed(H)
    with capture_logs() as logs:
        session_store.save(H, NEWER, tm=tm)
    (refused,) = _events(logs, "credential_save_refused")
    assert refused["reason"] == "removed"
    _assert_no_secret(logs)
    assert session_store.load(H, tm=tm) is None

    session_store.save(H, NEW, tm=tm, login=True)
    session_store.save(H, NEWER, tm=tm)  # renewals are stored again
    assert _token(session_store.load(H, tm=tm)) == NEWER


def test_a_sign_in_by_another_program_ends_the_removed_mark(tm):
    session_store.mark_removed(H)
    tm.put(H, NEW)
    assert _token(session_store.load(H, tm=tm)) == NEW
    session_store.save(H, NEWER, tm=tm)
    assert _token(session_store.load(H, tm=tm)) == NEWER


# --- "nothing stored" and "could not be read" ----------------------------------


def test_an_unreachable_store_keeps_the_remembered_session(tm):
    session_store.save(H, NEW, tm=tm)
    tm.trouble[H] = "unavailable"
    with capture_logs() as logs:
        for _ in range(3):
            assert _token(session_store.load(H, tm=tm)) == NEW
    (line,) = _events(logs, "credential_store_unavailable")  # throttled
    assert line["log_level"] == "warning" and line["error_type"] == "StoreError"
    assert _events(logs, "credential_store_missing") == []
    _assert_no_secret(logs)

    del tm.trouble[H]
    tm.reads[H] = [stale(OLD)]  # still remembered: a stale read is corrected
    assert _token(session_store.load(H, tm=tm)) == NEW


def test_an_unreachable_store_with_nothing_remembered_raises(tm):
    tm.put(H, NEW)
    tm.trouble[H] = "unavailable"
    with pytest.raises(CredentialStoreError):
        session_store.load(H, tm=tm)
    del tm.trouble[H]
    assert _token(session_store.load(H, tm=tm)) == NEW


def test_a_damaged_entry_reads_as_no_session_and_is_left_in_the_store(tm):
    session_store.save(H, NEW, tm=tm)
    tm.trouble[H] = "unreadable"
    with capture_logs() as logs:
        assert session_store.load(H, tm=tm) is None
        assert session_store.load(H, tm=tm) is None
    (line,) = _events(logs, "credential_store_unreadable")
    assert line["log_level"] == "warning"
    assert H in tm.data and tm.deletes == [] and tm.saves == [H]


def test_a_read_that_failed_only_in_passing_is_answered_by_the_strict_one(tm):
    tm.put(H, NEW)
    tm.reads[H] = [lambda: None]
    assert _token(session_store.load(H, tm=tm)) == NEW


def test_a_confirmed_delete_forgets_the_session(tm):
    session_store.save(H, NEW, tm=tm)
    session_store.delete_confirmed(H, tm=tm)
    assert session_store.load(H, tm=tm) is None
    session_store.delete_confirmed(H, tm=tm)  # nothing stored: gone as well


@pytest.mark.parametrize("reason", ["not_deleted", "unavailable", "unreadable"])
def test_a_delete_that_is_not_confirmed_raises_and_forgets_nothing(tm, reason):
    session_store.save(H, NEW, tm=tm)
    tm.trouble[H] = reason
    with pytest.raises(CredentialStoreError) as caught:
        session_store.delete_confirmed(H, tm=tm)
    assert caught.value.reason == reason
    del tm.trouble[H]
    tm.reads[H] = [stale(OLD)]
    assert _token(session_store.load(H, tm=tm)) == NEW


def test_another_error_of_the_strict_read_is_raised_and_forgets_nothing(
    tm, monkeypatch
):
    """Like an error of the first read: only "out of reach" is answered from memory."""
    session_store.save(H, NEW, tm=tm)
    tm.reads[H] = [lambda: None]
    with monkeypatch.context() as m:
        m.setattr(tm, "load_session_strict", _raise_runtime_error)
        with pytest.raises(RuntimeError):
            session_store.load(H, tm=tm)
    tm.reads[H] = [stale(OLD)]
    assert _token(session_store.load(H, tm=tm)) == NEW


def _raise_runtime_error(*_args, **_kwargs):
    raise RuntimeError("store error")


def test_a_sign_in_is_kept_for_this_run_while_the_store_is_out_of_reach():
    tm = AlwaysFailingWrites()
    tm.failing = True
    tm.trouble[H] = "unavailable"
    with capture_logs() as logs:
        session_store.save(H, NEW, None, {"session": "新"}, tm=tm, login=True)
        assert _token(session_store.load(H, tm=tm)) == NEW
    assert _events(logs, "credential_save_kept_in_memory")
    _assert_no_secret(logs)

    tm.failing = False
    del tm.trouble[H]
    session_store.load(H, tm=tm)
    assert tm.data[H]["access_token"] == NEW  # written once the store is back


def test_a_session_the_store_took_is_not_unwritten(tm):
    assert session_store.is_unwritten(H) is False  # nothing remembered
    session_store.save(H, NEW, tm=tm, login=True)
    assert session_store.is_unwritten(H) is False


def test_a_sign_in_the_store_did_not_take_is_unwritten_until_the_write_back():
    tm = AlwaysFailingWrites()
    tm.failing = True
    tm.trouble[H] = "unavailable"
    session_store.save(H, NEW, None, {"session": "新"}, tm=tm, login=True)
    assert session_store.is_unwritten(H) is True
    assert session_store.is_unwritten(N) is False  # each service has its own answer
    session_store.load(H, tm=tm)  # the write is tried again and refused again
    assert session_store.is_unwritten(H) is True

    tm.failing = False
    del tm.trouble[H]
    session_store.load(H, tm=tm)  # the write-back
    assert tm.data[H]["access_token"] == NEW
    assert session_store.is_unwritten(H) is False


@pytest.mark.parametrize("ending", ["save", "adopt", "delete"])
def test_a_refused_renewal_is_unwritten_until_it_is_replaced_or_forgotten(ending):
    tm = AlwaysFailingWrites()
    _refused_renewal(tm)
    assert session_store.is_unwritten(H) is True
    if ending == "save":
        tm.failing = False
        session_store.save(H, NEWER, tm=tm)  # the next renewal is stored
    elif ending == "adopt":
        tm.put(H, NEWER)  # e.g. a new login by the CLI
        assert _token(session_store.load(H, tm=tm)) == NEWER
    else:
        session_store.delete(H, tm=tm)
    assert session_store.is_unwritten(H) is False


# --- a save the store accepted and never showed back ---------------------------

NEVER_SHOWN_BACK = ["retry_raises", "both_differ"]  # over an older stored sign-in
EMPTY_STORE = "empty_store"


def never_shown_back(ending: str, service: str = H) -> FakeTM:
    """A store that accepts the next save without ever reading it back as written.
    It holds OLD for ``service`` and loses the first write; the retry write raises
    (``retry_raises``) or is lost too (``both_differ``). With ``empty_store`` it
    holds nothing and loses both writes. Later writes are kept."""
    tm = FailingSaves(fail_on=(2,)) if ending == "retry_raises" else FakeTM()
    if ending != EMPTY_STORE:
        tm.put(service, OLD)
    tm.drop_saves[service] = 1 if ending == "retry_raises" else 2
    return tm


def shown_back_late(service: str = H) -> FakeTM:
    """A store that keeps the next save and answers nothing at both of its
    read-backs: every read after them shows what it holds."""
    tm = FakeTM()
    tm.reads[service] = [lambda: None, lambda: None]
    return tm


def _saved_without_confirmation(ending: str) -> FakeTM:
    tm = never_shown_back(ending)
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm, login=True)
    assert tm.data[H]["access_token"] == OLD
    return tm


@pytest.mark.parametrize("ending", NEVER_SHOWN_BACK)
def test_a_save_never_read_back_as_written_is_not_confirmed(ending):
    with capture_logs() as logs:
        _saved_without_confirmation(ending)
    assert session_store.not_stored_reason(H) == "not_confirmed"
    assert session_store.not_stored_reason(N) == "not_held"  # each has its own
    # The store accepted the write, so the session is not unwritten.
    assert session_store.is_unwritten(H) is False
    _assert_no_secret(logs)


def test_what_is_stored_and_what_is_not_are_told_apart(tm):
    assert session_store.not_stored_reason(H) == "not_held"  # nothing remembered
    session_store.save(H, NEW, tm=tm, login=True)
    assert session_store.not_stored_reason(H) is None  # read back as written

    away = AlwaysFailingWrites()
    away.failing = True
    away.trouble[S] = "unavailable"
    session_store.save(S, NEW, tm=away, login=True)
    assert session_store.not_stored_reason(S) == "not_written"


@pytest.mark.parametrize("gone", ["delete", "delete_confirmed", "empty_store"])
def test_a_stored_sign_in_that_is_gone_again_is_not_held(tm, gone):
    """Asked after it was forgotten, nothing is known to be stored."""
    session_store.save(H, NEW, tm=tm, login=True)
    assert session_store.not_stored_reason(H) is None
    if gone == "delete":
        session_store.delete(H, tm=tm)
    elif gone == "delete_confirmed":
        session_store.delete_confirmed(H, tm=tm)
    else:
        tm.data.pop(H)  # e.g. a sign-out by the CLI
        assert session_store.load(H, tm=tm) is None
    assert session_store.not_stored_reason(H) == "not_held"


def test_a_first_mismatch_healed_by_the_second_save_is_confirmed(tm):
    tm.put(H, OLD)
    tm.drop_saves[H] = 1
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm, login=True)
    assert tm.data[H]["access_token"] == NEW
    assert session_store.not_stored_reason(H) is None


@pytest.mark.parametrize("ending", NEVER_SHOWN_BACK)
@pytest.mark.parametrize("later", ["renewal", "write_back", "adopt", "delete"])
def test_not_confirmed_ends_with_a_save_that_is_read_back_or_with_the_session(
    ending, later
):
    tm = _saved_without_confirmation(ending)
    if later == "renewal":
        session_store.save(H, NEWER, None, {"session": "c"}, tm=tm)
        assert tm.data[H]["access_token"] == NEWER
    elif later == "write_back":
        # The read of the older token is stale: the remembered one is written back.
        assert _token(session_store.load(H, tm=tm)) == NEW
        assert tm.data[H]["access_token"] == NEW
    elif later == "adopt":
        tm.put(H, NEWER)  # e.g. a new login by the CLI
        assert _token(session_store.load(H, tm=tm)) == NEWER
    else:
        session_store.delete(H, tm=tm)
    gone = later == "delete"
    assert session_store.not_stored_reason(H) == ("not_held" if gone else None)


@pytest.mark.parametrize("ending", NEVER_SHOWN_BACK)
def test_a_later_save_that_is_not_read_back_either_stays_not_confirmed(ending):
    tm = _saved_without_confirmation(ending)
    tm.drop_saves[H] = 2
    session_store.save(H, NEWER, None, {"session": "c"}, tm=tm)
    assert session_store.not_stored_reason(H) == "not_confirmed"
    # A read that shows the token this run holds ends it: the store has it.
    tm.put(H, NEWER)
    assert _token(session_store.load(H, tm=tm)) == NEWER
    assert session_store.not_stored_reason(H) is None


def test_a_load_that_reads_the_same_token_confirms_the_save():
    """The store has shown it: from then on it is a saved session like any other."""
    tm = shown_back_late()
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm, login=True)
    assert tm.data[H]["access_token"] == NEW
    assert session_store.not_stored_reason(H) == "not_confirmed"
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
        assert _token(session_store.load(H, tm=tm)) == NEW
    assert _events(logs, "credential_store_confirmed") == [
        {"event": "credential_store_confirmed", "log_level": "info", "service": H}
    ]
    assert session_store.not_stored_reason(H) is None
    _assert_no_secret(logs)

    # Another program signs out: noticed again, as for any confirmed session.
    tm.data.pop(H)
    with capture_logs() as logs:
        assert session_store.load(H, tm=tm) is None
    assert _events(logs, "credential_store_missing")
    assert _events(logs, "credential_store_missing_kept") == []
    assert session_store.not_stored_reason(H) == "not_held"


def test_a_load_that_reads_another_token_does_not_confirm_the_save():
    """An older token is corrected; the read-back of that write-back decides."""
    tm = _saved_without_confirmation("both_differ")  # the store still holds OLD
    tm.drop_saves[H] = 2  # the write-back is lost as well
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
    assert _events(logs, "credential_store_stale")
    assert _events(logs, "credential_store_confirmed") == []
    assert session_store.not_stored_reason(H) == "not_confirmed"


def test_a_write_back_the_store_accepts_is_not_confirmed_before_its_read_back():
    """``credential_write_recovered`` says a write was accepted, not that it was
    read back: an unwritten sign-in then stops being unwritten and stays unknown."""
    tm = AlwaysFailingWrites()
    tm.failing = True
    tm.trouble[H] = "unavailable"
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm, login=True)
    assert session_store.not_stored_reason(H) == "not_written"

    tm.failing = False
    del tm.trouble[H]
    tm.drop_saves[H] = 2  # accepted and lost, twice
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
    assert _events(logs, "credential_write_recovered")
    assert session_store.is_unwritten(H) is False
    assert session_store.not_stored_reason(H) == "not_confirmed"

    session_store.delete(H, tm=tm)
    assert session_store.not_stored_reason(H) == "not_held"


@pytest.mark.parametrize("ending", [*NEVER_SHOWN_BACK, EMPTY_STORE])
def test_load_keeps_a_save_that_is_not_confirmed_when_nothing_is_stored(ending):
    """The store never showed it back, so its saying nothing is not a sign-out.
    Nothing is written again. Once a save was read back, an empty store is one."""
    tm = never_shown_back(ending)
    session_store.save(H, NEW, None, {"session": "c"}, tm=tm, login=True)
    tm.data.pop(H, None)
    saves = len(tm.saves)
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
        assert _token(session_store.load(H, tm=tm)) == NEW  # its line is throttled
    assert _events(logs, "credential_store_missing") == []
    assert _events(logs, "credential_store_missing_kept") == [
        {
            "event": "credential_store_missing_kept",
            "log_level": "warning",
            "service": H,
            "reason": "not_confirmed",
            "count": 1,
        }
    ]
    assert len(tm.saves) == saves
    assert session_store.not_stored_reason(H) == "not_confirmed"
    _assert_no_secret(logs)

    session_store.save(H, NEWER, None, {"session": "c"}, tm=tm)  # read back as written
    tm.data.pop(H)
    assert session_store.load(H, tm=tm) is None
    assert session_store.not_stored_reason(H) == "not_held"


def test_load_keeps_a_save_that_is_not_confirmed_over_a_damaged_entry():
    """A damaged entry counts as nothing stored (``credential_store_unreadable``)."""
    tm = _saved_without_confirmation("both_differ")
    tm.trouble[H] = "unreadable"
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
    assert _events(logs, "credential_store_unreadable")
    (kept,) = _events(logs, "credential_store_missing_kept")
    assert kept["reason"] == "not_confirmed"
    assert session_store.not_stored_reason(H) == "not_confirmed"


@pytest.mark.parametrize("ending", NEVER_SHOWN_BACK)
def test_load_treats_a_save_that_is_not_confirmed_like_any_other_save(
    ending, monkeypatch
):
    """But for an empty store (the test above). Unlike an unwritten session, it is
    not returned when the read raises."""
    # A read of the older token is stale: written back once, the saved one returned.
    tm = _saved_without_confirmation(ending)
    saves = len(tm.saves)
    with capture_logs() as logs:
        assert _token(session_store.load(H, tm=tm)) == NEW
    assert _events(logs, "credential_store_stale")
    assert len(tm.saves) == saves + 1

    # A store out of reach: the saved one is returned and stays remembered.
    session_store._reset_for_tests()
    tm = _saved_without_confirmation(ending)
    tm.trouble[H] = "unavailable"
    assert _token(session_store.load(H, tm=tm)) == NEW
    del tm.trouble[H]

    # A read that raises is raised.
    with monkeypatch.context() as m:
        m.setattr(tm, "load_session", _raise_runtime_error)
        with pytest.raises(RuntimeError):
            session_store.load(H, tm=tm)
    assert session_store.not_stored_reason(H) == "not_confirmed"  # still remembered


@pytest.mark.parametrize("ending", NEVER_SHOWN_BACK)
def test_delete_forgets_a_save_that_is_not_confirmed(ending, monkeypatch):
    """Also when the store keeps its entry; an unwritten session would be kept."""
    tm = _saved_without_confirmation(ending)
    monkeypatch.setattr(tm, "delete_session", lambda group: None)
    with capture_logs() as logs:
        session_store.delete(H, tm=tm)
    assert _events(logs, "credential_delete_kept") == []
    # Forgotten: what the store holds is returned as it is, and nothing is written.
    saves = len(tm.saves)
    assert _token(session_store.load(H, tm=tm)) == OLD
    assert len(tm.saves) == saves


def test_a_manager_that_cannot_be_made_reads_as_out_of_reach():
    with capture_logs() as logs:
        away = session_store.open_store(_raise_runtime_error)
    (line,) = _events(logs, "credential_store_not_opened")
    assert line["error_type"] == "RuntimeError"
    for call in (session_store.load, session_store.delete_confirmed):
        with pytest.raises(CredentialStoreError) as caught:
            call(H, tm=away)
        assert caught.value.reason == "unavailable"


def test_a_manager_that_can_be_made_is_passed_on(tm):
    with capture_logs() as logs:
        assert session_store.open_store(lambda: tm) is tm
    assert logs == []


def _assert_stand_in(manager) -> None:
    with pytest.raises(CredentialStoreError) as caught:
        manager.load_session_strict(H)
    assert caught.value.reason == "unavailable"


def test_a_store_that_keeps_failing_to_open_logs_once_per_interval(monkeypatch):
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    interval = session_store.WRITE_FAILURE_LOG_INTERVAL_S
    with capture_logs() as logs:
        _assert_stand_in(session_store.open_store(_raise_runtime_error))  # logged
        for _ in range(5):
            clock.now += 60
            _assert_stand_in(session_store.open_store(_raise_runtime_error))
        assert len(_events(logs, "credential_store_not_opened")) == 1
        clock.now += interval
        _assert_stand_in(session_store.open_store(_raise_runtime_error))  # due
    lines = _events(logs, "credential_store_not_opened")
    assert [e["count"] for e in lines] == [1, 6]
    assert all(
        e["log_level"] == "warning" and e["error_type"] == "RuntimeError" for e in lines
    )
    assert len(logs) == 2

    with capture_logs() as logs:  # the second line started a new interval
        for _ in range(3):
            clock.now += 60
            session_store.open_store(_raise_runtime_error)
        clock.now += interval - 181
        session_store.open_store(_raise_runtime_error)  # one second early
        assert logs == []
        clock.now += 1
        session_store.open_store(_raise_runtime_error)  # due
    (line,) = logs
    assert line["event"] == "credential_store_not_opened" and line["count"] == 5


@pytest.mark.parametrize("held_back", [0, 3])
def test_a_store_that_opens_again_is_logged_and_the_next_failure_at_once(
    monkeypatch, tm, held_back
):
    clock = FakeClock()
    monkeypatch.setattr(session_store, "_clock", clock)
    for _ in range(1 + held_back):  # the first is logged, the others held back
        session_store.open_store(_raise_runtime_error)
    with capture_logs() as logs:
        assert session_store.open_store(lambda: tm) is tm
        assert session_store.open_store(lambda: tm) is tm  # written once
    (line,) = logs
    assert line["event"] == "credential_store_opened_again"
    assert line["log_level"] == "info" and line["count"] == held_back
    with capture_logs() as logs:  # still inside the interval
        _assert_stand_in(session_store.open_store(_raise_runtime_error))
    (line,) = _events(logs, "credential_store_not_opened")
    assert line["count"] == 1


def test_a_failing_open_does_not_wait_for_the_store_lock():
    """``open_store`` is called on the event loop, and another thread can hold
    the store lock for long during a store call."""
    opened: list[Any] = []
    worker = threading.Thread(
        target=lambda: opened.append(session_store.open_store(_raise_runtime_error)),
        daemon=True,
    )
    with capture_logs() as logs:
        session_store._LOCK.acquire()
        try:
            worker.start()
            worker.join(timeout=5)
            finished = not worker.is_alive()
        finally:
            session_store._LOCK.release()
    assert finished
    _assert_stand_in(opened[0])
    (line,) = _events(logs, "credential_store_not_opened")
    assert line["count"] == 1


def test_a_successful_open_does_not_wait_for_the_store_lock(tm):
    """Also not when it ends a streak of failed opens."""
    session_store.open_store(_raise_runtime_error)
    opened: list[Any] = []
    worker = threading.Thread(
        target=lambda: opened.append(session_store.open_store(lambda: tm)),
        daemon=True,
    )
    with capture_logs() as logs:
        session_store._LOCK.acquire()
        try:
            worker.start()
            worker.join(timeout=5)
            finished = not worker.is_alive()
        finally:
            session_store._LOCK.release()
    assert finished
    assert opened[0] is tm
    (line,) = _events(logs, "credential_store_opened_again")
    assert line["count"] == 0
