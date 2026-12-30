"""
Transcription service for SakaDesk.

Japanese audio transcription with Gemini or with Whisper on Groq: either returns
the text together with timestamped segments in one call (no model runs on this
PC and there is no alignment step). Requires an API key — there is no offline
fallback.

Storage: JSON sidecar files (transcriptions.json) alongside messages.json.
"""

import asyncio
import json
import re
import threading
import structlog
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional, cast
from urllib.parse import urlsplit

import httpx

from backend.services.ai_errors import (
    EmptyOutputError,
    FileTooLargeError,
    IncompleteOutputError,
    ProviderError,
    SafetyBlockedError,
    raise_no_candidates,
)
from backend.services.ai_models import BUILT_IN_MODEL, ModelCatalog
from backend.services.quarantine import set_aside
from backend.services.service_utils import atomic_write_json

logger = structlog.get_logger(__name__)

_TRANSCRIPTION_SYSTEM_INSTRUCTION = """You are transcribing audio from 坂道シリーズ (Sakamichi Series) idol group members — 日向坂46, 櫻坂46, 乃木坂46.

{context}

## Rules

- Transcribe spoken Japanese accurately, preserving the speaker's natural speech.
- **Use correct kanji for member names.** You know the 坂道シリーズ member roster —
  use the official kanji spellings (e.g., 片山紗希 not 片山咲, 石塚瑶季 not 石塚陽季).
- Keep all proper nouns accurate: member names, group names, song/single titles,
  concert names (ひな誕祭, W-KEYAKI FES.), show names (ひなあい, そこさく, 乃木坂工事中).
- **Use common-sense kanji.** Prefer everyday words over obscure homophone kanji:
  後半戦 (not 孤帆線), 本番 (not 本盤), 前半 (not 全般 unless contextually correct),
  楽屋 (not 額谷), 衣装 (not 異相), 収録 (not 就六), リハーサル, 打ち合わせ, etc.
- Preserve casual speech exactly as spoken. Do NOT formalize.
- Keep filler words and interjections: えーと, あのー, うーん, ふふ, えへへ, etc.
- Keep industry terms in their standard form: 選抜, フォーメーション, センター,
  アンダー, ひらがな日向, セトリ, ミーグリ, 握手会, 歌割り, etc.
- If the speaker laughs, note with (笑). Ignore background music/effects.
- If there is no audible speech (silence, music only, or ambient noise),
  return an empty segments array. Never invent or guess words that were not
  clearly spoken — an empty result is correct when nobody is talking.

## Output

Output only the transcription text. No timestamps, no labels, no commentary."""


def _build_transcription_system_instruction(
    member_name: Optional[str] = None,
    group_name: Optional[str] = None,
) -> str:
    """Build transcription system instruction with speaker context."""
    if group_name and member_name:
        context = f"Speaker: {member_name} ({group_name})"
    elif member_name:
        context = f"Speaker: {member_name}"
    elif group_name:
        context = f"Group: {group_name}"
    else:
        context = ""

    return _TRANSCRIPTION_SYSTEM_INSTRUCTION.format(context=context)


@dataclass
class TranscriptionSegment:
    start: float
    end: float
    text: str
    confidence: float = 1.0


@dataclass
class TranscriptionResult:
    message_id: int
    media_type: Literal["voice", "video"]
    language: str
    model: str
    duration_seconds: float
    full_text: str
    segments: list[TranscriptionSegment]
    # True when the media has no audible speech (e.g. a silent video with no
    # audio track). Stored as an empty transcript so the UI can show a
    # "no speech" note instead of triggering a fabricated re-transcription.
    no_speech: bool = False
    created_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )


_GEMINI_HOST = "generativelanguage.googleapis.com"


def _is_gemini_url(url: object) -> bool:
    """True for an ``https`` URL on the Gemini API host and default port.

    Every request that carries ``x-goog-api-key`` must go there (security
    audit 2026-11-13).
    """
    if not isinstance(url, str):
        return False
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    return (
        parts.scheme == "https"
        and parts.hostname == _GEMINI_HOST
        and port in (None, 443)
    )


