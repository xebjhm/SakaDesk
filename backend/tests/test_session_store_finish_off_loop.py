"""``session_store.finish_off_loop`` when its caller is cancelled.

The worker thread is replaced by a future the test settles by hand
(``asyncio.to_thread`` patched), so every order of "the store call ends"
and "the caller is cancelled" is reached without a thread or a sleep. On
every path the store call's error is retrieved (no "exception was never
retrieved") and, when it does not reach the caller, logged with its type
only; the caller never returns while the store call is still pending.
"""

from __future__ import annotations

import asyncio
import gc

import pytest
import pytest_asyncio
from structlog.testing import capture_logs

from backend.services import session_store

SECRET = "keyring: token=eyJ-not-for-logs"


class Gate:
    """Stands in for the worker thread: ``to_thread`` waits on ``future``."""

    def __init__(self) -> None:
        self.future: asyncio.Future[str] | None = None
        self.job: asyncio.Future[str] | None = None

    async def to_thread(self, fn, *args):
        self.future = asyncio.get_running_loop().create_future()
        return await self.future


@pytest.fixture
def gate(monkeypatch):
    g = Gate()
    monkeypatch.setattr(session_store.asyncio, "to_thread", g.to_thread)
    return g


@pytest_asyncio.fixture
async def unretrieved():
    """Messages the running loop's exception handler got (e.g. "exception
    was never retrieved")."""
    loop = asyncio.get_running_loop()
    seen: list[str] = []
    before = loop.get_exception_handler()
    loop.set_exception_handler(lambda loop, ctx: seen.append(ctx["message"]))
    yield seen
    gc.collect()
    loop.set_exception_handler(before)
    assert not [m for m in seen if "never retrieved" in m]


async def _started(gate: Gate, **kw) -> asyncio.Task:
    task = asyncio.ensure_future(session_store.finish_off_loop(lambda: None, **kw))
    while gate.future is None:
        await asyncio.sleep(0)
    await asyncio.sleep(0)  # the caller now waits on the shielded job
    return task


def _failed_lines(logs):
    return [e for e in logs if e["event"] == "credential_off_loop_failed"]


async def _settle(task: asyncio.Task) -> BaseException | None:
    try:
        await task
    except BaseException as e:  # noqa: BLE001 - the test inspects it
        return e
    return None


@pytest.mark.asyncio
async def test_an_error_that_ends_the_call_as_the_caller_is_cancelled(
    gate, unretrieved
):
    """The race: the store call has failed when the cancellation arrives."""
    task = await _started(gate)
    with capture_logs() as logs:
        gate.future.set_exception(OSError(SECRET))
        task.cancel()
        got = await _settle(task)
        gc.collect()
        await asyncio.sleep(0)
    assert isinstance(got, asyncio.CancelledError)
    assert [
        (e["error_type"], e["reason"], e["log_level"]) for e in _failed_lines(logs)
    ] == [("OSError", "caller_cancelled", "warning")]
    assert SECRET not in repr(logs)
    assert not [m for m in unretrieved if "never retrieved" in m]


@pytest.mark.asyncio
async def test_an_error_after_the_caller_was_cancelled_is_logged(gate, unretrieved):
    task = await _started(gate)
    with capture_logs() as logs:
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()  # waits for the store call
        gate.future.set_exception(OSError(SECRET))
        got = await _settle(task)
        gc.collect()
        await asyncio.sleep(0)
    assert isinstance(got, asyncio.CancelledError)
    assert [e["error_type"] for e in _failed_lines(logs)] == ["OSError"]
    assert SECRET not in repr(logs)
    assert not [m for m in unretrieved if "never retrieved" in m]


@pytest.mark.asyncio
async def test_a_caller_cancelled_twice_still_waits_for_the_call(gate, unretrieved):
    """No pending future is left behind: a second cancellation while the
    caller waits for the store call does not end the wait."""
    task = await _started(gate)
    task.cancel()
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert not task.done() and not gate.future.done()
    with capture_logs() as logs:
        gate.future.set_exception(OSError(SECRET))
        got = await _settle(task)
        gc.collect()
        await asyncio.sleep(0)
    assert isinstance(got, asyncio.CancelledError)
    assert gate.future.done()
    assert [e["error_type"] for e in _failed_lines(logs)] == ["OSError"]
    assert not [m for m in unretrieved if "never retrieved" in m]


@pytest.mark.asyncio
async def test_a_call_that_succeeds_after_a_cancel_logs_nothing(gate):
    task = await _started(gate)
    with capture_logs() as logs:
        task.cancel()
        await asyncio.sleep(0)
        gate.future.set_result("ok")
        got = await _settle(task)
    assert isinstance(got, asyncio.CancelledError)
    assert _failed_lines(logs) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("race", [False, True])
async def test_with_error_survives_cancel_the_error_reaches_the_caller(
    gate, unretrieved, race
):
    """The caller gets the error (and logs it itself): no line here."""
    task = await _started(gate, error_survives_cancel=True)
    with capture_logs() as logs:
        if race:
            gate.future.set_exception(OSError(SECRET))
            task.cancel()
        else:
            task.cancel()
            await asyncio.sleep(0)
            gate.future.set_exception(OSError(SECRET))
        got = await _settle(task)
        gc.collect()
        await asyncio.sleep(0)
    assert isinstance(got, OSError)
    assert _failed_lines(logs) == []
    assert not [m for m in unretrieved if "never retrieved" in m]


@pytest.mark.asyncio
async def test_without_a_cancel_the_error_reaches_the_caller(gate):
    task = await _started(gate)
    with capture_logs() as logs:
        gate.future.set_exception(OSError(SECRET))
        got = await _settle(task)
    assert isinstance(got, OSError)
    assert _failed_lines(logs) == []
