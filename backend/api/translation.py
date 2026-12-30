"""
Translation API for SakaDesk.
Handles on-demand translation requests using cloud LLM providers (Gemini, Groq, OpenAI).
"""

import asyncio
import json
import re
from pathlib import Path
from typing import Literal, Optional, cast

import structlog
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend.services.nickname import PLACEHOLDER_RE as _PLACEHOLDER_RE
from backend.api.content import get_output_dir, resolve_service_path_or_http
from backend.api.errors import CodedHTTPException, ai_provider_error
from backend.services.settings_store import load_config, update_config
from backend.services.service_utils import validate_service, get_service_display_name
from pysaka.credentials import get_token_manager
from backend.services.session_store import credential_lock
from backend.services.ai_models import (
    AUTO_MODEL,
    BUILT_IN_MODEL,
    GroqCatalog,
    ModelCatalog,
    catalog_for,
    gemini_catalog,
    groq_catalog,
    is_gemini_model_id,
)
from backend.services.translation_service import (
    GeminiProvider,
    GroqProvider,
    OpenAIProvider,
    TranslationProvider,
    build_blog_translation_prompt,
    build_translation_prompt,
    join_in_flight,
)

router = APIRouter()
logger = structlog.get_logger(__name__)


def _read_json_file(path: Path) -> dict:
    """Blocking read+parse of a JSON file (offload via asyncio.to_thread on the async path)."""
    with open(path, "r", encoding="utf-8") as f:
        return cast(dict, json.load(f))


# --- Request models ---


class ConfigureRequest(BaseModel):
    # All optional/omittable; the endpoint does a full replace, writing None for
    # anything not sent (defaults make that contract explicit rather than
    # "required-but-nullable", which is what bare Optional means in Pydantic v2).
    provider: Optional[str] = None
    model: Optional[str] = None
    api_key: Optional[str] = None
    target_language: Optional[str] = None


class TestConnectionRequest(BaseModel):
    provider: str
    model: str
    api_key: Optional[str] = None  # If omitted, uses stored key from keyring


class TranslateRequest(BaseModel):
    type: Literal["message", "blog_full"]
    message_id: Optional[int] = None
    service: str
    member_path: Optional[str] = None
    context_message_ids: Optional[list[int]] = None
    paragraphs: Optional[list[str]] = None  # For blog_full: pre-split paragraphs
    target_language: str
    user_nickname: Optional[str] = None  # Replace %%% placeholders before translation


# --- Provider helpers ---


# Gemini's key (and OpenAI's, which Settings does not offer): one entry that
# records the provider it belongs to. Groq has an entry of its own, so changing
# between the two keeps both keys. The uninstaller lists both (setup.iss).
_API_KEY_CREDENTIAL_GROUP = "llm_provider_api_key"
_GROQ_KEY_CREDENTIAL_GROUP = "llm_provider_api_key_groq"


def _credential_group(provider: Optional[str]) -> str:
    if provider == "groq":
        return _GROQ_KEY_CREDENTIAL_GROUP
    return _API_KEY_CREDENTIAL_GROUP


def _trim_api_key(api_key: Optional[str]) -> Optional[str]:
    """The key without surrounding whitespace, or ``None`` if nothing is left."""
    return (api_key or "").strip() or None


def _save_api_key(api_key: str, provider: Optional[str]) -> None:
    """Store the API key and the provider it belongs to in the credential manager.

    The ``provider`` is saved next to the key so the key is only ever used for
    that provider (:func:`_load_api_key_for`). Holds the credential-store lock
    (``session_store.credential_lock``) around the write.
    """
    tm = get_token_manager()
    with credential_lock():
        tm.store.save(
            _credential_group(provider), {"api_key": api_key, "provider": provider}
        )
    _invalidate_key_status_cache()


