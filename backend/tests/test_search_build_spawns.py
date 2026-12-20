"""The search build's worker process starts by spawn on every platform.

Forking a process that already runs threads (the app's executors, the event
loop's workers) can deadlock the child, and Python warns about it. Windows
always spawns; the build pool asks for spawn so Linux runs do the same.
"""

from backend.services.search_service import SearchService


def test_the_build_pool_spawns(tmp_path):
    service = SearchService(tmp_path / "search_index.db")
    try:
        ctx = service._build_executor._mp_context
        assert ctx.get_start_method() == "spawn"
    finally:
        service._build_executor.shutdown(wait=False)
        service._write_executor.shutdown(wait=False)
        service._read_executor.shutdown(wait=False)
