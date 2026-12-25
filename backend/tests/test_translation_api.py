import json
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from pysaka.credentials import get_token_manager

from backend.api import translation as translation_api
from backend.api.translation import _provider_http_error
from backend.main import app

client = TestClient(app)


class _FakeProvider:
    """Provider stub whose translate() returns a preset raw string."""

    def __init__(self, raw: str):
        self._raw = raw

    async def translate(self, prompt, system_instruction=None):
        return self._raw


def _quota_body(*quota_ids: str) -> dict:
    """A Gemini 429 body naming the exhausted quotas."""
    return {
        "error": {
            "code": 429,
            "status": "RESOURCE_EXHAUSTED",
            "details": [
                {
                    "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                    "violations": [{"quotaId": q} for q in quota_ids],
                },
                {
                    "@type": "type.googleapis.com/google.rpc.RetryInfo",
                    "retryDelay": "30s",
                },
            ],
        }
    }


class TestCodedErrors:
    """AI errors carry a stable `code` (in addition to `detail`) for the UI."""

    def test_provider_error_mapper_codes(self):
        from backend.api.errors import ai_provider_error
        from backend.services.ai_errors import SafetyBlockedError

        def status(code):
            req = httpx.Request("POST", "https://p.example")
            return httpx.HTTPStatusError(
                "x", request=req, response=httpx.Response(code, request=req)
            )

        assert ai_provider_error(status(429)).code == "rate_limit"
        assert ai_provider_error(status(401)).code == "invalid_key"
        assert ai_provider_error(status(403)).code == "invalid_key"
        assert ai_provider_error(status(404)).code == "model_not_found"
        assert ai_provider_error(status(503)).code == "unavailable"
        assert ai_provider_error(httpx.ConnectError("x")).code == "network"
        assert ai_provider_error(httpx.TimeoutException("x")).code == "timeout"
        assert ai_provider_error(SafetyBlockedError("x")).code == "safety_blocked"
        assert ai_provider_error(ValueError("x")).code == "unknown"

    @pytest.mark.parametrize(
        "error",
        [
            httpx.ReadError("x"),
            httpx.WriteError("x"),
            httpx.RemoteProtocolError("x"),
            httpx.ProxyError("x"),
        ],
    )
    def test_a_dropped_connection_is_network(self, error):
        from backend.api.errors import ai_provider_error

        assert ai_provider_error(error).code == "network"

    def test_a_malformed_request_is_not_called_a_network_problem(self):
        """A LocalProtocolError is what a badly formed key raises."""
        from backend.api.errors import ai_provider_error

        assert ai_provider_error(httpx.LocalProtocolError("x")).code == "unknown"

    @pytest.mark.parametrize(
        ("body", "code"),
        [
            (_quota_body("GenerateRequestsPerDayPerProjectPerModel"), "daily_limit"),
            (
                _quota_body(
                    "GenerateRequestsPerMinutePerProjectPerModel",
                    "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
                ),
                "daily_limit",
            ),
            (_quota_body("GenerateRequestsPerMinutePerProjectPerModel"), "rate_limit"),
            ({"error": {"code": 429}}, "rate_limit"),
            ({"error": {"details": None}}, "rate_limit"),
            (["おはよう"], "rate_limit"),
        ],
    )
    def test_a_daily_limit_is_told_apart_from_a_short_one(self, body, code):
        from backend.api.errors import ai_provider_error

        req = httpx.Request("POST", "https://p.example")
        error = httpx.HTTPStatusError(
            "x", request=req, response=httpx.Response(429, request=req, json=body)
        )
        mapped = ai_provider_error(error)
        assert (mapped.status_code, mapped.code) == (429, code)

    @pytest.mark.parametrize(
        ("status", "code"),
        [
            (400, "unknown"),
            (422, "unknown"),
            (500, "provider_error"),
            (502, "provider_error"),
        ],
    )
    def test_only_a_fault_of_the_service_is_called_one(self, status, code):
        """A refused request (4xx) is not the service having a problem."""
        assert _provider_http_error(_status_error(status)).code == code

    def test_translate_no_provider_returns_code(self):
        with patch(
            "backend.services.settings_store.load_config",
            new=AsyncMock(return_value={}),
        ):
            resp = client.post(
                "/api/translation/translate",
                json={
                    "type": "message",
                    "message_id": 1,
                    "service": "hinatazaka46",
                    "member_path": "x/y",
                    "target_language": "en",
                },
            )
        assert resp.status_code == 400
        assert resp.json()["code"] == "no_provider"

    def test_safety_block_surfaces_code(self):
        from backend.services.ai_errors import SafetyBlockedError

        class _SafetyProvider:
            async def translate(self, prompt, system_instruction=None):
                raise SafetyBlockedError("blocked")

        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=_SafetyProvider()),
        ):
            resp = client.post(
                "/api/translation/translate",
                json={
                    "type": "blog_full",
                    "service": "hinatazaka46",
                    "paragraphs": ["A"],
                    "target_language": "en",
                },
            )
        assert resp.status_code == 422
        assert resp.json()["code"] == "safety_blocked"


