"""A repeated translation or transcription request joins the one still running.

A message bubble that scrolls away and back shows its idle button again while
the first paid call runs, so the same request can arrive twice.
"""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from structlog.testing import capture_logs

from backend.api import transcription as transcription_api
from backend.api import translation as translation_api
from backend.api.errors import CodedHTTPException
from backend.services import translation_service
from backend.services.ai_errors import IncompleteOutputError
from backend.services.transcription_service import (
    GeminiTranscriptionProvider,
    TranscriptionResult,
    TranscriptionSegment,
)

MEMBER = "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"
TEXT = "おはよう🌸"


class _Gate:
    """A provider call that waits until released; counts how often it is made."""

    def __init__(self, answer, error: Exception | None = None):
        self.calls = 0
        self.release = asyncio.Event()
        self._answer = answer
        self._error = error

    async def __call__(self, *_args, **_kwargs):
        self.calls += 1
        await self.release.wait()
        if self._error is not None:
            raise self._error
        return self._answer


async def _until(condition) -> None:
    async with asyncio.timeout(5):
        while not condition():
            await asyncio.sleep(0)


def _joined(logs, kind: str) -> bool:
    return any(e["event"] == "ai_request_joined" and e["kind"] == kind for e in logs)


@pytest.fixture
def member_dir(tmp_path: Path, monkeypatch) -> Path:
    """A room with one voice message (500) and two text messages (1, 2)."""
    path = tmp_path / MEMBER
    (path / "voice").mkdir(parents=True)
    (path / "voice" / "500.m4a").write_bytes(b"fake audio")
    media = "messages/34 空野 ひかり/58 空野 ひかり/voice/500.m4a"
    messages = [
        {"id": 500, "type": "voice", "media_file": media},
        {"id": 1, "type": "text", "content": TEXT},
        {"id": 2, "type": "text", "content": "おやすみ🌙"},
    ]
    (path / "messages.json").write_text(
        json.dumps({"messages": messages}, ensure_ascii=False), encoding="utf-8"
    )
    monkeypatch.setattr(transcription_api, "get_output_dir", lambda: tmp_path)
    monkeypatch.setattr(translation_api, "get_output_dir", lambda: tmp_path)
    monkeypatch.setattr(transcription_api, "_get_gemini_api_key", lambda _p: "k")
    monkeypatch.setattr(
        "backend.services.settings_store.load_config",
        AsyncMock(return_value={"translation_provider": "gemini"}),
    )
    return path


def _transcribe(force: bool = False) -> asyncio.Task:
    return asyncio.create_task(
        transcription_api.transcribe(
            transcription_api.TranscribeRequest(
                message_id=500, service="hinatazaka46", member_path=MEMBER, force=force
            )
        )
    )


def _saved_result(text: str) -> TranscriptionResult:
    return TranscriptionResult(
        message_id=500,
        media_type="voice",
        language="ja",
        model="m",
        duration_seconds=1.0,
        full_text=text,
        segments=[TranscriptionSegment(start=0.0, end=1.0, text=text)],
    )


def _use_translation_provider(monkeypatch, gate: _Gate) -> None:
    class _Provider:
        async def translate(self, prompt, system_instruction=None):
            return await gate(prompt)

    monkeypatch.setattr(
        translation_api,
        "_get_provider_from_config",
        AsyncMock(side_effect=lambda: _Provider()),
    )


def _translate(message_id: int = 1, language: str = "en") -> asyncio.Task:
    return asyncio.create_task(
        translation_api.translate(
            translation_api.TranslateRequest(
                type="message",
                message_id=message_id,
                service="hinatazaka46",
                member_path=MEMBER,
                target_language=language,
            )
        )
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("force", [False, True])
async def test_a_second_transcription_joins_the_running_one(
    member_dir, monkeypatch, force
):
    gate = _Gate((TEXT, [TranscriptionSegment(start=0.0, end=1.0, text=TEXT)]))
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)
    with capture_logs() as logs:
        first = _transcribe(force)
        await _until(lambda: gate.calls == 1)
        second = _transcribe(force)
        await _until(lambda: gate.calls > 1 or _joined(logs, "transcription"))
        gate.release.set()
        answers = await asyncio.gather(first, second)
    assert gate.calls == 1
    assert answers[0] == answers[1]
    assert answers[0]["transcription"]["full_text"] == TEXT
    assert TEXT not in repr(logs)


