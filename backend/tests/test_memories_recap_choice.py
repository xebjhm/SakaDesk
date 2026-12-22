"""The fan's poster choice in the recap (recap_choice.py, spec §8.3, R4 decisions §2)."""

from __future__ import annotations

import dataclasses
import json
import sqlite3
from collections import OrderedDict
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

import pytest
import time_machine
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.services import app_state
from backend.services.memories import index as mi
from backend.services.memories import people, recap, recap_choice, user_store
from backend.services.memories import recap_inputs as ri
from backend.services.memories import recap_text as rt
from backend.services.memories.faces import store as face_store
from backend.services.memories.faces import worker as face_worker
from backend.services.memories.recap_photos import FaceInfo, Photo
from backend.services.memories.recap_slides_base import SlideInputs, sentence_json
from backend.tests.faces_fakes import photo_result
from backend.tests.test_memories_recap import (
    CONTRACT,
    FINAL,
    HIKARI,
    IMAGE_SIZES,
    PHOTO_IDS,
    SERVICE,
    SHIZUKU,
    SVC_NAME,
    EngineFactory,
    _fast_face_polls,  # noqa: F401 - an autouse fixture: importing it applies it here
    build,
    fail_facts,
    faces_engine,
    full_rows,
    her_face,
    lock_texts,
    m,
    phrase_rows,
    pic,
    slides_of,
    start_faces,
    stop_faces,
    summary_of,
    write_images,
    write_room,
    write_subs,
)

NOW = datetime(2026, 12, 20, 3, 0, tzinfo=timezone.utc)
OTHER_ROOM = f"{SVC_NAME}/messages/99 他の人/99 他の人"

# Invented, at the poster's text bound: five phrases whose letters make the
# longest key the poster takes (13 + 13 + 13 + 13 + 12 = 64), joined by commas,
# then marks the key drops. One sentence for the splitter.
BOUND_WORDS = (
    "ことしもたくさんわらったね",
    "あめのひもはれのひもそばに",
    "てがみをよんでげんきがでた",
    "らいねんもおなじばしょでね",
    "ゆっくりあるいていこうね",
)
LINE_120 = "、".join(BOUND_WORDS) + "\u2728" * 52
LINE_121 = LINE_120 + "\u2728"


@pytest.fixture
def svc(tmp_path):  # as in test_memories_recap.py
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    s = tmp_path / SVC_NAME
    s.mkdir()
    return s


@pytest.fixture
def full(svc):  # as in test_memories_recap.py
    write_room(svc, HIKARI, full_rows())
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    return svc


async def person(svc):
    return people.person_key(await summary_of(svc, "空野ひかり"))


def chat(svc, room=HIKARI):
    return people.chat_path(svc, f"messages/{room[0]}/{room[1]}")


async def choose(svc, *, photo=None, sentence=None):
    user_store.set_recap_choice(
        SERVICE, await person(svc), 2026, photo=photo, sentence=sentence, now=NOW
    )


# --- the build -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_no_choice_builds_exactly_as_before(full):
    p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"] == {"sentence": False, "photo": False}
    assert slides_of(p)["sentence"]["chosen_by_fan"] is False


@pytest.mark.asyncio
async def test_a_chosen_photo_replaces_only_the_slide_photo(full):
    before = await build(full, "空野ひかり", FINAL)
    pick = PHOTO_IDS[3]
    await choose(full, photo=(chat(full), pick))
    with capture_logs() as logs:
        after = await build(full, "空野ひかり", FINAL)
    s = slides_of(after)["sentence"]
    assert s["photo"]["message_id"] == pick
    assert s["sentence"] == slides_of(before)["sentence"]["sentence"]
    assert s["chosen_by_fan"] is True
    assert after["poster"]["chosen"] == {"sentence": False, "photo": True}
    # the story is built as without the choice: every other slide is unchanged
    assert [x for x in after["slides"] if x["key"] != "sentence"] == [
        x for x in before["slides"] if x["key"] != "sentence"
    ]
    assert after["poster"]["photos"] == before["poster"]["photos"]
    applied = [e for e in logs if e["event"] == "recap.choice_applied"]
    assert applied and applied[0]["photo"] is True and applied[0]["sentence"] is False
    assert set(applied[0]) <= {
        "event",
        "log_level",
        "member_id",
        "photo",
        "sentence",
        "year",
    }
    (built,) = [e for e in logs if e["event"] == "recap.build"]
    assert applied[0]["member_id"] == built["member_id"] is not None


@pytest.mark.asyncio
async def test_a_chosen_sentence_turns_a_phrase_slide_into_a_sentence(svc):
    write_room(svc, HIKARI, phrase_rows())  # the phrase_fallback case's rows
    pick_text = "今年もよろしくお願いします"  # message 1 of phrase_rows, 2026-01-02
    before = slides_of(await build(svc, "空野ひかり", FINAL))["sentence"]
    assert before["mode"] == "phrase"
    await choose(svc, sentence=(chat(svc), 1, pick_text))
    p = await build(svc, "空野ひかり", FINAL)
    s = slides_of(p)["sentence"]
    assert s["mode"] == "sentence" and "phrase_count" not in s
    assert s["sentence"]["text"] == pick_text and s["sentence"]["date"] == "2026-01-02"
    assert s["sentence"]["message_id"] == 1 and s["photo"] == before["photo"]
    assert p["poster"]["chosen"] == {"sentence": True, "photo": False}


STALE_KEYS = {"event", "log_level", "part", "reason", "member_id", "year", "timestamp"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "part, reason, row",
    [
        ("photo", "no_message", lambda svc: {"photo": (chat(svc), 999999)}),
        ("photo", "not_picture", lambda svc: {"photo": (chat(svc), 3000)}),
        ("photo", "no_room", lambda svc: {"photo": (OTHER_ROOM, PHOTO_IDS[0])}),
        # a picture of hers in the period whose file is missing (IMAGE_SIZES
        # writes only the first eight PHOTO_IDS)
        ("photo", "file_missing", lambda svc: {"photo": (chat(svc), PHOTO_IDS[9])}),
        (
            "sentence",
            "not_sentence",
            lambda svc: {"sentence": (chat(svc), 3000, "書いていない文")},
        ),  # text not a sentence of it
        (
            "sentence",
            "no_message",
            lambda svc: {"sentence": (chat(svc), 999999, "書いていない文")},
        ),
        (
            "sentence",
            "no_room",
            lambda svc: {"sentence": (OTHER_ROOM, 3000, "書いていない文")},
        ),  # not her room
    ],
)
async def test_a_part_that_does_not_resolve_is_ignored_logged_and_kept(
    full, part, reason, row
):
    await choose(full, **row(full))
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"][part] is False
    assert slides_of(p)["sentence"]["chosen_by_fan"] is False
    stale = [e for e in logs if e["event"] == "recap.choice_stale"]
    assert [(e["part"], e["reason"]) for e in stale] == [(part, reason)]
    assert set(stale[0]) <= STALE_KEYS
    assert not [e for e in logs if e["event"] == "recap.choice_applied"]
    assert user_store.recap_choice(SERVICE, await person(full), 2026) is not None


@pytest.mark.asyncio
async def test_a_sentence_outside_the_period_is_stale(full):
    text = (
        "冬の空がきれいだったね"  # invented; one whole sentence (heart.sentence_spans)
    )
    write_room(full, HIKARI, [*full_rows(), m(3701, "2025-12-20 21:00", text)])
    await choose(full, sentence=(chat(full), 3701, text))
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"]["sentence"] is False
    assert [
        (e["part"], e["reason"]) for e in logs if e["event"] == "recap.choice_stale"
    ] == [("sentence", "no_message")]


@pytest.mark.asyncio
async def test_a_stored_sentence_longer_than_the_poster_takes_is_stale(full):
    """A row stored while the bound was wider: ignored, logged and kept."""
    before = slides_of(await build(full, "空野ひかり", FINAL))["sentence"]
    write_room(full, HIKARI, [*full_rows(), m(3812, "2026-03-05 21:00", LINE_121)])
    await choose(full, sentence=(chat(full), 3812, LINE_121))
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    after = slides_of(p)["sentence"]
    assert p["poster"]["chosen"]["sentence"] is False
    assert after["chosen_by_fan"] is False
    assert after["sentence"] == before["sentence"]  # the app's pick, as without a row
    stale = [e for e in logs if e["event"] == "recap.choice_stale"]
    assert [(e["part"], e["reason"]) for e in stale] == [("sentence", "too_long")]
    assert set(stale[0]) <= STALE_KEYS
    assert user_store.recap_choice(SERVICE, await person(full), 2026) is not None


