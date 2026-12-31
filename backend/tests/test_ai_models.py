"""The Gemini model list: what is offered, what ``auto`` stands for, the cache."""

import asyncio
import json

import httpx
import pytest
from structlog.testing import capture_logs

from backend.services import ai_models
from backend.services.ai_models import AUTO_MODEL, BUILT_IN_MODEL, GeminiCatalog

KEY = "AIza-dummy-key"


def _model(name, methods=("generateContent",)):
    return {"name": f"models/{name}", "supportedGenerationMethods": list(methods)}


def _answer(*names):
    return {"models": [_model(n) for n in names]}


@pytest.fixture
def clock(monkeypatch):
    now = {"t": 1_800_000_000.0}
    monkeypatch.setattr(ai_models, "_now", lambda: now["t"])
    return now


@pytest.fixture
def google(monkeypatch):
    """Google's model list: set ``status`` / ``body`` / ``error``; requests are kept."""
    state = {"status": 200, "body": _answer(), "error": None, "seen": []}

    def handler(request):
        state["seen"].append(request)
        if state["error"]:
            raise state["error"]
        return httpx.Response(state["status"], json=state["body"])

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *a, **k: real(*a, **{**k, "transport": httpx.MockTransport(handler)}),
    )
    return state


@pytest.fixture
def catalog(tmp_path, clock):
    return GeminiCatalog(tmp_path / "ai_models.json")


def test_without_a_list_the_built_in_models_are_used(catalog):
    assert catalog.auto_model() == BUILT_IN_MODEL
    assert [o["id"] for o in catalog.options()][:2] == [AUTO_MODEL, BUILT_IN_MODEL]
    assert catalog.is_stale()


@pytest.mark.asyncio
async def test_only_stable_flash_models_are_offered(catalog, google):
    google["body"] = {
        "models": [
            _model("gemini-3.8-flash"),
            _model("gemini-3.9-flash-lite"),
            _model("gemini-3.10-flash-lite"),  # newer than 3.9
            _model("gemini-3.5-flash-lite"),
            _model("gemini-4.0-flash-lite-preview"),
            _model("gemini-3.8-flash-lite-tts"),
            _model("gemini-3.8-flash-lite-001"),
            _model("gemini-9-flash-lite", methods=["embedContent"]),
            _model("gemini-flash-latest"),
            _model("gemini-4-carbon"),
            _model("gemini-2.5-flash-lite"),  # closed to new users
            _model("gemini-3.1-flash-lite"),  # replaced
            _model("gemini-3.5-flash"),  # replaced
            {"name": None},
        ]
    }
    assert await catalog.refresh(KEY)
    options = catalog.options()
    assert [o["id"] for o in options] == [
        AUTO_MODEL,
        "gemini-3.10-flash-lite",
        "gemini-3.9-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash",
    ]
    assert options[0]["label"] == options[1]["label"] == "Gemini 3.10 Flash-Lite"
    assert catalog.resolve(AUTO_MODEL) == "gemini-3.10-flash-lite"


@pytest.mark.asyncio
async def test_the_key_goes_in_a_header_and_is_neither_kept_nor_logged(
    catalog, google, tmp_path
):
    google["body"] = _answer("gemini-3.5-flash-lite")
    with capture_logs() as logs:
        await catalog.refresh(KEY)
    request = google["seen"][0]
    assert request.url.host == "generativelanguage.googleapis.com"
    assert request.headers["x-goog-api-key"] == KEY
    assert KEY not in str(request.url)
    assert KEY not in repr(logs)
    assert KEY not in (tmp_path / "ai_models.json").read_text(encoding="utf-8")


@pytest.mark.asyncio
async def test_the_list_is_kept_for_a_day_and_survives_a_restart(
    catalog, google, clock, tmp_path
):
    google["body"] = _answer("gemini-4-flash-lite")
    await catalog.refresh(KEY)
    again = GeminiCatalog(tmp_path / "ai_models.json")
    again.load()
    assert again.auto_model() == "gemini-4-flash-lite"
    assert not again.is_stale()
    clock["t"] += ai_models.LIST_MAX_AGE_SECONDS + 1
    assert again.is_stale()
    # An old list is still better than none.
    assert again.auto_model() == "gemini-4-flash-lite"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure",
    [
        {"status": 400, "body": {}},
        {"status": 500, "body": {}},
        {"body": ["not", "an", "object"]},
        {"body": {"models": "nonsense"}},
        {"body": _answer("gemini-4-carbon")},  # nothing the app can offer
        {"error": httpx.ConnectError("offline")},
    ],
)
async def test_a_failed_read_keeps_the_last_list(catalog, google, clock, failure):
    google["body"] = _answer("gemini-4-flash-lite")
    await catalog.refresh(KEY)
    clock["t"] += ai_models.LIST_MAX_AGE_SECONDS + 1
    google.update(failure)
    assert not await catalog.refresh(KEY)
    assert catalog.auto_model() == "gemini-4-flash-lite"
    # Not asked again by every translation while it keeps failing.
    assert not catalog.is_stale()
    clock["t"] += ai_models.RETRY_AFTER_SECONDS + 1
    assert catalog.is_stale()