def _load_api_key(provider: Optional[str] = None) -> Optional[str]:
    """Load the API key in ``provider``'s entry (under the store lock).

    Callers use :func:`_load_api_key_for`, which checks whose key it is.

    Surrounding whitespace is dropped, so a key saved with a stray space or line
    break works; a key with nothing else in it reads as ``None``.
    """
    tm = get_token_manager()
    with credential_lock():
        data = tm.store.load(_credential_group(provider))
    if data:
        return _trim_api_key(cast(Optional[str], data.get("api_key")))
    return None


def _stored_key_provider(saved_provider: Optional[str]) -> Optional[str]:
    """Provider the key in the shared entry belongs to, or ``None`` if it is empty.

    Groq's key is not in that entry; ``saved_provider`` is never ``"groq"``.

    A key stored before the provider was recorded belongs to ``saved_provider``
    (the provider currently saved in settings); that is recorded on this first
    read. Without a saved provider an unrecorded key stays unbound and the
    result is ``""``, which equals no real provider name. The read and that
    write happen in one hold of the credential-store lock
    (``session_store.credential_lock``), so the update is atomic.
    """
    tm = get_token_manager()
    with credential_lock():
        data = tm.store.load(_API_KEY_CREDENTIAL_GROUP)
        if not data or not data.get("api_key"):
            return None
        recorded = data.get("provider")
        if recorded:
            return cast(str, recorded)
        if not saved_provider:
            logger.info("llm_key_unbound", reason="no_saved_provider")
            return ""
        tm.store.save(_API_KEY_CREDENTIAL_GROUP, {**data, "provider": saved_provider})
    logger.info("llm_key_bound", provider=saved_provider)
    return saved_provider


def _load_api_key_for(
    provider: Optional[str], saved_provider: Optional[str]
) -> Optional[str]:
    """The stored API key, only if it was saved for ``provider``.

    ``saved_provider`` is the provider currently saved in settings; it adopts a
    key stored before the provider was recorded (:func:`_stored_key_provider`).
    A key saved for another provider is never returned, so it can never be sent
    to the wrong host.
    """
    if provider == "groq":
        return _load_api_key(provider)
    if saved_provider == "groq":
        saved_provider = None  # says nothing about the shared entry
    if not provider or _stored_key_provider(saved_provider) != provider:
        return None
    return _load_api_key()


def _delete_api_key(provider: Optional[str] = None) -> None:
    """Delete the key in ``provider``'s entry of the OS credential manager.

    Holds the store lock.
    """
    tm = get_token_manager()
    with credential_lock():
        tm.store.delete(_credential_group(provider))
    _invalidate_key_status_cache()


# In-memory cache of the keyring-derived key state (has_key, masked, bound
# provider) so GET /config doesn't pay the slow OS keyring (WCM) read on every
# AI-tab open. It is populated on first read (and warmed at startup) and
# invalidated whenever the key is saved or cleared. ``None`` means "not cached
# yet". A key whose provider is not recorded yet is never cached (see
# :func:`_load_key_status`).
_key_status_cache: Optional[tuple[bool, Optional[str], Optional[str]]] = None
# The same for Groq's entry, which needs no bound provider.
_groq_key_status_cache: Optional[tuple[bool, Optional[str]]] = None


def _mask_api_key(api_key: Optional[str]) -> Optional[str]:
    if not api_key:
        return None
    return f"{api_key[:4]}...{api_key[-2:]}" if len(api_key) > 8 else "****"


def _load_key_status(
    saved_provider: Optional[str] = None,
) -> tuple[bool, Optional[str]]:
    """``(has_api_key, masked)`` for the provider currently saved in settings.

    A key counts as saved only when it is bound to ``saved_provider``
    (:func:`_stored_key_provider`, which also adopts a key stored before its
    provider was recorded), so the settings never show a key the app would
    refuse to use. The state is read through an in-memory cache over the slow
    OS keyring read; a key with no recorded provider is not cached (it is
    adopted once a saved provider is known, as the startup warm-up does).
    Safe to run in a worker thread.
    """
    global _key_status_cache, _groq_key_status_cache
    if saved_provider == "groq":
        groq = _groq_key_status_cache
        if groq is None:
            api_key = _load_api_key("groq")
            groq = _groq_key_status_cache = (
                api_key is not None,
                _mask_api_key(api_key),
            )
        return groq
    cached = _key_status_cache
    if cached is None:
        api_key = _load_api_key()
        bound = _stored_key_provider(saved_provider)
        cached = (api_key is not None, _mask_api_key(api_key), bound)
        if bound != "":
            _key_status_cache = cached
    has_key, masked, bound = cached
    if not has_key or bound != saved_provider:
        return False, None
    return True, masked