@pytest.mark.asyncio
async def test_a_stored_sentence_of_120_characters_is_applied(full):
    write_room(full, HIKARI, [*full_rows(), m(3811, "2026-03-04 21:00", LINE_120)])
    await choose(full, sentence=(chat(full), 3811, LINE_120))
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"]["sentence"] is True
    assert slides_of(p)["sentence"]["sentence"]["text"] == LINE_120
    assert not [e for e in logs if e["event"] == "recap.choice_stale"]


@pytest.mark.asyncio
async def test_a_picture_outside_the_period_is_stale(full):
    write_room(full, HIKARI, [*full_rows(), pic(3702, "2025-12-20 21:00")])
    write_images(full, HIKARI, {3702: (40, 30)})
    await choose(full, photo=(chat(full), 3702))
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"]["photo"] is False
    assert slides_of(p)["sentence"]["photo"]["message_id"] != 3702
    assert [
        (e["part"], e["reason"]) for e in logs if e["event"] == "recap.choice_stale"
    ] == [("photo", "no_message")]


def test_a_poster_has_the_sentence_slide_exactly_with_the_sentence_style():
    data = json.loads(CONTRACT.read_text(encoding="utf-8"))
    for name, r in data["member_recaps"].items():
        if r["poster"] is not None:
            has = "sentence" in slides_of(r)
            assert has is ("sentence" in r["poster"]["styles"]), name
            if not has:
                assert r["poster"]["sentences"] == [], name


def test_token_is_dash_without_a_row_and_changes_with_each_part():
    assert recap_choice.token(None) == "-"
    a = user_store.RecapChoice(photo=("p", 1), sentence=None, set_at=NOW)
    b = user_store.RecapChoice(photo=("p", 2), sentence=None, set_at=NOW)
    c = user_store.RecapChoice(photo=None, sentence=("p", 1, "x"), set_at=NOW)
    toks = {recap_choice.token(x) for x in (a, b, c)}
    assert len(toks) == 3 and all(len(t) == 16 for t in toks)
    # set_at is not part of the digest: re-saving the same choice keeps the cache
    later = datetime(2027, 1, 1, tzinfo=timezone.utc)
    assert recap_choice.token(a) == recap_choice.token(
        user_store.RecapChoice(photo=("p", 1), sentence=None, set_at=later)
    )


@pytest.mark.asyncio
async def test_the_cache_follows_the_row(full):
    first = await build(full, "空野ひかり", FINAL)
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", FINAL)
    assert again == first
    assert any(e.get("outcome") == "hit" for e in logs if e["event"] == "recap.cache")
    await choose(full, photo=(chat(full), PHOTO_IDS[3]))
    with capture_logs() as logs:
        chosen = await build(full, "空野ひかり", FINAL)
    assert any(e.get("outcome") == "miss" for e in logs if e["event"] == "recap.cache")
    # saving the same choice again (a later set_at) keeps the cached payload
    user_store.set_recap_choice(
        SERVICE,
        await person(full),
        2026,
        photo=(chat(full), PHOTO_IDS[3]),
        sentence=None,
        now=datetime(2026, 12, 21, tzinfo=timezone.utc),
    )
    with capture_logs() as logs:
        again = await build(full, "空野ひかり", FINAL)
    assert again == chosen
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["hit"]


@pytest.mark.asyncio
async def test_an_unreadable_choice_store_builds_without_it_and_does_not_cache(
    full, monkeypatch
):
    def boom(*_a, **_k):
        raise sqlite3.OperationalError("locked")

    monkeypatch.setattr(user_store, "recap_choice", boom)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"] == {"sentence": False, "photo": False}
    unreadable = [e for e in logs if e["event"] == "recap.choice_unreadable"]
    assert [e["error_type"] for e in unreadable] == ["OperationalError"]
    assert set(unreadable[0]) <= {
        "event",
        "log_level",
        "member_id",
        "year",
        "error_type",
    }
    assert any(
        e.get("outcome") == "uncacheable" for e in logs if e["event"] == "recap.cache"
    )


EXTRA_ID = 3700  # a picture outside the pool (full_rows' ★ texts are 3600-3602)


def outside_the_pool(svc, monkeypatch):
    """Add picture ``EXTRA_ID`` to ``svc`` and keep it out of the face pool.

    ``pool_photos`` calls the module-level ``face_pool``, so the patch
    reaches both the face jobs and the build.
    """
    write_room(svc, HIKARI, [*full_rows(), pic(EXTRA_ID, "2026-05-02 12:00")])
    write_images(svc, HIKARI, {EXTRA_ID: (40, 30)})
    real_pool = ri.face_pool
    monkeypatch.setattr(
        ri,
        "face_pool",
        lambda photos: [p for p in real_pool(photos) if p.key[1] != EXTRA_ID],
    )


def her_extra(engine):
    engine.photos[f"{EXTRA_ID}.jpg"] = photo_result(
        w=40, h=30, faces=[her_face(EXTRA_ID)]
    )
    return engine


def face_counts(logs):
    (built,) = [e for e in logs if e["event"] == "recap.build"]
    (ident,) = [e for e in logs if e["event"] == "recap.identity"]
    return {
        "faces_missing": built["faces_missing"],
        "her_photos": built["her_photos"],
        "not_her_photos": built["not_her_photos"],
        "identity": built["identity"],
        "faces_counted": ident["faces"],
    }  # not bg_faces: every stored row of the folder joins the background


@pytest.mark.asyncio
async def test_a_chosen_photo_outside_the_pool_is_faced_with_the_pool_identity(
    full, monkeypatch
):
    outside_the_pool(full, monkeypatch)
    start_faces(EngineFactory(her_extra(faces_engine())))
    try:
        with capture_logs() as logs:
            before = await build(full, "空野ひかり", FINAL)
        plain = face_counts(logs)
        await choose(full, photo=(chat(full), EXTRA_ID))
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    photo = slides_of(p)["sentence"]["photo"]
    assert photo["message_id"] == EXTRA_ID
    assert photo["w"] == 40 and photo["h"] == 30 and photo["face"] is not None
    assert photo["is_her"] is True
    assert before["faces"] == p["faces"] == "ready"
    assert all(x["message_id"] != EXTRA_ID for x in p["poster"]["photos"])
    # the pool's identity and counts are those of a build without the choice
    assert face_counts(logs) == plain
    (built,) = [e for e in logs if e["event"] == "recap.build"]
    assert built["extra_missing"] == 0


@pytest.mark.asyncio
async def test_a_chosen_photo_still_unanalysed_makes_the_build_partial(
    full, monkeypatch
):
    outside_the_pool(full, monkeypatch)
    engine = her_extra(faces_engine())
    state = {"busy": None}
    face_store._reset_for_tests()
    face_worker.start(
        engine_factory=EngineFactory(engine),
        is_busy=lambda: state["busy"],
        poll_s=0.01,
    )
    try:
        ready = await build(full, "空野ひかり", FINAL)  # the pool's rows are stored
        assert ready["faces"] == "ready"
        await choose(full, photo=(chat(full), EXTRA_ID))
        state["busy"] = "shutdown"  # the worker takes no more jobs
        monkeypatch.setattr(recap, "FACE_WAIT_S", 0.3)
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
        assert p["faces"] == "partial"
        photo = slides_of(p)["sentence"]["photo"]
        assert photo["message_id"] == EXTRA_ID and photo["face"] is None
        (built,) = [e for e in logs if e["event"] == "recap.build"]
        assert (built["faces_missing"], built["extra_missing"]) == (0, 1)
        assert any(
            e["event"] == "recap.cache_skipped" and e["reason"] == "faces_partial"
            for e in logs
        )
        state["busy"] = None
        monkeypatch.setattr(recap, "FACE_WAIT_S", 5.0)
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
        assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["miss"]
    finally:
        await stop_faces()
    assert p["faces"] == "ready"
    assert slides_of(p)["sentence"]["photo"]["face"] is not None


