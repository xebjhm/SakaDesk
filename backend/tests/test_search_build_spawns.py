"""The search build's worker process starts by spawn on every platform.

Forking a process that already runs threads (the app's executors, the event
loop's workers) can deadlock the child, and Python warns about it. Windows
always spawns; the build pool asks for spawn so Linux runs do the same.
"""

from concurrent.futures import ProcessPoolExecutor

from backend.services import search_service
from backend.services.search_service import SearchService


def test_the_build_pool_spawns(tmp_path, monkeypatch):
    contexts: list = []

    def recorded(*args, **kwargs):
        contexts.append(kwargs.get("mp_context"))
        return ProcessPoolExecutor(*args, **kwargs)

    monkeypatch.setattr(search_service, "ProcessPoolExecutor", recorded)
    service = SearchService(tmp_path / "search_index.db")
    try:
        (ctx,) = contexts
        assert ctx is not None and ctx.get_start_method() == "spawn"
    finally:
        service._build_executor.shutdown(wait=False)
        service._write_executor.shutdown(wait=False)
        service._read_executor.shutdown(wait=False)
