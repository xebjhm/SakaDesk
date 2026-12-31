"""
Transcription API for SakaDesk.
Handles on-demand transcription requests and cached transcript retrieval.

Gemini or Groq (Whisper) returns the Japanese text and timestamped segments in one
call; the provider chosen in Settings is used. An API key is required — requests
return 400 when none is configured (there is no local Whisper fallback).
"""

import asyncio
import json
from pathlib import Path
from typing import Optional, cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
import structlog

from backend.services.transcription_service import (
    TranscriptionStorage,
    TranscriptionResult,
    GeminiTranscriptionProvider,
    GroqTranscriptionProvider,
)
from backend.services.ai_models import AUTO_MODEL, gemini_catalog
from backend.services.translation_service import join_in_flight
from pysaka.media import get_audio_metadata
from backend.api.content import get_output_dir, resolve_service_path_or_http
from backend.api.errors import CodedHTTPException, ai_provider_error
from backend.services.service_utils import validate_service, get_service_display_name

router = APIRouter()
logger = structlog.get_logger(__name__)

storage = TranscriptionStorage()


async def _save_result(member_dir: Path, result: TranscriptionResult) -> bool:
    """Save ``result``; False (and a log line) when that failed.

    The result is finished and may be paid for, so a failed save never stops it
    from reaching the user. ``storage`` keeps it in memory for this run.
    """
    try:
        # Blocking file I/O, offloaded to a thread
        await asyncio.to_thread(storage.save, member_dir, result)
    except Exception as e:  # noqa: BLE001 - any failure is reported, not raised
        logger.error(
            "transcription_save_failed",
            message_id=result.message_id,
            error_type=type(e).__name__,
        )
        return False
    return True


async def _answer(member_dir: Path, result: TranscriptionResult) -> dict:
    """The response for a finished transcript of the room ``member_dir``.

    ``detail_code`` ``transcript_not_saved`` is present while the transcript is
    only in memory, on every answer that returns it, until a save succeeds.
    """
    answer = {"ok": True, "transcription": _result_to_dict(result)}
    if await asyncio.to_thread(storage.is_unsaved, member_dir, result.message_id):
        answer["detail_code"] = "transcript_not_saved"
    return answer


def _get_gemini_api_key(saved_provider: str | None) -> str | None:
    """Load the LLM API key (shared with translation) only if it is a Gemini key.

    ``saved_provider`` is the provider saved in settings; it adopts a key stored
    before its provider was recorded. A key saved for another provider is never
    returned.
    """
    from backend.api.translation import _load_api_key_for

    return _load_api_key_for("gemini", saved_provider)


def _get_groq_api_key(saved_provider: str | None) -> str | None:
    """Load the Groq API key (shared with translation)."""
    from backend.api.translation import _load_api_key_for

    return _load_api_key_for("groq", saved_provider)


class TranscribeRequest(BaseModel):
    message_id: int
    service: str
    member_path: str  # Relative path to member dir from output dir
    force: bool = False  # If true, ignore cache and re-run the AI