@pytest.mark.asyncio
async def test_a_settled_wait_without_a_row_for_the_chosen_photo_is_ready(
    full, monkeypatch
):
    outside_the_pool(full, monkeypatch)
    await choose(full, photo=(chat(full), EXTRA_ID))
    engine = faces_engine(raise_on={f"{EXTRA_ID}.jpg"})  # analysed, no row stored
    start_faces(EngineFactory(engine))
    try:
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
        with capture_logs() as again_logs:
            again = await build(full, "空野ひかり", FINAL)
    finally:
        await stop_faces()
    assert p["faces"] == "ready"
    photo = slides_of(p)["sentence"]["photo"]
    assert photo["message_id"] == EXTRA_ID and photo["face"] is None
    (built,) = [e for e in logs if e["event"] == "recap.build"]
    assert built["extra_missing"] == 1  # no row, but the wait settled
    # cached, and the next request hits: no rebuild loop for a file without a row
    assert not [e for e in logs if e["event"] == "recap.cache_skipped"]
    assert [e["outcome"] for e in again_logs if e["event"] == "recap.cache"] == ["hit"]
    assert again == p


@pytest.mark.asyncio
async def test_a_chosen_photo_in_the_pool_is_not_queued_twice(full):
    pick = PHOTO_IDS[3]
    await choose(full, photo=(chat(full), pick))
    summary = await summary_of(full, "空野ひかり")
    from backend.services.memories import facts as mf

    tagged = await mf.get_person_facts(full, summary)
    with time_machine.travel(FINAL, tick=False):
        now = datetime.now(timezone.utc)
        choice = user_store.recap_choice(SERVICE, people.person_key(summary), 2026)
        jobs = ri.face_jobs_for(full, summary, tagged, 2026, now, choice=choice)
        plain = ri.face_jobs_for(full, summary, tagged, 2026, now)
    assert [j.key for j in jobs] == [j.key for j in plain]


def test_attach_faces_off_returns_the_extra_unchanged(full):
    extra = ri._photo(next(i for i in _items(full) if i[1].id == PHOTO_IDS[0]))
    fd = ri.attach_faces(full, [], [], None, extra=[extra])
    assert fd.extra == (extra,) and fd.state == "unavailable"


def test_attach_faces_failure_returns_the_extra_unchanged(full, monkeypatch):
    from backend.services.memories.faces import store

    def boom(*_a, **_k):
        raise RuntimeError("x")

    monkeypatch.setattr(store, "photo_rows", boom)
    extra = ri._photo(next(i for i in _items(full) if i[1].id == PHOTO_IDS[0]))
    with capture_logs():
        fd = ri.attach_faces(full, [], [], "m", extra=[extra])
    assert fd.extra == (extra,) and fd.failed is True


def _items(svc):
    import asyncio

    from backend.services.memories import facts as mf

    async def go():
        summary = await summary_of(svc, "空野ひかり")
        return await mf.get_person_facts(svc, summary)

    return asyncio.run(go())


# --- the routes ------------------------------------------------------------------