def _invalidate_key_status_cache() -> None:
    global _key_status_cache, _groq_key_status_cache
    _key_status_cache = None
    _groq_key_status_cache = None


async def warm_key_status_cache() -> None:
    """Prime the key-status cache (called at startup) so the first Settings -> AI
    open is instant instead of paying the keyring read then.

    Reads the provider saved in settings and warms with it, so a key stored
    before its provider was recorded is adopted and cached; without a saved
    provider such a key is left uncached. The keyring read runs in a worker
    thread. A failure is logged at debug level and swallowed.
    """
    try:
        config = await load_config()
        await asyncio.to_thread(_load_key_status, config.get("translation_provider"))
    except Exception:
        logger.debug("translation.key_status_warm_failed", exc_info=True)


_NICKNAME_TOKEN = "{{NICKNAME}}"


def _replace_placeholders_with_token(text: str) -> str:
    """Replace %%% / ％％％ with {{NICKNAME}} token for LLM translation."""
    return _PLACEHOLDER_RE.sub(_NICKNAME_TOKEN, text)


def _replace_token_with_nickname(text: str, nickname: str) -> str:
    """Replace {{NICKNAME}} token back to user's actual nickname after translation."""
    return text.replace(_NICKNAME_TOKEN, nickname)


def _provider_http_error(exc: Exception) -> CodedHTTPException:
    """Map a provider/transport exception to a coded HTTPException.

    Delegates to the shared AI error mapper so translation and transcription
    surface the same stable ``code`` vocabulary to the UI.
    """
    return ai_provider_error(exc)


def _instantiate_provider(
    provider_name: str,
    model: Optional[str],
    api_key: str,
    auto: Optional[ModelCatalog] = None,
) -> TranslationProvider:
    """Instantiate the correct provider from name/model/api_key.

    ``auto`` is the provider's model catalog when the app chose ``model`` itself.

    A falsy ``model`` falls back to each provider class's own default rather than
    being forced to a foreign provider's id (SD-BE-API-08).
    """
    if provider_name == "gemini":
        return GeminiProvider(api_key=api_key, model=model or BUILT_IN_MODEL, auto=auto)
    elif provider_name == "groq":
        return GroqProvider(
            api_key=api_key, model=model or GroqCatalog.built_in_model, auto=auto
        )
    elif provider_name == "openai":
        # OpenAIProvider() supplies its own default model when omitted.
        if model:
            return OpenAIProvider(api_key=api_key, model=model)
        return OpenAIProvider(api_key=api_key)
    else:
        raise CodedHTTPException(
            400, "unknown_provider", f"Unknown provider: {provider_name}"
        )


async def _translate_once(
    provider: TranslationProvider, prompt: str, system_instruction: str, *, kind: str
) -> str:
    """``provider.translate``, joining an equal call that is still running.

    Equal means the same provider, model, prompt and system instruction (which
    carry the text, target language, member and group), so a repeated request is
    paid for once (:func:`join_in_flight`).
    """
    model = getattr(provider, "_model", None)
    return await join_in_flight(
        ("translation", type(provider), model, prompt, system_instruction),
        lambda: provider.translate(prompt, system_instruction),
        kind=kind,
    )


