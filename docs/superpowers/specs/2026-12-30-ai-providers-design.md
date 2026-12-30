# AI providers: automatic Gemini models, and Groq

Date: 2026-12-30. Status: built. Gemini is in dev (#71). Groq follows, marked as
on trial, without the quality comparison, which the owner dropped on 2026-12-31.

## Why

The model names in Settings → AI are written into the code, so they go stale and each change needs
a release. The owner wants the list to come from the provider, and a second free provider beside
Gemini. The app's users are fans who will not pay for an API, so only providers with a lasting
free plan are offered.

## Decided by the owner

- Gemini gets an automatic model list, and Groq is added in the same round of work.
- Groq was to ship only after the owner had compared its quality on real messages. On 2026-12-31
  the owner dropped that: Groq ships marked as on trial, and what users report gets fixed.
- OpenAI stays hidden: its code is kept and it is not offered in Settings.

Everything else below is a proposal.

## What the providers offer (read 2026-12-30)

| | Gemini | Groq |
|---|---|---|
| Free plan | Flash and Flash-Lite; the public docs give no daily figure for them | Per model: 10 requests a minute, 100 a day, 8K tokens a minute, 200K a day |
| Speech | The same models take audio | `whisper-large-v3`: 100 a day, 2 hours of audio a day, 25 MB a file |
| Use of the content | Free plan: used to improve Google's products | Not kept by default; may be logged up to 30 days for faults or abuse |
| Model list API | Name, methods, limits. No price, free-plan or shutdown field | Active models. Price and kind are not documented fields |
| Wrong key | HTTP 400, reason `API_KEY_INVALID` (checked) | HTTP 401 (checked) |

- `gemini-3.1-flash-lite`, today's default, shuts down on 2027-05-07 at the earliest. Google names
  `gemini-3.5-flash-lite` as its replacement.
- `gemini-3.5-flash` is deprecated and already answered by `gemini-3.6-flash`.
- `temperature`, `top_p` and `top_k` are deprecated from 3.5 on. Future models may refuse them.

Sources: Google's `pricing`, `deprecations`, `models`, `whats-new-gemini-3.6` pages; Groq's
`rate-limits`, `speech-to-text`, `models`, `your-data` pages.

## Approaches

1. **Ask the provider with the user's key (picked).** No server and no release needed. The list
   does not say what is free, so the app goes by the model's name.
2. **Google's `gemini-flash-latest` alias.** Least code, but it can point at a preview, and it is
   Flash, not Flash-Lite. No Flash-Lite alias is documented.
3. **A list kept by us on the web.** Could state what is free, but somebody has to keep it current,
   which is the chore this work is meant to remove.

## Design

### Gemini models

- The model setting gets the value `auto`, shown as "Automatic (recommended)" with the model it
  stands for now. It is the default.
- `auto` is the highest-numbered stable `gemini-<version>-flash-lite` that supports
  `generateContent`. Previews, dated snapshots and special kinds (TTS, image, live) are left out.
- The menu also lists the stable Flash and Flash-Lite models found.
- The list is read when the AI tab opens or an AI feature is used, at most once in 24 hours, and
  after a new key is saved. It is kept in the app data folder without the key. A translation never
  waits for it: it uses the last known list.
- With no list yet, or if reading it fails, the built-in model is `gemini-3.5-flash-lite`.
- If the `auto` model is refused as unknown or unsupported, the request is tried once more with the
  built-in model, and the refused one is skipped for 24 hours. A model the user picked is never
  swapped; the existing "model not found" message is shown.
- Saved settings: `gemini-3.1-flash-lite` becomes `auto`; `gemini-3.5-flash` becomes
  `gemini-3.6-flash`. A picked model that leaves the list becomes `auto`, only after a list was
  read successfully.
- Sampling parameters are no longer sent to Gemini.

### Groq

- Translation uses Groq's OpenAI-compatible chat endpoint. The code can be shared with the hidden
  OpenAI provider.
- Transcription uses `whisper-large-v3` with segment timestamps, `language=ja`, and a short prompt
  with the member's and group's names. Segments that Whisper marks as probably not speech are
  dropped, so silence does not become invented text.
- Groq's model names carry no common version, so `auto` is a short ordered list, checked against
  the models Groq reports as active. The order was not tested on real messages. This part can still need
  a release when Groq retires everything on it.
- The menu lists active text models, without speech, safety and voice models.
- A long blog can exceed 8K tokens in one request, and a video can exceed 25 MB. Both get their own
  message that suggests Gemini. Blogs are not split: at this limit that would take minutes.
- "Tokens or requests per day" refusals map to the existing daily-limit message.

### Keys and switching

- Each provider has its own stored key. Switching provider keeps both, so going back needs no
  retyping. "Clear API key" removes the key of the provider shown.
- The existing entry stays Gemini's; Groq gets a new one. A key is still sent only to its own
  provider's host.
- The uninstaller also removes the new entry (`tooling/windows/setup.iss`).
- The app never moves to the other provider by itself when a limit is reached. That would send
  private messages to a company the user did not choose for them.

### Fix found on the way

Gemini answers a wrong key with 400, not 401/403. Today "Test connection" therefore reports a
connection problem and a translation reports a general error. Both will say the key was rejected.

### Wording

- The daily counts and the price in Settings are replaced by one sentence on data use for each
  provider and links to its key, limits and price pages.
- Texts that say content goes to Google name the chosen provider instead: Settings in all five
  languages, README and website.
- The website and README mention Groq only once it ships.

### Logging

List read, model chosen, fallback used, setting migrated and key bound are logged with model ids
and reason codes. Keys, text and names are not.

## Reviewed behaviour that changes

These are pinned by existing tests, so approving this document approves changing them:

1. Switching provider without a new key deletes the stored key → both keys are kept.
2. Transcription refuses any provider but Gemini → Groq is accepted too.
3. Transcription sends `temperature: 0` → not sent to Gemini. The rule against inventing words
   stays in the instruction, and silent recordings are part of the check below.
4. A saved model outside the built-in list is reset to the first one → the rules above.

## Order of work

1. **Pull request 1: Gemini.** Automatic models, parameters, wrong-key fix, wording. Useful alone.
2. **Pull request 2: Groq.** Separate keys, translation, transcription, the trial mark.

## Quality comparison (dropped 2026-12-31, not run)

- The owner makes a Groq key and enters it in the test build's Settings, never in chat.
- About 20 messages, 2 blogs and 8 recordings (one silent) that the owner agrees to send to both
  providers. The results go side by side into a local page outside the repository.
- Looked at: member names and fan terms kept, tone, natural Traditional Chinese, kept
  `{{NICKNAME}}`, invented words, timing of segments.
- The candidates are `openai/gpt-oss-120b` and `qwen/qwen3.8-27b`. The latter is a preview that
  Groq may withdraw at short notice.
- The owner decides: ship both, ship only translation or only transcription, or leave Groq out.

The Gemini change from 3.1 to 3.5 Flash-Lite is checked on the same samples.

## Not included

Paid providers, OpenRouter, Cloudflare, local models, automatic switching between providers, a
separate provider for transcription, and `gemini-transcribe-1` (a dedicated speech model with a
free plan; worth its own look later).

## Tests

Network mocked throughout: choosing a model from recorded lists (previews, new naming, empty list),
cache age and failure, the one retry, migrations, each key only to its own host, both 400 meanings,
Groq limits and oversized input, silence, and all five languages in Settings.