@pytest.fixture
def api_full(tmp_path):
    mi.set_db_path(tmp_path / "idx.db")
    app_state.set_db_path(tmp_path / "app.db")
    app_state.init_db()
    svc = tmp_path / "out" / SVC_NAME
    svc.mkdir(parents=True)
    write_room(svc, HIKARI, full_rows())
    write_images(svc, HIKARI, IMAGE_SIZES)
    # a second member whose room really exists: "another member's room" cases
    write_room(svc, SHIZUKU, full_rows(SHIZUKU))
    write_images(svc, SHIZUKU, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    with (
        patch("backend.api.memories.get_output_dir", return_value=svc.parent),
        time_machine.travel(FINAL, tick=False),
    ):
        yield TestClient(app), svc


def _url(year=2026):
    return f"/api/memories/{SERVICE}/recap/{year}/choice"


def test_choice_put_then_get_applies_and_delete_resets(api_full):
    client, svc = api_full
    member = chat(svc)
    body = {
        "photo": {"member_path": member, "message_id": PHOTO_IDS[3]},
        "sentence": None,
    }
    r = client.put(_url(), params={"member": member}, json=body)
    assert r.status_code == 204
    got = client.get(
        f"/api/memories/{SERVICE}/recap/2026", params={"member": member}
    ).json()
    assert got["poster"]["chosen"]["photo"] is True
    assert slides_of(got)["sentence"]["photo"]["message_id"] == PHOTO_IDS[3]
    assert client.delete(_url(), params={"member": member}).status_code == 204
    assert client.delete(_url(), params={"member": member}).status_code == 204
    got = client.get(
        f"/api/memories/{SERVICE}/recap/2026", params={"member": member}
    ).json()
    assert got["poster"]["chosen"] == {"sentence": False, "photo": False}


def test_choice_put_stores_a_sentence_and_both_null_deletes(api_full):
    client, svc = api_full
    member = chat(svc)
    body = {
        "photo": None,
        "sentence": {"member_path": member, "message_id": 3000, "text": LINE_120},
    }
    assert client.put(_url(), params={"member": member}, json=body).status_code == 204
    key = people.person_key(
        next(s for s in _members(svc) if s.name_norm == "空野ひかり")
    )
    stored = user_store.recap_choice(SERVICE, key, 2026)
    assert stored is not None and stored.sentence == (member, 3000, LINE_120)
    body = {"photo": None, "sentence": None}
    assert client.put(_url(), params={"member": member}, json=body).status_code == 204
    assert user_store.recap_choice(SERVICE, key, 2026) is None


def _members(svc):
    import asyncio

    return asyncio.run(mi.list_members(svc))


def _bad_bodies():
    own = f"{SVC_NAME}/messages/{HIKARI[0]}/{HIKARI[1]}"
    shizuku = f"{SVC_NAME}/messages/{SHIZUKU[0]}/{SHIZUKU[1]}"

    def sentence(text):
        return json.dumps(
            {
                "photo": None,
                "sentence": {"member_path": own, "message_id": 1, "text": text},
            }
        ).encode("utf-8")

    return [
        b"not json",
        b"\xff\xfe",  # not UTF-8
        b"[]",
        b'{"photo": null}',  # missing key
        b'{"photo": null, "sentence": null, "x": 1}',  # extra key
        b'{"photo": 1, "sentence": null}',  # part not an object
        b'{"photo": {"member_path": "a"}, "sentence": null}',  # part missing a key
        json.dumps(
            {"photo": {"member_path": own, "message_id": "1"}, "sentence": None}
        ).encode("utf-8"),  # id not int
        json.dumps(
            {"photo": {"member_path": own, "message_id": True}, "sentence": None}
        ).encode("utf-8"),  # bool is not int
        json.dumps(
            {"photo": {"member_path": own, "message_id": -1}, "sentence": None}
        ).encode("utf-8"),  # negative id
        json.dumps(
            {"photo": {"member_path": own, "message_id": 2**63}, "sentence": None}
        ).encode("utf-8"),  # past SQLite's integer (OverflowError, not 500)
        json.dumps(
            {
                "photo": None,
                "sentence": {"member_path": own, "message_id": 2**63, "text": "あ"},
            }
        ).encode("utf-8"),  # the same for the sentence part
        sentence(""),
        sentence(LINE_121),  # one character past the bound; its key is still 64
        sentence("\ud800"),  # a lone surrogate: valid JSON, not encodable as UTF-8
        sentence(5),  # text not a string
        json.dumps(
            {"photo": None, "sentence": {"member_path": own, "message_id": 1}}
        ).encode("utf-8"),  # sentence without text
        json.dumps(
            {"photo": {"member_path": OTHER_ROOM, "message_id": 1}, "sentence": None}
        ).encode("utf-8"),  # a room nobody owns
        json.dumps(
            {"photo": {"member_path": shizuku, "message_id": 1}, "sentence": None}
        ).encode("utf-8"),  # another member's room (photo)
        json.dumps(
            {
                "photo": None,
                "sentence": {"member_path": shizuku, "message_id": 1, "text": "あ"},
            }
        ).encode("utf-8"),  # another member's room (sentence)
        json.dumps(
            {"photo": {"member_path": ["a"], "message_id": 1}, "sentence": None}
        ).encode("utf-8"),  # path not a string (unhashable)
        b"x" * 4097,
    ]


def test_the_second_members_room_is_real_and_her_own_choice_is_taken(api_full):
    """The "another member's room" bodies above name a room the fixture holds."""
    client, svc = api_full
    other = chat(svc, SHIZUKU)
    assert other == f"{SVC_NAME}/messages/{SHIZUKU[0]}/{SHIZUKU[1]}"
    r = client.get(f"/api/memories/{SERVICE}/recap/2026", params={"member": other})
    assert r.status_code == 200 and r.json()["member"]["id"] == "64"
    body = {"photo": {"member_path": other, "message_id": 1}, "sentence": None}
    assert client.put(_url(), params={"member": other}, json=body).status_code == 204
    assert client.delete(_url(), params={"member": other}).status_code == 204


@pytest.mark.parametrize("body", _bad_bodies(), ids=lambda b: f"{len(b)}b")
def test_choice_put_rejects_bad_bodies(api_full, body):
    client, svc = api_full
    with capture_logs() as logs:
        r = client.put(
            _url(),
            params={"member": chat(svc)},
            content=body,
            headers={"content-type": "application/json"},
        )
    assert r.status_code == 400 and r.json()["detail"] == "bad_body"
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [e["reason"] for e in rejects] == ["bad_body"]


def test_choice_routes_check_year_member_and_store(api_full, monkeypatch):
    client, svc = api_full
    member = chat(svc)
    body = {"photo": None, "sentence": None}
    assert (
        client.put(_url(1999), params={"member": member}, json=body).status_code == 400
    )
    assert client.delete(_url(1999), params={"member": member}).status_code == 400
    nobody = f"{SVC_NAME}/messages/99 他の人/99 他の人"
    assert client.put(_url(), params={"member": nobody}, json=body).status_code == 404
    assert client.delete(_url(), params={"member": nobody}).status_code == 404

    async def boom(*_a, **_k):
        raise sqlite3.OperationalError("locked")

    monkeypatch.setattr(user_store, "aset_recap_choice", boom)
    monkeypatch.setattr(user_store, "aclear_recap_choice", boom)
    with capture_logs() as logs:
        r = client.put(_url(), params={"member": member}, json=body)
        d = client.delete(_url(), params={"member": member})
    assert (r.status_code, r.json()["detail"]) == (503, "store_unavailable")
    assert (d.status_code, d.json()["detail"]) == (503, "store_unavailable")
    ops = [e["op"] for e in logs if e.get("reason") == "store_unavailable"]
    assert ops == ["choice_set", "choice_clear"]


def test_choice_put_accepts_the_largest_sqlite_id(api_full):
    client, svc = api_full
    member = chat(svc)
    body = {"photo": {"member_path": member, "message_id": 2**63 - 1}, "sentence": None}
    r = client.put(_url(), params={"member": member}, json=body)
    assert r.status_code == 204  # well-formed; it matches no message (stale at build)
    key = people.person_key(
        next(s for s in _members(svc) if s.name_norm == "空野ひかり")
    )
    stored = user_store.recap_choice(SERVICE, key, 2026)
    assert stored is not None and stored.photo == (member, 2**63 - 1)


@pytest.mark.parametrize("resolved", [False, True])
def test_apply_without_a_sentence_slide_leaves_the_poster_and_logs_a_resolved_choice(
    resolved,
):
    from types import SimpleNamespace

    inp = SimpleNamespace(
        member_id="34",
        year=2026,
        chosen_photo=object() if resolved else None,
        chosen_line=None,
    )
    poster = {"sentences": [], "photos": []}
    with capture_logs() as logs:
        recap_choice.apply(inp, [{"key": "cover", "data": {}}], poster)  # type: ignore[arg-type]
    assert poster == {"sentences": [], "photos": []}
    skipped = [e for e in logs if e["event"] == "recap.choice_skipped"]
    assert [e["reason"] for e in skipped] == (["no_sentence_slide"] if resolved else [])
    assert all(
        set(e) <= {"event", "log_level", "reason", "member_id", "year"} for e in skipped
    )


# --- the picker lists (Task 7) ---------------------------------------------------

ROOM = HIKARI[0] + "/" + HIKARI[1]
UTC0 = datetime(2026, 1, 1, tzinfo=timezone.utc)


def ph(mid, day, *, fav=False, score=0, her=None):
    faces = None
    if her is not None:
        faces = FaceInfo(1, (1.0, 1.0, 4.0, 4.0), 0.9, True, her, (1.0, 1.0, 4.0, 4.0))
    d = date.fromisoformat(day)
    return Photo(
        (ROOM, mid),
        d,
        UTC0 + timedelta(days=d.toordinal() - date(2026, 1, 1).toordinal()),
        f"messages\\{HIKARI[0]}\\{HIKARI[1]}\\picture\\{mid}.jpg",
        fav,
        score,
        None,
        None,
        faces,
    )


def ln(mid, day, text, *, score=1.0, fav=False, sig=None):
    return rt.Line(
        text=text,
        date=date.fromisoformat(day),
        key=(ROOM, mid),
        score=score,
        tags=frozenset(),
        sig=sig if sig is not None else text,
        favorited=fav,
    )


def inp_of(*, photos=(), extra=(), candidates=(), starred_low=()):
    yt = rt.YearText()
    yt.candidates = list(candidates)
    yt.starred_low = list(starred_low)
    return SlideInputs(
        service=SERVICE,
        year=2026,
        period=None,  # type: ignore[arg-type]
        items=(),
        texts=lambda _r, _i: "",
        year_text=yt,
        photos=tuple(photos),
        paths={ROOM: "chat"},
        birthday=None,
        quiet_days=frozenset(),
        nickname_messages=0,
        extra_photos=tuple(extra),
    )


def test_picker_photos_star_first_then_hers_by_score_then_newest():
    from backend.services.memories.recap_photos import base_score

    star_old = ph(1, "2026-02-01", fav=True)
    star_new = ph(2, "2026-05-01", fav=True, her=0.9)
    her_low = ph(3, "2026-06-01", score=10, her=0.9)
    her_high = ph(4, "2026-03-01", score=300, her=0.9)
    her_tie_a = ph(5, "2026-04-01", score=10, her=0.9)
    rest_new = ph(6, "2026-07-01", her=0.05)  # a face, not her
    rest_old = ph(7, "2026-01-02")
    rest_same_day = ph(8, "2026-07-01")
    assert base_score(her_high) > base_score(her_low) == base_score(her_tie_a)
    got = recap_choice.picker_photos(
        inp_of(
            photos=[rest_old, her_low, star_old, her_high],
            extra=[star_new, rest_new, her_tie_a, rest_same_day],
        )
    )
    assert [p.key[1] for p in got] == [2, 1, 4, 3, 5, 8, 6, 7]


def test_picker_sentences_order_dedupe_and_the_poster_bound():
    long_ok = "あ" * rt.POSTER_SIG_MAX
    too_long = "い" * (rt.POSTER_SIG_MAX + 1)
    cands = [
        ln(1, "2026-02-01", "ひかりの好きな季節は春🌸", score=3.0),
        ln(2, "2026-03-01", "ＡＢＣのお店に行ったよ", score=7.0),
        ln(3, "2026-03-01", "同じ日の別の文", score=7.0),
        ln(4, "2026-01-05", "星をつけてくれた文", score=2.0, fav=True),
        ln(2, "2026-03-01", "ＡＢＣのお店に行ったよ", score=7.0),  # a repeat
        ln(5, "2026-04-01", long_ok, score=1.0),
        ln(6, "2026-04-02", too_long, score=9.0),
    ]
    low = [
        ln(7, "2026-06-01", "こんにちは", score=-2.0, fav=True),
        ln(8, "2026-06-02", "う" * rt.POSTER_SIG_MAX, score=-2.0, fav=True),
        ln(9, "2026-06-03", "え" * (rt.POSTER_SIG_MAX + 1), score=-2.0, fav=True),
    ]
    got = recap_choice.picker_sentences(inp_of(candidates=cands, starred_low=low))
    assert [x.key[1] for x in got] == [4, 8, 7, 3, 2, 1, 5]
    assert [x.text for x in got].count("ＡＢＣのお店に行ったよ") == 1


def test_filter_sentences_folds_the_placeholder_of_either_width():
    """A line stored with ``%%%`` or ``％％％`` is found by a filter holding either form.

    The picker sends the fan's nickname as the half-width placeholder
    (``pickerFilter.storedFilter``); NFKC folds the full-width one to it, on
    the line and on the filter alike.
    """
    lines = [
        ln(1, "2026-02-01", "%%%へ、ありがとう"),
        ln(2, "2026-02-02", "％％％へ、ありがとう"),
        ln(3, "2026-02-03", "空がきれい"),
    ]
    for q in ("%%%へ", "％％％へ", "%％%へ"):
        assert [x.key[1] for x in recap_choice.filter_sentences(lines, q)] == [1, 2]


def test_filter_sentences_nfkc_casefold_and_blank():
    lines = [
        ln(1, "2026-02-01", "ＡＢＣのお店に行ったよ"),
        ln(2, "2026-02-02", "Thank You と言いたい😊"),
        ln(3, "2026-02-03", "空がきれい"),
    ]
    assert [x.key[1] for x in recap_choice.filter_sentences(lines, "abc")] == [1]
    assert [x.key[1] for x in recap_choice.filter_sentences(lines, " THANK ")] == [2]
    assert [x.key[1] for x in recap_choice.filter_sentences(lines, "😊")] == [2]
    assert [x.key[1] for x in recap_choice.filter_sentences(lines, "ｓｋｙ")] == []
    assert recap_choice.filter_sentences(lines, "") == lines
    assert recap_choice.filter_sentences(lines, "   ") == lines


def test_page():
    items = list(range(5))
    assert recap_choice.page(items, 0, 2) == ([0, 1], 2)
    assert recap_choice.page(items, 2, 2) == ([2, 3], 4)
    assert recap_choice.page(items, 4, 2) == ([4], None)
    assert recap_choice.page(items, 3, 2) == ([3, 4], None)
    assert recap_choice.page(items, 9, 2) == ([], None)
    assert recap_choice.page([], 0, 2) == ([], None)


async def picker(svc, name="空野ひかり", when=FINAL):
    with time_machine.travel(when, tick=False):
        summary = await summary_of(svc, name)
        return await recap.build_picker_lists(
            SERVICE, svc, summary, 2026, now=datetime.now(timezone.utc)
        )


def _ids(lists):
    return [p["message_id"] for p in lists.photos]


# pictures of full_rows whose files exist (IMAGE_SIZES): ★ are 3500, 3502, 3506
FULL_PICTURES = {3300, 3302, *PHOTO_IDS[:8]}


@pytest.mark.asyncio
async def test_build_picker_lists_lists_every_picture_of_the_period(full):
    with capture_logs() as logs:
        lists = await picker(full)
    ids = _ids(lists)
    assert set(ids) == FULL_PICTURES and len(ids) == len(FULL_PICTURES)
    # faces off: ★ newest first, then the rest newest first
    assert ids[:3] == [3506, 3502, 3500]
    rest = ids[3:]
    dates = [p["date"] for p in lists.photos[3:]]
    assert dates == sorted(dates, reverse=True) and 3300 in rest
    assert all(p["member_path"] == chat(full) for p in lists.photos)
    assert lists.sentences and all(
        len(x.sig) <= rt.POSTER_SIG_MAX for x in lists.sentences
    )
    (built,) = [e for e in logs if e["event"] == "recap.picker_built"]
    assert built["photos"] == len(ids) and built["sentences"] == len(lists.sentences)
    assert built["missing_files"] == 2  # PHOTO_IDS[8:] have no file
    assert set(built) <= {
        "event",
        "log_level",
        "member_id",
        "year",
        "photos",
        "missing_files",
        "sentences",
        "elapsed_ms",
    }
    # the picker never touches the recap's own cache, nor queues a face job
    assert not [e for e in logs if e["event"] in ("recap.cache", "recap.faces_wait")]


@pytest.mark.asyncio
async def test_a_picture_whose_file_is_missing_is_dropped_and_counted(full):
    write_images(full, HIKARI, {PHOTO_IDS[8]: (40, 30)})  # only PHOTO_IDS[9] lacks one
    with capture_logs() as logs:
        lists = await picker(full)
    ids = _ids(lists)
    assert PHOTO_IDS[9] not in ids and PHOTO_IDS[8] in ids
    assert len(ids) == len(FULL_PICTURES) + 1
    (built,) = [e for e in logs if e["event"] == "recap.picker_built"]
    assert (built["photos"], built["missing_files"]) == (len(ids), 1)


@pytest.mark.asyncio
async def test_extras_carry_a_stored_row_or_nulls_and_no_file_is_opened(
    full, monkeypatch
):
    second = EXTRA_ID + 1  # outside the pool too, never analysed
    write_room(
        full,
        HIKARI,
        [
            *full_rows(),
            pic(EXTRA_ID, "2026-05-02 12:00"),
            pic(second, "2026-05-03 12:00"),
        ],
    )
    write_images(full, HIKARI, {EXTRA_ID: (40, 30), second: (50, 20)})
    real_pool = ri.face_pool
    monkeypatch.setattr(
        ri,
        "face_pool",
        lambda photos: [p for p in real_pool(photos) if p.key[1] < EXTRA_ID],
    )
    start_faces(EngineFactory(her_extra(faces_engine())))
    try:
        await choose(full, photo=(chat(full), EXTRA_ID))  # its row gets stored
        with capture_logs() as logs:
            await build(full, "空野ひかり", FINAL)
        (built,) = [e for e in logs if e["event"] == "recap.build"]
        pool = built["photos"]
        user_store.clear_recap_choice(SERVICE, await person(full), 2026)
        opened = []
        real_size = ri.image_size
        monkeypatch.setattr(
            ri, "image_size", lambda path: opened.append(path) or real_size(path)
        )
        queued = []
        real_enqueue = face_worker.FaceWorker.enqueue

        def spy(self, jobs, priority):
            queued.append(len(jobs))
            return real_enqueue(self, jobs, priority)

        monkeypatch.setattr(face_worker.FaceWorker, "enqueue", spy)
        with capture_logs() as logs:
            lists = await picker(full)
    finally:
        await stop_faces()
    assert len(opened) == pool
    assert queued == []  # no face job for any picture, extras included
    by_id = {p["message_id"]: p for p in lists.photos}
    assert set(by_id) == FULL_PICTURES | {EXTRA_ID, second}
    faced = by_id[EXTRA_ID]
    assert (faced["w"], faced["h"]) == (40, 30) and faced["face"] is not None
    assert faced["is_her"] is True
    bare = by_id[second]
    assert (bare["w"], bare["h"], bare["face"], bare["is_her"]) == (
        None,
        None,
        None,
        None,
    )
    assert not [e for e in logs if e["event"] == "recap.faces_wait"]


@pytest.mark.asyncio
async def test_the_picker_cache(full, monkeypatch):
    calls = []
    real = ri.build_inputs

    def counted(**kw):
        calls.append(kw.get("more_photos"))
        return real(**kw)

    monkeypatch.setattr(ri, "build_inputs", counted)
    with capture_logs() as logs:
        first = await picker(full)
        again = await picker(full)
    assert calls == [True] and again == first
    assert [e["outcome"] for e in logs if e["event"] == "recap.picker_cache"] == [
        "miss",
        "hit",
    ]
    # a stored choice does not change the lists: no rebuild
    await choose(full, photo=(chat(full), PHOTO_IDS[3]))
    assert await picker(full) == first and calls == [True]
    # a data change (a new message in her room) rebuilds
    write_room(
        full, HIKARI, [*full_rows(), m(3800, "2026-11-30 21:00", "新しい文だよ🎄")]
    )
    await picker(full)
    assert calls == [True, True]


@pytest.mark.asyncio
async def test_the_picker_cache_never_serves_another_member(full):
    write_room(full, SHIZUKU, full_rows(SHIZUKU))
    write_images(full, SHIZUKU, IMAGE_SIZES)
    with capture_logs() as logs:
        a = await picker(full)
        b = await picker(full, "海辺しずく")
    assert _picker_outcomes(logs) == ["miss", "miss"]  # b is not a's entry
    assert {p["member_path"] for p in a.photos} == {chat(full)}
    assert {p["member_path"] for p in b.photos} == {chat(full, SHIZUKU)}
    assert set(a.inp_paths.values()) == {chat(full)}
    assert set(b.inp_paths.values()) == {chat(full, SHIZUKU)}
    with capture_logs() as logs:
        again = await picker(full)
    assert again == a and _picker_outcomes(logs) == ["hit"]  # a's own entry


@pytest.mark.asyncio
async def test_a_member_year_without_a_period_gives_empty_lists(svc):
    write_room(svc, HIKARI, [m(1, "2025-03-01 21:00", "去年の文だよ")])
    with capture_logs() as logs:
        lists = await picker(svc)
    assert lists.photos == () and lists.sentences == ()
    assert [e["reason"] for e in logs if e["event"] == "recap.picker_skipped"] == [
        "no_period"
    ]


def _pick_url(kind, year=2026):
    return f"/api/memories/{SERVICE}/recap/{year}/{kind}"


def test_picker_photo_route_pages(api_full, monkeypatch):
    client, svc = api_full
    member = chat(svc)
    r = client.get(_pick_url("photos"), params={"member": member})
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == len(FULL_PICTURES) == len(body["items"])
    assert body["next_offset"] is None
    assert set(body["items"][0]) == {
        "message_id",
        "member_path",
        "media_url",
        "date",
        "w",
        "h",
        "face",
        "is_her",
        "favorited",
    }
    monkeypatch.setattr(recap_choice, "PHOTO_PAGE", 4)
    first = client.get(_pick_url("photos"), params={"member": member}).json()
    assert len(first["items"]) == 4 and first["next_offset"] == 4
    second = client.get(
        _pick_url("photos"), params={"member": member, "offset": first["next_offset"]}
    ).json()
    assert second["items"] == body["items"][4:8] and second["next_offset"] == 8
    assert second["total"] == len(FULL_PICTURES)
    past = client.get(
        _pick_url("photos"), params={"member": member, "offset": 1000}
    ).json()
    assert past == {"items": [], "total": len(FULL_PICTURES), "next_offset": None}


def test_picker_sentence_route_pages_and_filters(api_full, monkeypatch):
    client, svc = api_full
    member = chat(svc)
    monkeypatch.setattr(recap_choice, "SENTENCE_PAGE", 3)
    body = client.get(_pick_url("sentences"), params={"member": member}).json()
    assert len(body["items"]) == 3 and body["next_offset"] == 3 and body["total"] > 3
    assert set(body["items"][0]) == {
        "text",
        "date",
        "message_id",
        "member_path",
        "favorited",
    }
    last = (body["total"] - 1) // 3 * 3
    tail = client.get(
        _pick_url("sentences"), params={"member": member, "offset": last}
    ).json()
    assert tail["next_offset"] is None and tail["items"]
    star = client.get(
        _pick_url("sentences"), params={"member": member, "q": "みつけて"}
    ).json()
    assert star["total"] == 0
    hit = client.get(
        _pick_url("sentences"), params={"member": member, "q": " 見つけて "}
    ).json()
    assert hit["total"] >= 1
    assert all("見つけて" in x["text"] for x in hit["items"])


@pytest.mark.parametrize(
    "params, status, reason",
    [
        ({"offset": -1}, 400, "bad_offset"),
        ({"offset": 100001}, 400, "bad_offset"),
        ({"q": "あ" * 41}, 400, "bad_query"),
    ],
)
def test_picker_routes_reject_bad_values(api_full, params, status, reason):
    client, svc = api_full
    kind = "sentences" if "q" in params else "photos"
    with capture_logs() as logs:
        r = client.get(_pick_url(kind), params={"member": chat(svc), **params})
    assert r.status_code == status
    assert [e["reason"] for e in logs if e["event"] == "memories.api.reject"] == [
        reason
    ]
    if reason == "bad_query":
        assert r.json()["detail"] == "bad_query"


def test_picker_routes_bounds_member_and_year(api_full):
    client, svc = api_full
    member = chat(svc)
    ok = {"member": member, "offset": 100000}
    assert client.get(_pick_url("photos"), params=ok).status_code == 200
    q40 = {"member": member, "q": "  " + "あ" * 40 + "  "}
    assert client.get(_pick_url("sentences"), params=q40).status_code == 200
    assert (
        client.get(
            _pick_url("photos"), params={"member": member, "offset": "x"}
        ).status_code
        == 422
    )
    nobody = {"member": f"{SVC_NAME}/messages/99 他の人/99 他の人"}
    assert client.get(_pick_url("photos"), params=nobody).status_code == 404
    assert client.get(_pick_url("sentences"), params=nobody).status_code == 404
    assert (
        client.get(_pick_url("photos", 1999), params={"member": member}).status_code
        == 400
    )


def test_the_query_text_never_reaches_a_log(api_full):
    client, svc = api_full
    q = "ひみつの言葉"
    with capture_logs() as logs:
        r = client.get(_pick_url("sentences"), params={"member": chat(svc), "q": q})
    assert r.status_code == 200
    assert q not in repr(logs)
    (served,) = [e for e in logs if e["event"] == "memories.api.picker"]
    assert served["kind"] == "sentences" and served["q_len"] == len(q)
    assert set(served) <= {
        "event",
        "log_level",
        "kind",
        "member_id",
        "offset",
        "q_len",
        "total",
    }


def _picker_outcomes(logs):
    return [e["outcome"] for e in logs if e["event"] == "recap.picker_cache"]


@pytest.mark.asyncio
async def test_a_failed_face_import_builds_the_lists_without_faces_and_caches_them(
    full, monkeypatch
):
    def boom():
        raise ImportError("numpy")

    monkeypatch.setattr(recap, "_face_worker", boom)
    with capture_logs() as logs:
        first = await picker(full)
        again = await picker(full)
    assert again == first and set(_ids(first)) == FULL_PICTURES
    assert all(p["face"] is None for p in first.photos)
    assert _picker_outcomes(logs) == ["miss", "hit"]
    stages = [e["stage"] for e in logs if e["event"] == "recap.faces_failed"]
    assert stages == ["import", "import"]


@pytest.mark.asyncio
async def test_lists_cached_under_a_failed_face_import_miss_once_faces_work(
    full, monkeypatch
):
    def boom():
        raise ImportError("numpy")

    with monkeypatch.context() as broken:
        broken.setattr(recap, "_face_worker", boom)
        await picker(full)
    start_faces(EngineFactory(faces_engine()))
    try:
        with capture_logs() as logs:
            await picker(full)
    finally:
        await stop_faces()
    assert _picker_outcomes(logs) == ["miss"]


@pytest.mark.asyncio
async def test_an_unreadable_face_store_builds_the_lists_without_faces_uncached(
    full, monkeypatch
):
    def boom():
        raise sqlite3.OperationalError("locked")

    start_faces(EngineFactory(faces_engine()))
    try:
        monkeypatch.setattr(face_store, "generation", boom)
        with capture_logs() as logs:
            lists = await picker(full)
    finally:
        await stop_faces()
    assert all(p["face"] is None for p in lists.photos)
    assert _picker_outcomes(logs) == ["uncacheable"]


@pytest.mark.asyncio
async def test_a_failed_face_read_is_not_cached(full, monkeypatch):
    def boom(*_a, **_k):
        raise sqlite3.OperationalError("locked")

    start_faces(EngineFactory(faces_engine()))
    try:
        monkeypatch.setattr(face_store, "photo_rows", boom)
        with capture_logs() as logs:
            await picker(full)
            await picker(full)
    finally:
        await stop_faces()
    assert _picker_outcomes(logs) == ["miss", "miss"]
    assert [e["stage"] for e in logs if e["event"] == "recap.faces_failed"] == [
        "read",
        "read",
    ]
    skipped = [e for e in logs if e["event"] == "recap.picker_cache_skipped"]
    assert [e["reason"] for e in skipped] == ["faces_failed", "faces_failed"]
    assert set(skipped[0]) <= {"event", "log_level", "reason", "member_id", "year"}
    assert skipped[0]["member_id"] is not None and skipped[0]["year"] == 2026


@pytest.mark.asyncio
async def test_the_picker_cache_keeps_the_newest_member_years(full, monkeypatch):
    monkeypatch.setattr(recap, "PICKER_CACHE_MAX", 1)
    write_room(full, SHIZUKU, full_rows(SHIZUKU))
    with capture_logs() as logs:
        await picker(full)
        await picker(full, "海辺しずく")  # evicts ひかり's lists
        await picker(full)
    assert _picker_outcomes(logs) == ["miss", "miss", "miss"]
    assert len(recap._PICKER_CACHE) == 1


# --- the fix round: one bound for a poster sentence (B1, B4) ----------------------

# Invented lines whose key is short but whose text is long: an emoji run stays
# in the sentence before it, and a run of ー collapses in the key.
EMOJI_RUN = "いつも応援してくれて本当にありがとう、うれしいよ" + "🥰" * 420
LONG_BAR = "やった" + "ー" * 450 + "！"
BAR_THANKS = "みんなのおかげで今年も頑張れたよ、ありがとう" + "ー" * 420 + "！"


def test_poster_text_ok_is_the_routes_bound():
    assert rt.poster_text_ok("あ")
    assert rt.poster_text_ok("あ" * rt.POSTER_TEXT_MAX)
    assert not rt.poster_text_ok("")
    assert not rt.poster_text_ok("あ" * (rt.POSTER_TEXT_MAX + 1))
    assert not rt.poster_text_ok("ありがとう\ud800")  # not encodable as UTF-8
    assert len(EMOJI_RUN) > rt.POSTER_TEXT_MAX >= len(heart_sig(EMOJI_RUN))


def heart_sig(text):
    from backend.services.memories import heart

    return heart.sig_key(text)


def test_the_poster_takes_120_characters_and_no_more():
    """What the poster can draw (spec §5.3). The key stays 64: the text decides."""
    assert rt.POSTER_TEXT_MAX == 120
    assert (len(LINE_120), len(LINE_121)) == (120, 121)
    assert heart_sig(LINE_120) == heart_sig(LINE_121) == "".join(BOUND_WORDS)
    assert len(heart_sig(LINE_120)) == rt.POSTER_SIG_MAX == 64
    assert rt.poster_text_ok(LINE_120)
    assert not rt.poster_text_ok(LINE_121)


@pytest.mark.parametrize(
    "text, offered", [(LINE_120, True), (LINE_121, False)], ids=["120", "121"]
)
def test_the_apps_pick_and_the_picker_offer_120_characters_not_121(text, offered):
    line = ln(1, "2026-03-01", text, sig=heart_sig(text))
    yt = rt.YearText()
    yt.candidates = [line]
    yt.sig = {line.sig: 1}  # type: ignore[assignment]
    want = [text] if offered else []
    assert [x.text for x in rt._sentences(yt)] == want
    picked = recap_choice.picker_sentences(inp_of(candidates=[line]))
    assert [x.text for x in picked] == want


def test_the_apps_pick_and_the_picker_skip_a_text_the_route_refuses():
    short_key = ln(1, "2026-03-01", EMOJI_RUN, score=9.0, sig="応援ありがとううれしい")
    fine = ln(2, "2026-03-02", "今年もたくさん笑ったね、ありがとう", score=5.0)
    surrogate = ln(
        3, "2026-03-03", "ありがとう\ud800", score=7.0, sig="ありがとうございました"
    )
    yt = rt.YearText()
    yt.candidates = [short_key, fine, surrogate]
    yt.sig = {x.sig: 1 for x in yt.candidates}  # type: ignore[assignment]
    assert [x.key[1] for x in rt._sentences(yt)] == [2]
    got = recap_choice.picker_sentences(inp_of(candidates=[short_key, fine, surrogate]))
    assert [x.key[1] for x in got] == [2]


def _parses(svc, entry):
    from backend.api.memories import _parse_choice_body

    body = {
        "photo": None,
        "sentence": {
            "member_path": entry["member_path"],
            "message_id": entry["message_id"],
            "text": entry["text"],
        },
    }
    raw = json.dumps(body).encode("utf-8")
    return _parse_choice_body(raw, frozenset({chat(svc)}))


@pytest.mark.asyncio
async def test_every_sentence_the_app_offers_passes_the_choice_route(full):
    rows = [
        *full_rows(),
        m(3801, "2026-03-01 21:00", EMOJI_RUN, fav=True),
        m(3802, "2026-03-02 21:00", LONG_BAR, fav=True),
        m(3803, "2026-03-03 21:00", BAR_THANKS, fav=True),
    ]
    write_room(full, HIKARI, rows)
    p = await build(full, "空野ひかり", FINAL)
    lists = await picker(full)
    offered = [x for x in p["poster"]["sentences"] if x["message_id"] is not None]
    offered += [sentence_json(lists.inp_paths, x) for x in lists.sentences]
    assert offered
    for entry in offered:
        _parses(full, entry)  # raises HTTPException (400) on a refused line
    ids = {x["message_id"] for x in offered}
    assert not ids & {3801, 3802, 3803}


@pytest.mark.asyncio
async def test_a_line_of_120_characters_is_offered_and_one_of_121_is_not(full):
    rows = [
        *full_rows(),
        m(3811, "2026-03-04 21:00", LINE_120, fav=True),
        m(3812, "2026-03-05 21:00", LINE_121, fav=True),
    ]
    write_room(full, HIKARI, rows)
    p = await build(full, "空野ひかり", FINAL)
    lists = await picker(full)
    offered = [x for x in p["poster"]["sentences"] if x["message_id"] is not None]
    offered += [sentence_json(lists.inp_paths, x) for x in lists.sentences]
    for entry in offered:
        _parses(full, entry)  # raises HTTPException (400) on a refused line
    ids = {x["message_id"] for x in offered}
    assert 3811 in ids and 3812 not in ids
    assert max(len(x["text"]) for x in offered) == 120


def test_choice_put_takes_120_characters_and_refuses_121(api_full):
    client, svc = api_full
    member = chat(svc)

    def put(text):
        sentence = {"member_path": member, "message_id": 3000, "text": text}
        body = {"photo": None, "sentence": sentence}
        return client.put(_url(), params={"member": member}, json=body)

    assert put(LINE_120).status_code == 204
    refused = put(LINE_121)
    assert refused.status_code == 400 and refused.json() == {"detail": "bad_body"}
    key = people.person_key(
        next(s for s in _members(svc) if s.name_norm == "空野ひかり")
    )
    stored = user_store.recap_choice(SERVICE, key, 2026)
    assert stored is not None and stored.sentence == (member, 3000, LINE_120)


# --- the fix round: the choice's skip paths (B3, B6) ------------------------------

SKIP_KEYS = {"event", "log_level", "reason", "member_id", "year", "timestamp"}


@pytest.mark.asyncio
async def test_a_pool_photo_the_face_step_lost_is_stale_not_a_hang(full, monkeypatch):
    pick = PHOTO_IDS[3]
    await choose(full, photo=(chat(full), pick))
    real = ri.attach_faces

    def losing(*a, **k):
        fd = real(*a, **k)
        return dataclasses.replace(
            fd, photos=tuple(p for p in fd.photos if p.key[1] != pick)
        )

    monkeypatch.setattr(ri, "attach_faces", losing)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"]["chosen"]["photo"] is False
    stale = [e for e in logs if e["event"] == "recap.choice_stale"]
    assert [(e["part"], e["reason"]) for e in stale] == [("photo", "not_in_pool")]
    assert set(stale[0]) <= STALE_KEYS
    assert not [e for e in logs if e["event"] == "recap.choice_applied"]


@pytest.mark.asyncio
async def test_a_resolved_choice_under_the_slide_floor_is_logged_skipped(
    full, monkeypatch
):
    from backend.services.memories import recap_slides

    await choose(full, photo=(chat(full), PHOTO_IDS[3]))
    monkeypatch.setattr(recap_slides, "MIN_SLIDES", 99)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["slides"] == [] and p["poster"] is None
    skipped = [e for e in logs if e["event"] == "recap.choice_skipped"]
    assert [e["reason"] for e in skipped] == ["slide_floor"]
    assert set(skipped[0]) <= SKIP_KEYS
    assert skipped[0]["member_id"] is not None


@pytest.mark.asyncio
async def test_a_resolved_choice_without_a_poster_is_logged_skipped(full, monkeypatch):
    from backend.services.memories import recap_slides

    await choose(full, sentence=None, photo=(chat(full), PHOTO_IDS[3]))
    monkeypatch.setattr(recap_slides, "poster_block", lambda *_a, **_k: None)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"] is None and p["slides"]
    skipped = [e for e in logs if e["event"] == "recap.choice_skipped"]
    assert [e["reason"] for e in skipped] == ["no_poster"]
    assert set(skipped[0]) <= SKIP_KEYS


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "patch_name, value", [("poster_block", None), ("MIN_SLIDES", 99)]
)
async def test_no_skip_line_without_a_resolved_choice(
    full, monkeypatch, patch_name, value
):
    from backend.services.memories import recap_slides

    new = (lambda *_a, **_k: None) if patch_name == "poster_block" else value
    monkeypatch.setattr(recap_slides, patch_name, new)
    with capture_logs() as logs:
        p = await build(full, "空野ひかり", FINAL)
    assert p["poster"] is None
    assert not [e for e in logs if e["event"] == "recap.choice_skipped"]