async def _get_provider_from_config() -> TranslationProvider:
    """Load provider from saved settings + API key from keyring. Raises 400 if not configured."""
    config = await load_config()
    provider_name = config.get("translation_provider")
    model = config.get("translation_model")
    api_key = await asyncio.to_thread(_load_api_key_for, provider_name, provider_name)

    if not provider_name:
        raise CodedHTTPException(
            400, "no_provider", "No translation provider configured."
        )
    if not api_key:
        # The key is gone from the keyring, but the read-through status cache used
        # by GET /config may still report it present (it is only invalidated on an
        # in-process save/clear, not when the credential is removed out-of-band by
        # an uninstall or another app instance). Invalidate it here so the settings
        # UI stops falsely showing "saved securely" and prompts the user to re-enter.
        _invalidate_key_status_cache()
        raise CodedHTTPException(
            400, "no_api_key", "No translation API key configured."
        )

    catalog = await catalog_for(provider_name)
    if catalog is None:
        # SD-BE-API-08: a provider without a model list keeps its configured
        # model (its class default covers a missing one).
        return _instantiate_provider(provider_name, model, api_key)
    catalog.refresh_in_background(api_key)
    return _provider_for_setting(provider_name, catalog, model, api_key)


def _provider_for_setting(
    provider_name: str,
    catalog: ModelCatalog,
    saved_model: Optional[str],
    api_key: str,
) -> TranslationProvider:
    """The provider for a saved model setting.

    A missing or outdated setting never stops a translation
    (:meth:`ModelCatalog.clean_setting`).
    """
    setting = catalog.clean_setting(saved_model)
    return _instantiate_provider(
        provider_name,
        catalog.resolve(setting),
        api_key,
        auto=catalog if setting == AUTO_MODEL else None,
    )


def _extract_member_name(member_path: str) -> Optional[str]:
    """Extract member name from path like '日向坂46/messages/34 空野 ひかり/58 空野 ひかり'.

    Returns the last segment's name part (after the number prefix), e.g. '空野 ひかり'.
    """
    parts = member_path.rstrip("/").split("/")
    if parts:
        last = parts[-1]
        # Remove leading number prefix: "58 空野 ひかり" → "空野 ひかり"
        space_idx = last.find(" ")
        if space_idx > 0 and last[:space_idx].isdigit():
            return last[space_idx + 1 :]
        return last
    return None


def _strip_markdown_fences(text: str) -> str:
    """Remove markdown code fences (```json ... ```) from LLM responses."""
    text = text.strip()
    # Remove opening fence (```json or ```)
    text = re.sub(r"^```(?:json)?\s*\n?", "", text)
    # Remove closing fence
    text = re.sub(r"\n?```\s*$", "", text)
    return text.strip()


def _parse_translation_map(raw: str) -> dict:
    """The JSON object in a model's blog answer (markdown fences allowed).

    Broken JSON, or JSON of another shape (a list, a bare string), raises 502
    ``bad_response`` and logs ``translation_parse_failed``. The answer is a
    translation of private paid content, so only its length is logged.
    """
    try:
        parsed = json.loads(_strip_markdown_fences(raw))
        if not isinstance(parsed, dict):
            raise TypeError("not a JSON object")
    except (json.JSONDecodeError, TypeError) as e:
        logger.error(
            "translation_parse_failed",
            kind="blog",
            error_type=type(e).__name__,
            length=len(raw),
        )
        raise CodedHTTPException(
            502,
            "bad_response",
            "Provider returned invalid JSON for blog translation",
        )
    return parsed


# --- Endpoints ---


@router.get("/config")
async def get_config():
    """Get current translation provider configuration.

    API key is returned as a masked string (e.g., 'AIza...xQ') so the frontend
    knows one is set without exposing the raw value.
    A missing or outdated model is brought up to date and saved
    (``ModelCatalog.clean_setting``); ``model`` can be ``"auto"``.
    """
    config = await load_config()

    # SD-BE-API-08: this repair is persisted, so a model is only judged by the
    # list of its own provider, and left alone where there is none.
    stored_model = config.get("translation_model")
    catalog = await catalog_for(config.get("translation_provider"))
    if catalog is not None:
        current = catalog.clean_setting(stored_model)
        if current != stored_model:
            logger.info(
                "translation.config_model_updated", old=stored_model, new=current
            )
            stored_model = current

            def _fix(c: dict) -> None:
                c["translation_model"] = current

            await update_config(_fix)

    # Key status comes from a read-through cache over the OS keyring read, which
    # can take hundreds of ms on Windows (WCM). Offloaded to a thread so the cold
    # (uncached) read never stalls the event loop; warm reads return instantly.
    has_key, masked_key = await asyncio.to_thread(
        _load_key_status, config.get("translation_provider")
    )
    return {
        "provider": config.get("translation_provider"),
        "model": stored_model,
        "api_key_masked": masked_key,
        "has_api_key": has_key,
        "target_language": config.get("translation_target_language"),
    }


