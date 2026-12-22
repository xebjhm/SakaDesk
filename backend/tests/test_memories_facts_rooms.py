"""The facts of every room on one day (``people.service_facts_on``).

The rooms whose index is current are checked and read in one worker hop over
one connection; every other room is read as a single-room read reads it
(``facts.get_facts_on``, build included). The result, the freshness and the
read health are those of one single-room read per room. Members and texts are
made up.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import sqlite3
from datetime import date, datetime, timezone
from types import SimpleNamespace

import pytest
import time_machine
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import facts as mf
from backend.services.memories import hub, people, request_timing
from backend.services.memories import index as mi
from backend.services.memories import oshi as oshi_mod
from backend.tests.memories_archive import msg, write_room, write_side_inputs

SERVICE = "hinatazaka46"
SVC_NAME = "日向坂46"
NOW = datetime(2026, 11, 10, 3, 0, tzinfo=timezone.utc)  # 12:00 JST on 11-10
ROOMS = (
    ("34 空野 ひかり", "58 空野 ひかり"),
    ("41 海辺 しずく", "65 海辺 しずく"),
    ("42 月丘 みのり", "66 月丘 みのり"),
    ("40 雲井 つばさ", "64 雲井 つばさ"),
    ("44 森川 つむぎ", "67 森川 つむぎ"),
    ("94 雲井 つばさ", "64 雲井 つばさ"),  # the same person's second room
)
WHENS = [{"month_day": "11-10"}, {"day": date(2025, 11, 10)}]
WHEN_IDS = ["month_day", "day"]


def rel(n: int) -> str:
    return f"messages/{ROOMS[n][0]}/{ROOMS[n][1]}"


def rows(n: int, *, more: bool = False) -> list[dict]:
    """Room ``n``'s messages: two on 11-10 (2024, 2025), one on another day."""
    out = [
        msg(10 * n + 1, "2024-11-10T03:00:00Z", content="おはよう"),
        msg(10 * n + 2, f"2025-11-10T0{n}:30:00Z", content="今日もありがとう"),
        msg(10 * n + 3, "2026-11-11T03:00:00Z", content="また明日"),
    ]
    if more:
        out.append(msg(10 * n + 4, "2025-11-10T09:00:00Z", content="おやすみ"))
    return out


async def ready(sdir, count: int = len(ROOMS)):
    """An archive of ``count`` rooms, each with a current index; its people."""
    for n in range(count):
        write_room(sdir, *ROOMS[n], rows(n))
    write_side_inputs(sdir)
    summaries = await mi.list_members(sdir)
    for n in range(count):
        await mi.get_member_index(sdir, sdir / rel(n))
    return summaries


def run_sql(statement: str, *args: object) -> list[tuple]:
    with contextlib.closing(sqlite3.connect(mi._path())) as c, c:
        return c.execute(statement, args).fetchall()


def forget(sdir, *numbers: int) -> None:
    """Drop the stored index and rows of these rooms."""
    for n in numbers:
        for table in ("member_index", "message_facts"):
            run_sql(
                f"DELETE FROM {table} WHERE service_dir=? AND member_dir=?",
                str(sdir),
                rel(n),
            )


async def per_room(sdir, summaries, **when):
    """``service_facts_on`` spelled out: one single-room read per room."""
    tagged = []
    for s in summaries:
        for room in s.member_dirs:
            facts = await mf.get_facts_on(sdir, sdir / room, **when)
            tagged.extend((s, room, f) for f in facts)
    tagged.sort(key=lambda t: (t[2].ts, t[2].id, t[1]))
    return tagged


def plain(tagged):
    return [(people.person_key(s), room, f) for s, room, f in tagged]


def ids(tagged):
    return sorted((room, f.id) for _, room, f in tagged)


def ids_of(tagged, n: int) -> list[int]:
    return [i for room, i in ids(tagged) if room == rel(n)]


def events(logs, name):
    return [e for e in logs if e["event"] == name]


@contextlib.contextmanager
def patch_attr(obj, name, value):
    real = getattr(obj, name)
    setattr(obj, name, value)
    try:
        yield
    finally:
        setattr(obj, name, real)