# --- the fix round: the canonical service id keys user data (B5) ------------------


def test_another_spelling_of_the_service_reads_and_writes_the_same_row(api_full):
    client, svc = api_full
    member = chat(svc)
    loud = SERVICE.upper()
    body = {
        "photo": {"member_path": member, "message_id": PHOTO_IDS[3]},
        "sentence": None,
    }
    url = f"/api/memories/{loud}/recap/2026/choice"
    with capture_logs() as logs:
        assert client.put(url, params={"member": member}, json=body).status_code == 204
    (stored,) = [e for e in logs if e.get("op") == "choice_set"]
    assert stored["service"] == SERVICE
    got = client.get(
        f"/api/memories/{SERVICE}/recap/2026", params={"member": member}
    ).json()
    assert got["poster"]["chosen"]["photo"] is True
    # the other spelling's recap and picker share the canonical caches
    with capture_logs() as logs:
        again = client.get(
            f"/api/memories/{loud}/recap/2026", params={"member": member}
        ).json()
        client.get(
            f"/api/memories/{SERVICE}/recap/2026/photos", params={"member": member}
        )
        client.get(f"/api/memories/{loud}/recap/2026/photos", params={"member": member})
    assert again == got
    assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == ["hit"]
    assert [e["outcome"] for e in logs if e["event"] == "recap.picker_cache"] == [
        "miss",
        "hit",
    ]
    assert (
        client.delete(
            f"/api/memories/{loud}/recap/2026/choice", params={"member": member}
        ).status_code
        == 204
    )
    assert (
        user_store.recap_choice(
            SERVICE,
            people.person_key(
                next(s for s in _members(svc) if s.name_norm == "空野ひかり")
            ),
            2026,
        )
        is None
    )