class GeminiTranscriptionProvider:
    """Gemini-based transcription with timestamps via multimodal audio input.

    Returns timestamped segments directly — no Whisper alignment needed.
    ``auto`` is the model catalog when the app chose ``model`` itself; a model
    that Google refuses is then replaced once (:meth:`ModelCatalog.call`).
    ``model`` is the one that made the transcript.
    """

    def __init__(
        self,
        api_key: str,
        model: str = BUILT_IN_MODEL,
        auto: Optional[ModelCatalog] = None,
    ):
        self._api_key = api_key
        self._model = model
        self._auto = auto

    @property
    def model(self) -> str:
        return self._model

    # Inline data limit: use File API if audio + prompt exceeds ~15MB
    # (total request limit is 20MB, leaving headroom for prompt/schema)
    _INLINE_SIZE_LIMIT = 15 * 1024 * 1024  # 15MB

    async def _upload_file(
        self, audio_bytes: bytes, mime_type: str, client: httpx.AsyncClient
    ) -> str:
        """Upload audio via Gemini Files API. Returns the file URI."""
        # Step 1: Initiate resumable upload
        metadata = {"file": {"display_name": "transcription_audio"}}
        init_resp = await client.post(
            "https://generativelanguage.googleapis.com/upload/v1beta/files",
            headers={
                "x-goog-api-key": self._api_key,
                "X-Goog-Upload-Protocol": "resumable",
                "X-Goog-Upload-Command": "start",
                "X-Goog-Upload-Header-Content-Length": str(len(audio_bytes)),
                "X-Goog-Upload-Header-Content-Type": mime_type,
                "Content-Type": "application/json",
            },
            json=metadata,
        )
        init_resp.raise_for_status()
        upload_url = init_resp.headers["X-Goog-Upload-URL"]
        if not _is_gemini_url(upload_url):
            # The audio and the Files API session must stay on the Gemini host.
            logger.info("transcription.files_api_upload_refused", reason="foreign_url")
            raise ProviderError("Upload URL refused.")

        # Step 2: Upload bytes
        upload_resp = await client.post(
            upload_url,
            headers={
                "X-Goog-Upload-Offset": "0",
                "X-Goog-Upload-Command": "upload, finalize",
                "Content-Type": mime_type,
            },
            content=audio_bytes,
        )
        upload_resp.raise_for_status()
        file_info = upload_resp.json()
        file_uri = cast(str, file_info["file"]["uri"])
        logger.info("Audio uploaded via Files API", size=len(audio_bytes))
        return file_uri

    async def _delete_file(self, file_uri: str, client: httpx.AsyncClient) -> None:
        """Best-effort delete of a Files-API upload (SD-BE-API-17).

        ``file_uri`` is the resource URL Gemini returned (e.g.
        ``https://.../v1beta/files/abc-123``); DELETE it directly. Never raises —
        this is privacy/quota cleanup, not part of the transcription result.
        Only a URL on the Gemini API host is deleted (:func:`_is_gemini_url`);
        any other value logs ``transcription.files_api_delete_skipped``
        (``reason=foreign_url``) and sends nothing.
        """
        if not _is_gemini_url(file_uri):
            logger.info("transcription.files_api_delete_skipped", reason="foreign_url")
            return
        try:
            del_resp = await client.delete(
                file_uri, headers={"x-goog-api-key": self._api_key}
            )
            if del_resp.status_code not in (200, 204):
                logger.debug(
                    "transcription.files_api_delete_non_ok",
                    status=del_resp.status_code,
                )
        except Exception as e:  # noqa: BLE001 - cleanup must never fail the call
            logger.debug(
                "transcription.files_api_delete_failed", error_type=type(e).__name__
            )

    async def transcribe(
        self,
        audio_path: Path,
        member_name: Optional[str] = None,
        group_name: Optional[str] = None,
    ) -> tuple[str, list[TranscriptionSegment]]:
        """Send audio to Gemini and return (full_text, segments) with timestamps."""
        if self._auto is None:
            return await self._transcribe(
                self._model, audio_path, member_name, group_name
            )
        result, self._model = await self._auto.call(
            self._model,
            lambda model: self._transcribe(model, audio_path, member_name, group_name),
        )
        return result

    async def _transcribe(
        self,
        model: str,
        audio_path: Path,
        member_name: Optional[str],
        group_name: Optional[str],
    ) -> tuple[str, list[TranscriptionSegment]]:
        import base64

        audio_bytes = audio_path.read_bytes()

        suffix = audio_path.suffix.lower()
        mime_types = {
            ".m4a": "audio/aac",
            ".mp4": "video/mp4",  # video container — Gemini reads its audio track
            ".mp3": "audio/mp3",
            ".wav": "audio/wav",
            ".ogg": "audio/ogg",
            ".flac": "audio/flac",
            ".aac": "audio/aac",
        }
        mime_type = mime_types.get(suffix, "audio/aac")

        system_instruction = _build_transcription_system_instruction(
            member_name=member_name, group_name=group_name
        )

        user_prompt = (
            "Transcribe this audio with fine-grained timestamps.\n\n"
            "IMPORTANT segmentation rules:\n"
            "- Each segment should be 1-2 sentences MAX (roughly 5-15 seconds of speech).\n"
            "- If a speaker talks for 20+ seconds, split into multiple segments.\n"
            "- Cut at natural pauses, sentence boundaries, or clause breaks (て/けど/から/し).\n"
            "- Prefer too many segments over too few. Short segments are better for subtitles.\n"
            "- start_time is when the segment begins, as minutes:seconds from the "
            "start of the recording (0:07, 0:58, 1:09, 2:16)."
        )

        # Structured output schema — Gemini returns validated JSON directly
        response_schema = {
            "type": "object",
            "properties": {
                "segments": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            # Not a number of seconds: Gemini counts in
                            # minutes and seconds, and past the first minute
                            # it wrote 1:09 as 109.
                            "start_time": {
                                "type": "string",
                                "description": "Start time as minutes:seconds, e.g. 1:09",
                            },
                            "text": {
                                "type": "string",
                                "description": "Transcribed text for this segment",
                            },
                        },
                        "required": ["start_time", "text"],
                    },
                },
            },
            "required": ["segments"],
        }

        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

        uploaded_file_uri: Optional[str] = None
        async with httpx.AsyncClient(timeout=180.0) as client:
            # Choose inline_data or File API based on audio size
            if len(audio_bytes) <= self._INLINE_SIZE_LIMIT:
                audio_b64 = base64.b64encode(audio_bytes).decode("ascii")
                audio_part = {
                    "inline_data": {"mime_type": mime_type, "data": audio_b64}
                }
            else:
                uploaded_file_uri = await self._upload_file(
                    audio_bytes, mime_type, client
                )
                audio_part = {
                    "file_data": {"mime_type": mime_type, "file_uri": uploaded_file_uri}
                }

            payload = {
                "system_instruction": {"parts": [{"text": system_instruction}]},
                "contents": [
                    {
                        "role": "user",
                        "parts": [audio_part, {"text": user_prompt}],
                    }
                ],
                "generationConfig": {
                    # No temperature: deprecated since Gemini 3.5, and later
                    # models may refuse it. The system instruction forbids
                    # inventing speech for silent media.
                    "responseMimeType": "application/json",
                    "responseJsonSchema": response_schema,
                },
            }

            logger.debug(
                "transcription.gemini_request",
                model=model,
                audio_bytes=len(audio_bytes),
                mime_type=mime_type,
            )
            try:
                resp = await client.post(
                    url,
                    headers={"x-goog-api-key": self._api_key},
                    json=payload,
                )
                if resp.status_code != 200:
                    logger.error(
                        "transcription.gemini_http_error",
                        model=model,
                        status=resp.status_code,
                    )
                resp.raise_for_status()
                data = resp.json()
            finally:
                # SD-BE-API-17: media over the inline limit is uploaded to Google's
                # Files API and otherwise lingers until the 48h auto-expiry (and
                # accumulates against the project quota on re-runs). Best-effort
                # delete it now; ignore failures (cleanup, not correctness).
                if uploaded_file_uri:
                    await self._delete_file(uploaded_file_uri, client)

        # Refuse blocked, empty or cut-off output
        candidates = data.get("candidates", [])
        if not candidates:
            raise_no_candidates(data)

        candidate = candidates[0]
        finish_reason = candidate.get("finishReason") or ""
        if finish_reason == "SAFETY":
            safety_ratings = candidate.get("safetyRatings", [])
            blocked_cats = [r["category"] for r in safety_ratings if r.get("blocked")]
            raise SafetyBlockedError(
                f"Content blocked by safety filter: {', '.join(blocked_cats) or 'unknown'}"
            )
        if "content" not in candidate or not candidate["content"].get("parts"):
            raise EmptyOutputError(
                f"Gemini returned no content (finishReason: {finish_reason})"
            )
        # Same rule as translation: any other finish (MAX_TOKENS, RECITATION, ...)
        # means the output was cut off, and saving it would show a partial
        # transcript as complete. An absent or empty reason is normal.
        if finish_reason not in ("STOP", ""):
            raise IncompleteOutputError(
                f"Transcription incomplete (finishReason: {finish_reason})"
            )

        # Parse the structured JSON response. Only an explicit empty list means
        # "no speech"; an answer without a segment list, or with a segment that
        # lacks its text, is malformed (skipping it would save a transcript with
        # gaps). The parse error is dropped: it holds the transcript text.
        try:
            raw_segments = json.loads(candidate["content"]["parts"][0]["text"])[
                "segments"
            ]
        except (json.JSONDecodeError, KeyError, TypeError):
            raw_segments = None
        if not isinstance(raw_segments, list) or not all(
            isinstance(seg, dict) and isinstance(seg.get("text"), str)
            for seg in raw_segments
        ):
            raise EmptyOutputError("Provider returned invalid JSON for transcription")

        segments: list[TranscriptionSegment] = []
        full_text_parts: list[str] = []
        unread_times = 0

        for seg in raw_segments:
            text = seg["text"].strip()
            if not text:
                continue

            # Clean tokenized spaces between CJK characters
            text = _clean_cjk_spaces(text)

            start_time = _parse_start_time(seg.get("start_time"))
            if start_time is None:
                # The text is still good: keep it with the segment before it.
                unread_times += 1
                start_time = segments[-1].start if segments else 0.0
            full_text_parts.append(text)
            segments.append(
                TranscriptionSegment(
                    start=start_time,
                    end=0.0,  # filled below
                    text=text,
                    confidence=1.0,
                )
            )

        if unread_times:
            logger.warning("transcription_times_unread", segments=unread_times)

        # Fill end times: each segment ends when the next one starts
        for i in range(len(segments) - 1):
            segments[i].end = segments[i + 1].start
        # Last segment: estimate end as start + average segment duration
        if segments:
            if len(segments) > 1:
                avg_dur = (segments[-1].start - segments[0].start) / (len(segments) - 1)
                segments[-1].end = segments[-1].start + avg_dur
            else:
                segments[-1].end = segments[-1].start + 10.0

        full_text = "".join(full_text_parts)
        return full_text, segments


