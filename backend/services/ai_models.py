"""The AI models SakaDesk offers, read from the provider with the user's own key.

Google's list says neither what a model costs nor whether it is on the free
plan, so the app goes by the name: the stable Flash and Flash-Lite models. The
setting ``auto`` stands for the newest Flash-Lite. Groq's names carry no common
version, so there ``auto`` is the first model of a short list that Groq still
offers. Each list is kept in the app data folder (without the key), so a
translation never waits for it.
"""

import asyncio
import json
import re
import time
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional, TypeVar

import httpx
import structlog

from backend.services.ai_errors import is_model_refusal
from backend.services.background_tasks import track_background_task
from backend.services.platform import get_app_data_dir
from backend.services.service_utils import atomic_write_json

logger = structlog.get_logger(__name__)

_T = TypeVar("_T")

AUTO_MODEL = "auto"
BUILT_IN_MODEL = "gemini-3.5-flash-lite"

LIST_MAX_AGE_SECONDS = 24 * 60 * 60
# After a failed read, the next one waits this long.
RETRY_AFTER_SECONDS = 60 * 60
# How long ``auto`` passes over a model that Google refused.
REFUSED_SECONDS = 24 * 60 * 60

_GEMINI_LIST_URL = "https://generativelanguage.googleapis.com/v1beta/models"
_GROQ_LIST_URL = "https://api.groq.com/openai/v1/models"

# What ``auto`` stands for on Groq, the first one offered. The first is a
# production model; Groq may withdraw the preview after it at short notice.
_GROQ_PREFERRED = ("openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b")

# Groq's list also has models that do not translate: speech, safety checks, and
# systems that search the web on their own.
_GROQ_NOT_TEXT = ("whisper", "guard", "orpheus", "tts", "compound")

_GROQ_ID = re.compile(r"[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)?", re.ASCII | re.I)

# Offered until Google's list has been read once.
_BUILT_IN_MODELS = (BUILT_IN_MODEL, "gemini-3.8-flash", "gemini-3.6-flash")

# Models of earlier versions of the app, and what a saved choice of one becomes.
_REPLACED = {
    "gemini-3.1-flash-lite": AUTO_MODEL,
    "gemini-3.5-flash": "gemini-3.6-flash",
}

# Older generations are closed to new keys or answered by a newer model.
_OLDEST_MAJOR = 3

_ID = re.compile(r"gemini-(\d{1,3})(?:\.(\d{1,3}))?-flash(-lite)?", re.ASCII)


def _now() -> float:
    return time.time()


def is_gemini_model_id(value: object) -> bool:
    """True for a stable Flash or Flash-Lite id. Such an id is safe in a URL path."""
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def _is_offered(value: object) -> bool:
    if not isinstance(value, str) or value in _REPLACED:
        return False
    match = _ID.fullmatch(value)
    return match is not None and int(match[1]) >= _OLDEST_MAJOR


def _version(model: str) -> tuple[int, int]:
    match = _ID.fullmatch(model)
    return (int(match[1]), int(match[2] or 0)) if match else (0, 0)


def _is_lite(model: str) -> bool:
    return model.endswith("-lite")


def _label(model: str) -> str:
    match = _ID.fullmatch(model)
    if not match:
        return model
    version = f"{match[1]}.{match[2]}" if match[2] else match[1]
    return f"Gemini {version} Flash{'-Lite' if match[3] else ''}"


def _offered_first(models: set[str]) -> list[str]:
    """Flash-Lite before Flash, the newest first."""
    return sorted(models, key=lambda m: (_is_lite(m), _version(m)), reverse=True)


def _parse_gemini(answer: Any) -> list[str]:
    """The offered model ids in Google's answer; empty when it makes no sense."""
    entries = answer.get("models") if isinstance(answer, dict) else None
    if not isinstance(entries, list):
        return []
    found: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        name = entry.get("name")
        methods = entry.get("supportedGenerationMethods")
        if not isinstance(name, str) or not isinstance(methods, list):
            continue
        model = name.removeprefix("models/")
        if "generateContent" in methods and _is_offered(model):
            found.add(model)
    return _offered_first(found)


def _is_groq_offered(value: object) -> bool:
    return (
        isinstance(value, str)
        and len(value) <= 100
        and _GROQ_ID.fullmatch(value) is not None
        and not any(word in value.lower() for word in _GROQ_NOT_TEXT)
    )


def _groq_order(models: set[str]) -> list[str]:
    """The preferred models first, then the others by name."""
    rank = {m: i for i, m in enumerate(_GROQ_PREFERRED)}
    return sorted(models, key=lambda m: (rank.get(m, len(rank)), m))