# --- the fix round: a damaged set_at (B7) ------------------------------------------


@pytest.mark.asyncio
async def test_a_damaged_set_at_builds_without_the_choice_uncached(full):
    await choose(full, photo=(chat(full), PHOTO_IDS[3]))
    from contextlib import closing

    with closing(app_state.connect()) as c, c:
        c.execute("UPDATE memories_recap_choice SET set_at='not a time'")
    for _ in range(2):  # never cached: every request builds, none answers 500
        with capture_logs() as logs:
            p = await build(full, "空野ひかり", FINAL)
        assert p["poster"]["chosen"] == {"sentence": False, "photo": False}
        unreadable = [e for e in logs if e["event"] == "recap.choice_unreadable"]
        assert [e["error_type"] for e in unreadable] == ["ValueError"]
        assert set(unreadable[0]) <= {
            "event",
            "log_level",
            "member_id",
            "year",
            "error_type",
        }
        assert [e["outcome"] for e in logs if e["event"] == "recap.cache"] == [
            "uncacheable"
        ]


# --- the picker never remembers a failed read ------------------------------------


def _incomplete(logs):
    return [
        {k: v for k, v in e.items() if k not in ("event", "log_level")}
        for e in logs
        if e["event"] == "recap.read_incomplete"
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("failure", "reason"),
    [("facts", "facts_read_failed"), ("texts", "texts_unreadable")],
)
async def test_a_failed_picker_read_is_an_error_and_never_stored(
    full, monkeypatch, failure, reason
):
    monkeypatch.setattr(recap, "_PICKER_CACHE", OrderedDict())
    with monkeypatch.context() as mp:
        (fail_facts if failure == "facts" else lock_texts)(mp)
        with capture_logs() as logs, pytest.raises(recap.RecapUnreadable) as err:
            await picker(full)
    assert err.value.reason == reason
    assert len(recap._PICKER_CACHE) == 0
    assert _incomplete(logs) == [
        {
            "reason": reason,
            "rooms": 1,
            "scan": "picker",
            "member_id": "58",
            "year": 2026,
        }
    ]
    with capture_logs() as logs:
        lists = await picker(full)
    assert _picker_outcomes(logs) == ["miss"]
    assert set(_ids(lists)) == FULL_PICTURES and lists.sentences
    with capture_logs() as logs:
        assert await picker(full) == lists
    assert _picker_outcomes(logs) == ["hit"]