@router.post("/transcribe")
async def transcribe(request: TranscribeRequest):
    """On-demand transcription of a single message.

    When ``force`` is true, the cached transcription is ignored and a new AI
    call is made. The previous cached file is overwritten by storage.save()
    on success. While a call for the same message and model is running, a second
    request (forced or not) joins it instead of starting another. One exception:
    if the joined call only found a saved transcript and paid nothing, a forced
    request asks again, so it still gets a fresh one. A transcript that could not
    be saved is still answered, with ``detail_code`` ``transcript_not_saved``.
    """
    try:
        validate_service(request.service)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    output_dir = get_output_dir()
    member_dir = resolve_service_path_or_http(
        output_dir, request.member_path, route="transcribe"
    )

    if not member_dir.is_dir():
        raise HTTPException(status_code=404, detail="Member directory not found")

    # Check cache first (unless caller explicitly requested a rerun)
    if not request.force:
        cached = await asyncio.to_thread(storage.load, member_dir, request.message_id)
        if cached:
            return await _answer(member_dir, cached)

    # Find the media file for this message
    messages_file = member_dir / "messages.json"
    if not messages_file.exists():
        raise HTTPException(status_code=404, detail="Messages file not found")

    data = await asyncio.to_thread(_read_json_file, messages_file)

    message = None
    for msg in data.get("messages", []):
        if msg.get("id") == request.message_id:
            message = msg
            break

    if not message:
        raise HTTPException(status_code=404, detail="Message not found")

    media_type = message.get("type")
    if media_type not in ("voice", "video"):
        raise HTTPException(status_code=400, detail="Message is not voice or video")

    media_file = message.get("media_file")
    if not media_file:
        raise HTTPException(status_code=400, detail="Message has no media file")

    # Resolve media path — media_file is relative to the service directory
    # (e.g., "messages/34 空野 ひかり/.../voice/123.m4a") but the resolver expects
    # paths that start with the service folder. Use the first segment of
    # member_path (e.g., "日向坂46/messages/34 空野 ひかり/58 空野 ひかり"), which
    # the member_dir check above already proved is a service folder. The file
    # must stay inside that folder before it is sent to the AI provider.
    service_dir_name = request.member_path.split("/")[0]
    media_path_from_output = f"{service_dir_name}/{media_file}"
    media_path = resolve_service_path_or_http(
        output_dir, media_path_from_output, route="transcribe_media"
    )
    if not media_path.exists():
        raise HTTPException(status_code=404, detail="Media file not found on disk")

    # Skip videos with no audio track: sending a silent video to Gemini yields
    # a fabricated "best guess" transcript, so store an empty no_speech result
    # the UI can label clearly. Reuse the is_muted flag pysaka computes at sync
    # time (same detection that drives the player's audio/volume control);
    # older messages predate that flag, so compute it on demand when absent.
    is_muted = message.get("is_muted")
    media_duration = message.get("media_duration")
    if is_muted is None and media_type == "video":
        meta = await asyncio.to_thread(get_audio_metadata, media_path, media_type)
        is_muted = meta.get("is_muted")
        if media_duration is None:
            media_duration = meta.get("duration")
    if is_muted:
        result = TranscriptionResult(
            message_id=request.message_id,
            media_type=media_type,
            language="ja",
            model="",
            duration_seconds=round(media_duration or 0.0, 2),
            full_text="",
            segments=[],
            no_speech=True,
        )
        await _save_result(member_dir, result)
        logger.info("Transcription skipped: no audio", message_id=request.message_id)
        return await _answer(member_dir, result)

    try:
        from backend.services.settings_store import load_config

        config = await load_config()
        provider = config.get("translation_provider")
        # Both checked before the key load. The key outlives the choice of
        # provider (see configure in translation.py), so with none chosen it must
        # not be used; for one that cannot transcribe it would only answer None.
        if not provider:
            logger.info("transcription_refused", reason="no_provider")
            raise CodedHTTPException(
                400, "no_provider", "No transcription provider configured."
            )
        if provider not in ("gemini", "groq"):
            raise CodedHTTPException(
                400, "wrong_provider", "Transcription requires Gemini or Groq."
            )
        load_key = _get_groq_api_key if provider == "groq" else _get_gemini_api_key
        api_key = await asyncio.to_thread(load_key, provider)

        # Extract member/group context from member_path
        # e.g., "日向坂46/messages/85 朝霧 里穂/137 朝霧 里穂"
        path_parts = request.member_path.rstrip("/").split("/")
        member_name = None
        if path_parts:
            last = path_parts[-1]
            space_idx = last.find(" ")
            if space_idx > 0 and last[:space_idx].isdigit():
                member_name = last[space_idx + 1 :]
        try:
            group_display = get_service_display_name(request.service)
        except (ValueError, KeyError):
            group_display = request.service

        if not api_key:
            raise CodedHTTPException(
                400, "no_api_key", "No API key configured for transcription."
            )

        # Provider and model come from settings (shared with translation). On
        # Groq the saved model is for text; speech has a model of its own.
        ai_provider: GeminiTranscriptionProvider | GroqTranscriptionProvider
        if provider == "groq":
            ai_provider = GroqTranscriptionProvider(api_key)
        else:
            catalog = await gemini_catalog()
            catalog.refresh_in_background(api_key)
            setting = catalog.clean_setting(config.get("translation_model"))
            ai_provider = GeminiTranscriptionProvider(
                api_key=api_key,
                model=catalog.resolve(setting),
                auto=catalog if setting == AUTO_MODEL else None,
            )
        model = ai_provider.model

        async def _transcribe_and_save() -> tuple[TranscriptionResult, bool]:
            """The transcript, and whether it is an earlier one (nothing was paid)."""
            # An equal call may have saved and ended since the check above. None
            # is running now, so a saved transcript can no longer be missed.
            if not request.force:
                earlier = await asyncio.to_thread(
                    storage.load, member_dir, request.message_id
                )
                if earlier:
                    logger.info(
                        "transcription_reused",
                        reason="saved_meanwhile",
                        message_id=request.message_id,
                    )
                    return earlier, True

            try:
                full_text, segments = await ai_provider.transcribe(
                    media_path, member_name=member_name, group_name=group_display
                )
            except FileNotFoundError:
                raise  # the recording vanished meanwhile: answered as 404 below
            except Exception as e:
                # Maps httpx transport errors AND typed provider errors (safety block,
                # empty output) to a coded HTTPException the UI can localize.
                http_error = ai_provider_error(e)
                logger.warning(
                    "Transcription provider error",
                    error_type=type(e).__name__,
                    code=http_error.code,
                )
                raise http_error

            duration = segments[-1].end if segments else 0.0

            # SD-BE-API-03: a present-but-silent audio track makes the provider honour the
            # "return an empty segments array" rule (transcription_service.py:44-46).
            # Flag that empty result as no_speech so the UI shows the localized "no
            # audible speech" note instead of caching a blank, broken-looking panel
            # forever (TranscriptPanel only shows the note when no_speech is true).
            no_speech = not segments and not full_text.strip()

            result = TranscriptionResult(
                message_id=request.message_id,
                media_type=media_type,
                language="ja",
                model=ai_provider.model,
                duration_seconds=round(duration, 2),
                full_text=full_text,
                segments=segments,
                no_speech=no_speech,
            )

            saved = await _save_result(member_dir, result)
            logger.info(
                "Transcription complete",
                message_id=request.message_id,
                duration=result.duration_seconds,
                segments=len(result.segments),
                saved=saved,
            )
            return result, False

        # One paid call per recording and model at a time: a repeated request
        # (e.g. from a bubble that scrolled away and back) joins the running one.
        # The save is part of the joined call, so the result is kept even when
        # every caller has gone.
        while True:
            result, reused = await join_in_flight(
                ("transcription", member_dir, request.message_id, model),
                _transcribe_and_save,
                kind="transcription",
            )
            # A forced run that joined a call which only found a saved transcript
            # asks again: the caller wants a fresh one.
            if not (request.force and reused):
                break
        return await _answer(member_dir, result)

    except HTTPException:
        raise  # Re-raise specific HTTP errors (incl. CodedHTTPException) as-is
    except FileNotFoundError:
        # The message may hold a media path: a fixed answer, a code in the log.
        logger.info("transcription_media_missing", message_id=request.message_id)
        raise HTTPException(status_code=404, detail="Not found") from None
    except Exception as e:
        logger.error(
            "Transcription failed",
            message_id=request.message_id,
            error_type=type(e).__name__,
        )
        raise CodedHTTPException(500, "unknown", "Transcription failed")