class TestBlogAlignment:
    """blog_full re-aligns a JSON map to source order; omissions stay empty."""

    def test_missing_paragraph_stays_empty_not_shifted(self):
        # 3 source paragraphs; model omits index 1.
        provider = _FakeProvider(json.dumps({"0": "A-en", "2": "C-en"}))
        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=provider),
        ):
            resp = client.post(
                "/api/translation/translate",
                json={
                    "type": "blog_full",
                    "service": "hinatazaka46",
                    "paragraphs": ["A", "B", "C"],
                    "target_language": "en",
                },
            )
        assert resp.status_code == 200
        body = resp.json()
        # Alignment preserved: C-en stays at index 2, not shifted up to index 1.
        assert body["translations"] == ["A-en", "", "C-en"]
        assert body["partial"] is True

    @pytest.mark.parametrize(
        "raw", ['["おはよう🌸"]', '"おはよう🌸"', "null", "おはよう🌸"]
    )
    def test_an_answer_that_is_not_a_json_object_is_bad_response(self, raw):
        """Valid JSON of another shape is refused with a code, like broken JSON."""
        with (
            patch(
                "backend.api.translation._get_provider_from_config",
                new=AsyncMock(return_value=_FakeProvider(raw)),
            ),
            capture_logs() as logs,
        ):
            resp = client.post(
                "/api/translation/translate",
                json={
                    "type": "blog_full",
                    "service": "hinatazaka46",
                    "paragraphs": ["A"],
                    "target_language": "en",
                },
            )
        assert resp.status_code == 502
        assert resp.json()["code"] == "bad_response"
        assert any(e["event"] == "translation_parse_failed" for e in logs)
        assert "おはよう" not in repr(logs)

    @pytest.mark.parametrize("entry", [None, {"text": "またね"}, ["またね"]])
    def test_an_entry_that_is_not_text_counts_as_missing(self, entry):
        """A null must not show as the word "None" under the paragraph."""
        provider = _FakeProvider(json.dumps({"0": "Good morning🌸", "1": entry}))
        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=provider),
        ):
            resp = client.post(
                "/api/translation/translate",
                json={
                    "type": "blog_full",
                    "service": "hinatazaka46",
                    "paragraphs": ["おはよう🌸", "またね"],
                    "target_language": "en",
                },
            )
        assert resp.json()["translations"] == ["Good morning🌸", ""]
        assert resp.json()["partial"] is True

    def test_all_present_is_not_partial(self):
        provider = _FakeProvider(json.dumps({"0": "A-en", "1": "B-en"}))
        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=provider),
        ):
            resp = client.post(
                "/api/translation/translate",
                json={
                    "type": "blog_full",
                    "service": "hinatazaka46",
                    "paragraphs": ["A", "B"],
                    "target_language": "en",
                },
            )
        assert resp.json()["translations"] == ["A-en", "B-en"]
        assert resp.json()["partial"] is False