@pytest.fixture
def db(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    return tmp_path


@pytest.fixture
def every_request(monkeypatch):
    """Log the slow-request line for every request, however fast."""
    monkeypatch.setattr(request_timing, "SLOW_MS", 0)


@pytest.fixture
def faults(monkeypatch):
    """Database errors on the index's connections, switched on by the test.

    ``statements`` holds ``(kind, value)`` pairs. ``("read", room)`` fails
    every ``SELECT`` of that room's fact rows, ``("write", room)`` the write
    of that room's index row and ``("stored", service dir)`` the ``SELECT``
    of all stored index rows of the service. ``connects`` is the number of
    opens that fail, counted down.
    """
    state = SimpleNamespace(statements=set(), connects=0)

    def fails(kind: str, text: str, parameters) -> bool:
        if kind == "read":
            return text.startswith("SELECT") and "FROM message_facts" in text
        if kind == "write":
            return text.startswith("INSERT OR REPLACE INTO member_index")
        whole_service = len(parameters) == 1
        return (
            text.startswith("SELECT") and "FROM member_index" in text and whole_service
        )

    class Faults:
        """Mixed in before the connection class ``_connect`` asks for."""

        def execute(self, sql, parameters=(), /):
            for kind, value in state.statements:
                if value in parameters and fails(kind, sql.lstrip(), parameters):
                    raise sqlite3.OperationalError("disk I/O error")
            return super().execute(sql, parameters)

    real = sqlite3.connect

    def connect(*args, factory=sqlite3.Connection, **kwargs):
        if state.connects:
            state.connects -= 1
            raise sqlite3.OperationalError("unable to open database file")
        faulty = type("Faulty", (Faults, factory), {})
        return real(*args, factory=faulty, **kwargs)

    monkeypatch.setattr(mi.sqlite3, "connect", connect)
    return state


async def cost(sdir, summaries, **when) -> tuple[int, int, int]:
    """``(hops, connections, rooms with a fact)`` of one call."""
    with capture_logs() as logs:
        with request_timing.request_probe("facts_on"):
            got = await people.service_facts_on(sdir, summaries, **when)
    (line,) = events(logs, "memories.api.slow")
    return line["hops"], line["connects"], len({room for _, room, _ in got})


# --- the cost of current rooms --------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("when", WHENS, ids=WHEN_IDS)
async def test_current_rooms_cost_two_hops_and_one_connection(db, every_request, when):
    request_timing.install(asyncio.get_running_loop())
    costs = []
    for count in (2, 6):
        sdir = db / str(count) / SVC_NAME
        costs.append(await cost(sdir, await ready(sdir, count), **when))
    assert costs == [(2, 1, 2), (2, 1, 6)]


@pytest.mark.asyncio
async def test_current_rooms_take_the_row_read_gate_once(db, monkeypatch):
    sdir = db / SVC_NAME
    summaries = await ready(sdir)
    taken = []
    real = mi.row_reads

    def counting():
        taken.append(1)
        return real()

    monkeypatch.setattr(mi, "row_reads", counting)
    got = await people.service_facts_on(sdir, summaries, month_day="11-10")
    assert len(got) == 2 * len(ROOMS) and len(taken) == 1


@pytest.mark.asyncio
async def test_the_row_read_gate_is_free_while_a_room_is_built(db, monkeypatch):
    sdir = db / SVC_NAME
    summaries = await ready(sdir)
    forget(sdir, 3, 4, 5)
    held = []
    real = mi._build

    def spy(messages_path, base):
        held.append(mi._ROW_READS.locked())
        return real(messages_path, base)

    monkeypatch.setattr(mi, "_build", spy)
    got = await people.service_facts_on(sdir, summaries, month_day="11-10")
    assert len(got) == 2 * len(ROOMS)
    assert held == [False] * 3


@pytest.mark.asyncio
async def test_no_rooms_cost_no_connection(db, every_request):
    request_timing.install(asyncio.get_running_loop())
    sdir = db / SVC_NAME
    await ready(sdir, 1)
    with capture_logs() as logs:
        with request_timing.request_probe("facts_on"):
            assert await people.service_facts_on(sdir, [], month_day="11-10") == []
    (line,) = events(logs, "memories.api.slow")
    assert line["connects"] == 0
    assert events(logs, "memory_facts_rooms") == []


# --- the same result, freshness and health as one read per room -----------------------


async def mixed(sdir):
    """An archive whose rooms are in every state a read can meet.

    Rooms 0, 1 and 3 are current; room 5 has new data since its build; rooms
    2 and 4 have no stored index.
    """
    summaries = await ready(sdir)
    forget(sdir, 2, 4)
    write_room(sdir, *ROOMS[5], rows(5, more=True))
    return summaries


@pytest.mark.asyncio
@pytest.mark.parametrize("when", WHENS, ids=WHEN_IDS)
@pytest.mark.parametrize("syncing", [False, True], ids=["quiet", "syncing"])
async def test_a_mix_of_rooms_reads_as_one_read_per_room(db, faults, when, syncing):
    old_dir, new_dir = db / "old" / SVC_NAME, db / "new" / SVC_NAME
    old_people, new_people = await mixed(old_dir), await mixed(new_dir)
    # room 1's rows cannot be read, room 4's index cannot be written
    faults.statements.update({("read", rel(1)), ("write", rel(4))})

    async def read(fn, sdir, summaries):
        with capture_logs() as logs, mf.collecting() as health:
            with mi.sync_writing(sdir) if syncing else contextlib.nullcontext():
                got = await fn(sdir, summaries, **when)
        return got, health.rooms, logs

    old, old_health, _ = await read(per_room, old_dir, old_people)
    new, new_health, logs = await read(people.service_facts_on, new_dir, new_people)

    assert plain(new) == plain(old)
    assert new_health == old_health
    assert new_health == {mf.FACTS_READ_FAILED: 1, mf.INDEX_STALE: 1}
    # each state did what it stands for
    per_day = 2 if "month_day" in when else 1
    assert ids_of(new, 1) == [] and ids_of(new, 4) == []
    assert [len(ids_of(new, n)) for n in (0, 2, 3)] == [per_day] * 3
    # a sync keeps room 5's stored rows; without one she is built again
    assert (54 in ids_of(new, 5)) is not syncing
    built = sorted(e["member_id"] for e in events(logs, "memory_index_built"))
    assert built == (["66", "67"] if syncing else ["64", "66", "67"])
    assert len(events(logs, "memory_index_stale_served")) == (1 if syncing else 0)
    (failed,) = events(logs, "memory_facts_read_failed")
    assert failed == {
        "event": "memory_facts_read_failed",
        "log_level": "warning",
        "member_id": "65",
        "error_type": "OperationalError",
    }
    (stale,) = events(logs, "memory_facts_stale")
    assert stale["member_id"] == "67"
    (line,) = events(logs, "memory_facts_rooms")
    assert line == {
        "event": "memory_facts_rooms",
        "log_level": "info",
        "rooms": 6,
        "fresh": 3,
        "fallback": 3,
        "failed": 1,
        "count": 2 * per_day,
    }


@pytest.mark.asyncio
async def test_a_room_whose_stored_index_cannot_be_read_is_built_again(db):
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    run_sql("UPDATE member_index SET payload='{bad' WHERE member_dir=?", rel(1))
    with capture_logs() as logs:
        got = await people.service_facts_on(sdir, summaries, month_day="11-10")
    assert ids(got) == [(rel(0), 1), (rel(0), 2), (rel(1), 11), (rel(1), 12)]
    assert [e["member_id"] for e in events(logs, "memory_index_built")] == ["65"]
    (line,) = events(logs, "memory_facts_rooms")
    assert (line["fresh"], line["fallback"]) == (1, 1)
    ((payload,),) = run_sql(
        "SELECT payload FROM member_index WHERE member_dir=?", rel(1)
    )
    assert json.loads(payload)["member_id"] == "65"


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["rooms", "single"])
async def test_a_room_without_messages_reads_as_a_single_room_does(db, path):
    """A listed room whose ``messages.json`` left after the listing is out of
    reach: no facts, and the read is not whole, on both paths alike."""
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    (sdir / rel(1) / "messages.json").unlink()
    with capture_logs() as logs, mf.collecting() as health:
        if path == "rooms":
            got = await people.service_facts_on(sdir, summaries, month_day="11-10")
            assert ids(got) == [(rel(0), 1), (rel(0), 2)]
        else:
            got = await per_room(sdir, summaries, month_day="11-10")
            assert ids(got) == [(rel(0), 1), (rel(0), 2)]
    (line,) = events(logs, "memory_facts_unavailable")
    assert line == {
        "event": "memory_facts_unavailable",
        "log_level": "warning",
        "member_id": "65",
        "reason": "room_out_of_reach",
    }
    assert health.rooms == {mf.ROOM_OUT_OF_REACH: 1}


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["rooms", "single"])
async def test_a_room_whose_file_is_not_json_reads_empty_and_whole(db, path):
    """A file that was read and cannot be built reads as an empty room
    without a mark: the same bytes fail the same way."""
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    (sdir / rel(1) / "messages.json").write_text("{", encoding="utf-8")
    with capture_logs() as logs, mf.collecting() as health:
        if path == "rooms":
            got = await people.service_facts_on(sdir, summaries, month_day="11-10")
        else:
            got = await per_room(sdir, summaries, month_day="11-10")
    assert ids(got) == [(rel(0), 1), (rel(0), 2)]
    (line,) = events(logs, "memory_facts_unavailable")
    assert (line["member_id"], line["reason"]) == ("65", "room_unbuildable")
    (failed,) = events(logs, "memory_index_failed")
    assert failed["reason"] == "unbuildable"
    assert health.whole


