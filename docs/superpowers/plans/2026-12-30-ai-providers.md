# AI Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gemini's model list comes from Google, and Groq is a second free provider.

**Architecture:** A new `backend/services/ai_models.py` owns the model list: parsing, the automatic
choice, a 24-hour cache file, and refused models. The providers take a fallback model and retry once.
Groq adds an OpenAI-compatible translator, a Whisper transcriber and a key entry of its own.

**Tech Stack:** Python 3.12, FastAPI, httpx, structlog; React, Vitest, MSW.

**Spec:** `docs/superpowers/specs/2026-12-30-ai-providers-design.md`

## Global Constraints

- Setting value `auto`; built-in Gemini model `gemini-3.5-flash-lite`; list kept 24 hours.
- Only stable `gemini-<version>-flash` and `-flash-lite` ids are offered.
- No sampling parameters to Gemini. OpenAI stays hidden and its code stays.
- Keys, text and names are never logged. A key goes only to its own provider's host.
- Settings strings exist in en, ja, yue, zh-CN and zh-TW. UI uses design-system primitives.

## Review Focus

- The newest Flash-Lite is not on the free plan (429 with a limit of 0): the built-in model answers.
- A content problem gives 400 on both models: the automatic model is not marked as refused.
- PC offline when Settings opens: the menu shows at once with the last known list.
- Version 3.10 is newer than 3.9.
- A damaged cache file: treated as no list, never an error.

---

## Pull request 1: Gemini

### Task 1: Model list

**Files:** create `backend/services/ai_models.py`, `backend/tests/test_ai_models.py`

**Produces:** `AUTO_MODEL`, `BUILT_IN_MODEL`, `is_gemini_model_id(value) -> bool`,
`GeminiCatalog(path)` with `load()`, `options() -> list[dict]`, `auto_model() -> str`,
`clean_setting(value) -> str`, `resolve(setting) -> str`, `is_stale() -> bool`, `expire()`,
`mark_refused(model)`, `refresh(api_key) -> bool`, and `gemini_catalog()`.

- [ ] Tests for parsing, choice, cache, failures and migration; then the module.

### Task 2: Providers and routes

**Files:** modify `backend/services/translation_service.py`, `transcription_service.py`,
`ai_errors.py`, `backend/api/errors.py`, `translation.py`, `transcription.py`, and their tests

**Produces:** `is_key_rejection(response)`, `is_model_refusal(response)`;
providers accept `fallback_model` and `on_refused`; `GET /api/translation/models?refresh=true`.

- [ ] Tests: one retry with the built-in model, never for a picked model; wrong key (400) is
  `auth` / `invalid_key`; no `temperature` in either request; config returns `auto`.

### Task 3: Settings, wording, changelog

**Files:** modify `SettingsModal.tsx`, its tests, five locale files, `README.md`, `CHANGELOG.md`

- [ ] Automatic entry names the current model; the list is read again after opening and after a new
  key; data-use sentence and links replace the counts and price.
- [ ] Full backend and frontend suites, ruff, mypy, tsc, eslint.

## Pull request 2: Groq (not merged before the owner accepts the comparison)

### Task 4: One key per provider

- [ ] Gemini keeps the entry `llm_provider_api_key`; Groq uses `llm_provider_api_key_groq`. Switching
  keeps both; clearing takes the provider; `setup.iss` removes both.

### Task 5: Groq translation and transcription

- [ ] Shared OpenAI-compatible translator; `whisper-large-v3` with segments; codes `too_long` and
  `file_too_large`; per-day refusals map to `daily_limit`; wording names the chosen provider.

### Task 6: Comparison tool

- [ ] A script that runs chosen samples through both providers and writes a local page.
