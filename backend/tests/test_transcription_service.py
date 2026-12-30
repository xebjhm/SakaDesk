import json
from pathlib import Path

import httpx
import pytest
import respx

from backend.services.ai_errors import (
    EmptyOutputError,
    IncompleteOutputError,
    SafetyBlockedError,
)
from backend.services.transcription_service import (
    TranscriptionStorage,
    TranscriptionResult,
    TranscriptionSegment,
    GeminiTranscriptionProvider,
    _build_transcription_system_instruction,
    _clean_cjk_spaces,
)

_GEMINI_URL = (
    "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent"
)


def _empty_segments_response() -> httpx.Response:
    return httpx.Response(
        200,
        json={"candidates": [{"content": {"parts": [{"text": '{"segments": []}'}]}}]},
    )


class TestTranscriptionStorage:
    """Tests for JSON sidecar read/write."""

    def test_save_and_load_roundtrip(self, tmp_path: Path):
        storage = TranscriptionStorage()
        member_dir = tmp_path / "service" / "messages" / "1 Group" / "2 Member"
        member_dir.mkdir(parents=True)

        result = TranscriptionResult(
            message_id=123,
            media_type="voice",
            language="ja",
            model="faster-whisper-medium",
            duration_seconds=10.5,
            full_text="こんにちは",
            segments=[
                TranscriptionSegment(
                    start=0.0, end=2.0, text="こんにちは", confidence=0.95
                ),
            ],
        )

        storage.save(member_dir, result)

        loaded = storage.load(member_dir, 123)
        assert loaded is not None
        assert loaded.message_id == 123
        assert loaded.full_text == "こんにちは"
        assert loaded.segments[0].confidence == 0.95
        assert loaded.model == "faster-whisper-medium"

    def test_load_returns_none_when_missing(self, tmp_path: Path):
        storage = TranscriptionStorage()
        assert storage.load(tmp_path, 999) is None

    def test_wrong_shape_json_self_heals(self, tmp_path: Path):
        """SD-BE-API-16: valid JSON that isn't the expected shape (e.g. `{}` after
        a partial write) must not KeyError forever — load returns None and a
        subsequent save recovers instead of 500ing."""
        storage = TranscriptionStorage()
        member_dir = tmp_path / "member"
        member_dir.mkdir()
        # Well-formed JSON, wrong shape (no "transcriptions" list).
        (member_dir / TranscriptionStorage.FILENAME).write_text("{}", encoding="utf-8")

        # load() does not raise; treats it as empty.
        assert storage.load(member_dir, 1) is None

        # save() recovers by starting fresh rather than KeyError-ing.
        storage.save(
            member_dir,
            TranscriptionResult(
                message_id=1,
                media_type="voice",
                language="ja",
                model="m",
                duration_seconds=1.0,
                full_text="hi",
                segments=[],
            ),
        )
        assert storage.load(member_dir, 1) is not None

    def test_save_and_load_preserves_no_speech(self, tmp_path: Path):
        """An audio-less message is stored as an empty no_speech transcript."""
        storage = TranscriptionStorage()
        member_dir = tmp_path / "member"
        member_dir.mkdir()

        result = TranscriptionResult(
            message_id=7,
            media_type="video",
            language="ja",
            model="gemini-3.1-flash-lite",
            duration_seconds=2.4,
            full_text="",
            segments=[],
            no_speech=True,
        )
        storage.save(member_dir, result)

        loaded = storage.load(member_dir, 7)
        assert loaded is not None
        assert loaded.no_speech is True
        assert loaded.segments == []
        assert loaded.full_text == ""

    def test_load_defaults_no_speech_false_for_legacy_entries(self, tmp_path: Path):
        """Transcripts written before the no_speech field load as no_speech=False."""
        storage = TranscriptionStorage()
        member_dir = tmp_path / "member"
        member_dir.mkdir()
        (member_dir / TranscriptionStorage.FILENAME).write_text(
            json.dumps(
                {
                    "version": 1,
                    "transcriptions": [
                        {
                            "message_id": 9,
                            "media_type": "voice",
                            "language": "ja",
                            "model": "m",
                            "duration_seconds": 1.0,
                            "full_text": "やあ",
                            "segments": [],
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )

        loaded = storage.load(member_dir, 9)
        assert loaded is not None
        assert loaded.no_speech is False

    def test_save_appends_to_existing(self, tmp_path: Path):
        storage = TranscriptionStorage()
        member_dir = tmp_path / "member"
        member_dir.mkdir()

        r1 = TranscriptionResult(
            message_id=1,
            media_type="voice",
            language="ja",
            model="m",
            duration_seconds=5.0,
            full_text="first",
            segments=[
                TranscriptionSegment(start=0.0, end=1.0, text="first", confidence=0.9)
            ],
        )
        r2 = TranscriptionResult(
            message_id=2,
            media_type="video",
            language="ja",
            model="m",
            duration_seconds=3.0,
            full_text="second",
            segments=[
                TranscriptionSegment(start=0.0, end=1.0, text="second", confidence=0.8)
            ],
        )

        storage.save(member_dir, r1)
        storage.save(member_dir, r2)

        assert storage.load(member_dir, 1) is not None
        assert storage.load(member_dir, 2) is not None

    def test_save_overwrites_existing_message_id(self, tmp_path: Path):
        storage = TranscriptionStorage()
        member_dir = tmp_path / "member"
        member_dir.mkdir()

        r1 = TranscriptionResult(
            message_id=1,
            media_type="voice",
            language="ja",
            model="old",
            duration_seconds=5.0,
            full_text="old text",
            segments=[
                TranscriptionSegment(start=0.0, end=1.0, text="old", confidence=0.5)
            ],
        )
        r2 = TranscriptionResult(
            message_id=1,
            media_type="voice",
            language="ja",
            model="new",
            duration_seconds=5.0,
            full_text="new text",
            segments=[
                TranscriptionSegment(start=0.0, end=1.0, text="new", confidence=0.9)
            ],
        )

        storage.save(member_dir, r1)
        storage.save(member_dir, r2)

        loaded = storage.load(member_dir, 1)
        assert loaded is not None
        assert loaded.model == "new"
        assert loaded.full_text == "new text"

    def test_concurrent_saves_do_not_drop_entries(self, tmp_path: Path):
        """SD-BE-API-07: two transcriptions for different messages in the same
        member dir may save concurrently (each save runs in a worker thread).
        The per-dir lock must serialize the read-modify-write so neither entry is
        lost to a last-writer-wins race on the shared base file."""
        import threading

        storage = TranscriptionStorage()
        member_dir = tmp_path / "member"
        member_dir.mkdir()

        def _make(mid: int) -> TranscriptionResult:
            return TranscriptionResult(
                message_id=mid,
                media_type="voice",
                language="ja",
                model="m",
                duration_seconds=1.0,
                full_text=f"text-{mid}",
                segments=[],
            )

        # Many interleaved concurrent saves of distinct message_ids.
        ids = list(range(50))
        start = threading.Barrier(len(ids))

        def _worker(mid: int) -> None:
            start.wait()  # maximize overlap of the load→mutate→write window
            storage.save(member_dir, _make(mid))

        threads = [threading.Thread(target=_worker, args=(mid,)) for mid in ids]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        # Every entry must survive — no silent drops.
        for mid in ids:
            loaded = storage.load(member_dir, mid)
            assert loaded is not None, f"message {mid} was dropped by a save race"

    def test_transcriptions_json_format(self, tmp_path: Path):
        """Verify the on-disk format matches the spec."""
        storage = TranscriptionStorage()
        member_dir = tmp_path / "member"
        member_dir.mkdir()

        result = TranscriptionResult(
            message_id=42,
            media_type="voice",
            language="ja",
            model="faster-whisper-medium",
            duration_seconds=10.0,
            full_text="test",
            segments=[
                TranscriptionSegment(start=0.0, end=1.0, text="test", confidence=0.9),
            ],
        )
        storage.save(member_dir, result)

        raw = json.loads(
            (member_dir / "transcriptions.json").read_text(encoding="utf-8")
        )
        assert raw["version"] == 1
        assert isinstance(raw["transcriptions"], list)
        assert raw["transcriptions"][0]["message_id"] == 42
        assert "created_at" in raw["transcriptions"][0]


class TestUnreadableFile:
    """An unreadable transcriptions.json is set aside, never overwritten."""

    @staticmethod
    def _result(message_id: int, text: str = "おはよう🌸") -> TranscriptionResult:
        return TranscriptionResult(
            message_id=message_id,
            media_type="voice",
            language="ja",
            model="m",
            duration_seconds=1.0,
            full_text=text,
            segments=[],
        )

    @staticmethod
    def _copies(room: Path) -> list[bytes]:
        return [
            p.read_bytes()
            for p in room.iterdir()
            if p.name.startswith(f"{TranscriptionStorage.FILENAME}.corrupt-")
        ]

    @pytest.mark.parametrize(
        "raw",
        ["{「おはよう」".encode(), b"\xff\xfe not utf-8", b"{}"],
        ids=["broken-json", "not-utf-8", "wrong-shape"],
    )
    @pytest.mark.parametrize("first", ["load", "save"])
    def test_its_bytes_are_kept_and_the_room_works_on(
        self, tmp_path: Path, raw: bytes, first: str
    ):
        storage = TranscriptionStorage()
        (tmp_path / storage.FILENAME).write_bytes(raw)
        if first == "load":
            assert storage.load(tmp_path, 1) is None
        storage.save(tmp_path, self._result(1))
        assert self._copies(tmp_path) == [raw]
        loaded = TranscriptionStorage().load(tmp_path, 1)
        assert loaded is not None and loaded.full_text == "おはよう🌸"

    def test_a_file_that_cannot_be_moved_is_not_written(
        self, tmp_path: Path, monkeypatch
    ):
        monkeypatch.setattr(
            "backend.services.transcription_service.set_aside", lambda *_a, **_k: None
        )
        storage = TranscriptionStorage()
        file_path = tmp_path / storage.FILENAME
        file_path.write_bytes(b"{broken")
        with pytest.raises(OSError):
            storage.save(tmp_path, self._result(1))
        assert file_path.read_bytes() == b"{broken"
        # Kept in memory for this run.
        assert storage.load(tmp_path, 1) is not None

    def test_a_file_that_cannot_be_opened_is_left_where_it_is(
        self, tmp_path: Path, monkeypatch
    ):
        """A locked file may be fine: it is neither moved nor overwritten."""
        storage = TranscriptionStorage()
        storage.save(tmp_path, self._result(1))
        before = (tmp_path / storage.FILENAME).read_bytes()

        def locked(*_a, **_k):
            raise PermissionError("locked")

        with monkeypatch.context() as m:
            m.setattr(Path, "read_text", locked)
            with pytest.raises(PermissionError):
                storage.save(tmp_path, self._result(2))
        assert (tmp_path / storage.FILENAME).read_bytes() == before
        assert self._copies(tmp_path) == []

    def test_the_next_save_also_writes_what_could_not_be_saved(
        self, tmp_path: Path, monkeypatch
    ):
        storage = TranscriptionStorage()

        def full(*_a, **_k):
            raise OSError("disk full")

        with monkeypatch.context() as m:
            m.setattr("backend.services.transcription_service.atomic_write_json", full)
            with pytest.raises(OSError):
                storage.save(tmp_path, self._result(1, "こんにちは"))
        storage.save(tmp_path, self._result(2, "おやすみ🌙"))
        saved = TranscriptionStorage().load_all(tmp_path)
        assert {r.message_id: r.full_text for r in saved} == {
            1: "こんにちは",
            2: "おやすみ🌙",
        }

    def test_reading_an_unsaved_result_saves_it_once_the_disk_works(
        self, tmp_path: Path, monkeypatch
    ):
        storage = TranscriptionStorage()

        def full(*_a, **_k):
            raise OSError("disk full")

        with monkeypatch.context() as m:
            m.setattr("backend.services.transcription_service.atomic_write_json", full)
            with pytest.raises(OSError):
                storage.save(tmp_path, self._result(1))
            assert storage.load(tmp_path, 1) is not None
            assert storage.is_unsaved(tmp_path, 1)
        assert storage.load(tmp_path, 1) is not None
        assert not storage.is_unsaved(tmp_path, 1)
        assert TranscriptionStorage().load(tmp_path, 1) is not None

    def test_a_read_during_a_newer_save_returns_the_newer_one(
        self, tmp_path: Path, monkeypatch
    ):
        storage = TranscriptionStorage()

        def full(*_a, **_k):
            raise OSError("disk full")

        with monkeypatch.context() as m:
            m.setattr("backend.services.transcription_service.atomic_write_json", full)
            with pytest.raises(OSError):
                storage.save(tmp_path, self._result(1, "前の文字起こし"))
        retry = storage._retry_unsaved

        def newer_save_first(room: Path):
            storage.save(room, self._result(1, "新しい文字起こし🌸"))
            return retry(room)

        monkeypatch.setattr(storage, "_retry_unsaved", newer_save_first)
        loaded = storage.load(tmp_path, 1)
        assert loaded is not None and loaded.full_text == "新しい文字起こし🌸"

    def test_an_entry_without_an_id_is_kept_and_stops_nothing(self, tmp_path: Path):
        storage = TranscriptionStorage()
        file_path = tmp_path / storage.FILENAME
        file_path.write_text(
            json.dumps({"version": 1, "transcriptions": [{"full_text": "春🌸"}]}),
            encoding="utf-8",
        )
        assert storage.load(tmp_path, 1) is None
        storage.save(tmp_path, self._result(1))
        assert storage.load(tmp_path, 1) is not None
        entries = json.loads(file_path.read_text(encoding="utf-8"))["transcriptions"]
        assert entries[0] == {"full_text": "春🌸"}


class TestGeminiTranscriptionProvider:
    """Verify GeminiTranscriptionProvider construction."""

    def test_instantiates_with_api_key(self):
        provider = GeminiTranscriptionProvider(api_key="test-key")
        assert provider._api_key == "test-key"
        assert provider.model == "gemini-3.5-flash-lite"

    def test_custom_model(self):
        provider = GeminiTranscriptionProvider(
            api_key="test-key", model="gemini-3-flash-preview"
        )
        assert provider._model == "gemini-3-flash-preview"


class TestGeminiPayloadHardening:
    """Guards against Gemini fabricating transcripts for silent/near-silent media."""

    @pytest.mark.asyncio
    async def test_transcribe_sends_no_sampling_parameters(self, tmp_path):
        audio = tmp_path / "clip.mp4"
        audio.write_bytes(b"\x00\x00\x00\x08ftyp")
        provider = GeminiTranscriptionProvider(api_key="k", model="m")

        with respx.mock:
            route = respx.post(_GEMINI_URL).mock(
                return_value=_empty_segments_response()
            )
            await provider.transcribe(audio)

        payload = json.loads(route.calls.last.request.content)
        # Deprecated since Gemini 3.5; later models may refuse them.
        assert not {"temperature", "topP", "topK"} & set(payload["generationConfig"])
        # The guard against a made-up transcript for silent audio.
        rules = payload["system_instruction"]["parts"][0]["text"]
        assert "Never invent" in rules

    @pytest.mark.asyncio
    async def test_mp4_sent_as_video_mime(self, tmp_path):
        audio = tmp_path / "clip.mp4"
        audio.write_bytes(b"\x00\x00\x00\x08ftyp")
        provider = GeminiTranscriptionProvider(api_key="k", model="m")

        with respx.mock:
            route = respx.post(_GEMINI_URL).mock(
                return_value=_empty_segments_response()
            )
            await provider.transcribe(audio)

        payload = json.loads(route.calls.last.request.content)
        part = payload["contents"][0]["parts"][0]
        assert part["inline_data"]["mime_type"] == "video/mp4"


class TestCutOffOutput:
    """A cut-off answer is an error, never a complete-looking transcript."""

    @staticmethod
    def _answer(**candidate) -> httpx.Response:
        text = json.dumps(
            {"segments": [{"start_time": "0:00", "text": "おはよう🌸"}]},
            ensure_ascii=False,
        )
        return httpx.Response(
            200,
            json={
                "candidates": [{"content": {"parts": [{"text": text}]}, **candidate}]
            },
        )

    @pytest.mark.asyncio
    @pytest.mark.parametrize("reason", ["MAX_TOKENS", "RECITATION", "OTHER"])
    async def test_a_cut_off_answer_is_refused_even_when_it_parses(
        self, tmp_path, reason
    ):
        audio = tmp_path / "clip.m4a"
        audio.write_bytes(b"abc")
        provider = GeminiTranscriptionProvider(api_key="k", model="m")
        with respx.mock:
            respx.post(_GEMINI_URL).mock(return_value=self._answer(finishReason=reason))
            with pytest.raises(IncompleteOutputError) as err:
                await provider.transcribe(audio)
        assert err.value.code == "incomplete"

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "candidate",
        [{"finishReason": "STOP"}, {"finishReason": ""}, {"finishReason": None}, {}],
    )
    async def test_a_normal_or_absent_finish_reason_is_accepted(
        self, tmp_path, candidate
    ):
        audio = tmp_path / "clip.m4a"
        audio.write_bytes(b"abc")
        provider = GeminiTranscriptionProvider(api_key="k", model="m")
        with respx.mock:
            respx.post(_GEMINI_URL).mock(return_value=self._answer(**candidate))
            full_text, segments = await provider.transcribe(audio)
        assert full_text == "おはよう🌸"
        assert len(segments) == 1


class TestGeminiAnswer:
    """What a real-shaped Gemini answer becomes."""

    @staticmethod
    async def _transcribe(tmp_path: Path, body: dict):
        audio = tmp_path / "clip.m4a"
        audio.write_bytes(b"abc")
        with respx.mock:
            respx.post(_GEMINI_URL).mock(return_value=httpx.Response(200, json=body))
            return await GeminiTranscriptionProvider(api_key="k", model="m").transcribe(
                audio
            )

    @staticmethod
    def _body(text: str, reason: str = "STOP") -> dict:
        return {
            "candidates": [
                {"content": {"parts": [{"text": text}]}, "finishReason": reason}
            ]
        }

    @classmethod
    def _segments_body(cls, *segments: tuple[float, str]) -> dict:
        items = [{"start_time": f"0:{s:04.1f}", "text": t} for s, t in segments]
        return cls._body(json.dumps({"segments": items}, ensure_ascii=False))

    @pytest.mark.asyncio
    async def test_each_segment_ends_where_the_next_begins(self, tmp_path):
        full_text, segments = await self._transcribe(
            tmp_path,
            self._segments_body(
                (0.5, "おは よう🌸"),
                (3.0, "  "),  # blank: skipped, not a subtitle
                (4, "今日はいい天気(笑)"),
                (9.5, "またね"),
            ),
        )
        assert full_text == "おはよう🌸今日はいい天気(笑)またね"
        assert [(s.start, s.end, s.text) for s in segments] == [
            (0.5, 4.0, "おはよう🌸"),
            (4.0, 9.5, "今日はいい天気(笑)"),
            # The last one gets the average length: (9.5 - 0.5) / 2.
            (9.5, 14.0, "またね"),
        ]

    @pytest.mark.asyncio
    async def test_times_past_the_first_minute(self, tmp_path):
        """Asked for seconds, Gemini wrote 1:09 as 109, shown as 1:49."""
        times = ["0:57", "1:09", " 01:15.5 ", "2:16", "1:00:05"]
        items = [{"start_time": t, "text": "春"} for t in times]
        _, segments = await self._transcribe(
            tmp_path, self._body(json.dumps({"segments": items}))
        )
        assert [s.start for s in segments] == [57.0, 69.0, 75.5, 136.0, 3605.0]

    @pytest.mark.asyncio
    async def test_a_time_that_cannot_be_read_keeps_its_text(self, tmp_path):
        """A bare number is not guessed at: it could be either notation."""
        from structlog.testing import capture_logs

        times = ["0:05", "109", 109, "1:75", None, "1:20"]
        items = [{"start_time": t, "text": "春"} for t in times]
        with capture_logs() as logs:
            full_text, segments = await self._transcribe(
                tmp_path, self._body(json.dumps({"segments": items}))
            )
        assert full_text == "春" * 6
        assert [s.start for s in segments] == [5.0, 5.0, 5.0, 5.0, 5.0, 80.0]
        assert {
            "event": "transcription_times_unread",
            "segments": 4,
            "log_level": "warning",
        } in logs

    @pytest.mark.asyncio
    async def test_a_single_segment_gets_ten_seconds(self, tmp_path):
        full_text, segments = await self._transcribe(
            tmp_path, self._segments_body((2.5, "おやすみ🌙"))
        )
        assert full_text == "おやすみ🌙"
        assert [(s.start, s.end) for s in segments] == [(2.5, 12.5)]

    @pytest.mark.asyncio
    async def test_a_safety_block_names_the_blocked_category(self, tmp_path):
        ratings = [
            {"category": "HARM_A", "blocked": True},
            {"category": "HARM_B"},
        ]
        body = {"candidates": [{"finishReason": "SAFETY", "safetyRatings": ratings}]}
        with pytest.raises(SafetyBlockedError) as err:
            await self._transcribe(tmp_path, body)
        assert "HARM_A" in str(err.value)
        assert "HARM_B" not in str(err.value)

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "body",
        [
            {},
            {"candidates": []},
            {"candidates": [{"finishReason": "STOP"}]},
            {"candidates": [{"content": {"parts": []}, "finishReason": "STOP"}]},
        ],
    )
    async def test_an_answer_without_content_is_an_error(self, tmp_path, body):
        with pytest.raises(EmptyOutputError):
            await self._transcribe(tmp_path, body)

    @pytest.mark.asyncio
    async def test_a_refused_recording_is_a_safety_block(self, tmp_path):
        body = {"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}}
        with pytest.raises(SafetyBlockedError):
            await self._transcribe(tmp_path, body)

    @pytest.mark.asyncio
    async def test_broken_json_that_was_cut_off_is_incomplete(self, tmp_path):
        with pytest.raises(IncompleteOutputError):
            await self._transcribe(
                tmp_path, self._body('{"segments": [{"text": "おは', "MAX_TOKENS")
            )

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "text",
        [
            '{"segments": [{"text": "おは',
            "{}",
            '["おはよう"]',
            "null",
            '{"segments": null}',
            # A segment without its text, alone or among good ones.
            '{"segments": [{"start_time": "0:00"}]}',
            '{"segments": [{"start_time": "0:00", "text": "おはよう"}, {"start_time": "0:04"}]}',
            '{"segments": [{"start_time": "0:00", "text": null}]}',
            '{"segments": ["おはよう"]}',
        ],
    )
    async def test_a_malformed_answer_is_bad_response_not_silence(self, tmp_path, text):
        with pytest.raises(EmptyOutputError) as err:
            await self._transcribe(tmp_path, self._body(text))
        assert err.value.code == "bad_response"
        assert "おは" not in str(err.value)


class TestFilesApiCleanup:
    """SD-BE-API-17: large uploads to the Gemini Files API are deleted afterward."""

    @pytest.mark.asyncio
    async def test_large_upload_is_deleted(self, tmp_path, monkeypatch):
        provider = GeminiTranscriptionProvider(api_key="k", model="m")
        # Force the File API path without allocating a real 15MB+ file.
        monkeypatch.setattr(provider, "_INLINE_SIZE_LIMIT", 4)
        audio = tmp_path / "clip.mp4"
        audio.write_bytes(b"\x00\x00\x00\x18ftypmp42-bigger-than-limit")

        file_uri = "https://generativelanguage.googleapis.com/v1beta/files/abc-123"

        async def fake_upload(self, audio_bytes, mime_type, client):
            return file_uri

        monkeypatch.setattr(GeminiTranscriptionProvider, "_upload_file", fake_upload)

        with respx.mock:
            respx.post(_GEMINI_URL).mock(return_value=_empty_segments_response())
            delete_route = respx.delete(file_uri).mock(return_value=httpx.Response(200))
            await provider.transcribe(audio)

        # The uploaded file must be cleaned up after generateContent.
        assert delete_route.called

    @pytest.mark.asyncio
    async def test_delete_failure_does_not_break_transcription(
        self, tmp_path, monkeypatch
    ):
        provider = GeminiTranscriptionProvider(api_key="k", model="m")
        monkeypatch.setattr(provider, "_INLINE_SIZE_LIMIT", 4)
        audio = tmp_path / "clip.mp4"
        audio.write_bytes(b"\x00\x00\x00\x18ftypmp42-bigger-than-limit")

        file_uri = "https://generativelanguage.googleapis.com/v1beta/files/xyz"

        async def fake_upload(self, audio_bytes, mime_type, client):
            return file_uri

        monkeypatch.setattr(GeminiTranscriptionProvider, "_upload_file", fake_upload)

        with respx.mock:
            respx.post(_GEMINI_URL).mock(return_value=_empty_segments_response())
            respx.delete(file_uri).mock(return_value=httpx.Response(500))
            # A failed cleanup must not raise — transcription still returns.
            full_text, segments = await provider.transcribe(audio)
        assert segments == []


class TestSystemInstruction:
    """The transcription prompt must not encourage guessing."""

    def test_instruction_forbids_inventing_words(self):
        instr = _build_transcription_system_instruction(
            member_name="風間花音", group_name="日向坂46"
        )
        lowered = instr.lower()
        # The old prompt said "transcribe your best guess" — that invited
        # fabrication on silent audio.
        assert "best guess" not in lowered
        assert "never invent" in lowered


class TestCleanCjkSpaces:
    """Tests for CJK space cleanup."""

    def test_removes_spaces_between_cjk(self):
        assert _clean_cjk_spaces("皆 さん こんばんは") == "皆さんこんばんは"

    def test_keeps_spaces_between_cjk_and_ascii(self):
        assert _clean_cjk_spaces("日向坂 46") == "日向坂 46"

    def test_keeps_ascii_spaces(self):
        assert _clean_cjk_spaces("hello world") == "hello world"

    def test_mixed_content(self):
        result = _clean_cjk_spaces("日向坂 46 の メンバー です")
        assert "日向坂 46" in result
        assert "のメンバーです" in result


class TestLoadRawLogsNoPath:
    """An unreadable sidecar is logged with a reason code only (spec 1.7)."""

    @pytest.mark.parametrize(
        ("content", "reason"),
        [("{not json", "corrupt"), ('{"version": 1}', "malformed")],
    )
    def test_unreadable_file_logs_reason_without_path(
        self, tmp_path: Path, content: str, reason: str
    ) -> None:
        from structlog.testing import capture_logs

        room = tmp_path / "34 空野 ひかり"
        room.mkdir()
        (room / TranscriptionStorage.FILENAME).write_text(content, encoding="utf-8")
        with capture_logs() as logs:
            assert TranscriptionStorage().load_all(room) == []
        events = [e for e in logs if e["event"] == "transcriptions_unreadable"]
        assert events == [
            {
                "event": "transcriptions_unreadable",
                "log_level": "warning",
                "reason": reason,
            }
        ]
        assert str(tmp_path) not in repr(logs)