@pytest.mark.asyncio
async def test_a_person_read_counts_her_room_out_of_reach(db):
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    (sdir / rel(1) / "messages.json").unlink()
    her = next(s for s in summaries if rel(1) in s.member_dirs)
    health = mf.ReadHealth()
    with capture_logs() as logs:
        assert await mf.get_person_facts(sdir, her, health=health) == []
    assert health.rooms == {mf.ROOM_OUT_OF_REACH: 1}
    (failed,) = events(logs, "memory_index_failed")
    assert (failed["reason"], failed["error_type"]) == (
        "out_of_reach",
        "FileNotFoundError",
    )


@pytest.mark.asyncio
async def test_an_index_folder_that_cannot_be_made_has_its_own_code(db, monkeypatch):
    """The one way an index store error reaches the "no index" result: the
    data folder of the default database path cannot be made (an ``OSError``
    of ``platform.get_app_data_dir``; ``sqlite3`` errors are taken by the
    store's own handling first). It is not the room's file: its own code,
    with the same effect (her facts could not be read, nothing is stored)."""
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 1)
    blocker = db / "not-a-folder"
    blocker.write_text("x", encoding="utf-8")
    monkeypatch.setattr(mi, "_db_path", None)
    monkeypatch.setenv(mi._DATA_DIR_ENV, str(blocker / "data"))
    with capture_logs() as logs, mf.collecting() as health:
        got = await per_room(sdir, summaries, month_day="11-10")
    assert got == []
    (failed,) = events(logs, "memory_index_failed")
    assert failed["reason"] == "index_folder_unavailable"
    (unavailable,) = events(logs, "memory_facts_unavailable")
    assert unavailable["reason"] == mf.INDEX_FOLDER_UNAVAILABLE
    assert health.rooms == {mf.INDEX_FOLDER_UNAVAILABLE: 1}
    assert mf.facts_unread(health) == mf.INDEX_FOLDER_UNAVAILABLE  # same effect
    assert not mi._unreached  # never counted toward a room's hold