class TestMessageTranslation:
    """/translate for one chat message, from messages.json to the answer."""

    ROOM = "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"
    MESSAGES = [
        {"id": 1, "content": "%%%、おはよう🌸"},
        {"id": 2, "content": "昨日はライブだったよ、％％％"},
        {"id": 3, "content": "  "},
        {"id": 4, "content": None},
    ]

    @pytest.fixture
    def room(self, tmp_path, monkeypatch):
        path = tmp_path / self.ROOM
        path.mkdir(parents=True)
        (path / "messages.json").write_text(
            json.dumps({"messages": self.MESSAGES}, ensure_ascii=False),
            encoding="utf-8",
        )
        monkeypatch.setattr("backend.api.translation.get_output_dir", lambda: tmp_path)
        return path

    def _post(self, answer="", **fields):
        """POST one message; returns the response and the provider mock."""
        provider = AsyncMock()
        if isinstance(answer, Exception):
            provider.translate = AsyncMock(side_effect=answer)
        else:
            provider.translate = AsyncMock(return_value=answer)
        body = {
            "type": "message",
            "message_id": 1,
            "service": "hinatazaka46",
            "member_path": self.ROOM,
            "target_language": "en",
            **fields,
        }
        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=provider),
        ):
            return client.post("/api/translation/translate", json=body), provider

    def test_the_nickname_is_hidden_from_the_provider_and_restored(self, room):
        resp, provider = self._post(
            " {{NICKNAME}}, good morning🌸\n", user_nickname="みく"
        )
        assert resp.json() == {"ok": True, "translation": "みく, good morning🌸"}
        prompt, system = provider.translate.await_args.args
        assert "{{NICKNAME}}、おはよう🌸" in prompt
        assert "%%%" not in prompt
        assert "みく" not in prompt
        assert "English" in prompt
        assert "from 空野 ひかり, a member of 日向坂46" in system

    def test_without_a_nickname_the_placeholder_stays_raw(self, room):
        resp, provider = self._post("%%%, good morning🌸")
        assert resp.json()["translation"] == "%%%, good morning🌸"
        prompt = provider.translate.await_args.args[0]
        assert "%%%、おはよう🌸" in prompt
        assert "{{NICKNAME}}" not in prompt

    def test_context_messages_go_into_the_prompt_marked_as_context(self, room):
        # 3 is blank and 99 does not exist: both are left out.
        _, provider = self._post(
            "x", context_message_ids=[2, 3, 99], user_nickname="みく"
        )
        prompt = provider.translate.await_args.args[0]
        context, text = prompt.split("--- End context ---")
        assert "昨日はライブだったよ、{{NICKNAME}}" in context
        assert "おはよう" not in context
        assert "おはよう🌸" in text

    @pytest.mark.parametrize(
        "fields,detail",
        [
            ({"message_id": 99}, "Message not found"),
            (
                {"member_path": "日向坂46/messages/34 空野 ひかり/99 いない"},
                "Member directory not found",
            ),
        ],
    )
    def test_an_unknown_message_or_room_is_404(self, room, fields, detail):
        resp, provider = self._post(**fields)
        assert resp.status_code == 404
        assert resp.json()["detail"] == detail
        provider.translate.assert_not_awaited()

    def test_a_room_without_messages_json_is_404(self, room):
        (room / "messages.json").unlink()
        resp, provider = self._post()
        assert resp.status_code == 404
        assert resp.json()["detail"] == "messages.json not found"
        provider.translate.assert_not_awaited()

    @pytest.mark.parametrize("message_id", [3, 4])
    def test_a_message_without_text_is_refused_before_paying(self, room, message_id):
        resp, provider = self._post(message_id=message_id)
        assert resp.status_code == 400
        provider.translate.assert_not_awaited()

    def test_a_provider_error_keeps_its_code(self, room):
        from backend.services.ai_errors import IncompleteOutputError

        resp, _ = self._post(IncompleteOutputError("cut off"))
        assert resp.status_code == 502
        assert resp.json()["code"] == "incomplete"


