"""The calendar's dates: shown messages only, read off the loop, no silent failure."""

import json
import threading

import pytest
from fastapi import HTTPException
from structlog.testing import capture_logs

from backend.api import chat_features

ROOM = "日向坂46/messages/1 月丘 みのり🌸"


@pytest.fixture
def archive(tmp_path, monkeypatch):
    monkeypatch.setattr(chat_features, "_get_output_dir", lambda: tmp_path)
    return tmp_path


def _write(folder, rows) -> None:
    folder.mkdir(parents=True)
    (folder / "messages.json").write_text(
        json.dumps({"messages": rows}, ensure_ascii=False), encoding="utf-8"
    )


@pytest.mark.asyncio
async def test_a_day_with_only_a_withdrawn_message_has_no_dot(archive):
    _write(
        archive / ROOM / "2 月丘 みのり",
        [
            {"id": 1, "timestamp": "2026-01-15T03:00:00Z", "state": "published"},
            {"id": 2, "timestamp": "2026-01-15T04:00:00Z"},
            {"id": 3, "timestamp": "2026-01-20T03:00:00Z", "state": "canceled"},
        ],
    )
    for path in (ROOM, f"{ROOM}/2 月丘 みのり"):
        answer = await chat_features.get_message_dates(path)
        assert [(d.date, d.count) for d in answer.dates] == [
            (chat_features._local_date("2026-01-15T03:00:00Z"), 2)
        ]


@pytest.mark.asyncio
@pytest.mark.parametrize("content", ['{"messages": [', "[]", '{"messages": [1]}'])
async def test_an_unreadable_file_is_an_error_not_a_partial_calendar(archive, content):
    _write(
        archive / ROOM / "2 月丘 みのり",
        [{"id": 1, "timestamp": "2026-01-15T03:00:00Z"}],
    )
    _write(archive / ROOM / "3 星野 あおい", [])
    broken = archive / ROOM / "3 星野 あおい" / "messages.json"
    broken.write_text(content, encoding="utf-8")

    with capture_logs() as logs, pytest.raises(HTTPException) as caught:
        await chat_features.get_message_dates(ROOM)

    assert caught.value.status_code == 503
    (line,) = [e for e in logs if e["event"] == "message_dates_failed"]
    assert line["service"] == "hinatazaka46" and line["error_type"]
    for private in ("星野", "月丘", str(archive)):
        assert private not in repr(logs)


@pytest.mark.asyncio
async def test_the_files_are_read_off_the_event_loop(archive, monkeypatch):
    _write(archive / ROOM, [])
    threads: list[int] = []
    real = chat_features._count_message_dates

    def spy(path):
        threads.append(threading.get_ident())
        return real(path)

    monkeypatch.setattr(chat_features, "_count_message_dates", spy)
    await chat_features.get_message_dates(ROOM)
    assert threads and threads[0] != threading.get_ident()