_START_TIME = re.compile(r"(?:(\d+):)?(\d+):([0-5]?\d(?:\.\d+)?)", re.ASCII)


def _parse_start_time(value: object) -> Optional[float]:
    """Seconds for ``minutes:seconds`` (or ``hours:minutes:seconds``), else None."""
    match = _START_TIME.fullmatch(value.strip()) if isinstance(value, str) else None
    if match is None:
        return None
    hours, minutes, seconds = match.groups()
    return int(hours or 0) * 3600 + int(minutes) * 60 + float(seconds)


class GroqTranscriptionProvider:
    """Transcription with Whisper on Groq, with the timestamps of its segments."""

    MODEL = "whisper-large-v3"
    _URL = "https://api.groq.com/openai/v1/audio/transcriptions"
    # Groq's limit for one file on the free plan.
    _SIZE_LIMIT = 25 * 1024 * 1024

    def __init__(self, api_key: str):
        self._api_key = api_key

    @property
    def model(self) -> str:
        return self.MODEL

    async def transcribe(
        self,
        audio_path: Path,
        member_name: Optional[str] = None,
        group_name: Optional[str] = None,
    ) -> tuple[str, list[TranscriptionSegment]]:
        """Send the recording to Groq and return (full_text, segments).

        A file over the limit raises :class:`FileTooLargeError` before anything
        is sent.
        """
        audio = await asyncio.to_thread(self._read, audio_path)
        # Whisper takes spelling hints, not instructions.
        names = "の".join(n for n in (group_name, member_name) if n)
        form = {
            "model": self.MODEL,
            "language": "ja",
            "response_format": "verbose_json",
            "timestamp_granularities[]": "segment",
            "temperature": "0",
            **({"prompt": f"{names}のトークです。"} if names else {}),
        }
        logger.debug(
            "transcription.groq_request", model=self.MODEL, audio_bytes=len(audio)
        )
        async with httpx.AsyncClient(timeout=180.0) as client:
            resp = await client.post(
                self._URL,
                headers={"Authorization": f"Bearer {self._api_key}"},
                data=form,
                # A neutral name: the file's own name says whose room it is from.
                files={"file": (f"audio{audio_path.suffix.lower()}", audio)},
            )
        if resp.status_code != 200:
            logger.error(
                "transcription.groq_http_error",
                model=self.MODEL,
                status=resp.status_code,
            )
        if resp.status_code == 413:
            raise FileTooLargeError("The recording is too large.")
        resp.raise_for_status()
        return _whisper_result(resp)

    def _read(self, path: Path) -> bytes:
        if path.stat().st_size > self._SIZE_LIMIT:
            logger.info("transcription_refused", reason="file_too_large")
            raise FileTooLargeError("The recording is too large.")
        return path.read_bytes()