class TestBatchMissing:
    """translate-batch reports message IDs the model silently dropped."""

    def test_missing_ids_surfaced(self, tmp_path, monkeypatch):
        member_rel = "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"
        member_dir = tmp_path / member_rel
        member_dir.mkdir(parents=True)
        (member_dir / "messages.json").write_text(
            json.dumps(
                {
                    "messages": [
                        {"id": 1, "content": "おはよう"},
                        {"id": 2, "content": "こんにちは"},
                    ]
                }
            ),
            encoding="utf-8",
        )
        monkeypatch.setattr("backend.api.translation.get_output_dir", lambda: tmp_path)
        # Model returns only id 1; id 2 is silently dropped.
        provider = _FakeProvider(json.dumps({"1": "morning"}))
        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=provider),
        ):
            resp = client.post(
                "/api/translation/translate-batch",
                json={
                    "type": "messages",
                    "message_ids": [1, 2],
                    "service": "hinatazaka46",
                    "member_path": member_rel,
                    "target_language": "en",
                },
            )
        assert resp.status_code == 200
        body = resp.json()
        assert body["translations"] == {"1": "morning"}
        assert body["missing"] == ["2"]


class TestBatchAnswerShape:
    """A batch answer that is not a JSON object of texts."""

    @staticmethod
    def _post(tmp_path, monkeypatch, raw, nickname):
        room = "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"
        (tmp_path / room).mkdir(parents=True)
        messages = [{"id": 1, "content": "おはよう🌸"}, {"id": 2, "content": "またね"}]
        (tmp_path / room / "messages.json").write_text(
            json.dumps({"messages": messages}, ensure_ascii=False), encoding="utf-8"
        )
        monkeypatch.setattr("backend.api.translation.get_output_dir", lambda: tmp_path)
        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=_FakeProvider(raw)),
        ):
            return client.post(
                "/api/translation/translate-batch",
                json={
                    "type": "messages",
                    "message_ids": [1, 2],
                    "service": "hinatazaka46",
                    "member_path": room,
                    "target_language": "en",
                    "user_nickname": nickname,
                },
            )

    @pytest.mark.parametrize("nickname", [None, "みく"])
    @pytest.mark.parametrize(
        "raw", ['["おはよう🌸"]', '[{"1": "おはよう🌸"}]', "null", "おはよう🌸"]
    )
    def test_another_shape_is_bad_response(self, tmp_path, monkeypatch, raw, nickname):
        with capture_logs() as logs:
            resp = self._post(tmp_path, monkeypatch, raw, nickname)
        assert resp.status_code == 502
        assert resp.json()["code"] == "bad_response"
        parse = [e for e in logs if e["event"] == "translation_parse_failed"]
        assert [e["kind"] for e in parse] == ["batch"]
        assert "おはよう" not in repr(logs)

    @pytest.mark.parametrize("nickname", [None, "みく"])
    def test_an_entry_that_is_not_text_is_reported_missing(
        self, tmp_path, monkeypatch, nickname
    ):
        raw = json.dumps({"1": "morning", "2": {"text": "bye"}})
        resp = self._post(tmp_path, monkeypatch, raw, nickname)
        assert resp.status_code == 200
        assert resp.json()["translations"] == {"1": "morning"}
        assert resp.json()["missing"] == ["2"]