@pytest.mark.asyncio
async def test_a_connection_that_cannot_be_opened_reads_room_by_room(db, faults):
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 3)
    faults.connects = 2  # the bare open and the schema pass that follows it
    with capture_logs() as logs, mf.collecting() as health:
        got = await people.service_facts_on(sdir, summaries, month_day="11-10")
    assert len(got) == 6 and health.whole
    (ev,) = events(logs, "memory_facts_batch_failed")
    assert ev == {
        "event": "memory_facts_batch_failed",
        "log_level": "warning",
        "error_type": "OperationalError",
    }
    (line,) = events(logs, "memory_facts_rooms")
    assert (line["rooms"], line["fresh"], line["fallback"]) == (3, 0, 3)


@pytest.mark.asyncio
async def test_stored_indexes_that_cannot_be_asked_prove_no_room_current(db, faults):
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    faults.statements.add(("stored", str(sdir)))
    with capture_logs() as logs, mf.collecting() as health:
        got = await people.service_facts_on(sdir, summaries, month_day="11-10")
    assert len(got) == 4 and health.whole
    (ev,) = events(logs, "memory_index_hashes_failed")
    assert ev["scope"] == "db" and ev["error_type"] == "OperationalError"
    (line,) = events(logs, "memory_facts_rooms")
    assert (line["fresh"], line["fallback"]) == (0, 2)