class ModelCatalog(ABC):
    """The last model list read from one provider, kept in the file ``path``."""

    # Used and offered until the provider's list has been read once.
    built_in_model: str
    built_in_models: tuple[str, ...]

    @abstractmethod
    def is_offered(self, value: object) -> bool:
        """True for a model id that the menu may show."""

    @abstractmethod
    def label(self, model: str) -> str:
        """The model's name in the menu."""

    @abstractmethod
    def _order(self, models: set[str]) -> list[str]:
        """The menu's order, the one ``auto`` tries as well."""

    @abstractmethod
    def _can_be_auto(self, model: str) -> bool: ...

    @abstractmethod
    def _parse(self, answer: Any) -> list[str]:
        """The offered model ids in the provider's answer, in order."""

    @abstractmethod
    async def _ask(self, client: httpx.AsyncClient, api_key: str) -> httpx.Response: ...

    def _up_to_date(self, saved: str) -> str:
        """The saved setting, or what replaced a retired model."""
        return saved

    def __init__(self, path: Path) -> None:
        self._path = path
        self._models: list[str] = []
        self._fetched_at = 0.0
        self._next_try = 0.0
        self._refused: dict[str, float] = {}
        self._loaded = False
        self._generation = 0  # counts new keys
        self._reading: Optional[int] = None  # the generation being read

    def load(self) -> None:
        """Read the kept list once (blocking). A damaged file reads as no list."""
        if self._loaded:
            return
        self._loaded = True
        try:
            with open(self._path, "r", encoding="utf-8") as f:
                data = json.load(f)
            models = {m for m in data["models"] if self.is_offered(m)}
            fetched_at = float(data["fetched_at"])
            refused = {str(m): float(at) for m, at in data["refused"].items()}
        except FileNotFoundError:
            return
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
            logger.warning("ai_models_cache_ignored", error_type=type(e).__name__)
            return
        self._models = self._order(models)
        self._fetched_at = fetched_at if models else 0.0
        self._refused = refused

    def _save(self) -> None:
        try:
            atomic_write_json(
                self._path,
                {
                    "models": self._models,
                    "fetched_at": self._fetched_at,
                    "refused": self._refused,
                },
            )
        except OSError as e:
            # The list stays in memory; it is read again after a restart.
            logger.warning("ai_models_cache_not_saved", error_type=type(e).__name__)

    def auto_model(self) -> str:
        """The model ``auto`` stands for now."""
        for model in self._models or self.built_in_models:
            if self._can_be_auto(model) and not self._is_refused(model):
                return model
        return self.built_in_model

    def _is_refused(self, model: str) -> bool:
        refused_at = self._refused.get(model)
        return refused_at is not None and _now() - refused_at < REFUSED_SECONDS

    def _instead_of(self, model: str) -> Optional[str]:
        """The model to try when the automatic ``model`` is refused, if any."""
        return self.built_in_model if model != self.built_in_model else None

    def options(self) -> list[dict[str, str]]:
        """The menu: ``auto`` with the label of its model, then each model."""
        models = self._models or list(self.built_in_models)
        return [
            {"id": AUTO_MODEL, "label": self.label(self.auto_model())},
            *({"id": m, "label": self.label(m)} for m in models),
        ]

    def clean_setting(self, saved: Optional[str]) -> str:
        """The saved model setting, with a retired or unknown model replaced.

        A picked model that the provider no longer lists becomes ``auto``, but
        only once a list has been read.
        """
        setting = self._up_to_date(saved) if saved else AUTO_MODEL
        if setting == AUTO_MODEL or not self.is_offered(setting):
            return AUTO_MODEL
        if self._models and setting not in self._models:
            return AUTO_MODEL
        return setting

    def resolve(self, saved: Optional[str]) -> str:
        """The model id to call for a saved setting."""
        setting = self.clean_setting(saved)
        return self.auto_model() if setting == AUTO_MODEL else setting

    def is_stale(self) -> bool:
        """True when the list should be read (again)."""
        now = _now()
        return now >= self._next_try and not (
            0 <= now - self._fetched_at < LIST_MAX_AGE_SECONDS
        )

    def expire(self) -> None:
        """Read the list again at the next chance (a new key was saved)."""
        self._fetched_at = 0.0
        self._next_try = 0.0
        self._generation += 1

    async def mark_refused(self, model: str) -> None:
        """``model`` was refused where another one worked: pass over it."""
        self._refused[model] = _now()
        logger.warning("ai_model_refused", model=model, instead=self.auto_model())
        await asyncio.to_thread(self._save)

    async def call(
        self, model: str, request: Callable[[str], Awaitable[_T]]
    ) -> tuple[_T, str]:
        """``request(model)`` for a model that ``auto`` chose, and the model used.

        When the provider refuses the model, the request runs once more with
        another one (the built-in one for Gemini). Only when that works is the
        first one passed over, so a request that no model accepts blames none.
        """
        try:
            return await request(model), model
        except httpx.HTTPStatusError as e:
            instead = self._instead_of(model)
            if instead is None or not is_model_refusal(e.response):
                raise
        result = await request(instead)
        await self.mark_refused(model)
        return result, instead

    def refresh_in_background(self, api_key: str) -> None:
        """Start reading the list when it is old; nobody waits for it."""
        if self.is_stale():
            track_background_task(self.refresh(api_key), name="ai_models_refresh")

    async def refresh(self, api_key: str) -> bool:
        """Read the list from the provider. False (and the old list) when that failed.

        A read already running is not repeated, unless a new key was saved
        meanwhile; then the answer to the old key is dropped.
        """
        generation = self._generation
        if self._reading == generation:
            return False
        self._reading = generation
        try:
            models, reason = await self._read(api_key)
        finally:
            if self._reading == generation:
                self._reading = None
        if generation != self._generation:
            logger.info("ai_models_read_dropped", reason="key_changed")
            return False
        now = _now()
        if not models:
            self._next_try = now + RETRY_AFTER_SECONDS
            logger.warning("ai_models_read_failed", reason=reason)
            return False
        self._models = models
        self._fetched_at = now
        self._next_try = 0.0
        logger.info("ai_models_read", count=len(models), auto=self.auto_model())
        await asyncio.to_thread(self._save)
        return True

    async def _read(self, api_key: str) -> tuple[list[str], str]:
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await self._ask(client, api_key)
            if resp.status_code != 200:
                return [], f"http_{resp.status_code}"
            return self._parse(resp.json()), "no_known_models"
        except httpx.HTTPError as e:
            return [], type(e).__name__
        except ValueError:
            return [], "bad_answer"