@pytest.mark.parametrize(
    "content", ["", "{", "[]", '{"models": 3, "fetched_at": "x", "refused": []}']
)
def test_a_damaged_cache_file_reads_as_no_list(tmp_path, clock, content):
    path = tmp_path / "ai_models.json"
    path.write_text(content, encoding="utf-8")
    catalog = GeminiCatalog(path)
    catalog.load()
    assert catalog.auto_model() == BUILT_IN_MODEL
    assert catalog.is_stale()


def test_a_cache_file_cannot_bring_in_a_foreign_id(tmp_path, clock):
    path = tmp_path / "ai_models.json"
    path.write_text(
        json.dumps({"models": ["../../v1/files"], "fetched_at": clock["t"]}),
        encoding="utf-8",
    )
    catalog = GeminiCatalog(path)
    catalog.load()
    assert "../../v1/files" not in [o["id"] for o in catalog.options()]


@pytest.mark.asyncio
async def test_a_refused_model_is_skipped_for_a_day(catalog, google, clock):
    google["body"] = _answer("gemini-4-flash-lite", "gemini-3.5-flash-lite")
    await catalog.refresh(KEY)
    await catalog.mark_refused("gemini-4-flash-lite")
    assert catalog.auto_model() == "gemini-3.5-flash-lite"
    clock["t"] += ai_models.REFUSED_SECONDS + 1
    assert catalog.auto_model() == "gemini-4-flash-lite"


def test_expire_asks_again_at_the_next_use(catalog, clock):
    catalog._fetched_at = clock["t"]
    assert not catalog.is_stale()
    catalog.expire()
    assert catalog.is_stale()


@pytest.mark.asyncio
async def test_saved_settings_are_brought_up_to_date(catalog, google):
    assert catalog.clean_setting(None) == AUTO_MODEL
    assert catalog.clean_setting("gemini-3.1-flash-lite") == AUTO_MODEL
    assert catalog.clean_setting("gemini-3.5-flash") == "gemini-3.6-flash"
    assert catalog.clean_setting("gemini-obsolete-preview") == AUTO_MODEL
    # Picked from an earlier list; without one there is nothing to judge it by.
    assert catalog.clean_setting("gemini-3.7-flash") == "gemini-3.7-flash"
    google["body"] = _answer("gemini-3.5-flash-lite", "gemini-3.8-flash")
    await catalog.refresh(KEY)
    assert catalog.clean_setting("gemini-3.7-flash") == AUTO_MODEL
    assert catalog.clean_setting("gemini-3.8-flash") == "gemini-3.8-flash"
    # Replaced and gone: the replacement is not in the list either.
    assert catalog.clean_setting("gemini-3.5-flash") == AUTO_MODEL


@pytest.mark.asyncio
@pytest.mark.parametrize("old_answer", ["list", "refused"])
async def test_a_new_key_is_asked_while_the_old_key_is_still_being_read(
    tmp_path, monkeypatch, old_answer
):
    catalog = ai_models.GeminiCatalog(tmp_path / "models.json")
    release = asyncio.Event()

    async def read(key):
        if key == "new":
            return ["gemini-3.9-flash-lite"], ""
        await release.wait()
        if old_answer == "list":
            return ["gemini-3.8-flash-lite"], ""
        return [], "http_401"

    monkeypatch.setattr(catalog, "_read", read)
    old = asyncio.create_task(catalog.refresh("old"))
    await asyncio.sleep(0)
    assert await catalog.refresh("old") is False  # not repeated
    catalog.expire()
    assert await catalog.refresh("new") is True
    release.set()
    assert await old is False
    assert catalog.auto_model() == "gemini-3.9-flash-lite"
    assert not catalog.is_stale()