@router.get("/{service}/{message_id}")
async def get_cached(service: str, message_id: int, member_path: Optional[str] = None):
    """Get a cached transcription by service and message_id.

    When ``member_path`` is supplied (callers that already know the member dir,
    e.g. a voice/video bubble), the transcript is loaded directly. Without it,
    the legacy fallback scans every group/member dir under the service — O(dirs)
    filesystem walks per request — so always pass member_path from on-screen UI.
    A transcript that is only in memory carries ``transcript_not_saved``
    (:func:`_answer`).
    """
    try:
        validate_service(service)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    output_dir = get_output_dir()

    # Fast path: caller knows the member directory — load directly, no scan.
    if member_path:
        member_dir = resolve_service_path_or_http(
            output_dir, member_path, route="transcription"
        )
        if member_dir.is_dir():
            result = await asyncio.to_thread(storage.load, member_dir, message_id)
            if result:
                return await _answer(member_dir, result)
        raise HTTPException(status_code=404, detail="Transcription not found")

    # Fallback: scan member directories (legacy callers without member_path).
    try:
        display_name = get_service_display_name(service)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Unknown service: {service}")

    service_dir = output_dir / display_name / "messages"
    if not service_dir.exists():
        raise HTTPException(status_code=404, detail="Service directory not found")

    found = await asyncio.to_thread(_scan_for_transcription, service_dir, message_id)
    if found:
        return await _answer(*found)

    raise HTTPException(status_code=404, detail="Transcription not found")


def _read_json_file(path: Path) -> dict:
    """Read and parse a JSON file (offloaded to a thread to keep the loop free)."""
    with open(path, "r", encoding="utf-8") as f:
        return cast(dict, json.load(f))


def _scan_for_transcription(
    service_dir: Path, message_id: int
) -> tuple[Path, TranscriptionResult] | None:
    """Walk every group/member dir under a service looking for a cached transcript.

    Returns the member dir it was found in and the transcript.

    Blocking filesystem work — call via asyncio.to_thread, never on the loop.
    """
    for group_dir in service_dir.iterdir():
        if not group_dir.is_dir():
            continue
        for member_dir in group_dir.iterdir():
            if not member_dir.is_dir():
                continue
            result = storage.load(member_dir, message_id)
            if result:
                return member_dir, result
    return None


def _result_to_dict(result: TranscriptionResult) -> dict:
    """Convert TranscriptionResult to API response dict."""
    return {
        "message_id": result.message_id,
        "media_type": result.media_type,
        "language": result.language,
        "model": result.model,
        "created_at": result.created_at,
        "duration_seconds": result.duration_seconds,
        "full_text": result.full_text,
        "no_speech": result.no_speech,
        "segments": [
            {
                "start": s.start,
                "end": s.end,
                "text": s.text,
                "confidence": s.confidence,
            }
            for s in result.segments
        ],
    }