@pytest.mark.asyncio
async def test_a_transcription_is_saved_even_when_its_caller_has_left(
    member_dir, monkeypatch
):
    gate = _Gate((TEXT, [TranscriptionSegment(start=0.0, end=1.0, text=TEXT)]))
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)
    caller = _transcribe()
    await _until(lambda: gate.calls == 1)
    caller.cancel()
    with pytest.raises(asyncio.CancelledError):
        await caller
    gate.release.set()
    await _until(lambda: transcription_api.storage.load(member_dir, 500) is not None)
    await _until(lambda: not translation_service._in_flight)
    saved = transcription_api.storage.load(member_dir, 500)
    assert saved is not None and saved.full_text == TEXT


@pytest.mark.asyncio
async def test_a_second_translation_joins_the_running_one(member_dir, monkeypatch):
    gate = _Gate("Good morning🌸")
    _use_translation_provider(monkeypatch, gate)
    with capture_logs() as logs:
        first = _translate()
        await _until(lambda: gate.calls == 1)
        second = _translate()
        await _until(lambda: gate.calls > 1 or _joined(logs, "message"))
        gate.release.set()
        answers = await asyncio.gather(first, second)
    assert gate.calls == 1
    assert [a["translation"] for a in answers] == ["Good morning🌸"] * 2
    assert TEXT not in repr(logs)


@pytest.mark.asyncio
async def test_another_message_or_language_is_not_joined(member_dir, monkeypatch):
    gate = _Gate("x")
    _use_translation_provider(monkeypatch, gate)
    tasks = [_translate(1, "en"), _translate(2, "en"), _translate(1, "zh-TW")]
    await _until(lambda: gate.calls == 3)
    gate.release.set()
    await asyncio.gather(*tasks)
    assert gate.calls == 3


@pytest.mark.asyncio
async def test_a_failure_reaches_every_caller_and_the_next_request_runs_again(
    member_dir, monkeypatch
):
    gate = _Gate("", error=IncompleteOutputError("cut off"))
    _use_translation_provider(monkeypatch, gate)
    with capture_logs() as logs:
        first = _translate()
        await _until(lambda: gate.calls == 1)
        second = _translate()
        await _until(lambda: gate.calls > 1 or _joined(logs, "message"))
        gate.release.set()
        results = await asyncio.gather(first, second, return_exceptions=True)
        assert gate.calls == 1
        assert all(isinstance(r, CodedHTTPException) for r in results)
        assert [r.code for r in results] == ["incomplete", "incomplete"]
        with pytest.raises(CodedHTTPException):
            await _translate()
    assert gate.calls == 2
    assert not any(e["event"] == "background_task.failed" for e in logs)


@pytest.mark.asyncio
async def test_a_transcript_saved_after_the_first_check_is_not_paid_for_again(
    member_dir, monkeypatch
):
    """The first call saves and ends between the second one's check and its join."""
    gate = _Gate(("x", []))
    gate.release.set()
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)
    storage = transcription_api.storage
    real_load = storage.load
    checks: list[int] = []

    def load(room, message_id):
        found = real_load(room, message_id)
        checks.append(message_id)
        if len(checks) == 1:
            storage.save(room, _saved_result(TEXT))
        return found

    monkeypatch.setattr(storage, "load", load)
    with capture_logs() as logs:
        answer = await _transcribe()
    assert gate.calls == 0
    assert answer["transcription"]["full_text"] == TEXT
    assert any(e["event"] == "transcription_reused" for e in logs)


@pytest.mark.asyncio
async def test_a_forced_run_that_joins_a_reused_transcript_still_runs(
    member_dir, monkeypatch
):
    gate = _Gate((TEXT, [TranscriptionSegment(start=0.0, end=1.0, text=TEXT)]))
    gate.release.set()
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)
    storage = transcription_api.storage
    checks: list[int] = []
    release = threading.Event()

    def load(_room, message_id):
        checks.append(message_id)
        if len(checks) == 1:
            return None
        release.wait(5)
        return _saved_result("前の文字起こし")

    monkeypatch.setattr(storage, "load", load)
    with capture_logs() as logs:
        unforced = _transcribe()
        await _until(lambda: len(checks) == 2)
        forced = _transcribe(force=True)
        await _until(lambda: gate.calls or _joined(logs, "transcription"))
        release.set()
        old, fresh = await asyncio.gather(unforced, forced)
    assert old["transcription"]["full_text"] == "前の文字起こし"
    assert fresh["transcription"]["full_text"] == TEXT
    assert gate.calls == 1