@pytest.mark.asyncio
async def test_rows_that_are_no_facts_fail_that_room_only(db):
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    run_sql("UPDATE message_facts SET ts_utc='x' WHERE member_dir=? AND id=11", rel(1))
    with capture_logs() as logs, mf.collecting() as health:
        got = await people.service_facts_on(sdir, summaries, month_day="11-10")
    assert ids(got) == [(rel(0), 1), (rel(0), 2)]
    assert health.rooms == {mf.FACTS_READ_FAILED: 1}
    (failed,) = events(logs, "memory_facts_read_failed")
    assert failed["member_id"] == "65" and failed["error_type"] == "ValueError"


@pytest.mark.asyncio
async def test_rooms_facts_on_needs_exactly_one_argument(db):
    with pytest.raises(ValueError):
        await mf.get_rooms_facts_on(db, [])
    with pytest.raises(ValueError):
        await mf.get_rooms_facts_on(db, [], day=date(2026, 1, 1), month_day="01-01")


@pytest.mark.asyncio
async def test_rooms_facts_on_gives_one_list_per_room_in_the_order_asked(db):
    sdir = db / SVC_NAME
    await ready(sdir, 3)
    forget(sdir, 1)
    dirs = [sdir / rel(2), sdir / rel(0), sdir / rel(1)]
    got = await mf.get_rooms_facts_on(sdir, dirs, day=date(2025, 11, 10))
    assert [[f.id for f in facts] for facts in got] == [[22], [2], [12]]


# --- the stored index of several rooms ------------------------------------------------


@pytest.mark.asyncio
async def test_current_indexes_are_the_stored_ones_of_rooms_without_new_data(db):
    sdir = db / SVC_NAME
    await ready(sdir, 3)
    forget(sdir, 2)
    write_room(sdir, *ROOMS[1], rows(1, more=True))
    dirs = [sdir / rel(n) for n in range(3)]
    with contextlib.closing(sqlite3.connect(mi._path())) as c:
        got = mi.current_indexes(c, sdir, dirs)
        assert mi.current_indexes(c, sdir, []) == []
    assert [g is not None for g in got] == [True, False, False]
    assert got[0] == await mi.get_member_index(sdir, dirs[0])
    assert got[0].member_id == "58" and not got[0].cache_stale


@pytest.mark.asyncio
async def test_a_stored_payload_of_another_shape_fails_that_room_only(db):
    """N-PERF R2-M1: a payload that parses as JSON but is not an index (any
    error, not only ``ValueError`` / ``KeyError`` / ``TypeError``) gives
    ``None`` for its room; the hop keeps every other room, and the room is
    built again as a single-room read builds it (no dead end)."""
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    run_sql(
        "UPDATE member_index SET payload=? WHERE member_dir=?",
        json.dumps({"counts_by_year": []}),
        rel(1),
    )
    with capture_logs() as logs:
        got = await people.service_facts_on(sdir, summaries, month_day="11-10")
    assert ids(got) == [(rel(0), 1), (rel(0), 2), (rel(1), 11), (rel(1), 12)]
    assert events(logs, "memory_facts_batch_failed") == []
    (line,) = events(logs, "memory_facts_rooms")
    assert (line["fresh"], line["fallback"]) == (1, 1)
    bad = events(logs, "memory_index_cache_read_failed")
    assert bad and {e["error_type"] for e in bad} == {"AttributeError"}
    assert [e["member_id"] for e in events(logs, "memory_index_built")] == ["65"]
    assert events(logs, "memory_index_failed") == []


