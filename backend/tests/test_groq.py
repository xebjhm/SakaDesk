"""Groq: its key entry, model list, translation, transcription and errors."""

import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.api import transcription as transcription_api
from backend.api import translation as translation_api
from backend.api.errors import ai_provider_error
from backend.main import app
from backend.services.ai_errors import (
    EmptyOutputError,
    FileTooLargeError,
    IncompleteOutputError,
    TooLongError,
)
from backend.services.ai_models import AUTO_MODEL, GroqCatalog
from backend.services.transcription_service import GroqTranscriptionProvider
from backend.services.translation_service import GroqProvider

client = TestClient(app)

GEMINI_KEY = "AIza-dummy-gemini-key"
GROQ_KEY = "gsk_dummygroqkey"
GROQ_HOST = "api.groq.com"
BEST = "openai/gpt-oss-120b"
NEXT = "qwen/qwen3.8-27b"


@pytest.fixture
def groq(monkeypatch):
    """Queued answers of the network; every request is kept."""
    state: dict = {"answers": [], "seen": []}

    def handler(request):
        state["seen"].append(request)
        status, body = state["answers"].pop(0)
        return httpx.Response(status, json=body)

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *a, **k: real(*a, **{**k, "transport": httpx.MockTransport(handler)}),
    )
    return state


@pytest.fixture
def settings(monkeypatch):
    cfg: dict = {}

    async def load():
        return dict(cfg)

    async def update(change):
        change(cfg)

    monkeypatch.setattr(translation_api, "load_config", load)
    monkeypatch.setattr(translation_api, "update_config", update)
    monkeypatch.setattr("backend.services.settings_store.load_config", load)
    return cfg


def _text(text, finish="stop"):
    return 200, {"choices": [{"message": {"content": text}, "finish_reason": finish}]}


def _configure(**fields):
    assert client.post("/api/translation/configure", json=fields).status_code == 200


# --- Keys -------------------------------------------------------------------


def test_switching_between_gemini_and_groq_keeps_both_keys(settings, groq):
    _configure(provider="gemini", api_key=GEMINI_KEY)
    _configure(provider="groq", model=AUTO_MODEL)
    assert client.get("/api/translation/config").json()["has_api_key"] is False
    _configure(api_key=GROQ_KEY)
    assert client.get("/api/translation/config").json()["api_key_masked"] == "gsk_...ey"
    _configure(provider="gemini", model=AUTO_MODEL)
    assert client.get("/api/translation/config").json()["api_key_masked"] == "AIza...ey"
    assert translation_api._load_api_key_for("gemini", "gemini") == GEMINI_KEY
    assert translation_api._load_api_key_for("groq", "groq") == GROQ_KEY
    assert groq["seen"] == []


def test_clearing_removes_only_the_key_of_the_saved_provider(settings):
    _configure(provider="gemini", api_key=GEMINI_KEY)
    _configure(provider="groq", api_key=GROQ_KEY)
    client.post("/api/translation/clear-api-key")
    assert translation_api._load_api_key_for("groq", "groq") is None
    assert client.get("/api/translation/config").json()["has_api_key"] is False
    assert translation_api._load_api_key_for("gemini", "groq") == GEMINI_KEY


def test_a_gemini_key_never_bound_is_not_taken_for_a_groq_key(settings):
    from pysaka.credentials import get_token_manager

    get_token_manager().store.save("llm_provider_api_key", {"api_key": GEMINI_KEY})
    settings["translation_provider"] = "groq"
    assert translation_api._load_api_key_for("groq", "groq") is None
    assert translation_api._load_api_key_for("gemini", "groq") is None
    _configure(provider="gemini")
    assert translation_api._load_api_key_for("gemini", "gemini") == GEMINI_KEY


def test_the_groq_key_goes_only_to_groq(settings, groq):
    _configure(provider="gemini", api_key=GEMINI_KEY)
    _configure(provider="groq", api_key=GROQ_KEY)
    groq["answers"] = [(200, {"data": []})]
    resp = client.post(
        "/api/translation/test-connection", json={"provider": "groq", "model": "auto"}
    )
    assert resp.json() == {"ok": True}
    (request,) = groq["seen"]
    assert request.url.host == GROQ_HOST
    assert request.headers["authorization"] == f"Bearer {GROQ_KEY}"
    assert GEMINI_KEY not in repr(request.headers)