def _whisper_result(resp: httpx.Response) -> tuple[str, list[TranscriptionSegment]]:
    """The segments in a ``verbose_json`` answer, without those that are not speech.

    Whisper can write a phrase over silence. It marks such a segment itself:
    likely no speech, and little confidence in the words (its own rule and
    limits). An answer without a segment list is malformed.
    """
    segments: list[TranscriptionSegment] = []
    dropped = 0
    malformed = False
    try:
        answer = resp.json()
        # Text without its segments is not "no speech".
        malformed = not answer["segments"] and bool(
            str(answer.get("text") or "").strip()
        )
        for raw in answer["segments"]:
            text = _clean_cjk_spaces(raw["text"].strip())
            if not text:
                continue
            if raw.get("no_speech_prob", 0) > 0.6 and raw.get("avg_logprob", 0) < -1:
                dropped += 1
                continue
            segments.append(
                TranscriptionSegment(
                    start=float(raw["start"]), end=float(raw["end"]), text=text
                )
            )
    except (ValueError, KeyError, TypeError, AttributeError):
        malformed = True  # raised below: this error can hold the transcript's text
    if malformed:
        raise EmptyOutputError("Provider returned invalid JSON for transcription")
    if dropped:
        logger.info("transcription_silence_dropped", segments=dropped)
    return "".join(s.text for s in segments), segments


