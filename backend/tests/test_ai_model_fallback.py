"""An automatic model that Google refuses, wrong keys, and the model routes."""

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.api import translation as translation_api
from backend.api.errors import ai_provider_error
from backend.main import app
from backend.services.ai_models import AUTO_MODEL, BUILT_IN_MODEL
from backend.services.transcription_service import GeminiTranscriptionProvider
from backend.services.translation_service import GeminiProvider

client = TestClient(app)

NEW = "gemini-4-flash-lite"
WRONG_KEY = {
    "error": {
        "message": "API key not valid. Please pass a valid API key.",
        "details": [{"reason": "API_KEY_INVALID"}],
    }
}
BAD_REQUEST = {"error": {"message": "Unsupported value.", "details": []}}
NOT_IN_PLAN = {
    "error": {
        "message": "Quota exceeded for metric x, limit: 0, model: y",
        "details": [{"violations": [{"quotaId": "GenerateRequestsPerDay-FreeTier"}]}],
    }
}
DAY_USED_UP = {
    "error": {
        "message": "Quota exceeded for metric x, limit: 500, model: y",
        "details": [
            {"violations": [{"quotaId": "PerDay-FreeTier", "quotaValue": "500"}]}
        ],
    }
}


def _ok(text):
    return 200, {
        "candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": "STOP"}]
    }


@pytest.fixture
def google(monkeypatch):
    """Answers by model id (or ``"list"``); ``seen`` holds what was asked for."""
    answers: dict = {}
    seen: list[str] = []

    def handler(request):
        last = request.url.path.rsplit("/", 1)[-1]
        name = "list" if last == "models" else last.split(":")[0]
        seen.append(name)
        status, body = answers[name]
        return httpx.Response(status, json=body)

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *a, **k: real(*a, **{**k, "transport": httpx.MockTransport(handler)}),
    )
    return answers, seen


@pytest.fixture
def settings(monkeypatch):
    cfg: dict = {}

    async def load():
        return dict(cfg)

    async def update(change):
        change(cfg)

    monkeypatch.setattr(translation_api, "load_config", load)
    monkeypatch.setattr(translation_api, "update_config", update)
    return cfg


@pytest.fixture
def newer(gemini_models):
    """The catalog, with a newer Flash-Lite than the built-in one."""
    gemini_models._models = [NEW, BUILT_IN_MODEL]
    return gemini_models


@pytest.mark.asyncio
@pytest.mark.parametrize("refusal", [(404, {}), (400, BAD_REQUEST), (429, NOT_IN_PLAN)])
async def test_a_refused_automatic_model_is_replaced_once(google, newer, refusal):
    answers, seen = google
    answers.update({NEW: refusal, BUILT_IN_MODEL: _ok("你好")})
    provider = GeminiProvider("k", newer.auto_model(), auto=newer)
    assert await provider.translate("こんにちは") == "你好"
    assert seen == [NEW, BUILT_IN_MODEL]
    # The next translation starts with the one that works.
    assert newer.auto_model() == BUILT_IN_MODEL


@pytest.mark.asyncio
async def test_a_request_no_model_accepts_blames_none(google, newer):
    answers, seen = google
    answers.update({NEW: (400, BAD_REQUEST), BUILT_IN_MODEL: (400, BAD_REQUEST)})
    with pytest.raises(httpx.HTTPStatusError):
        await GeminiProvider("k", NEW, auto=newer).translate("x")
    assert seen == [NEW, BUILT_IN_MODEL]
    assert newer.auto_model() == NEW


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer", [(400, WRONG_KEY), (401, {}), (429, DAY_USED_UP), (503, {})]
)
async def test_other_failures_are_not_tried_again(google, newer, answer):
    answers, seen = google
    answers[NEW] = answer
    with pytest.raises(httpx.HTTPStatusError):
        await GeminiProvider("k", NEW, auto=newer).translate("x")
    assert seen == [NEW]


@pytest.mark.asyncio
async def test_a_picked_model_is_never_replaced(google, newer):
    answers, seen = google
    answers[NEW] = (404, {})
    with pytest.raises(httpx.HTTPStatusError):
        await GeminiProvider("k", NEW).translate("x")
    assert seen == [NEW]


@pytest.mark.asyncio
async def test_a_transcript_names_the_model_that_made_it(google, newer, tmp_path):
    answers, _ = google
    answers.update({NEW: (404, {}), BUILT_IN_MODEL: _ok('{"segments": []}')})
    audio = tmp_path / "clip.m4a"
    audio.write_bytes(b"abc")
    provider = GeminiTranscriptionProvider("k", NEW, auto=newer)
    assert await provider.transcribe(audio) == ("", [])
    assert provider.model == BUILT_IN_MODEL


@pytest.mark.parametrize(
    "status,body,code",
    [
        (400, WRONG_KEY, "invalid_key"),
        (400, BAD_REQUEST, "unknown"),
        (429, NOT_IN_PLAN, "model_not_found"),
        (429, DAY_USED_UP, "daily_limit"),
        (429, {"error": "text"}, "rate_limit"),
        (429, ["x"], "rate_limit"),
    ],
)
def test_google_errors_get_the_right_code(status, body, code):
    request = httpx.Request("POST", "https://provider.example")
    response = httpx.Response(status, json=body, request=request)
    error = ai_provider_error(
        httpx.HTTPStatusError("x", request=request, response=response)
    )
    assert error.code == code


def test_a_wrong_gemini_key_is_reported_as_the_key(google, settings):
    answers, _ = google
    answers[BUILT_IN_MODEL] = (400, WRONG_KEY)
    resp = client.post(
        "/api/translation/test-connection",
        json={"provider": "gemini", "model": AUTO_MODEL, "api_key": "AIza-typed"},
    )
    assert resp.json()["code"] == "auth"


def test_the_menu_is_read_again_only_when_asked(google, settings, gemini_models):
    answers, seen = google
    answers["list"] = (
        200,
        {
            "models": [
                {
                    "name": f"models/{NEW}",
                    "supportedGenerationMethods": ["generateContent"],
                }
            ]
        },
    )
    client.post(
        "/api/translation/configure",
        json={"provider": "gemini", "model": AUTO_MODEL, "api_key": "AIza-saved-key"},
    )
    before = client.get("/api/translation/models").json()["gemini"]
    assert seen == []  # answers at once, also when the PC is offline
    assert before[0] == {"id": AUTO_MODEL, "label": "Gemini 3.5 Flash-Lite"}
    after = client.get("/api/translation/models?refresh=true").json()["gemini"]
    assert seen == ["list"]
    assert after[0] == {"id": AUTO_MODEL, "label": "Gemini 4 Flash-Lite"}
    client.get("/api/translation/models?refresh=true")
    assert seen == ["list"]  # once a day


def test_the_list_is_not_read_without_a_gemini_key(google, settings, gemini_models):
    _, seen = google
    gemini_models.expire()
    client.get("/api/translation/models?refresh=true")
    settings["translation_provider"] = "gemini"
    client.get("/api/translation/models?refresh=true")
    assert seen == []


def test_an_outdated_saved_model_is_updated_and_saved(settings):
    settings.update(
        translation_provider="gemini", translation_model="gemini-3.1-flash-lite"
    )
    assert client.get("/api/translation/config").json()["model"] == AUTO_MODEL
    assert settings["translation_model"] == AUTO_MODEL
    settings.update(translation_provider="openai", translation_model="gpt-4o-mini")
    assert client.get("/api/translation/config").json()["model"] == "gpt-4o-mini"