class TestProviderModelRepair:
    """SD-BE-API-08: the stale-model repair must not force a Gemini model id onto
    a non-Gemini provider."""

    @pytest.mark.asyncio
    async def test_openai_model_not_repaired_to_gemini(self):
        from backend.api import translation as translation_api

        with patch(
            "backend.api.translation.load_config",
            new=AsyncMock(
                return_value={
                    "translation_provider": "openai",
                    "translation_model": "gpt-4o-mini",
                }
            ),
        ):
            with patch("backend.api.translation._load_api_key_for", return_value="k"):
                provider = await translation_api._get_provider_from_config()

        # The configured OpenAI model must be preserved, not overwritten with the
        # default Gemini model id (which would 404 at api.openai.com).
        assert isinstance(provider, translation_api.OpenAIProvider)
        assert provider._model == "gpt-4o-mini"

    @pytest.mark.asyncio
    async def test_gemini_stale_model_still_repaired(self):
        from backend.api import translation as translation_api

        with patch(
            "backend.api.translation.load_config",
            new=AsyncMock(
                return_value={
                    "translation_provider": "gemini",
                    "translation_model": "gemini-obsolete-preview",
                }
            ),
        ):
            with patch("backend.api.translation._load_api_key_for", return_value="k"):
                provider = await translation_api._get_provider_from_config()

        assert isinstance(provider, translation_api.GeminiProvider)
        assert provider._model == translation_api.DEFAULT_GEMINI_MODEL


class TestBatchPlaceholders:
    """SD-BE-API-09: batch translate must apply the same %%% nickname-placeholder
    handling the single-message path does."""

    def test_batch_tokenizes_and_restores_nickname(self, tmp_path, monkeypatch):
        from backend.api import translation as translation_api

        member_rel = "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"
        member_dir = tmp_path / member_rel
        member_dir.mkdir(parents=True)
        # Message content carries the raw %%% placeholder.
        (member_dir / "messages.json").write_text(
            json.dumps({"messages": [{"id": 1, "content": "%%%おはよう"}]}),
            encoding="utf-8",
        )
        monkeypatch.setattr("backend.api.translation.get_output_dir", lambda: tmp_path)

        captured: dict = {}

        class _CapturingProvider:
            async def translate(self, prompt, system_instruction=None):
                captured["prompt"] = prompt
                # The model is instructed to preserve {{NICKNAME}}; echo it back.
                return json.dumps({"1": "{{NICKNAME}} good morning"})

        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=_CapturingProvider()),
        ):
            resp = client.post(
                "/api/translation/translate-batch",
                json={
                    "type": "messages",
                    "message_ids": [1],
                    "service": "hinatazaka46",
                    "member_path": member_rel,
                    "target_language": "en",
                    "user_nickname": "みく",
                },
            )

        assert resp.status_code == 200
        body = resp.json()
        # The raw %%% must be tokenized (never sent verbatim) to the LLM ...
        assert "%%%" not in captured["prompt"]
        assert translation_api._NICKNAME_TOKEN in captured["prompt"]
        # ... and the nickname restored in the returned translation.
        assert body["translations"]["1"] == "みく good morning"
        assert translation_api._NICKNAME_TOKEN not in body["translations"]["1"]

    def test_batch_no_nickname_leaves_placeholder_raw(self, tmp_path, monkeypatch):
        """Regression: with NO nickname configured, %%% must NOT be tokenized —
        otherwise the unrestored {{NICKNAME}} token leaks into the user-visible
        translation instead of the original placeholder."""
        from backend.api import translation as translation_api

        member_rel = "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"
        member_dir = tmp_path / member_rel
        member_dir.mkdir(parents=True)
        (member_dir / "messages.json").write_text(
            json.dumps({"messages": [{"id": 1, "content": "%%%おはよう"}]}),
            encoding="utf-8",
        )
        monkeypatch.setattr("backend.api.translation.get_output_dir", lambda: tmp_path)

        captured: dict = {}

        class _CapturingProvider:
            async def translate(self, prompt, system_instruction=None):
                captured["prompt"] = prompt
                return json.dumps({"1": "good morning"})

        with patch(
            "backend.api.translation._get_provider_from_config",
            new=AsyncMock(return_value=_CapturingProvider()),
        ):
            resp = client.post(
                "/api/translation/translate-batch",
                json={
                    "type": "messages",
                    "message_ids": [1],
                    "service": "hinatazaka46",
                    "member_path": member_rel,
                    "target_language": "en",
                    # no user_nickname configured
                },
            )

        assert resp.status_code == 200
        body = resp.json()
        # No nickname -> %%% left raw, the {{NICKNAME}} token never appears.
        assert translation_api._NICKNAME_TOKEN not in captured["prompt"]
        assert "%%%" in captured["prompt"]
        assert translation_api._NICKNAME_TOKEN not in body["translations"]["1"]