@pytest.mark.asyncio
async def test_a_stale_picker_read_is_shown_once_and_never_stored(svc, monkeypatch):
    monkeypatch.setattr(recap, "_PICKER_CACHE", OrderedDict())
    rows = full_rows()
    write_room(svc, HIKARI, rows[:-40])
    write_images(svc, HIKARI, IMAGE_SIZES)
    write_subs(svc, {"34": "2024-07-24"})
    before = await picker(svc)
    write_room(svc, HIKARI, rows)  # 40 more messages arrive
    with monkeypatch.context() as mp:
        mp.setattr(mi, "_cache_put", lambda *a, **k: False)  # the rows stay old
        with capture_logs() as logs:
            stale = await picker(svc)
    assert stale.sentences == before.sentences  # the older rows, shown once
    assert [e for e in _incomplete(logs) if e.get("scan") == "picker"] == [
        {
            "reason": "index_stale",
            "rooms": 1,
            "scan": "picker",
            "member_id": "58",
            "year": 2026,
        }
    ]
    with capture_logs() as logs:
        again = await picker(svc)
    assert _picker_outcomes(logs) == ["miss"]  # not the stale lists
    assert len(again.sentences) > len(stale.sentences)
    with capture_logs() as logs:
        assert await picker(svc) == again
    assert _picker_outcomes(logs) == ["hit"]