@router.get("/models")
async def get_models(refresh: bool = False):
    """The models offered per provider, as ``{id, label}``, for the settings menu.

    Each first entry is ``auto``, labelled with the model it stands for now.
    The last known lists are answered at once. With ``refresh`` an old list of
    the saved provider is first read again, when its key is stored; a failed
    read answers the last known list.
    """
    if refresh:
        saved = (await load_config()).get("translation_provider")
        catalog = await catalog_for(saved)
        if catalog is not None and catalog.is_stale():
            api_key = await asyncio.to_thread(_load_api_key_for, saved, saved)
            if api_key:
                await catalog.refresh(api_key)
    return {
        "gemini": (await gemini_catalog()).options(),
        "groq": (await groq_catalog()).options(),
    }


@router.post("/configure")
async def configure(request: ConfigureRequest):
    """Save translation provider configuration.

    Provider, model, and target language go to settings.json.
    API key goes to the OS credential manager (WCM/keyring).

    SD-BE-API-10: uses PATCH semantics — only fields the caller actually sent are
    written. Previously every field defaulted to None and was written
    unconditionally, so a caller POSTing only ``{"target_language": "en"}`` nulled
    provider+model *and* deleted the stored API key. Now an omitted field is left
    untouched. The key is trimmed; one that is only whitespace counts as not sent.

    A null ``provider`` keeps the stored key (only the user removes it, with
    ``/clear-api-key``); it stays bound to the provider it was saved for, so it is
    not used until that provider is chosen again. A key that was never bound to
    a provider is bound to Gemini when that is chosen (the only provider the app
    offers for that entry). Groq's key is kept apart, so changing between
    Gemini and Groq keeps both. Changing to a provider that shares Gemini's
    entry without a new key deletes the key there.
    """
    provided = request.model_fields_set

    seen: dict[str, Optional[str]] = {}

    def _update(config: dict) -> None:
        seen["before"] = config.get("translation_provider")
        if "provider" in provided:
            config["translation_provider"] = request.provider
        if "model" in provided:
            config["translation_model"] = request.model
        if "target_language" in provided:
            config["translation_target_language"] = request.target_language
        # Remove api_key from settings.json if it was stored there previously
        config.pop("translation_api_key", None)
        seen["after"] = config.get("translation_provider")

    await update_config(_update)

    # Store API key securely in keyring, bound to the provider it is for.
    # The credential store (and its lock) is only touched in a worker thread.
    api_key = _trim_api_key(request.api_key)
    if request.api_key and not api_key:
        logger.info("llm_key_ignored", reason="blank")
    if api_key:
        await asyncio.to_thread(_save_api_key, api_key, seen.get("after"))
        catalog = await catalog_for(seen.get("after"))
        if catalog is not None:
            # Another key can have other models.
            catalog.expire()
    elif "provider" in provided:
        # A key is only valid for the provider it was saved for. This read also
        # binds a key stored before its provider was recorded, before the
        # provider is forgotten.
        before = seen.get("before")
        bound = await asyncio.to_thread(
            _stored_key_provider, before if before != "groq" else None
        )
        if request.provider is None or request.provider == "groq":
            reason = "provider_changed" if request.provider else "provider_cleared"
            logger.info("llm_key_kept", reason=reason)
        elif bound == "" and request.provider == "gemini":
            # Only for Gemini: a key of unknown origin must not reach another host.
            await asyncio.to_thread(_stored_key_provider, request.provider)
        elif bound not in (None, request.provider):
            await asyncio.to_thread(_delete_api_key)
            logger.info("llm_key_cleared", reason="provider_changed")

    logger.info("Translation provider configured", provider=request.provider)
    return {"ok": True}