class TestTestConnectionCodes:
    """test-connection distinguishes a rejected key from an unreachable host."""

    @pytest.mark.parametrize(
        "status,code",
        [("auth", "auth"), ("unreachable", "unreachable")],
    )
    def test_status_maps_to_code(self, status, code):
        fake = AsyncMock()
        fake.check_connection = AsyncMock(return_value=status)
        with (
            patch(
                "backend.api.translation.load_config",
                new=AsyncMock(return_value={"translation_provider": "gemini"}),
            ),
            patch("backend.api.translation._load_api_key_for", return_value="k"),
            patch("backend.api.translation._instantiate_provider", return_value=fake),
        ):
            resp = client.post(
                "/api/translation/test-connection",
                json={"provider": "gemini", "model": "gemini-3.1-flash-lite"},
            )
        assert resp.status_code == 200
        body = resp.json()
        assert body["ok"] is False
        assert body["code"] == code

    def test_ok_status(self):
        fake = AsyncMock()
        fake.check_connection = AsyncMock(return_value="ok")
        with (
            patch(
                "backend.api.translation.load_config",
                new=AsyncMock(return_value={"translation_provider": "gemini"}),
            ),
            patch("backend.api.translation._load_api_key_for", return_value="k"),
            patch("backend.api.translation._instantiate_provider", return_value=fake),
        ):
            resp = client.post(
                "/api/translation/test-connection",
                json={"provider": "gemini", "model": "gemini-3.1-flash-lite"},
            )
        assert resp.json() == {"ok": True}


def _status_error(code: int) -> httpx.HTTPStatusError:
    req = httpx.Request("POST", "https://provider.example/v1")
    resp = httpx.Response(code, request=req)
    return httpx.HTTPStatusError("boom", request=req, response=resp)


class TestProviderHttpError:
    """The shared, provider-agnostic error mapper used by every translate branch."""

    def test_rate_limit_maps_to_429(self):
        exc = _provider_http_error(_status_error(429))
        assert isinstance(exc, HTTPException)
        assert exc.status_code == 429

    def test_unavailable_maps_to_503(self):
        assert _provider_http_error(_status_error(503)).status_code == 503

    def test_other_status_maps_to_502(self):
        exc = _provider_http_error(_status_error(400))
        assert exc.status_code == 502
        # provider-agnostic: must not hardcode a specific vendor name
        assert "gemini" not in str(exc.detail).lower()

    def test_connect_error_maps_to_503(self):
        assert _provider_http_error(httpx.ConnectError("no route")).status_code == 503

    def test_timeout_maps_to_504(self):
        assert _provider_http_error(httpx.TimeoutException("slow")).status_code == 504

    def test_generic_error_maps_to_500_without_leaking_detail(self):
        exc = _provider_http_error(ValueError("internal secret detail"))
        assert exc.status_code == 500
        assert "internal secret detail" not in str(exc.detail)


def test_translation_routes_registered():
    """Translation configure endpoint should be accessible.

    Persistence seams are patched like the TestConfigurePartialUpdate tests:
    unpatched, this test wrote "test-key" over the developer's REAL stored
    API key (and the real settings.json) on every suite run.
    """
    writes: dict = {}

    async def fake_update(fn):
        fn(writes)

    with (
        patch("backend.api.translation.update_config", new=fake_update),
        patch("backend.api.translation._save_api_key") as mock_save,
        patch("backend.api.translation._delete_api_key"),
    ):
        response = client.post(
            "/api/translation/configure",
            json={
                "provider": "gemini",
                "model": "gemini-3.1-flash-lite",
                "api_key": "test-key",
                "target_language": "en",
            },
        )
    assert response.status_code == 200
    mock_save.assert_called_once_with("test-key", "gemini")


