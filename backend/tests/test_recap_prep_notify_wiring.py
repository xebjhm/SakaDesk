"""The lifespan wires the recap preparation's ``on_prepared`` hook to the
Memories notifier's wake, and takes it off again before the notifier stops."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend import main
from backend.main import app
from backend.services import desktop_bridge, media_pregen, shutdown_state
from backend.services.memories import notify_scheduler as ns
from backend.services.memories import recap_prep


@pytest.fixture(autouse=True)
def _reset():
    desktop_bridge.set_server_loop(None)
    recap_prep._reset_for_tests()
    yield
    desktop_bridge.set_server_loop(None)
    recap_prep._reset_for_tests()
    # The lifespan runs a real shutdown, which latches this process-wide.
    shutdown_state.reset_for_tests()
    ns._active = None


def test_the_lifespan_wires_the_prepared_wake_and_removes_it(monkeypatch):
    order: list[str] = []

    class StubScheduler:
        def __init__(self, *_a, **_k) -> None:
            pass

        def start(self) -> None:
            pass

        async def stop(self) -> None:
            order.append(
                "notifier_stop:"
                + (
                    "hooked"
                    if ns.recap_was_prepared in recap_prep._listeners
                    else "off"
                )
            )

    async def no_face_worker(services) -> None:
        return None

    monkeypatch.setattr(
        "backend.services.auto_sync_scheduler.scheduler_allowed_in_env", lambda: True
    )

    class StubAutoSync:
        def __init__(self, *_a, **_k) -> None:
            pass

        def start(self) -> None:
            pass

        async def stop(self) -> None:
            order.append("auto_sync_stop")

    monkeypatch.setattr(
        "backend.services.auto_sync_scheduler.AutoSyncScheduler", StubAutoSync
    )
    monkeypatch.setattr(ns, "MemoriesNotifyScheduler", StubScheduler)
    monkeypatch.setattr(recap_prep, "start", lambda services: order.append("prep"))

    async def prep_stop() -> None:
        order.append("prep_stop")

    monkeypatch.setattr(recap_prep, "stop", prep_stop)
    monkeypatch.setattr(media_pregen, "start", lambda services: None)
    monkeypatch.setattr(main, "_start_face_worker", no_face_worker)
    with TestClient(app):
        assert recap_prep._listeners == [ns.recap_was_prepared]
    assert recap_prep._listeners == []
    assert order == ["prep", "auto_sync_stop", "notifier_stop:off", "prep_stop"]