@router.post("/clear-api-key")
async def clear_api_key():
    """Delete the saved provider's API key from the OS credential manager.

    Another provider's key is kept. Provider/model settings are left intact;
    only the secret is removed. Used by the settings "Clear API key" action for
    users who want to wipe the key.
    """
    provider = (await load_config()).get("translation_provider")
    await asyncio.to_thread(_delete_api_key, provider)
    logger.info("Cleared stored LLM API key", provider=provider)
    return {"ok": True}


@router.post("/test-connection")
async def test_connection(request: TestConnectionRequest):
    """Test if the API key is valid by pinging the provider.

    A Gemini ``model`` must be ``auto`` or have the form of a stable Flash id
    (400 ``invalid_model``): it becomes part of the Google URL path. Without an
    ``api_key`` in the request the stored key is used only when ``provider`` is
    the saved provider, the one the key was saved for; otherwise the answer is
    ``no_key`` and nothing is sent (security audit 2026-11-13). Refusals log
    ``translation_test_refused`` (``reason`` ``model`` or ``provider_mismatch``).
    """
    if (
        request.provider == "gemini"
        and request.model != AUTO_MODEL
        and not is_gemini_model_id(request.model)
    ):
        logger.info("translation_test_refused", reason="model")
        raise CodedHTTPException(400, "invalid_model", "Unknown model.")
    api_key = _trim_api_key(request.api_key)
    if not api_key:
        config = await load_config()
        if config.get("translation_provider") == request.provider:
            api_key = await asyncio.to_thread(
                _load_api_key_for, request.provider, config.get("translation_provider")
            )
        else:
            logger.info("translation_test_refused", reason="provider_mismatch")
    if not api_key:
        return {
            "ok": False,
            "code": "no_key",
            "detail": "No API key provided or stored.",
        }
    catalog = await catalog_for(request.provider)
    if catalog is not None and request.model == AUTO_MODEL:
        provider = _provider_for_setting(request.provider, catalog, AUTO_MODEL, api_key)
    else:
        provider = _instantiate_provider(request.provider, request.model, api_key)
    status = await provider.check_connection()
    if status == "ok":
        return {"ok": True}
    if status == "auth":
        # Distinguish a rejected key from a network failure so the user fixes the
        # right thing instead of always being told the key is bad.
        return {
            "ok": False,
            "code": "auth",
            "detail": "The API key was rejected. Check that it is correct.",
        }
    return {
        "ok": False,
        "code": "unreachable",
        "detail": "Could not reach the provider. Check your internet connection.",
    }