def _clean_cjk_spaces(text: str) -> str:
    """Remove spaces between CJK characters inserted by Gemini's tokenizer.

    Keeps spaces between CJK and ASCII (e.g., "日向坂 46" stays),
    only removes spaces where both neighbors are CJK.
    """
    # Remove space between two CJK characters
    # CJK ranges: \u3000-\u9fff, \uf900-\ufaff, \ufe30-\ufe4f
    text = re.sub(
        r"([\u3000-\u9fff\uf900-\ufaff\ufe30-\ufe4f])"
        r"\s+"
        r"([\u3000-\u9fff\uf900-\ufaff\ufe30-\ufe4f])",
        r"\1\2",
        text,
    )
    # Run twice to catch overlapping matches (e.g., "あ い う" → "あい う" → "あいう")
    text = re.sub(
        r"([\u3000-\u9fff\uf900-\ufaff\ufe30-\ufe4f])"
        r"\s+"
        r"([\u3000-\u9fff\uf900-\ufaff\ufe30-\ufe4f])",
        r"\1\2",
        text,
    )
    return text


class _UnreadableTranscripts(Exception):
    """transcriptions.json exists but cannot be understood (``reason`` is a code)."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class TranscriptsBlockedError(OSError):
    """The unreadable transcriptions.json could not be moved, so nothing is written."""


def _entry_id(entry: object) -> object:
    """The message id of a stored entry, or None for a damaged one."""
    return entry.get("message_id") if isinstance(entry, dict) else None


class TranscriptionStorage:
    """Read/write transcriptions.json sidecar files.

    A file that exists but cannot be understood is never overwritten: it is set
    aside (:func:`quarantine.set_aside`) and the room starts with a new one. A
    result that could not be saved is kept in memory by this instance
    (:meth:`is_unsaved`), so it is not paid for again in this run. Reading it, or
    saving another result of the room, tries to write it again.
    """

    FILENAME = "transcriptions.json"

    # SD-BE-API-07: two /transcribe requests for different messages in the same
    # member dir run concurrently (each awaits a long Gemini call; saves run via
    # asyncio.to_thread). Without serialization both load the same base file and
    # the last replace wins — silently dropping the other request's entry. Guard
    # every read-modify-write with a per-dir lock so saves never clobber.
    _dir_locks: dict[str, threading.Lock] = {}
    _dir_locks_guard = threading.Lock()

    def __init__(self) -> None:
        # Results whose save failed: member dir key -> message id -> result.
        self._unsaved: dict[str, dict[int, TranscriptionResult]] = {}

    @staticmethod
    def _dir_key(member_dir: Path) -> str:
        return str(member_dir.resolve())

    @classmethod
    def _lock_for(cls, member_dir: Path) -> threading.Lock:
        key = cls._dir_key(member_dir)
        with cls._dir_locks_guard:
            lock = cls._dir_locks.get(key)
            if lock is None:
                lock = threading.Lock()
                cls._dir_locks[key] = lock
            return lock

    def save(self, member_dir: Path, result: TranscriptionResult) -> None:
        """Save a transcription result to the member's transcriptions.json.

        On any failure the result is kept in memory (:meth:`load` returns it) and
        the error is raised. :class:`TranscriptsBlockedError` means the existing
        file is unreadable and could not be set aside; it is left untouched.
        """
        key = self._dir_key(member_dir)

        # Serialize the load→mutate→write against other saves in this member dir
        # so concurrent transcriptions can't drop each other's entries, and use a
        # unique temp file + atomic replace (via the shared helper) rather than a
        # shared "transcriptions.tmp" two writers would collide on.
        with self._lock_for(member_dir):
            # This result, and any earlier one of this room that could not be saved
            pending = {**self._unsaved.get(key, {}), result.message_id: result}
            try:
                self._write(member_dir / self.FILENAME, pending)
            except Exception:
                self._unsaved[key] = pending
                raise
            self._unsaved.pop(key, None)

    def _write(self, file_path: Path, results: dict[int, TranscriptionResult]) -> None:
        """Merge ``results`` into the file. Call with the member dir's lock held."""
        # Load existing
        data, writable = self._read_or_set_aside(file_path)
        if not writable:
            raise TranscriptsBlockedError("transcripts file not writable")

        # Remove existing entries for the same messages (re-transcription). An
        # entry without an id is kept: it must not make every save fail.
        data["transcriptions"] = [
            t for t in data["transcriptions"] if _entry_id(t) not in results
        ]

        # Append new
        data["transcriptions"].extend(asdict(r) for r in results.values())

        # Write atomically (unique tmp in the same dir + os.replace w/ retry)
        atomic_write_json(file_path, data)

    def is_unsaved(self, member_dir: Path, message_id: int) -> bool:
        """True while this message's latest transcript is only in memory."""
        if not self._unsaved:
            return False
        return message_id in self._unsaved.get(self._dir_key(member_dir), {})

    def _retry_unsaved(self, member_dir: Path) -> dict[int, TranscriptionResult]:
        """Try again to write the room's unsaved results; a failure keeps them.

        Returns the results that were unsaved, as read under the lock.
        """
        key = self._dir_key(member_dir)
        with self._lock_for(member_dir):
            pending = self._unsaved.get(key)
            if not pending:
                return {}
            try:
                self._write(member_dir / self.FILENAME, pending)
            except Exception as e:  # noqa: BLE001 - still in memory, tried again later
                logger.info(
                    "transcription_save_retry_failed",
                    count=len(pending),
                    error_type=type(e).__name__,
                )
                return pending
            self._unsaved.pop(key, None)
        logger.info("transcription_saved_late", count=len(pending))
        return pending

    def load(self, member_dir: Path, message_id: int) -> Optional[TranscriptionResult]:
        """Load a specific transcription by message_id.

        One that could not be saved comes from memory, after another try to save it.
        """
        if self.is_unsaved(member_dir, message_id):
            # Not there any more when another save has just written it: the file
            # then holds the latest one.
            unsaved = self._retry_unsaved(member_dir)
            if message_id in unsaved:
                return unsaved[message_id]

        file_path = member_dir / self.FILENAME
        data = self._load_raw(file_path)

        for entry in data["transcriptions"]:
            if _entry_id(entry) == message_id:
                return TranscriptionResult(
                    message_id=entry["message_id"],
                    media_type=entry["media_type"],
                    language=entry["language"],
                    model=entry["model"],
                    duration_seconds=entry["duration_seconds"],
                    full_text=entry["full_text"],
                    no_speech=entry.get("no_speech", False),
                    created_at=entry.get("created_at", ""),
                    segments=[
                        TranscriptionSegment(**s) for s in entry.get("segments", [])
                    ],
                )
        return None

    def load_all(self, member_dir: Path) -> list[TranscriptionResult]:
        """Load all transcriptions in a member's transcriptions.json."""
        file_path = member_dir / self.FILENAME
        data = self._load_raw(file_path)
        results = []
        for entry in data["transcriptions"]:
            results.append(
                TranscriptionResult(
                    message_id=entry["message_id"],
                    media_type=entry["media_type"],
                    language=entry["language"],
                    model=entry["model"],
                    duration_seconds=entry["duration_seconds"],
                    full_text=entry["full_text"],
                    no_speech=entry.get("no_speech", False),
                    created_at=entry.get("created_at", ""),
                    segments=[
                        TranscriptionSegment(**s) for s in entry.get("segments", [])
                    ],
                )
            )
        return results

    def _load_raw(self, file_path: Path) -> dict:
        """The file's data; empty when it is absent or unreadable (then set aside).

        Do not call with the member dir's lock held.
        """
        try:
            return self._read(file_path)
        except _UnreadableTranscripts:
            # Read again under the lock: a save may have replaced the file since,
            # and a good file must not be moved away.
            with self._lock_for(file_path.parent):
                return self._read_or_set_aside(file_path)[0]

    def _read_or_set_aside(self, file_path: Path) -> tuple[dict, bool]:
        """The file's data, and whether the file may be written.

        An unreadable file is set aside and reads as empty; when it cannot be
        moved it must not be written. Call with the member dir's lock held.
        """
        try:
            return self._read(file_path), True
        except _UnreadableTranscripts as e:
            # Spec 1.7: never log the path (it names the member's room).
            logger.warning("transcriptions_unreadable", reason=e.reason)
        moved = set_aside(file_path, kind="transcript")
        return {"version": 1, "transcriptions": []}, moved is not None

    @staticmethod
    def _read(file_path: Path) -> dict:
        """Parse the file. An absent one is empty; a failed read (``OSError``, e.g.
        a locked file) is raised as it is, since the content may be fine."""
        if not file_path.exists():
            return {"version": 1, "transcriptions": []}
        try:
            data = json.loads(file_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            # The parse error is dropped: it holds the file's text.
            raise _UnreadableTranscripts("corrupt") from None
        # SD-BE-API-16: validate the shape, not just that it parsed. A
        # well-formed JSON that isn't the expected object (e.g. `{}` from
        # a manual edit) would otherwise KeyError on every save/load.
        if not isinstance(data, dict) or not isinstance(
            data.get("transcriptions"), list
        ):
            raise _UnreadableTranscripts("malformed")
        return cast(dict, data)