class GeminiCatalog(ModelCatalog):
    """Google's stable Flash and Flash-Lite models."""

    built_in_model = BUILT_IN_MODEL
    built_in_models = _BUILT_IN_MODELS

    def is_offered(self, value: object) -> bool:
        return _is_offered(value)

    def label(self, model: str) -> str:
        return _label(model)

    def _order(self, models: set[str]) -> list[str]:
        return _offered_first(models)

    def _can_be_auto(self, model: str) -> bool:
        return _is_lite(model)

    def _up_to_date(self, saved: str) -> str:
        return _REPLACED.get(saved, saved)

    def _parse(self, answer: Any) -> list[str]:
        return _parse_gemini(answer)

    async def _ask(self, client: httpx.AsyncClient, api_key: str) -> httpx.Response:
        return await client.get(
            _GEMINI_LIST_URL,
            params={"pageSize": 1000},
            headers={"x-goog-api-key": api_key},
        )


class GroqCatalog(ModelCatalog):
    """The text models that Groq reports as active."""

    built_in_model = _GROQ_PREFERRED[0]
    built_in_models = _GROQ_PREFERRED

    def is_offered(self, value: object) -> bool:
        return _is_groq_offered(value)

    def label(self, model: str) -> str:
        return model.rsplit("/", 1)[-1]

    def _order(self, models: set[str]) -> list[str]:
        return _groq_order(models)

    def _can_be_auto(self, model: str) -> bool:
        return model in _GROQ_PREFERRED

    def _instead_of(self, model: str) -> Optional[str]:
        for other in self._models or self.built_in_models:
            if (
                other != model
                and self._can_be_auto(other)
                and not self._is_refused(other)
            ):
                return other
        return None

    def _parse(self, answer: Any) -> list[str]:
        entries = answer.get("data") if isinstance(answer, dict) else None
        if not isinstance(entries, list):
            return []
        return _groq_order(
            {
                entry["id"]
                for entry in entries
                if isinstance(entry, dict)
                and entry.get("active") is not False
                and _is_groq_offered(entry.get("id"))
            }
        )

    async def _ask(self, client: httpx.AsyncClient, api_key: str) -> httpx.Response:
        return await client.get(
            _GROQ_LIST_URL, headers={"Authorization": f"Bearer {api_key}"}
        )


_catalog: Optional[GeminiCatalog] = None
_groq_catalog: Optional[GroqCatalog] = None


async def gemini_catalog() -> GeminiCatalog:
    """The app's Gemini catalog, with the kept list loaded."""
    global _catalog
    if _catalog is None:
        _catalog = GeminiCatalog(get_app_data_dir() / "ai_models.json")
    await asyncio.to_thread(_catalog.load)
    return _catalog


async def groq_catalog() -> GroqCatalog:
    """The app's Groq catalog, with the kept list loaded."""
    global _groq_catalog
    if _groq_catalog is None:
        _groq_catalog = GroqCatalog(get_app_data_dir() / "ai_models_groq.json")
    await asyncio.to_thread(_groq_catalog.load)
    return _groq_catalog


async def catalog_for(provider: Optional[str]) -> Optional[ModelCatalog]:
    """The model catalog of ``provider``; None for one without a list."""
    if provider == "gemini":
        return await gemini_catalog()
    if provider == "groq":
        return await groq_catalog()
    return None