class TestConfigurePatchSemantics:
    """SD-BE-API-10: /configure only writes fields the caller sent; a partial
    update must not null provider/model or delete the stored API key."""

    def test_partial_update_does_not_delete_key_or_clobber_fields(self):
        writes: dict = {"translation_provider": "gemini", "translation_model": "m"}

        async def fake_update(fn):
            fn(writes)

        with (
            patch("backend.api.translation.update_config", new=fake_update),
            patch("backend.api.translation._delete_api_key") as mock_delete,
            patch("backend.api.translation._save_api_key") as mock_save,
        ):
            resp = client.post(
                "/api/translation/configure",
                json={"target_language": "en"},  # only target_language sent
            )
        assert resp.status_code == 200
        # Provider/model left intact ...
        assert writes["translation_provider"] == "gemini"
        assert writes["translation_model"] == "m"
        assert writes["translation_target_language"] == "en"
        # ... and the API key is neither saved nor deleted on a partial update.
        mock_delete.assert_not_called()
        mock_save.assert_not_called()

    @pytest.mark.parametrize(
        "stored",
        [
            {"api_key": "AIza-invented-key", "provider": "gemini"},
            {"api_key": "AIza-invented-key"},  # from before the provider was recorded
        ],
        ids=["recorded", "unrecorded"],
    )
    def test_a_null_provider_keeps_the_key_until_the_user_clears_it(self, stored):
        """Uses the suite's isolated credential store."""
        config: dict = {"translation_provider": "gemini"}

        async def fake_update(fn):
            fn(config)

        store = get_token_manager().store
        store.save(translation_api._API_KEY_CREDENTIAL_GROUP, stored)
        translation_api._invalidate_key_status_cache()
        try:
            with patch("backend.api.translation.update_config", new=fake_update):
                resp = client.post(
                    "/api/translation/configure", json={"provider": None}
                )
                assert resp.status_code == 200
                assert config["translation_provider"] is None
                # Kept, and bound to the provider it was saved for.
                kept = store.load(translation_api._API_KEY_CREDENTIAL_GROUP)
                assert kept["api_key"] == "AIza-invented-key"
                assert kept["provider"] == "gemini"

                # Choosing that provider again finds it.
                client.post("/api/translation/configure", json={"provider": "gemini"})
                key = translation_api._load_api_key_for("gemini", "gemini")
                assert key == "AIza-invented-key"

                # The user's own "clear key" removes it.
                client.post("/api/translation/clear-api-key")
                assert translation_api._load_api_key() is None
        finally:
            translation_api._delete_api_key()


def test_clear_api_key_endpoint():
    """POST /api/translation/clear-api-key removes the stored key and returns ok."""
    with patch("backend.api.translation._delete_api_key") as mock_delete:
        response = client.post("/api/translation/clear-api-key")
        assert response.status_code == 200
        assert response.json() == {"ok": True}
        mock_delete.assert_called_once()


def test_translate_requires_fields():
    """POST /api/translation/translate requires all fields."""
    response = client.post("/api/translation/translate", json={})
    assert response.status_code == 422


def test_translate_batch_requires_fields():
    """POST /api/translation/translate-batch requires all fields."""
    response = client.post("/api/translation/translate-batch", json={})
    assert response.status_code == 422


def test_translate_rejects_unconfigured_provider():
    """Translation should fail when no provider is configured.

    The config write flows to the session-isolated settings.json (see conftest),
    which the subsequent translate call reads.
    """
    client.post(
        "/api/translation/configure",
        json={
            "provider": None,
            "model": None,
            "api_key": None,
            "target_language": "en",
        },
    )
    response = client.post(
        "/api/translation/translate",
        json={
            "type": "message",
            "message_id": 1,
            "service": "hinatazaka46",
            "member_path": "日向坂46/messages/34 空野 ひかり/58 空野 ひかり",
            "target_language": "en",
        },
    )
    assert response.status_code == 400
    assert "provider" in response.json()["detail"].lower()