@pytest.mark.parametrize("kind", ["photos", "sentences"])
@pytest.mark.parametrize(
    ("failure", "reason"),
    [("facts", "facts_read_failed"), ("texts", "texts_unreadable")],
)
def test_the_picker_routes_answer_503_for_a_failed_read(
    api_full, monkeypatch, kind, failure, reason
):
    client, svc = api_full
    monkeypatch.setattr(recap, "_PICKER_CACHE", OrderedDict())
    member = chat(svc)
    with monkeypatch.context() as mp:
        (fail_facts if failure == "facts" else lock_texts)(mp)
        with capture_logs() as logs:
            r = client.get(_pick_url(kind), params={"member": member})
    assert r.status_code == 503 and r.json()["detail"] == "recap_unreadable"
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"]) for e in rejects] == [(reason, "picker")]
    r = client.get(_pick_url(kind), params={"member": member})  # Retry
    assert r.status_code == 200 and r.json()["total"] > 0


@pytest.mark.parametrize(
    ("path", "op"),
    [("years", "years"), ("2026/members", "members"), ("2026/personal", "personal")],
)
def test_the_scan_routes_answer_503_for_an_incomplete_read(
    api_full, monkeypatch, path, op
):
    client, svc = api_full
    url = f"/api/memories/{SERVICE}/recap/{path}"
    with monkeypatch.context() as mp:
        fail_facts(mp)
        with capture_logs() as logs:
            r = client.get(url)
    assert r.status_code == 503 and r.json()["detail"] == "recap_unreadable"
    rejects = [e for e in logs if e["event"] == "memories.api.reject"]
    assert [(e["reason"], e["op"]) for e in rejects] == [("read_incomplete", op)]
    # Nothing was stored: Retry builds again from whole reads and answers 200.
    r = client.get(url)
    assert r.status_code == 200
    body = r.json()
    if op == "years":
        assert body["years"] == [2026]
    elif op == "members":  # both members of the fixture
        assert sorted(x["member_id"] for x in body["members"]) == ["58", "64"]
    else:
        assert body["people"] == 2