@router.post("/translate")
async def translate(request: TranslateRequest):
    """Translate a single message or blog paragraph."""
    try:
        validate_service(request.service)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    provider = await _get_provider_from_config()

    if request.type == "message":
        # --- Message translation ---
        if request.message_id is None:
            raise HTTPException(
                status_code=422, detail="message_id required for type 'message'"
            )
        if not request.member_path:
            raise HTTPException(
                status_code=422, detail="member_path required for type 'message'"
            )

        output_dir = get_output_dir()
        member_dir = resolve_service_path_or_http(
            output_dir, request.member_path, route="translate"
        )

        if not member_dir.is_dir():
            raise HTTPException(status_code=404, detail="Member directory not found")

        messages_file = member_dir / "messages.json"
        if not messages_file.exists():
            raise HTTPException(status_code=404, detail="messages.json not found")

        data = await asyncio.to_thread(_read_json_file, messages_file)

        messages = data.get("messages", [])
        message_map: dict[int, dict] = {m["id"]: m for m in messages if "id" in m}

        target_msg = message_map.get(request.message_id)
        if not target_msg:
            raise HTTPException(status_code=404, detail="Message not found")

        raw_text = target_msg.get("content", "") or ""
        if not raw_text.strip():
            raise HTTPException(
                status_code=400, detail="Message has no text to translate"
            )

        # Replace %%% with {{NICKNAME}} token for LLM (actual nickname swapped
        # after). Only tokenize when a nickname is configured to swap back in —
        # otherwise the token is never restored and the user sees a literal
        # "{{NICKNAME}}" instead of the original %%% (leave %%% raw as before).
        has_nickname = (
            bool(request.user_nickname) and _PLACEHOLDER_RE.search(raw_text) is not None
        )
        text = (
            _replace_placeholders_with_token(raw_text)
            if request.user_nickname
            else raw_text
        )

        # Build context texts (also with token replaced, same gating)
        context_texts: list[str] = []
        if request.context_message_ids:
            for ctx_id in request.context_message_ids:
                ctx_msg = message_map.get(ctx_id)
                if ctx_msg:
                    ctx_text = ctx_msg.get("content", "") or ""
                    if ctx_text.strip():
                        context_texts.append(
                            _replace_placeholders_with_token(ctx_text)
                            if request.user_nickname
                            else ctx_text
                        )

        # Extract member/group context for better prompts
        member_name = (
            _extract_member_name(request.member_path) if request.member_path else None
        )
        try:
            group_name = get_service_display_name(request.service)
        except (ValueError, KeyError):
            group_name = request.service

        prompt, system_instruction = build_translation_prompt(
            text=text,
            target_language=request.target_language,
            context_texts=context_texts if context_texts else None,
            member_name=member_name,
            group_name=group_name,
            content_type="message",
        )

        try:
            translation = await _translate_once(
                provider, prompt, system_instruction, kind="message"
            )
        except Exception as e:
            # The exception text can hold provider output or a header value.
            http_error = _provider_http_error(e)
            logger.error(
                "Translation failed",
                message_id=request.message_id,
                error_type=type(e).__name__,
                code=http_error.code,
            )
            raise http_error from e

        # Replace {{NICKNAME}} token back to actual nickname
        result = translation.strip()
        if has_nickname and request.user_nickname:
            result = _replace_token_with_nickname(result, request.user_nickname)

        logger.info(
            "Message translated",
            message_id=request.message_id,
            target_language=request.target_language,
        )
        return {"ok": True, "translation": result}

    elif request.type == "blog_full":
        # --- Full blog translation with paragraph-level output ---
        if not request.paragraphs or len(request.paragraphs) == 0:
            raise HTTPException(
                status_code=422,
                detail="paragraphs list required for type 'blog_full'",
            )

        try:
            group_name = get_service_display_name(request.service)
        except (ValueError, KeyError):
            group_name = request.service

        prompt, system_instruction = build_blog_translation_prompt(
            paragraphs=request.paragraphs,
            target_language=request.target_language,
            group_name=group_name,
        )

        try:
            raw = await _translate_once(
                provider, prompt, system_instruction, kind="blog"
            )
        except Exception as e:
            http_error = _provider_http_error(e)
            logger.error(
                "Blog full translation failed",
                error_type=type(e).__name__,
                code=http_error.code,
            )
            raise http_error from e

        # Parse the JSON map (paragraph index -> translation) and re-align to the
        # source order. A paragraph the model merged/omitted stays empty instead of
        # shifting every later translation under the wrong source paragraph.
        # So does an entry that is not text (a null would show as "None").
        translated_map = _parse_translation_map(raw)

        entries = [translated_map.get(str(i)) for i in range(len(request.paragraphs))]
        aligned = [e.strip() if isinstance(e, str) else "" for e in entries]
        missing = sum(1 for t in aligned if not t)
        logger.info(
            "Blog translated",
            original_count=len(request.paragraphs),
            missing=missing,
        )
        return {
            "ok": True,
            "translations": aligned,
            "partial": missing > 0,
        }

    else:
        raise HTTPException(
            status_code=422, detail=f"Unknown translation type: {request.type}"
        )