# --- Models -----------------------------------------------------------------


@pytest.mark.asyncio
async def test_only_active_text_models_are_offered(groq, tmp_path):
    ids = [
        "zeta/new-model",
        NEXT,
        "whisper-large-v3",
        "openai/gpt-oss-safeguard-20b",
        "meta-llama/llama-prompt-guard-2-86m",
        "canopylabs/orpheus-v1-english",
        "groq/compound",
        "../../escape",
        7,
    ]
    data = [{"id": i} for i in ids] + [{"id": BEST, "active": False}, "x"]
    groq["answers"] = [(200, {"data": data})]
    catalog = GroqCatalog(tmp_path / "groq.json")
    assert await catalog.refresh(GROQ_KEY)
    assert [o["id"] for o in catalog.options()] == [AUTO_MODEL, NEXT, "zeta/new-model"]
    # The preferred one was withdrawn; an unknown model is never chosen for the user.
    assert catalog.auto_model() == NEXT


@pytest.mark.asyncio
@pytest.mark.parametrize("old_answer", ["list", "refused"])
async def test_a_new_key_is_asked_while_the_old_key_is_still_being_read(
    tmp_path, monkeypatch, old_answer
):
    catalog = GroqCatalog(tmp_path / "groq.json")
    release = asyncio.Event()

    async def read(key):
        if key == "new":
            return [NEXT], ""
        await release.wait()
        return ([BEST], "") if old_answer == "list" else ([], "http_401")

    monkeypatch.setattr(catalog, "_read", read)
    old = asyncio.create_task(catalog.refresh("old"))
    await asyncio.sleep(0)
    assert await catalog.refresh("old") is False  # not repeated
    catalog.expire()
    assert await catalog.refresh("new") is True
    release.set()
    assert await old is False
    assert catalog.auto_model() == NEXT
    assert not catalog.is_stale()


def test_the_menu_lists_both_providers(settings):
    body = client.get("/api/translation/models").json()
    assert body["groq"][0] == {"id": AUTO_MODEL, "label": "gpt-oss-120b"}
    assert body["gemini"][0]["id"] == AUTO_MODEL


# --- Translation ------------------------------------------------------------


@pytest.mark.asyncio
async def test_translation_request_and_answer(groq):
    groq["answers"] = [_text("早安🌸"), _text("早安"), _text("早安")]
    assert (
        await GroqProvider(GROQ_KEY, BEST).translate("おはよう🌸", "rules") == "早安🌸"
    )
    await GroqProvider(GROQ_KEY, NEXT).translate("おはよう")
    await GroqProvider(GROQ_KEY, "zeta/new-model").translate("おはよう")
    sent = [json.loads(r.content) for r in groq["seen"]]
    assert sent[0]["messages"][0] == {"role": "system", "content": "rules"}
    assert sent[0]["reasoning_effort"] == "low"
    assert sent[0]["include_reasoning"] is False
    assert sent[1]["reasoning_effort"] == "none"
    assert "reasoning_effort" not in sent[2]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer,error",
    [
        (_text("半分", finish="length"), IncompleteOutputError),
        (_text(None), EmptyOutputError),
        ((413, {"error": {"message": "Request too large"}}), TooLongError),
    ],
)
async def test_unusable_answers_are_errors(groq, answer, error):
    groq["answers"] = [answer]
    with pytest.raises(error):
        await GroqProvider(GROQ_KEY, BEST).translate("x")


@pytest.mark.asyncio
async def test_a_withdrawn_automatic_model_is_replaced(groq, tmp_path):
    catalog = GroqCatalog(tmp_path / "groq.json")
    groq["answers"] = [(404, {}), _text("好")]
    assert await GroqProvider(GROQ_KEY, BEST, auto=catalog).translate("x") == "好"
    assert [json.loads(r.content)["model"] for r in groq["seen"]] == [BEST, NEXT]
    assert catalog.auto_model() == NEXT