@pytest.mark.asyncio
async def test_current_indexes_read_the_payloads_of_the_rooms_asked_only(db):
    """N-PERF R2-M2: a question about one room reads one stored payload,
    not those of every room of the service."""
    sdir = db / SVC_NAME
    await ready(sdir, 3)
    seen: list[str] = []
    with contextlib.closing(sqlite3.connect(mi._path())) as c:
        c.set_trace_callback(seen.append)
        (got,) = mi.current_indexes(c, sdir, [sdir / rel(0)])
    assert got is not None and got.member_id == "58"
    payload_reads = [q for q in seen if "payload" in q]
    assert payload_reads and all(rel(0) in q for q in payload_reads)
    assert not [q for q in payload_reads if rel(1) in q or rel(2) in q]


@pytest.mark.asyncio
async def test_a_payload_rewritten_after_the_check_is_not_served_as_current(db):
    """The hash check and the payload read are two statements: a row that a
    sync replaced in between gives ``None`` for that room (it is read
    again), never a payload under the hash it no longer has."""
    sdir = db / SVC_NAME
    await ready(sdir, 2)
    real = mi._current_hashes

    def then_a_sync_writes(service_data_dir, member_dirs, stored):
        out = real(service_data_dir, member_dirs, stored)
        run_sql("UPDATE member_index SET data_hash='newer' WHERE member_dir=?", rel(0))
        return out

    with contextlib.closing(sqlite3.connect(mi._path())) as c:
        with patch_attr(mi, "_current_hashes", then_a_sync_writes):
            got = mi.current_indexes(c, sdir, [sdir / rel(0), sdir / rel(1)])
    assert [g is not None for g in got] == [False, True]


@pytest.mark.asyncio
async def test_a_sync_that_writes_between_the_check_and_the_read(db, monkeypatch):
    """N-PERF R2-M4: new data written after the freshness check and before
    the hop reads the rows: that call is served from the stored rows,
    whole (as a single-room read in the same window); the next call
    builds the room and reads the new rows."""
    sdir = db / SVC_NAME
    summaries = await ready(sdir, 2)
    real = mi.row_reads
    synced: list[int] = []

    @contextlib.contextmanager
    def sync_in_between():
        if not synced:
            synced.append(1)
            write_room(sdir, *ROOMS[0], rows(0, more=True))  # a sync's write
        with real():
            yield

    monkeypatch.setattr(mi, "row_reads", sync_in_between)
    when = {"day": date(2025, 11, 10)}
    with capture_logs() as logs, mf.collecting() as health:
        got = await people.service_facts_on(sdir, summaries, **when)
    assert synced and ids_of(got, 0) == [2]  # the stored rows: no id 4 yet
    assert health.whole
    assert events(logs, "memory_index_built") == []
    with capture_logs() as logs, mf.collecting() as health:
        got = await people.service_facts_on(sdir, summaries, **when)
    assert ids_of(got, 0) == [2, 4] and health.whole
    assert [e["member_id"] for e in events(logs, "memory_index_built")] == ["58"]


# --- the home ------------------------------------------------------------------------------


@pytest.fixture
def home(db, monkeypatch):
    app_state.set_db_path(db / "app.db")
    app_state.init_db()

    async def no_oshi(service):
        return set()

    monkeypatch.setattr(oshi_mod, "oshi_names", no_oshi)
    return db


async def hub_hit(sdir) -> tuple[int, int]:
    """``(hops, connections)`` of the home on a cache hit."""
    with time_machine.travel(NOW, tick=True):
        await hub.build_hub(SERVICE, sdir, now=datetime.now(timezone.utc))
        with capture_logs() as logs:
            with request_timing.request_probe("hub_route"):
                await hub.build_hub(SERVICE, sdir, now=datetime.now(timezone.utc))
    (line,) = events(logs, "memories.api.slow")
    return line["hops"], line["connects"]


@pytest.mark.asyncio
async def test_the_homes_hit_costs_the_same_for_any_number_of_members(
    home, every_request
):
    request_timing.install(asyncio.get_running_loop())
    costs = []
    for count in (2, 5):
        sdir = home / str(count) / SVC_NAME
        await ready(sdir, count)
        costs.append(await hub_hit(sdir))
    assert costs[0] == costs[1]