@pytest.mark.asyncio
async def test_a_forced_run_joins_a_running_unforced_one(member_dir, monkeypatch):
    gate = _Gate((TEXT, [TranscriptionSegment(start=0.0, end=1.0, text=TEXT)]))
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)
    with capture_logs() as logs:
        first = _transcribe()
        await _until(lambda: gate.calls == 1)
        second = _transcribe(force=True)
        await _until(lambda: gate.calls > 1 or _joined(logs, "transcription"))
        gate.release.set()
        await asyncio.gather(first, second)
    assert gate.calls == 1


@pytest.mark.asyncio
async def test_a_failed_save_is_logged_even_when_its_caller_has_left(
    member_dir, monkeypatch
):
    gate = _Gate((TEXT, [TranscriptionSegment(start=0.0, end=1.0, text=TEXT)]))
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)

    def refuse(*_args):
        raise PermissionError("C:/Users/x/secret")

    monkeypatch.setattr(transcription_api.storage, "save", refuse)
    with capture_logs() as logs:
        caller = _transcribe()
        await _until(lambda: gate.calls == 1)
        caller.cancel()
        with pytest.raises(asyncio.CancelledError):
            await caller
        gate.release.set()
        await _until(lambda: not translation_service._in_flight)
    assert {
        "event": "transcription_save_failed",
        "message_id": 500,
        "error_type": "PermissionError",
        "log_level": "error",
    } in logs
    assert "secret" not in repr(logs)
    assert TEXT not in repr(logs)


@pytest.mark.asyncio
async def test_a_failed_transcription_reaches_both_callers(member_dir, monkeypatch):
    gate = _Gate(None, error=IncompleteOutputError("cut off"))
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)
    with capture_logs() as logs:
        first = _transcribe()
        await _until(lambda: gate.calls == 1)
        second = _transcribe()
        await _until(lambda: gate.calls > 1 or _joined(logs, "transcription"))
        gate.release.set()
        results = await asyncio.gather(first, second, return_exceptions=True)
    assert gate.calls == 1
    assert [getattr(r, "code", None) for r in results] == ["incomplete"] * 2


@pytest.mark.asyncio
async def test_a_different_model_starts_its_own_transcription(member_dir, monkeypatch):
    gate = _Gate((TEXT, [TranscriptionSegment(start=0.0, end=1.0, text=TEXT)]))
    monkeypatch.setattr(GeminiTranscriptionProvider, "transcribe", gate)
    config = {"translation_provider": "gemini"}
    monkeypatch.setattr(
        "backend.services.settings_store.load_config",
        AsyncMock(side_effect=lambda: dict(config)),
    )
    models = [m["id"] for m in translation_api.GEMINI_MODELS[:2]]
    tasks = []
    for calls, model in enumerate(models, start=1):
        config["translation_model"] = model
        tasks.append(_transcribe(force=True))
        await _until(lambda n=calls: gate.calls == n)
    gate.release.set()
    answers = await asyncio.gather(*tasks)
    assert [a["transcription"]["model"] for a in answers] == models


@pytest.mark.asyncio
async def test_a_different_model_starts_its_own_translation(member_dir, monkeypatch):
    # One provider class for both, so only the model differs.
    gate = _Gate("Good morning🌸")

    class _Provider:
        def __init__(self, model: str):
            self._model = model

        async def translate(self, prompt, system_instruction=None):
            return await gate(prompt)

    monkeypatch.setattr(
        translation_api,
        "_get_provider_from_config",
        AsyncMock(side_effect=[_Provider("a"), _Provider("b")]),
    )
    tasks = [_translate(), _translate()]
    await _until(lambda: gate.calls == 2)
    gate.release.set()
    await asyncio.gather(*tasks)


@pytest.mark.asyncio
async def test_a_second_blog_translation_joins_the_running_one(monkeypatch):
    gate = _Gate(json.dumps({"0": "Good morning🌸"}))
    _use_translation_provider(monkeypatch, gate)

    def blog() -> asyncio.Task:
        return asyncio.create_task(
            translation_api.translate(
                translation_api.TranslateRequest(
                    type="blog_full",
                    service="hinatazaka46",
                    paragraphs=[TEXT],
                    target_language="en",
                )
            )
        )

    with capture_logs() as logs:
        first = blog()
        await _until(lambda: gate.calls == 1)
        second = blog()
        await _until(lambda: gate.calls > 1 or _joined(logs, "blog"))
        gate.release.set()
        answers = await asyncio.gather(first, second)
    assert gate.calls == 1
    assert [a["translations"] for a in answers] == [["Good morning🌸"]] * 2