@pytest.mark.parametrize(
    "message,code",
    [
        ("Rate limit reached for model `x` on tokens per day (TPD)", "daily_limit"),
        ("Rate limit reached for model `x` on requests per day (RPD)", "daily_limit"),
        ("Rate limit reached for model `x` on tokens per minute (TPM)", "rate_limit"),
    ],
)
def test_groq_limits_get_the_right_code(message, code):
    request = httpx.Request("POST", "https://provider.example")
    response = httpx.Response(
        429, json={"error": {"message": message}}, request=request
    )
    error = httpx.HTTPStatusError("x", request=request, response=response)
    assert ai_provider_error(error).code == code


# --- Transcription ----------------------------------------------------------


def _segment(text, start=0.0, end=1.0, **more):
    return {"text": text, "start": start, "end": end, **more}


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / "空野 ひかり 500.m4a"
    path.write_bytes(b"audio")
    return path


@pytest.mark.asyncio
async def test_transcription_keeps_segments_and_sends_no_file_name(groq, clip):
    groq["answers"] = [
        (
            200,
            {
                "segments": [
                    _segment(
                        " おは よう ", 0, 1.5, no_speech_prob=0.9, avg_logprob=-0.2
                    ),
                    _segment("元気？", 1.5, 3),
                    # Whisper's own marks for a phrase over silence.
                    _segment(
                        "ご視聴ありがとうございました",
                        3,
                        9,
                        no_speech_prob=0.9,
                        avg_logprob=-1.4,
                    ),
                ]
            },
        )
    ]
    provider = GroqTranscriptionProvider(GROQ_KEY)
    text, segments = await provider.transcribe(clip, "空野 ひかり", "日向坂46")
    assert text == "おはよう元気？"
    assert [(s.start, s.end) for s in segments] == [(0.0, 1.5), (1.5, 3.0)]
    (request,) = groq["seen"]
    body = request.content.decode()
    assert request.url.host == GROQ_HOST
    assert "whisper-large-v3" in body and "日向坂46の空野 ひかりのトークです。" in body
    assert 'filename="audio.m4a"' in body and "500.m4a" not in body


@pytest.mark.asyncio
async def test_a_silent_recording_gives_no_text(groq, clip):
    groq["answers"] = [(200, {"segments": []})]
    assert await GroqTranscriptionProvider(GROQ_KEY).transcribe(clip) == ("", [])


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [{}, {"segments": [{"text": "春"}]}, ["x"], {"text": "春", "segments": []}],
)
async def test_a_malformed_transcript_is_an_error_without_its_text(groq, clip, body):
    groq["answers"] = [(200, body)]
    with pytest.raises(EmptyOutputError) as error:
        await GroqTranscriptionProvider(GROQ_KEY).transcribe(clip)
    assert "春" not in str(error.value)


@pytest.mark.asyncio
async def test_a_recording_over_the_limit_is_not_sent(groq, clip, monkeypatch):
    monkeypatch.setattr(GroqTranscriptionProvider, "_SIZE_LIMIT", 4)
    with pytest.raises(FileTooLargeError):
        await GroqTranscriptionProvider(GROQ_KEY).transcribe(clip)
    assert groq["seen"] == []


def test_transcribing_with_groq_chosen(settings, groq, tmp_path, monkeypatch):
    rel = "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"
    room = tmp_path / rel
    room.mkdir(parents=True)
    (room / "500.m4a").write_bytes(b"audio")
    media = "messages/34 空野 ひかり/58 空野 ひかり/500.m4a"
    (room / "messages.json").write_text(
        json.dumps({"messages": [{"id": 500, "type": "voice", "media_file": media}]}),
        encoding="utf-8",
    )
    monkeypatch.setattr(transcription_api, "get_output_dir", lambda: tmp_path)
    _configure(provider="groq", model=AUTO_MODEL, api_key=GROQ_KEY)
    groq["answers"] = [(200, {"segments": [_segment("やあ")]})]
    with capture_logs() as logs:
        resp = client.post(
            "/api/transcription/transcribe",
            json={"message_id": 500, "service": "hinatazaka46", "member_path": rel},
        )
    saved = resp.json()["transcription"]
    assert saved["model"] == "whisper-large-v3"
    assert saved["full_text"] == "やあ"
    assert GROQ_KEY not in repr(logs) and "やあ" not in repr(logs)
