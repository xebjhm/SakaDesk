# Year recap 2.0 — design

Date: 2026-12-17. Status: **approved (owner, 2026-12-17)**, including the eight proposals of §15. Designed with the owner over three preview rounds on 2026-12-17 (18 members of the owner's archive, every slide screenshot-checked).
Branch: SakaDesk `feat/recap-2` (worktree `../SakaDesk-recap2`), cut from `origin/dev` at `0de2ea94`.
Release: SakaDesk 0.5.0. The Memories feature (and with it the first recap) is on `dev` but has never been released, so nothing here is a migration for users.
Supersedes: §9 of `2026-11-10-memories-design.md` (slides, poster, share export) and the recap part of its §3.3 (importance-driven picks). Everything else in that spec stands.

## 1. Goal and principles

The first recap works, but it reads as statistics: its picks come from `importance` (mostly length and keywords) and its headline numbers ("N days", "N times she said your name") are almost the same for every member, because members post nearly every day. The owner wants the recap to be the signature of the 0.5.0 release: it has to feel like *this* member and *this* year.

Recap 2.0 keeps the entry, the unlock calendar and the cache, and replaces what is shown and how it is chosen.

Binding principles (in addition to §1 of the Memories spec):

1. **Her words lead, numbers follow.** A slide opens with something she wrote, sent or said. A count appears only as a footnote or as the consequence of a quote ("from this sentence on, 6,270 messages").
2. **Rule-based only (owner, 2026-12-17: "the app has no AI").** Every statement on screen is produced by a deterministic rule the app computes itself: counts, word lists, thresholds. Nothing is written or interpreted by a language model. Each rule in this spec names its inputs and thresholds so it can be unit-tested. The two face models (§6) are small fixed-weight networks that run locally and are used only to *choose and crop photos*; they never produce text and never decide what a slide says.
3. **Thin data changes the presentation, it does not leave a hole.** Every slide has a show condition; a slide that cannot be filled honestly is skipped, never padded.
4. **Truthful.** Messages are broadcast to all subscribers. Counts of days exclude days the fan was not subscribed (§4). Clarification of principle 5 of the Memories spec: `%%%` is the fan's own nickname and is never presented as changing, but the pronoun she writes (きみ / あなた) is her own wording, so a real change in it may be stated (§7.5).
5. **One line, one place.** A sentence of hers is shown on at most one slide (§5.4).

## 2. What changes at a glance

| Area | 1.0 (on `dev`) | 2.0 |
|---|---|---|
| Stage | 9:16 portrait, centred in the pane | 16:10 landscape filling the content pane (§3) |
| Slides | 13 fixed slides `s01`–`s13` | 1 cover + up to 11 conditional slides (§7) |
| Text picks | `importance` per message | sentence-level "heart score" (§5) |
| Photo picks | metadata `photo_score` | face detection + "is it her" + quality (§6) |
| Period | max(Jan 1, earliest subscription start) → now | first message received → last message, unsubscribed days excluded (§4) |
| Poster | 9:16, polaroid, three numbers, stubs, avatars | 4:5, one photo + one sentence, two layouts, text never covers her face, swap / pick (§8) |
| Share | frosted collage or colour rings; PNG / GIF / WebM | Year poster: four styles (see the posters spec §3); no share preset; PNG only (§8.4) |
| Kept as is | year chooser, member list, tiers' thresholds, Dec 1 / Jan 1 unlocks, multi-member opening, `recap_cache`, export token flow | |
| Removed | star clock, greetings slide, burst slide, three-voice montage, 去年の同じ日, special-day stubs (with the sealed Christmas stub and its 12/25 notification), fan-letter counts, 大好き petals, last-おやすみ ending, GIF / WebM export | |

## 3. Stage and player

- **Stage.** A 16:10 box as large as fits the content pane, on the existing `Atmosphere`. Slides are composed on a 1280 × 800 design grid and scaled uniformly, so a composition looks the same at every pane size. The plan verifies legibility at the app's minimum window size and at 100 / 125 / 150 % Windows scaling.
- **Cover.** The first slide (`cover`) does not auto-advance: the player waits for ▶ (button, Space or →). It has no progress bar.
- **Progress.** One segment per slide after the cover. Keyboard, pointer zones, pause, `still` frames and reduced-motion behaviour stay as in `RecapPlayer.tsx`.
- **Duration.** `AUTO_ADVANCE_MS` becomes a per-slide value in the registry: default 8 s; `letter` 14 s; `months` 1.5 s per month + 2 s; `voice` 8 s unless the fan presses the call button, then it waits for the audio (the slide calls `onHoldForMedia`, then `onMediaEnd`).
- **`months` playback.** While playing, the slide shows one month at a time (photo, month numeral, her line) with a 12-thumbnail strip marking progress. Paused, stepped to manually, or with reduced motion, it shows the whole grid at once (the composition reviewed in the previews).
- **End.** After the last slide the player hands over to the poster view, as today.
- **Opening.** The two multi-member opening slides (`o1_stars`, `o2_titles`) keep their content and are re-laid in a centred column inside the new stage. As built (R5): both slides use the stage frame (`warm` ground) and the stage type ladder in a centred 960 × 616 column; the star grid prefers wide rows; more than four titles list in two columns.

## 4. Period, subscription history, tiers

**Period.** All dates are JST.

- `start = max(Jan 1, subscription_start)`; if her first non-promo message in the year is earlier, or more than 21 days later, `start` = the date of that first message. (A lapse at the start of the year is not her silence.)
- `end` = the date of her last message in the window. `ended` is one shared decision (`reach.period_ended`, applied where the recap's inputs are built for a member and year, so the payload, the months range, the year grid, the poster styles and the personal poster all read it). `build_period` gives the *silence rule*: min(today, Dec 31 of the year) − `end` > 21 days. The decision corrects it with the fan's standing now — *running* = subscribed now per the server (`sync_metadata.json`; a group without an entry, or an unreadable file, counts as subscribed) and not graduated:
  - the year that contains today (JST): `ended` = not running (a quiet but subscribed fan's year has not ended; a cancel or a graduation ends it even five days after her last message);
  - a past year in which `end` is her last own message (none after it in the archive): ended when the fan no longer receives her messages now (the server reports the subscription ended, or she graduated; reason `server_ended` / `graduated`): when the subscription had ended by Dec 31 this is the answer the year gave on its Dec 31, so nothing flips on Jan 1, and a cancel after the year also closes a past year that was open until then (the stricter direction, intended); not ended (`quiet_still_running`) when she is running now, the server *explicitly* states one of her groups active (`is_active` `true`, `Standing.known_active`, from the same one read; the soft default for an unknown state does not count) and no subscription start of hers after `end` is known (a streak start or the archived `earliest_start` later than `end` proves a break) — a quiet December of a subscription that still runs; otherwise (an unknown state, or a later known start) the silence rule (`silence`). Limit: only the breaks still recorded in `subscriptions.json` are known; when that file was lost (corrupt, moved aside), a break it had recorded is no longer known, so a past year can be kept open again.
  - a past year with an own message of hers after `end`: the silence rule.
  One `recap_period_ended_by_state` debug line (member id, year, `silence_rule`, `decided`, reason `running` / `server_ended` / `graduated` / `quiet_still_running`) when the decision differs from the silence rule. The cover says "until M/D" when ended; when not ended it says "this recap keeps growing until Dec 31" only in the `partial` phase, and neither in the `final` phase.

**Unsubscribed days.** A day without a message is either her silence or a day the fan was not subscribed, and only the first is hers. The app tells them apart in three ways, in this order.

1. *Recorded.* `subscriptions.json` today keeps only `earliest_start`. From 0.5.0 each daily check also appends to `streaks`: `{start, seen_from, seen_to}` — the current streak start the API reported, and the first and last day the app saw it. A sighting is recorded only while the server reports the subscription active (`server_groups[gid].is_active` explicitly `true`, as the sync has just saved it): the API keeps answering with the old streak's start after a subscription ended, so a group stated not active, or with no stated state, keeps its streaks unchanged (its `earliest_start` and `last_checked` are still recorded) and logs `subscription_sighting_skipped` (`not_active` / `unknown`). A check that finds the group explicitly not active records the day as the group's `inactive_seen` (the latest such day; an unknown state records nothing and closes nothing), and the last entry is *closed* when `inactive_seen` is later than its `seen_to`: it is never extended again. An active sighting on day D with the API's start S extends the last entry (`seen_to = D`) when that entry is open and S is not after its `start`; opens a new entry with `start = S` when the entry is open and S is after its `start`; and otherwise (no entry, or the last one closed) opens a new entry whose `start` is S when S is later than `inactive_seen` (or the group was never seen inactive), else D, since the API may still answer the old streak's start. An entry whose `start` is that D is stored with `start_observed: true` (kept while it is extended; an entry opened with a real API start has none, and absent means false): D is only the first day the app saw the group active again, not a start the service reported. It proves `[start, seen_to]` and bounds rule 1 like any entry, and counts as a known later start for the past-year decision (a break did happen), but rule 2 never takes it, in the period or in the tail. Files without `inactive_seen` count as never seen inactive (no migration); a malformed value is treated as absent and logged once (`subscription_inactive_seen_dropped`). Days between one entry's `seen_to` and the next entry's `start` in which no message arrived are **not subscribed**. Every date in `[start, seen_to]` of an entry is **proven subscribed** (the API reported a streak that began on `start` and the app still saw it on `seen_to`; with rooms in several groups, any group's entry proves the day): no rule below ever marks a proven day as not subscribed. Starts known without sighting ranges (`earliest_start`) prove nothing.
2. *Evidence in existing data.* If the current streak starts inside the year, the unbroken run of message-less days ending the day before that start is not subscribed (verified on real data: several members share the same hole ending the day before their streak start). Only starts the service reported count here, never a `start_observed` one.
3. *Inferred*, only for days no recorded streak proves subscribed: a run of ≥ 7 message-less days that contains a proven day is skipped whole (her silence is established for part of it, so the rest stays neutral). Otherwise a run of ≥ 7 message-less days is treated as not subscribed when her own rhythm cannot explain it: with `n` = days in the period outside such runs and `r` = share of those days that have a message, the run of length `L` is "not subscribed" when `n · r · (1 − r)^L < 0.01`. Sparse posters keep their real 3–9 day gaps.

Everything else without a message stays neutral: "no message received". `days_subscribed` = period days − not-subscribed days.

*The tail.* The days after `end` up to the year's last day so far (`min(today, Dec 31)`) hold no message of hers. Rules 1 and 2 apply there too, with the same guards and order (recorded, then evidence; a proven day is never claimed); rule 3 never does (with no message to measure against it would only repeat the silence rule). These tail not-subscribed days (`Period.tail_off`, counted per rule in `tail_off_by_rule` and on the `recap.build` line as `tail_off_recorded` / `tail_off_evidence`) are served in the year map's `off` list and drop a personal-poster anniversary; the cover's numbers (`days_subscribed`, `days_with_messages`, `messages`, the per-rule counts, the missing days) stay over `[start, end]`.

**Tiers.** `tier_for` is unchanged (full ≥ 150, standard ≥ 30, short ≥ 10 non-promo messages). 2.0 builds a recap for `full` and `standard`; `short` and `none` show the existing quiet-member card. A recap with fewer than four slides after the cover also falls back to that card. The previews validated `full` only (every member with ≥ 150 messages); `standard` is covered by synthetic tests and checked on real data in acceptance.

**Unlocks.** Unchanged: open from Dec 1 as `partial`, `final` after Dec 31, notification on the first launch after Jan 1. `christmas_open`, `has_christmas_stub` and the 12/25 notification kind are removed.

## 5. Text engine

One pass over the member's non-promo, non-welcome messages in the period produces everything text-based. It runs at recap-build time in a worker thread (texts come from `facts.load_texts`); nothing new is stored in the index, so the lexicon below does not touch `INDEX_VERSION`.

### 5.1 Sentences

- A message is skipped whole when it is a Q&A post (`is_qa`, or `is_qa_like`: ≥ 4 non-empty lines with ≥ 3 lines sharing a lead mark and ≥ 3 ending in `?`, or ≥ 2 answer-arrow lines, or ≥ 4 lines sharing a lead mark).
- Lines are joined across soft wraps (a line ≤ 28 chars ending in a particle or connective continues), then split at sentence enders; a trailing emoji run stays with its sentence. Lines inside a multi-line 「…」 quote are dropped.
- Lengths: "chars" are NFKC characters. "Display columns" count a full-width character as 1, an ASCII character as 0.55, and `%%%` as 4 (the backend does not depend on the fan's nickname; the frontend does the final fitting with the real one).
- `sig_key(sentence)`: NFKC, keep kana / kanji / alphanumerics / `%`, collapse `ー` runs, strip trailing `ー っ` and small vowels. `sig[key]` = how often she said it in the year. A sentence with `sig ≥ 3` is a habit, not a moment, and is never a pick.

### 5.2 Heart score (per sentence)

Hard rejects: fan-question lines (`✉ 📩 💌 Q`), URLs, the room-entry system line.

| Signal (patterns in Appendix A) | Score |
|---|---|
| Addresses the fan — `%%%`, あなた, きみ / 君 (each with a word end; 君 not after a name), outside quotes (`you`) | +5 |
| Otherwise addresses everyone — みんな, 皆さん, おひさま, Buddies… (`all`) | +1.5 |
| Love words, not about a third thing, and (`you` or `all` or ≤ 24 chars) | +3 |
| Thanks for a relation ("いてくれて", "出会えて"…) | +4 |
| else おかげ | +3 |
| else plain thanks: +1; −1 when it is thanks for an event and not `you` | ±1 |
| Presence words (そばに, 一緒に, 味方, ずっと, これからも…) | +2 per distinct word, max +4 |
| Wish (会いたい, 待ってて, 見ててね…) | +2.5 |
| Care (無理しないで, 体調, えらい, お疲れ様…) | +1.5 |
| Vow (幸せにする, 恩返し, 約束, 届けたい…) | +3 |
| Vulnerability (悔し, 不安, 涙, 寂し, 本音…) | +1.5 |
| Joy, and (`you` or `all`) | +1.5 |
| Promo / announcement words | −5 |
| Starts with a connective (ということで, でも, その…) | −2 |
| A question | −2, tag `ask` |
| Length < 8 / > 70 / > 120 chars | −6 / −2 / −8 |
| The message is a ★ favourite | +4 |
| Sent on a special date (`selection.special_dates`) | +1.5 |

### 5.3 Outputs of the pass

- **Candidates**: every sentence with score > 0, with date, tags, key, message id, favourite flag.
- **The sentence** (§7.11): candidates sorted by score (ties: nickname-tagged first, then longer), `sig < 3`, key length 10–64, a text the poster can take (`recap_text.poster_text_ok`: 1–120 characters (code points), encodable as UTF-8; the bound the choice route, the picker and a stored choice are held to as well. A sentence reaches the poster with a key of at most 64 letters, so anything longer is marks (emoji, punctuation, spaces); past about 120 characters the paper layout cannot draw the whole text, and the poster must never show her sentence cut), no two with bigram Jaccard > 0.5; the top 8 are kept as alternatives.
- **Signature phrases** (§7.2): keys said ≥ 5 times, key length 3–22, at least three kana / kanji besides the name, no promo, hashtags or formal closers.
- **Per-day best line** (map pins): best candidate of each day with score ≥ 4 and key length 6–34.
- **Per-month lines** (§7.4): candidates with `sig < 3`, key length 8–34, score +1.5 if `you`, +1 if nickname; deduplicated; eight per month (`MONTH_PICKS`), because the slide still filters them by width and by §5.4.
- **Letter candidates** (§7.9), **asks** and **forms of "you"** (§7.5), and **reminders** (§7.6).

### 5.4 One line, one place

Principle: a **fact** is never changed by a pick. Her first words are a fact; the gift photos are picked from her own captions; every other line is a pick among alternatives and yields. Slides reserve lines in this order: `first_words` → `for_you` → `sentence` → `you` → `reminders` → `months` → `letter` notes (and highlights) → `year_map` pin quotes → `stars` texts. A later slide skips any candidate that has the same key as a reserved line, or that is mostly a reserved line: at least half of the bigrams **of the later line** (nickname removed) occur in it. The overlap test applies only when both keys, nickname removed, have at least 6 characters (`RESERVE_NEAR_MIN`, the shortest key a later line can have), so a short reserved line or sentence takes only a line with the same key, and a longer line that merely contains a reserved stock sentence (a New Year greeting, a thank-you) is not a repeat; a fragment or a variant of a shown line still is. The same key and overlap test keeps a slide's own lines apart (the `you` bubbles, the month lines). A text of several lines (a ★ tile, tested on the clip it shows, and the two-line late-night pin quote) is also a repeat when it holds a line picked by an earlier slide whole (core of at least 6 characters); the lines her first words and the gift captions reserve are exempt from this, and so is a closing phrase (a habit is a count, not a picked line: a ★ tile that is the phrase is a repeat, one that merely ends with it is not), so a ★ tile that merely contains one of her stock sentences or her habit phrase still shows. `first_words` is **always shown** and reserves its shown text and each sentence in it (a sentence that is nothing but the name is not reserved on its own, so it does not hide the name-only example; first words that are nothing but the name still do). `for_you` skips, while choosing, a gift whose shown caption is already reserved (only her first words can be at that point) and lets the next gift take its month; when shown it reserves each shown caption and each sentence in it. The closing line (§7.11) is decided next: it skips sentences and phrases already reserved, and reserves its text only when its slide is shown. Later, a pin quote becomes empty, a ★ text gives way to the next one, and a letter highlight already shown is not marked. The `only_name` example yields too: it is the first name-only message not shown already, else none (§7.5). Exempt: the letter's body text, which is always shown whole. Documented exceptions: when the `sentence` slide falls back to her most-said signature phrase (§7.11), the same phrase may also appear among `her_day.phrases` (habits are counts, not lines; `her_day` is not affected by reservations); and when every qualifying line is shown already, the closing line repeats one rather than leave the year without a closing slide and poster: her best sentence scoring ≥ 6 first (`sentence_repeat`), else her most-said phrase (`phrase_repeat`). The previews did not enforce this across `you` and `months` (one member showed the same line twice), nor for first words, gift captions and the closing line; 2.0 does.

## 6. Faces: is it her, and where is her face

Owner decision (2026-12-17): bundle the full stack. Measured on the owner's PC (i7-12700): CPU only, no GPU involved, ≈ 0.11 s per photo on one thread, ≈ 145 MB peak memory. Measured on the first packaged build: the installer grew from 110,229,541 to 184,888,531 bytes, the unpacked app from 250.9 MB to 442.6 MB. When OpenCV or the numerical library (numpy) cannot be imported, faces are off: the app starts, syncs and builds recaps without them (§6.5 "Unavailable").

### 6.1 Models and detection

- `opencv-python-headless` (`>=4.14,<5`, validated on 4.14.0) and `numpy`. YuNet `face_detection_yunet_2023mar.onnx` (0.2 MB, MIT) and SFace `face_recognition_sface_2021dec.onnx` (38.7 MB, Apache-2.0), both from the OpenCV model zoo.
- Detection on the photo scaled to a 320 px long side (`score_threshold 0.6`, `nms 0.3`, `top_k 50`). A face **counts** when its score ≥ 0.75 and its box covers ≥ 1.2 % of the image.
- Each counted face gets a 128-float SFace embedding (`alignCrop` on the full-resolution image, L2-normalised).
- Both models are created from the file bytes in memory, never from a path (OpenCV on Windows cannot open a model under a non-ASCII folder).

### 6.2 Identity

Raw SFace similarity cannot separate members of the same group at its published threshold (62 % of other members' faces pass 0.363 in the owner's archive). Centring fixes that.

- A **room** is one member's 1:1 chat folder in one service (one `(service_dir, member_dir)` key of the store); her own rooms (all her chat folders in this service) count as one room. Only the store's rows of the current output folder are read (rows left by an earlier output folder are ignored). `μ` = mean embedding of every counted photo face in those rows. **Centred mode** (at least three rooms with ≥ 20 counted faces each): `e' = normalise(e − μ)`, "her" when similarity ≥ **0.30**, "clearly her" ≥ 0.45. Measured on 3,564 photos of 19 members: ≈ 1 % of other members' faces pass, ≈ 16 % of faces in her own room are rejected (covered, tilted or laughing faces, and real strangers). That is the right trade for *choosing* photos: a wrong person on the cover is worse than a skipped good photo.
- **Raw mode** (fewer rooms, so `μ` would be her own face): no centring, "her" when similarity ≥ **0.60** (measured: 4.4 % pass, 19 % rejected); no "clearly her" bonus.
- **Her reference** = the densest cluster among her room's photos that show exactly one counted face (no reference is built from group photos: it can settle on a companion who recurs in them): pairwise similarities → threshold at their 0.6 quantile → seed = the face with most neighbours above it → mean of its neighbours → five refinement rounds keeping the faces above the 0.3 quantile of similarity to the mean. Fewer than five such photos, or fewer than ten counted faces → identity unknown for this member; picks fall back to quality only. The limit that remains: one recurring other person who is alone in many of her one-face photos pulls the reference towards that person. Alone in nearly as many of them as she is, that person already passes partly as her; alone in as many, the two cannot be told apart and the cluster that comes first in the stored order is taken.
- Per photo: `her` = similarity of the largest counted face; if any face reaches the threshold, that face becomes the photo's **her-box** (used for every crop and for the poster) and `her` = the best similarity.
- The same pool gives the same answer on every run on one machine: means and quantiles run in float64 over the rows in stored order, and a tie goes to the lowest index (the reference seed, the largest face of equal areas, her best face), the earlier of two equal runs in a video. An embedding that is not finite (a damaged row) is dropped before any mean or quantile and leaves one `faces.identity_skipped` warning (`where`, a count); such a face is never her.

### 6.3 Photo score

For a photo with counted faces (`m` = the largest, `r` = its share of the image):

`q = 10 + faces(1: +4, 2: +1, more: −2) + size(r < 2.5 %: 0, < 4 %: +1, ≤ 30 %: +3, ≤ 45 %: +1, else −3) + (fully inside the frame: +1, else −2) + 4·(score − 0.75) + (short side ≥ 700 px: +1, < 480 px: −3) + min(photo_score, 400)/400`. Without a counted face `q = min(photo_score, 400)/400`.

`base = q + identity(unknown: 0, ≥ 0.45: +3, ≥ 0.30: 0, face present but < 0.30: −9) + favourite(+20 when ★ and a face and (identity unknown or her); otherwise +3 when ★)`.

When at least six photos are "her", every pick below prefers those (subject to the brightness floor below); otherwise it takes any photo.

- **Hero** (the sentence's photo): max of `base` + (landscape: wide enough to fill the stage, `w ≥ 1.15 h`: 1.5 − 10 × the share of her face the text would cover) + nearness to the sentence's date (same day +3, ≤ 3 days +2, ≤ 10 days +1).
- **Cover**: max over the rest of `base` + portrait 1.5 + single face 1 − 2 if taken the same day as the hero.
- **Month best**: the best `base` of each month ("her" photos first, any photo if a month has none).

**Brightness floor.** With face data, a photo is *dim* when the mean luma of its 320 px detection image is below 40 (near-black) or the standard deviation is below 18 (near-blank), on 0–255. Each pick applies the floor to its own candidates, after its own exclusions (the cover without the hero, the poster without the hero and its date, the letter polaroid without the hero), in this order: (1) when the room has at least six "her" photos (a month's pick: always), the candidates that are "her" and not dim; else (2) the candidates that are not dim; else (3) when "her" photos are preferred, the candidates that are "her"; else (4) every candidate. A pick is therefore empty only when no photo is left, a dim photo that is clearly her is not exempt, and when no candidate is bright the floor changes nothing. The letter polaroid has no "her" step (§7.9 has none): it takes the candidates that are not dim, else all of them.

On the 18 previews identity changed 3 of 36 cover / hero picks; it matters more for the 12-month grid and the poster's candidates.

### 6.4 Cover video

Only the fan's ★ videos of the year (newest six). Two frames per second of the first 12 s; every counted face of a frame is embedded and the largest is kept for the frame. Frame-by-frame identity is noisy on tilted close-ups, so the clip votes: with ≥ 3 face frames of which ≥ 35 % are "her", every face frame counts as her. `run` = the longest unbroken stretch of her frames, the frames taken in ascending time: two her frames belong to one run only when the later is at most 0.75 s after the earlier, and a run lasts from its first frame to its last plus one 0.5 s step (so a dropped sample splits a run). `end` = `start` + min(run, 6 s).

`score = 0 if run < 2 s, else min(run, 6)/6 × (0.5 + 0.5 × share of her frames) × size(face 4–35 % of the frame: 1.0, below 4 % or 35–50 %: 0.6, above 50 %: 0.3) × (0.7 + 0.3 × share of single-face frames)`.

The cover plays the best video with score ≥ 0.3, muted, looping the half-open window `[start, start + min(run, 6))` (the wrap happens at the first `timeupdate` at or past its end, so up to one `timeupdate`, about 250 ms, late), cropped on the mean face centre. No such video → the cover is the photo alone. (A member whose ★ videos never show her gets the photo cover.) While her identity is unknown (§6.2: too few one-face photos or faces) no video is scored, so the room gets no cover video. Under reduced motion the clip does not start by itself (turning reduced motion on mid-visit stops it unless the fan started it); while a clip is there, the cover's badge offers a pause / play control, and a clip that cannot play, or whose window cannot play, leaves the photo.

### 6.5 Store, worker, fallback

- **Store** — derived data in `memories_index.db`: `photo_faces(service_dir, member_dir, media_file, size, mtime_ns, model, w, h, n, luma_mean, luma_std, faces BLOB)` (one packed float32 row per counted face: box, score, embedding; the luma pair of the 320 px detection image for the brightness floor of §6.3), `video_faces` (one row per video: `w`, `h`, `fps`, `frames` and its sampled frames packed: time, face count, the largest face's box and score, its embedding) and `face_meta` (the store generation the recap's cache token reads). A row is recomputed when size, mtime or `model` changes. About 0.5 KB per face.
- **Pool per member and year**: every ★ photo, per month the 10 best by `photo_score` plus 20 spread evenly over the month, the photos of §7.7, and the ★ videos of §6.4. Typically 100–400 photos.
- **Worker** — modelled on `media_pregen.py`: one daemon thread owns the two models (they are not thread-safe) and takes jobs from a priority queue; it yields to sync, foreground work and shutdown through the same pause predicate and runs at background priority (a recap's jobs yield only to shutdown). It loads the models with its first job, drops them after 10 minutes without a job and loads them again with the next one; a failed load switches faces off for the session. At start it removes the video copies a crash may have left in `faces_tmp`. The app starts it at start-up (with the other background workers, after the sync coordinator it reads; a start that fails leaves faces off for the session) and stops it at shutdown, before tracked tasks drain. It is fed (`faces/feed.py`) (a) in the recap season (Dec 1 – Jan 31, JST; December feeds the current year, January the year before), after each sync's memory-index build and once 60 s after start-up, with the pools of every member of a `full` or `standard` tier, oshi members first and oshi services first, only the files that still need it (no missing file, no fresh row) and at most one feed per service at a time (a request meanwhile adds one more pass); one member's failure never stops the others. A pass reads, once, the member list, the oshi names and every room's index hash (the hash the recap's cache key folds in); a member whose rooms, year, model and `subscriptions.json` are unchanged since this process last fed her completely (nothing failed, no pool file missing) costs nothing more, while a changed member costs her facts of the recap year, her pool's job list (`subscriptions.json` and her room's `messages.json` for the captions), a stat per pool file and one face-store read per kind; (b) with priority when a member's recap is requested, any time of the year. The fan's chosen poster photo outside the pool has no path of its own: its job is appended to the recap request's jobs at the same priority (§8.3, "Faces of a chosen photo outside the pool"). Inside the urgent priority (a recap's) the newest request goes first, so the member the fan opened last is not stuck behind an earlier one; the feeds stay first in, first out.
- **Recap build never blocks on it.** `build_member_recap` queues the files of the member's pool that still need the worker (a file that does not exist is never queued, nor one that already has a fresh row) and waits for them at most 12 s, counted from the request's start (building the job list included), then builds with what is there; photos without a row are scored without faces. The payload says `faces: "ready" | "partial" | "unavailable"`: `ready` when the worker has finished with every pool file (a file it could not analyse counts as finished, without faces), `partial` when the wait ended with files still pending, or when a waited file's result could not be stored, its job was cancelled or the worker is stopping, `unavailable` when there is no worker, it could not load its models, or a face step failed (for instance the face store could not be read); a payload built without slide inputs (a short or none tier, or no period) is `ready` while faces are on. `partial` payloads are not cached, and neither is a build during which a face step failed (that build runs without faces; a recap request never fails because of a face step). A build made while the face modules cannot be imported is faces off and is cached like one: the import is tried again on every request, before the cache is read. The entry screen shows a "choosing photos" stage while it waits. As built (R3b): the member wait's label says photos are being chosen from 200 ms, a slow line follows at 3 s and, at 10 s, a line that offers waiting or going back (it promises no outcome, since the 30 s timeout can follow) plus Back to the list, on the design system's wait timing; the page has no progress to show. Every member load ends with exactly one `recap_load` line (its outcome, or `aborted` when the fan leaves first). Every way back from a member (the wait's Back, the failed or timed-out card's Back, the quiet card's Back, the player's Close or Esc and its end) returns focus to that member's row.
- **Unavailable** — a missing model file, an OpenCV or numpy import error or an unreadable image disables the feature for that item, leaves a breadcrumb and falls back to quality-only picks and the paper poster layout. The recap must work end to end with faces switched off.
- **Privacy.** Embeddings are derived, local, never logged and never uploaded; they live in the rebuildable cache database.

## 7. Slides

Keys are new (`PAYLOAD_VERSION = 7` at R1, 8 since the poster styles; served as `version`); the 1.0 slide components, copy functions, fixtures and tests are removed. Narration is in the UI language; her words are never translated (`lang="ja"`, nickname substituted).

| # | Key | Shows | Show condition |
|---|---|---|---|
| 0 | `cover` | Year, member, period, cover photo or ★ video, a film strip of month-best photos | always |
| 1 | `first_words` | Her first message of the period as a chat bubble | a self-written text exists |
| 2 | `her_day` | When she appears, her greetings, her signature phrases | always |
| 3 | `year_map` | One cell per day; up to five pinned days with her line | always |
| 4 | `months` | One photo and one line per month | ≥ 4 months with a photo or line, and ≥ 3 lines |
| 5 | `you` | How she addresses the fan and what she asks | ≥ 2 example lines |
| 6 | `reminders` | Things she kept reminding the fan of | ≥ 3 topics |
| 7 | `for_you` | Photos she said were for the fan, with her caption | ≥ 2 photos |
| 8 | `voice` | Her voice as an incoming call that can be answered again | ≥ 5 voice messages and ≥ 5 minutes |
| 9 | `letter` | Her most heartfelt long message, or three short notes | a letter, or ≥ 2 notes |
| 10 | `stars` | What the fan starred this year | ≥ 5 ★ and ≥ 3 showable items |
| 11 | `sentence` | The one sentence, vertical, on the hero photo | a sentence and a hero photo |

### 7.1 `first_words`
The first non-welcome text of the period, clipped to 84 chars / 4 lines. Heading "the first thing she said to you in {year}" when it falls on Jan 1–3, otherwise "the first message you received this year". Sub-line: "from this one until {end}, she sent {n} messages".

### 7.2 `her_day`
- Hour histogram (5:00 → 4:00), the peak hour as the heading.
- Median time of her first and last message of a day (messages before 5:00 belong to the previous day); shown as a range when they are ≥ 90 min apart.
- Days with おはよう / おやすみ (each shown when ≥ 10); evenings with また明日 (a date counts when a message of it holding また明日 was sent from 17:00 to 04:59; before 05:00 it belongs to the day before; shown when ≥ 30).
- Up to three signature phrases with their counts: among phrases said at least 40 % as often as the top one, the best of each time of day (5–11, 12–17, 18–21, night) that is not a prefix variant of another; then the most said; ordered through the day. None, and no greeting or また明日 line drawn → "this year she had no line she kept coming back to" (the rule knows no sentence came back often enough, nothing about greetings, and nothing about every day).

### 7.3 `year_map`
- A row per month from the period's first month to December (to the last month when ended), 31 cells. Cell states: four intensity levels (quartiles of her daily counts; a count at a cut is drawn at the lower level, so the darkest level holds only the days above the top cut), ★ day, no message, **not subscribed** (hatched), before the period, not yet, pinned. A day after the period's `end`: the period has ended → outside the period (every such day, passed or not: nothing more is to come); else, later than `period.open_to` (the year's last day so far, `min(today JST, Dec 31)`, served by the backend; the frontend never computes today) → not yet; else a day the `off` list holds (a lapse recorded after her last message, §4 *the tail*) → not subscribed; else (running, she has been quiet since) → no message, counted for the legend like any other. A missing or bad `open_to` is the `bad_open_to` fallback and the tail is drawn outside, never not yet.
- Footnote: "of {days_subscribed} days, {days_with_messages} had a message from her · {n} messages".
- Pins, collected in this order and then shown in date order, at most five (a card's label is a phrase; the busiest day's count and the latest message's time are details drawn beside the date, never inside the label): the day she wrote most (with the day's best line); her birthday if she posted (Feb 29 is pinned on Feb 28 in a common year); the letter's day; the latest message of the year (0:30–4:59; its quote joins her lines with a space); a collective quiet day on which she too sent nothing and that is not a not-subscribed day; then, if fewer than four and she sent that many, the day of her 1,000th message; if fewer than three, the first message.
- **Collective quiet day** (a day of restraint, 自粛): only members who miss ≤ 6 days in the period are considered. A message-less day counts for a member when her own next message, within two days, has a cause word: a disaster (地震, 台風, 豪雨, 被災…), an accident or incident (事故, 事件, 火災…), mourning (訃報, ご冥福, 追悼…) or restraint itself (自粛, お見舞い). The day is pinned when it counts for at least min(3, recap-eligible members of the service) and never for fewer than two members: one member's day off is not a collective pause. Copy (revised 2026-12-18, the Japanese-sensibility pass): a single soft line, "a day when words were quietly held back" (ja `※この日は、そっと言葉を控えていました。`). The rule is unchanged; the note names neither the cause nor who was silent (the rule guarantees only that she sent nothing and that at least three, never fewer than two, of the fan's regularly-writing members were silent too), and it does not say the custom out loud.

  > **Note (2026-12-20):** as built, the threshold is `min(3, n)` members, where `n` counts the members of the service whose year reaches a recap tier (`recap_period.quiet_threshold`); with exactly two such members two suffice. So the rule guarantees at least `min(3, n)` silent members and never fewer than two, not always three.

### 7.4 `months`
For each month in range: the month-best photo (§6.3) and the first of the month's eight candidate lines (§5.3) of ≤ 30 display columns that §5.4 allows. A month with neither is skipped; a month with only one of them still shows.

### 7.5 `you`
- **Nickname member** — she uses `%%%` ≥ 30 times, or ≥ 5 times and in ≥ 60 % of her sentences to the fan: the headline is her most common form of the name (with ねぇ / さん / ちゃん… as she writes it) and its count as a sentence.
- **Pronoun member** — otherwise the headline is the pronoun she writes (きみ, with 君 folded in, or あなた; occurrences outside quotes). A form is stated only when she used it in ≥ 5 messages; with no form at that floor the slide is skipped (`no_address`). A きみ counts only with a word end after it, and a bare 君 only when no name character comes before it (Appendix A), so `好きみたい` or `山田君` is never her word for the fan.
  - **Two forms**: the second (also at the floor of 5 messages) is used ≥ 30 % as often as the first → both are shown; a second form below the floor leaves the first alone (`pronoun`).
  - **Shift** (looked for only when two forms are shown): count, per month, the messages using each form. A cut month exists when before it one form has ≥ 8 messages and ≥ 1.5× the other, and from it on the other has ≥ 8 and ≥ 3× the first; the cut that separates best (share of the early form before + share of the late form after) wins. Copy: "early in the year she called you 「A」; from {month} on, 「B」".
  - Example lines follow the headline: with two forms the examples are split in proportion to the forms; with a shift each form's examples come from its own side of the cut; never two from the same day.
- **Asks** — sentences tagged `you` and `ask`, sorted into the first matching topic (eating, how the day was, what you are doing, sleep, watched / listened, which do you like). Shown when she asked ≥ 10 times and a topic has ≥ 3: "of these, {n} were questions about you", topic pills when there are ≥ 2 topics, and up to four example questions spread over the year.
- **Only your name** — messages that contain nothing but the name and filler; mentioned when there are ≥ 2, with one example: the first that no earlier slide shows (§5.4; her first words may be one). When every one is shown already, the count stands without an example.
- Up to six bubbles in date order, at most 26 display columns each (40 when too few fit).

### 7.6 `reminders`
A sentence counts for a topic when it matches the topic's pattern and is either addressed to the fan or phrased as a request (てね, なさい, ように…), and is not promo. Topics and weights: umbrella 3.0, water 3.0, keep warm 2.5, Monday cheer 2.0, don't overdo it 2.0, sleep 1.5, take care 1.2, on your side 1.0. Topics with ≥ 3 sentences are ranked by count × weight; the top four are shown, each with its count and her highest-scored example (key length 8–34).

### 7.7 `for_you`
A photo whose paired caption (≤ 60 chars, not promo) names the fan and says the photo is for them. Two stages, patterns in Appendix A: a prefilter (a "you" word and a giving word), then a weight — 2 for strong phrasing ("only for you", "wanted to show you", 壁紙…), 1 for medium ("I'll send you", "does it suit me?"), 0 when hedged (いつか, できたら, ように…). Chosen by weight, then photo quality, then date; one per month; three at most. A gift whose shown caption repeats her first words (§5.4: the same key as her first words or one of their sentences, or at least half of the caption's own bigrams shown there — a caption that only contains one of her stock sentences is not a repeat) is skipped while choosing, so another gift can take its month; `total` still counts every qualifying picture.

### 7.8 `voice`
"She called you {n} times" with total minutes; "{k} of them after 10 pm" when ≥ 3; the longest call. The call card replays the fan's newest ★ voice, or the longest one, when the fan presses the green button. Voice has no transcript and none is requested.

### 7.9 `letter`
- Candidates: text messages ≥ 150 chars, not Q&A, with fewer than two list-marked lines.
- `heart` = sum of the five best sentence scores (favourite and special-date bonuses excluded). `letter score = heart + 1.5·min(sentences to the fan, 4) + 1.5·min(vulnerability words, 3) + min(reflection words, 6) + min(chars, 600)/150 − 2·list lines − 1.5·promo words − min(event words, 4) − 1.5·min(third-person honorifics, 4) + 4 if ★`.
- The best candidate is the letter when its `heart` ≥ 8. Highlighted: up to two sentences scoring ≥ 7 (else one ≥ 5, else one ≥ 3), each ≤ 90 chars.
- A letter that does not fit is shortened by replacing middle paragraphs that hold no highlight with （中略）, longest first. Only a letter of more than three paragraphs is shortened; the first and the last paragraph are never replaced.
- The slide (and the `letter` pin) states how long the letter is: the number of characters of the **whole** letter as she typed it — before shortening, without NFKC expansion (an ellipsis counts 1) — not counting whitespace (spaces, full-width spaces, tabs, line breaks) or the nickname placeholders `%%%` / `％％％`.
- Polaroid: the best face photo within ± 10 days (not the hero), else that month's best, else the cover.
- **No letter** → "she doesn't write long letters, but these were for you": two or three of her best short lines to the fan (≤ 40 display columns). A note must address the fan plainly: outside quotes (`QUOTED` stripped) it holds her name slot (`%%%`) or a kana second-person word (あなた, きみ), `ADDR_YOU_PLAIN`; the filter runs before the cap of twelve notes, so a filtered line never uses up a place. A line whose only second-person word is a bare 君 is not a note, because 君 is also an honorific for someone else and the "you" of song titles and lyrics; it still counts as `you` everywhere else (the heart score, the letter, the `you` slide).

### 7.10 `stars`
Total ★ in the period by type; up to six tiles: ★ photos (one per day first, best quality first), then ★ texts clipped to 60 chars or three lines, whichever comes first (a tile whose clip repeats a shown line is skipped, §5.4). Hidden below five ★.

### 7.11 `sentence`
- The first candidate of §5.3 (best score first) with score ≥ 6 that an earlier slide does not show (§5.4: her first words and the gift captions are reserved before it). When there is none, the fallback is her most-said eligible signature phrase that is not shown already, labelled "she said this {n} times this year" instead of a date; when every one of those is shown already too, the best sentence scoring ≥ 6 closes all the same (a real line with its date and photo beats a repeated phrase), else her most-said phrase (last resorts, logged as `sentence_repeat` / `phrase_repeat`); with neither a sentence scoring ≥ 6 nor any phrase there is no `sentence` slide. The poster offers the pick first, then the other candidates (the pick is not repeated).
- Vertical serif text in 1–5 columns (by length, one fewer when a column is a stub or a cut has no reason, slide reference §B.11.2; the nickname is never split; one- or two-digit numbers are set upright), on the side of the hero photo away from her face (as built: the frontend's `slides/kit/textSide.ts` ports `recap_photos.text_overlap`'s geometry; `backend/tests/fixtures/recap_text_side.json` pins both; a portrait hero, and a hero without a size or without a face box, keeps the text right; both measure the face box clipped to the picture — `text_overlap` clips the detector's box, the frontend measures the served box, which is clipped — so the two take the same side for every input, a face cut by the picture's edge included, except when the two sides differ from the margin by less than the rounding of the served box (four decimals); even then, for the face as it is drawn, its side overlaps at most the keep-right margin more than the other side would); a portrait hero is shown beside a blurred copy of itself.
- The slide is passive: no chips and nothing focusable. The fan swaps or picks the sentence and the photo on the poster page (§8.3). The choice is stored and applied late: the story is built as without it, then the slide's sentence and photo are replaced and `chosen_by_fan` is set, so the slide shows it from the next build on.

## 8. Poster and pickers

### 8.1 Layouts (4:5, exported at 1080 × 1350)

- **Full-bleed** — the photo fills the poster; the sentence is placed where it does not touch her face.
- **Paper** — the photo is inset on paper and the sentence stands in the margin; nothing can overlap. A sentence the margin cannot hold whole is not drawn in this layout (§8.2, "Whole or not drawn").
- Footer, both layouts: "{year} ・ {group}" and, when the nickname is shown, "with {nickname}", on one line that ends in an ellipsis when it is too long (so the footer's height never grows); her name; the sentence's date; 53 bars for the weekly message count; the tagline and "SakaDesk". No statistics tiles, no emoji.

### 8.2 Text placement (full-bleed)

A pure function of the photo size, the her-box and the measured text block, in poster units (448 × 560, margin 26, footer zone from y = 430):

1. Vertical text at 30, 28, … 16 px: skip a size whose block is taller than the area above the footer or wider than 44 % of the poster. For the right side, then the left: crop the photo so her face centre sits in the middle of the remaining width (40 % from the top), expand the her-box (14 % each side, 32 % above, 12 % below) and accept the first placement with no overlap.
2. Otherwise horizontal text at 19, 17, 15 px directly above the footer, face centred at 33 % from the top; accept if no overlap.
3. Otherwise keep the least-overlapping placement, mark it `covers_face`, and the UI recommends the paper layout.

The poster opens on the first candidate photo that passes step 1 (else step 2, else the first). A photo without a her-box is centred at 25 % from the top and never marked.

**Whole or not drawn (as built, R5).** Both fits say whether her words stay inside the poster. Paper: the column block is no higher than the photo box (388) and no wider than 168 at some size from 24 down to 13 px; when it is not, the paper layout is not drawn for that sentence. The poster is then drawn full-bleed whatever layout is selected, the Paper pill is held with its reason (`recap.poster.paperTooLong`), Use paper is not offered, and the selected layout comes back with a sentence that fits; the poster opens in paper for a covered face only when paper holds the sentence. The page also shows that reason as one line of its status region, never twice: after the rows' note, or alone, while the fan has Paper selected; in place of the line that recommends the paper layout while the full-bleed text covers her face. It goes when Full-bleed is selected over a face it leaves clear, or the sentence fits. When Use paper leaves while focused, pressed or taken away by a reverted write, focus moves to the first enabled action of the swaps' row, as for Reset. Full-bleed rows: a row longer than the box wraps at the box, and a run with no break point (Latin letters) is broken inside it instead of being cut by the poster's edge; a rows size whose block would start above the top margin is passed over in step 2 and comes last in step 3. The log says what was refused (`recap_poster` `layout` with `reason` `paper_unfit`, once each time paper starts being refused or withheld for the length, or `text_unfit` when not even the rows hold it). The column split tried is the one `vsplit` prefers: a sentence that would fit the margin in one more column is drawn full-bleed.

### 8.3 Swap and pick

- **Another sentence / another photo** cycle through the payload's alternatives (8 sentences, 12 photos: the hero, then the best `base` + nearness, one per day).
- **Pick…** opens two lists:
  - *Photos*: all her photos of the period, ★ first, then "her" photos by score, then the rest (paged). Picking one outside the pool gets its faces with the next recap request ("Faces of a chosen photo outside the pool" below).
  - *Sentences*: every candidate of §5.3 plus the sentences of ★ messages, ★ first, with a text filter. (Not every message: a line the engine scored ≤ 0 — a greeting, an announcement — is not offered unless its message is starred.)
- The choice is stored per service, member and year (`memories_recap_choice` in `app_state.db`, migration step 3) and is used by the `sentence` slide and the poster from then on. "Restore the original pick" removes it.
- **Length (as built, R5).** A sentence the paper layout cannot draw whole is drawn full-bleed, and the page says so (§8.2); the count bound of 120 characters (`recap_text.poster_text_ok`) is the first filter, the fit is the guarantee.
- **Applied late** (`recap_choice.apply`, the last step of `build_slides`): the story is built exactly as without a choice (pick, hero, letter, months and reserved lines untouched); then the `sentence` slide's `sentence`, `photo` and `mode` are replaced by the chosen ones (a chosen sentence is always in `sentence` mode, so `phrase_count` is dropped), `chosen_by_fan` is set and `poster.chosen` says which parts are the fan's. `poster.sentences` / `poster.photos` keep the app's order.
- **Resolving.** Each stored part is resolved against the build's year. The photo must be a picture message of hers inside the period whose file exists. The sentence's text must still be one the poster takes (`recap_text.poster_text_ok`), its message must be hers and inside the period, and the stored text must equal one of the sentences that today's splitter (`heart.sentence_spans`) makes from it. A part that does not resolve is ignored for this build (the app's pick stays) and logged `recap.choice_stale` (`part` = `photo` / `sentence`, and `reason`: `no_room`, the stored path is none of her rooms; `no_message`, no message of hers with that id inside the period; `not_picture`; `file_missing`; `not_in_pool`, the face step did not return a pool photo; `not_sentence`, today's splitter no longer makes the stored text; `too_long`, the stored text is longer than the poster takes, which only a row stored under an older, wider bound can be; ids only). The build leaves its row as it is, but only until the fan's next press: the page sends both parts as the payload showed them, a stale part shows as the app's pick (`null`), and the PUT replaces the whole row, so a press on the other part (or after a build that could not read the row, `recap.choice_unreadable`) drops the stale part; `memories_user_store` `op=choice_set` says so with `photo_dropped` / `sentence_dropped` (booleans). The row is keyed by her set of room folders (`people.person_key`): when that set changes (a new or merged room), the old row is no longer reached and nothing is logged (a known limit). A build that applies a part logs `recap.choice_applied`; a resolved part that is not applied logs `recap.choice_skipped` (`reason`: `slide_floor`, the story fell under the slide floor; `no_poster`; `no_sentence_slide`).
- **The picker's lists, as built (R4 Task 7).** `recap.build_picker_lists` builds both lists of one member-year in a worker thread from the recap's own inputs (`recap_inputs.build_inputs` with `more_photos`), without a choice, the quiet days or the slides; a member-year without a period gives empty lists (`recap.picker_skipped`, `reason` `no_period`).
  - *Photos* (`recap_choice.picker_photos`): every picture message of hers in the period whose file exists — the pool, plus every other picture (the picker's extras). ★ first (date, then message id, descending); then her photos (`is_her`) by `base` (§6.3) descending, then date, then message id descending; then the rest by date, then message id descending. No face job is queued and nothing is awaited: an extra gets the face row the store already holds (`w`, `h`, `face`, `is_her` faced with the pool's identity) and no file of it is opened; without a row its `w`, `h`, `face` and `is_her` are `null`. 48 a page.
  - *Sentences* (`recap_choice.picker_sentences`): the §5.3 candidates (score > 0) plus the ★ sentences scoring ≤ 0 that are not rejected (`YearText.starred_low`, never on a slide), without any line whose key is longer than `POSTER_SIG_MAX` (64, the app's own pick uses the same bound; there is no lower bound) or whose text the poster cannot take (`recap_text.poster_text_ok`, the choice route's own bound: a short key can hide a long emoji or `ー` run, so the key alone does not bound the text), de-duplicated on message and text; ★ first, then score descending, then date, then message id descending, then text. The filter `q` (at most 40 characters after strip) keeps the lines whose text contains it, both NFKC-normalised and casefolded (`ＡＢＣ` finds `abc`); an empty `q` keeps every line. 50 a page; `total` counts the filtered lines.
  - Both lists are cached in process (the newest four member-years), keyed by service, person and year and checked against the recap's data hash with the choice token `-`, so a data, rules, day, phase or face-store change rebuilds them and a stored choice does not; a build whose rooms lack an index hash, whose face store cannot be read or whose face step failed is not cached; a failed import of the face modules builds and caches the lists without faces. They never touch the recap's own cache and never make it `partial`. Paging is stable only within one data state: a page request after a rebuild (a new message, a day change, new face rows) may skip or repeat an item, and the dialog simply reloads from the top when it reopens. Logs: `recap.picker_cache` (`outcome`), `recap.picker_cache_skipped` (`reason` `faces_failed`: built, not cached), `recap.picker_built` (`photos`, `missing_files`: pictures left out because their file is missing, `sentences`, `elapsed_ms`), and per request `memories.api.picker` (`kind`, `member_id`, `offset`, `q_len`, `total`): the query text is never logged, only its length.
- **The dialog, as built (R4 Task 8).** "Pick…" on the poster page opens `poster/PosterPicker.tsx`, a dialog with two tabs. *Photos*: a four-column grid of square thumbnails from the thumbnail route (`MemoryThumb`; as on every media tile, a thumbnail that cannot be served falls back to the original file), ★ marked, with Load more. *Sentences*: a filter field, sent 250 ms after the last committed key (nothing during an IME composition; trimmed, at most 40 characters), over her lines in Japanese with the nickname the poster draws (the mask while the nickname is hidden, as the poster draws it), each with its date and ★. The stored lines hold the placeholder `%%%` where the dialog shows the nickname, so a filter holding the fan's own nickname is sent with the placeholder in its place. While a new filter loads, the rows shown stay (busy, dimmed) until its answer replaces them. An empty list says "No sentences to choose from yet" without a filter and "No sentence matches" with one. Each open loads from the top. A page added by Load more drops the items already shown. A request that a newer filter, a Retry, closing the dialog or unmount supersedes is aborted and its answer ignored. Choosing an item closes the dialog, returns focus to "Pick…" and hands the item to the page's choice machine: a sentence shows at once, a photo once the refetched recap carries it. A list that fails shows Retry and logs `recap_poster` `picker_failed` (`reason`, `error_code`, and the filter's length as `count`, never its text).
- **Faces of a chosen photo outside the pool.** Its face job is appended to the request's pool jobs (same priority, same wait). Its row is read separately from the pool's and faced with the pool's identity, so the served `Photo` has `w`, `h`, `face` and `is_her` like any other, while the pool's identity, its `missing` count and the `her` / `not_her` counts do not change. While that photo has no stored row the build is `faces: "partial"` unless the wait settled (the same rule as for a pool file), so it is not cached and the next request rebuilds; `recap.build` logs it as `extra_missing` (0 or 1).

### 8.4 Saving

- Toggles: **Soft focus** (default off; a light look, not a privacy measure: posters spec §3.6) and **Show my nickname** (default on). One **Save** button writes what is shown through the existing export token flow.
- Soft focus replaced the blur in R6 (posters spec §3.6): a look, not a privacy measure. The Share version was removed. With the nickname off, the sentence shows 『＊＊＊』 (`NICKNAME_MASK`) and the "with …" line disappears.
- A line under the buttons says the image contains her original photo and is meant for the fan's own keeping; it shows for every style that draws a photo, soft or not.
- **As built (R4):** the end of the story opens the poster page when the recap has a poster (else it returns to the member list), and the cover offers a quieter **Poster** after ▶ for it. The page (`poster/PosterPage.tsx`) shows its heading (focused on open), then the scaled 448 × 560 preview beside its controls from the `md` breakpoint (768 px, below the app's 960 px minimum window; one scrolling column below it), the heading and both columns bounded (`max-w-5xl`) and centred as one group, the preview growing up to 1.25× (560 × 700) where its box allows: the Full-bleed / Paper switch with a caption each (a photo whose full-bleed text would cover her face opens in Paper, when Paper holds the sentence: §8.2), Another sentence / Another photo (each held with a reason when there is no other) and Pick… (the dialog of §8.3), a counter of the shown photo and sentence in the payload's lists ("your pick" outside them) with the placement note (and the reason paper is held when it is: §8.2), the Soft focus and Show my nickname switches, the original-photo line (every style that draws a photo), Save, Restore the original pick (shown while the page shows a choice of the fan's: from the press on, before the store answers, and again when a failed write reverts to a stored one; it shows the app's photo and the first of `poster.sentences`, the app's pick, at once, and focus moves to the first enabled action of its row; so for Use paper, §8.2), Watch again and Back to the list; Esc goes back unless a dialog is open (the player's key guard: no auto-repeat, IME composition or modifier). Watch again with a press the payload does not hold yet sends it at once, waits for its answer (the button busy, every control held), then loads the member's payload again before the story plays; a failed write keeps the page with its error line. With no nickname set, the poster draws the story's fallback word (nothing private to mask), no "with …" line and no Show my nickname switch. A swap shows at once and is stored after 400 ms of quiet (the latest press only; leaving the page writes a press still waiting at once, but closing the window inside those 400 ms loses it), then the recap is refetched; a failed write reverts the screen and says so, except a timed-out one, which may have been stored: the refetched payload decides, and only when it lacks the press does the screen revert and say so; when that check fails too, the screen also reverts and the page says the choice could not be confirmed (`recap.poster.choiceUnconfirmed`), because the write may have been stored. A picked photo whose face is still being analysed stays off screen until the payload carries it, asked for again every 1.5 s at most 4 times. Save renders an unscaled copy of the poster, mounted in a portal on `document.body` (`aria-hidden`, outside any transform), to a 1080 × 1350 PNG named `SakaDesk {year} {name}.png`; with Soft focus on it is held while a soft bitmap is being made, and a photo that cannot be softened is drawn and saved as it is, with a line that says so. From the press until it ends, every control that changes the poster is held (with its reason for assistive tech), and Save is held while a picked photo is still being prepared; a photo that cannot be decoded or read refuses the save (`save_failed` `photo_unreadable`) instead of writing a poster without her photo. The `save` line carries the variant: the style's code (`style`) and booleans (`soft`, `nickname_shown`). The page logs `handed_off` when it has given the PNG to the WebView; it cannot see whether the native save dialog appeared, so `handed_off` is not a confirmation that a file was saved. Every decision leaves a `recap_poster` line with ids, codes, counts and booleans only. **As built (R5):** Use paper moves focus as Reset does. A save still running when the page ends (Back, Esc, the app's navigation) hands nothing to the WebView and its `save` line says `cancelled`. A photo whose file is missing or cannot be read is answered with its own line, which asks for another photo and goes when one is shown. Watch again reloads the payload whenever the store holds, or may hold, a press the payload lacks: also one stored before a later press failed, one a newer press aborted in flight, and a timed-out one no refetch decided. In phrase mode Save is held, with the reason that the choice is being saved, from Reset (or a press after it that leaves her phrase shown) until the payload that holds her phrase's count is back: the count line is part of the poster. If that payload cannot be fetched, Save is released on the poster as the page shows it, without the count.

> **Note (2026-12-20, 0.5.1):** with no nickname set, the word that stands in her words for the placeholder (the story's slides, the poster's sentence and Title page line, the picker's sentences, and the saved image) is 「あなた」 in every UI language (`HER_YOU` in `shared/nicknameMask.ts`), since it sits inside her Japanese sentence; it is measured as drawn. The app's own sentences name no stand-in word: with a blank nickname the poster foot draws no "with …" line and the personal poster's signature leaves the nickname out.

- Removed: `ShareDialog`, `ShareRenderer`, the collage and colour styles, GIF / WebM export, `share_gif.py`, `POST /api/memories/share/gif`, the `recap_share` log event and the export kinds other than PNG.

## 9. Payload and API

`GET /api/memories/{service}/recap/{year}?member=` returns:

```
{ year, phase, tier, version: 8,
  member: { id, name, avatar_url, graduated },
  period: { start, end, ended, open_to, days_subscribed, days_with_messages, messages },
  faces: "ready" | "partial" | "unavailable",
  slides: [ { key, data } ],
  poster: { sentences: [Sentence × ≤8], photos: [Photo × ≤12], weekly: [int × 53],
            chosen: { sentence: bool, photo: bool },
            styles: [style], facts: [{key, n, m?} × ≤3], phrase: string | null,
            counts: { messages, photos } } | null }

Photo    = { message_id, member_path, media_url, date, w, h, face: {x, y, w, h} | null, is_her: bool | null, favorited }
Sentence = { text, date, message_id, member_path, favorited }
```

A Photo's `w` / `h` are `null` when the image file could not be read.

`slides[].data` per key (her text carries the nickname placeholder, see Semantics):

- `cover`: `{ photo, video: {media_url, start, end, focus: {x, y}} | null, film: [{month, photo}] }`
- `first_words`: `{ text, date, time, new_year, count_from }`
- `her_day`: `{ hours: [int × 24], peak_hour, first_median_min, last_median_min, ohayo_days: int | null, oyasumi_days: int | null, mata_ashita_days: int | null, phrases: [{text, count, hour}] }`
- `year_map`: `{ month_from, month_to, counts: {date: n}, quartiles: [3], off: [date], star_days: [date], pins: [{date, kind, quote, n?, time?, chars?}] }`
- `months`: `{ cells: [{month, photo | null, line: Sentence | null}] }`
- `you`: `{ mode: "nickname" | "pronoun" | "two" | "shift", forms: [str], form_counts: [int], shift_month?, nickname_count, you_sentences, asks: {n, topics: [{key, n}]} | null, only_name: {n, text: str | null, date: str | null} | null, bubbles: [{text, date, kind: "form" | "ask" | "note", form: str | null}] }`
- `reminders`: `{ cards: [{topic, n, text, date}] }`
- `for_you`: `{ items: [{photo, caption, date}], total }`
- `voice`: `{ count, minutes, night_count: int | null, longest: {date, time, seconds}, pick: {message_id, member_path, media_url, date, time, seconds, why: "star" | "longest"} }`
- `letter`: `{ mode: "letter", text, date, chars, highlights: [[start, end]], favorited, photo }` or `{ mode: "notes", notes: [{text, date}] }`
- `stars`: `{ total, by_type, photos: [Photo], texts: [{text, date}] }`
- `sentence`: `{ mode: "sentence" | "phrase", sentence: Sentence, phrase_count?, photo, chosen_by_fan }`

New routes: `GET …/recap/{year}/photos?member=&offset=`, `GET …/recap/{year}/sentences?member=&q=&offset=`, `PUT` / `DELETE …/recap/{year}/choice?member=`. The two picker routes answer `{"items": [Photo] | [Sentence], "total": int, "next_offset": int | null}` (48 photos or 50 sentences a page, in the orders of §8.3; `next_offset` is `null` on the last page and an `offset` past the end gives no items); `offset` is 0–100000 and `q` at most 40 characters after strip, else 400 (`bad_offset`, `bad_query`; a non-integer `offset` is FastAPI's 422); a year out of range is 400 and an unknown member 404. There is no photo-face route: a picked photo gets its face through the refetched recap (§8.3); while its analysis is still pending, that recap says `faces: "partial"` and is not cached, so a later fetch brings the face. `…/recap/{year}/members` loses `christmas_open`; `…/recap/years` keeps its shape but lists a year only when at least one member's tier is `full` or `standard` (a year of only `short` members has no recap), and the recap notifications (`open` / `ready`) use the same list.

The choice body (`PUT …/choice`, 204): `{"photo": {"member_path": str, "message_id": int} | null, "sentence": {"member_path": str, "message_id": int, "text": str} | null}`, exactly these keys, at most 4096 bytes, `message_id` an integer from 0 to 2^63 − 1, `text` 1–120 characters (code points) and encodable as UTF-8 (`recap_text.poster_text_ok`, the bound every sentence the app offers already meets), every `member_path` one of the member's own rooms; anything else is 400 `bad_body`. The bound on `text` is the first filter only: whether a layout can draw the sentence whole is the poster's fit to say (§8.2). It replaces the whole row; both parts `null` deletes it. `DELETE …/choice` is idempotent (204). The member recap, choice and picker routes accept the service id in any letter case and key the choice row, the recap cache and the picker cache by the canonical id, so every spelling reads and writes the same entries. The `PUT` and `DELETE` of `…/choice` answer 400 for a year out of range, 404 for an unknown member and 503 `store_unavailable` when the fan's store cannot be written.

**Semantics** (what the frontend may rely on; written from the code):

- **Quiet-member card.** It is shown exactly when `slides` is empty: tier `short` or `none`, no period, or fewer than four slides after the cover. `tier` alone is not the signal (a `full` member can fall below the floor). `poster` is `null` whenever `slides` is empty; with slides it is `null` only when no style can be drawn (v8: the Year map needs neither a sentence nor a photo, so a member with slides but no sentence, §7.11, or no photo still has a poster).
- **Poster and choice.** A non-null `poster` no longer implies a `sentence` slide (v8: another style can carry it; `poster.sentences` is then empty and the page still opens); `chosen_by_fan` is `poster.chosen.sentence || poster.chosen.photo`.
- **Cover wording.** `period.ended` and `phase` together select it: ended → "until M/D"; not ended and `partial` → "keeps growing until Dec 31"; not ended and `final` → neither.
- **Dates and times.** Every date is a JST calendar date `YYYY-MM-DD`; every time is JST `HH:MM` (zero-padded).
- **Nickname placeholder.** Her text carries the placeholder where she wrote the fan's name: `%%%`, or the full-width `％％％` exactly as she typed it (the backend does not rewrite it). The frontend substitutes both forms, and applies `letter.highlights` (offsets into the served text) before substituting.
- **Years.** `…/recap/years` is gated by tier, not by slides: a listed year has at least one `full` or `standard` member, but every one of them may still fall below the slide floor, so a listed year can hold only quiet-member cards.
- **`first_words.count_from`** — the number of counted messages (the population of `period.messages`) from this message on, inclusive.
- **`her_day`.** `first_median_min` / `last_median_min` are minutes from 0:00 of the day a message belongs to (a message before 5:00 belongs to the previous day), so 300–1739; both are `null` without messages. `ohayo_days`, `oyasumi_days` and `mata_ashita_days` are `null` below 10, 10 and 30 days; the frontend shows a line exactly when its number is not `null`.
- **`voice.night_count`** is `null` below 3 (§7.8). `voice.pick.time` and `voice.longest.time` are the JST time of that voice message (the call card shows the date and time of the call).
- **`you`.** `form_counts` is aligned with `forms`: how many times she wrote each shown form (occurrences outside quotes, 君 counted as きみ; for the nickname, occurrences of that name form; when no name form was counted, the form is `%%%` and its count is `nickname_count`, so a count is never 0). `nickname_count` counts all messages that use the nickname. A `form` bubble carries the form it illustrates; `ask` and `note` bubbles carry `form: null`. `only_name.n` counts every name-only message; its `text` / `date` are the first one no earlier slide shows, both `null` when every one is shown already (e.g. her first words are the name alone).
- **`cover.photo`** may be `null` (no photo in the period). In phrase mode the `Sentence` has `date`, `message_id` and `member_path` `null` (and `favorited` false).
- **Photo.** `w` / `h` are the picture as it is displayed (EXIF orientation applied) and may be `null` (the file could not be read); `face` is her box (else the largest counted face) in fractions of the picture as it is displayed (EXIF orientation applied), clipped to the picture (every value lies in 0–1), `null` without a counted face, without a known size or when the box lies outside the picture. `is_her` is `null` without a counted face or a known identity. `cover.video` is the best ★ video with a §6.4 score ≥ 0.3: `start` / `end` in seconds of the clip, `focus` the mean face centre in fractions of the frame. Otherwise `null`.
- **`letter`.** `text` is shortened (middle paragraphs replaced with （中略）) only when the letter has more than three paragraphs, so it may still exceed the fit limit and the slide must cope. `highlights` are `[start, end)` offsets in **UTF-16 code units** into `text` as served (with the `%%%` placeholder, before any substitution), sorted by `start`, non-overlapping. `chars` is the number of characters of the **whole** letter as she typed it, even when `text` is shortened: no NFKC expansion, whitespace (spaces, full-width spaces, tabs, line breaks) and the placeholders `%%%` / `％％％` not counted, so it does not depend on the fan's nickname; the `letter` pin's `chars` is the same number.
- **Pins.** `{date, kind, quote}` plus the optional field of the kind: `top_day` has `n` (her messages that day; the card shows it on its date line) and the day's best line as `quote`; `birthday` and `thousandth` have the day's best line as `quote`; `latest` has `time` (drawn on the card's date line) and her clipped text (lines joined with a space) as `quote`; `letter` has `chars` and `quote: null`; `quiet` and `first` have `quote: null`. A quote is also `null` when the day has no best line or the line is already shown on an earlier slide (§5.4).

The backend contract test writes `recap_v8.json`; the frontend's `contract.test.ts` checks it against the TS types (since R2, which deleted the old `recap_payloads.json`).

## 10. Architecture

Backend, under `backend/services/memories/` — each unit has one job and is testable on synthetic input:

| Module | Job | Depends on |
|---|---|---|
| `recap_lexicon.py` | Appendix A patterns, topic tables, `fingerprint()` | — |
| `heart.py` | sentence splitting, Q&A-like test, `sig_key`, similarity, `score_sentence` | `recap_lexicon` |
| `recap_text.py` | the single pass of §5: `analyse_year(messages: Sequence[TextMessage], *, special: Set[date] = frozenset()) -> YearText` (a `TextMessage` carries its fact fields and her text) | `heart` |
| `recap_period.py` | period, not-subscribed days, collective quiet days (pure: the streaks and starts are passed in) | — |
| `faces/detector.py` | `FaceEngine` seam; `OpenCVEngine.load()` creates both models from bytes in memory, `analyse_photo(path)`, `analyse_video(path)`; the only importer of `cv2` (lazy) | OpenCV |
| `faces/store.py` | the three tables of §6.5 | `index` (connection) |
| `faces/model_files.py` | the two model files: names, sources, pinned hashes, folder, `problem()` | — (standard library only) |
| `faces/selfcheck.py` | `SakaDesk.exe --self-check-faces`: the bundled models load, a generated photo is detected, the recognizer embeds one synthetic face row once, and a generated MP4 is written and read back, in a temporary folder it removes | `detector` |
| `faces/worker.py` | queue, priorities, pause, progress snapshot | `detector`, `store` |
| `faces/feed.py` | when the worker is fed: the season, the sync and start-up feeds of the recap members' pools | `worker`, `store`, `recap`, `recap_inputs`, `facts`, `index`, `oshi`, `people`, `selection` |
| `faces/identity.py` | `μ`, mode, reference, per-photo and per-video verdicts (numpy only) | `store`, and `recap_photos` for `FaceInfo` |
| `recap_photos.py` | pool, `q`, `base`, hero / cover / month picks, video pick; scores the `FaceInfo` that `identity` builds | — (imports nothing from `faces`) |
| `recap_slides_base.py` | slide inputs, the §5.4 `Reserved` lines, the §9 `Photo` / `Sentence` objects, log helpers | `recap_text`, `recap_photos`, `recap_period` |
| `recap_slides_year.py` | her year: cover, first words, her day, year map, months, voice, stars | `recap_slides_base` |
| `recap_slides_fan.py` | what she says to the fan: you, reminders, photos for you, letter, the sentence (and its decision) | `recap_slides_base` |
| `recap_choice.py` | the fan's poster choice: resolve the stored row against the year (with a stale reason per part), apply it late to the sentence slide and `poster.chosen`, its cache token; the picker's lists: the photo and sentence orders, the sentence filter and paging | `recap_slides_base`, `recap_text`, `recap_photos`, `heart` |
| `recap_slides.py` | entry point: the §5.4 reservation order, slide order, poster block, `build_slides` (its last step `recap_choice.apply`); re-exports the builders | the three above, `recap_choice` |
| `recap_inputs.py` | from one member's archived facts to the period and the `SlideInputs`: facts window, items, texts, the text pass, the photo pool with file sizes, the pool's face jobs and stored faces (§6.5), the streak inputs, one member's quiet days, the fan's resolved choice (its photo's face job and faces) | `facts`, `index`, `subscriptions`, `recap_text`, `recap_period`, `recap_photos`, `recap_choice`, `faces` |
| `recap.py` | window, tiers, phase, cache, composition, overview, years, the picker's lists and their in-process cache (kept API: `build_member_recap`, `build_members_overview`, `recap_years`; new: `build_picker_lists`) | all |
| `subscriptions.py` | + `streaks` | — |
| `user_store.py` | + recap choices | `app_state` |

- **Cache.** `recap_cache` stays; `_data_hash` folds `PAYLOAD_VERSION` (the served contract number), `RULES_VERSION` (bumped whenever a rule module changes; a ratchet test pins it to a digest of the fourteen recap modules' sources), `recap_lexicon.fingerprint()`, the stat of `subscriptions.json`, each room's member-index hash, the phase, the JST date and the face-store state (`MODEL_ID` and the store generation, or `faces-off`; read once the face wait is over and before the build reads the store, and the payload stored under that hash, so a store write during the build makes the next request miss) and the fan's choice row (`recap_choice.token`, `-` without one; an unreadable row makes the request uncacheable). Each room's `letters.json` is read (the fan's letters, for the Title page's `letters` fact) and its stat is folded in; `transcriptions.json` is not read and is not folded in.

  > **Note (2026-12-20):** the ratchet test pins sixteen rule modules, not fourteen (`RULE_MODULES` in `backend/tests/test_memories_recap_rules_version.py`). The hash also folds her standing with the server (graduated, subscribed now, stated active) and the stat of every room's `letters.json`.
- **Packaging.** `cv2` and `numpy` join `packages_to_collect` in `tooling/build_windows.spec`; the two model files are added to `datas` by name (never by pattern: an interrupted download leaves a `.part` file in `models/`), under `models`, and `THIRD_PARTY_NOTICES.md` is added too. Models are **not committed**: they live in `models/` at the repository root (`*.onnx` git-ignored, `models/README.md` committed), and `scripts/fetch_models.py` downloads them from the OpenCV model zoo and verifies pinned SHA-256 hashes (`--check` verifies without any network access or write); a developer runs it once. Third-party notices (`THIRD_PARTY_NOTICES.md`, installed next to the exe by the installer, with no extra installer page) gain OpenCV (Apache-2.0), numpy (BSD-3) and the two models. `tooling/windows/build_windows.py` gates the build, each gate ending it with code 1: (1) it runs the fetch script before PyInstaller; (2) after PyInstaller and the updater checks, the bundle must hold both model files with their pinned hashes and a copy of `THIRD_PARTY_NOTICES.md` equal to the repository's; (3) the frozen app must pass `SakaDesk.exe --self-check-faces` within 300 s. That flag (`faces/selfcheck.py`, handled in `desktop.py` right after `--self-check-updater`, before the single-instance guard, the window, the backend and any network or user data) loads the bundled models with their hashes, detects on a generated 640 × 480 photo, runs the recognizer once on a synthetic face row of it (a finite, non-zero vector of 128 values or the check fails), writes a 6 s `mp4v` MP4 with a writer that asks for OpenCV's FFmpeg backend (the check fails unless that backend opened it) and reads it back through the video sampler with the app's default backend (at least 8 of its 12 samples), all in a temporary folder that it removes; it prints nothing and exits 0 or 1. So every packaged build proves that photo detection *and* video decoding work inside the PyInstaller bundle. The build also writes `THIRD_PARTY_LICENSES.txt` (every bundled Python and interface package with its licence text, from `uv.lock` and `package-lock.json`), bundles and installs it beside the notices, and stops if the bundle's folders on disk lack `_internal/numpy` or `_internal/cv2`, or hold OpenCV's cascade files, numpy's test-suite folders, the `numpy/f2py` folder, numpy's packaging hook `numpy/_pyinstaller` or the mypy type checker's `mypy` folder, or if the PYZ archive's module table (`build/build_windows/PYZ-00.toc`, read as a Python literal) lists `PyInstaller`, `numpy._pyinstaller`, `mypy`, `pytest` or `_pytest`, or a module below one (the spec's `excludes` keep them out, with the type-checker plugins and `keyring.testing` that pulled the tools in; a missing, unreadable or empty table stops the build too), or if the UI build holds the dev gallery (or has no script in `assets/` to search). The release check (§13) also runs the flag once from a copy of the installed app under a folder with non-ASCII characters. CI's backend test job restores `models/*.onnx` with `actions/cache` (keyed on the hash of `faces/model_files.py`), then runs the fetch script on every run (it downloads nothing when both hashes match, fetches on a miss and replaces a damaged cached file) and then `--check`, so the face integration test runs on the real models there.
- **Frontend**, under `frontend/src/features/memories/recap/` (as built in R2): `RecapStage.tsx` and `useStageScale.ts` (the 1280 × 800 layer and its scale, §3); `RecapPlayer.tsx` (timer, cover gate, holds, `still`, keys); `slideRegistry.ts` (`SLIDE_KEYS` in play order, `SLIDE_REGISTRY` with each key's component, duration, dark flag and gate, `showDurationMs` for the cover's length hint); `slides/` with one component per key (`Cover`, `FirstWords`, `HerDay`, `YearMap`, `Months`, `You`, `Reminders`, `ForYou`, `Voice`, `Letter`, `Stars`, `Sentence`), the shared kit in `slides/kit/` (frame, type, her text, photos, fit rules, the months clock) and the opening's `OpeningSlides.tsx`; `recapCopy.ts` rewritten for the new keys (every selector returns `{ key, params }` or a fit); the dev-only gallery `SlideGallery.tsx` / `gallery.ts` with `__fixtures__/galleryVariants.ts` and `scripts/shoot-recap-gallery.mjs`; the typed loader of the v8 contract fixture `__fixtures__/v8.ts`. The 1.0 slides are gone. `RecapEntry`, `availability.ts`, `Opening*` keep their roles. R4 adds `poster/`: `PosterView`, `fitPoster.ts` (the pure function of §8.2 with an injected text measurer), `PosterPicker`, and the reuse of `posterImage.ts`; `poster/softFocus.ts` (R6) replaced `share/sharePhotos.ts`, and `share/` is gone.

## 11. Other Memories pages

- **Gacha** is parked: its hub card stays visible but disabled with a "coming soon" label, the `gacha` route and deep link fall back to the hub, backend code and stored pulls are untouched. As built (R5): the card says "Coming soon", is not a button and is not dimmed; no deep link, notification or tray entry ever named the gacha, so only the in-app route needed the fallback.
- **Hub**: from Dec 1 to Jan 31 the recap card is first and full-width. As built (R5): the dates are Japan time, from the recap's own clock; the card keeps its usual face (no new artwork) and does not lead while it has nothing to open.
- Album, member memoir, favourites, calendar, On This Day and radio are unchanged by this spec.

## 12. Logging, i18n, design system

- **Logs** carry ids, codes, counts, scores and durations only. Every pick writes `recap.select` (slide, rule, score when the rule has a real one, message id; a fallback is a rule of its own, e.g. the cover's `no_photo`, the letter photo's `near_face` / `near` / `month_best` / `cover` / `none`, or the closing line's last resorts `sentence_repeat` / `phrase_repeat`); every line left out under §5.4 writes `recap.reserved_drop` (slide, item, message id; items include gift captions, closing sentences and phrases, the `only_name` example, pin quotes, ★ texts and letter highlights); a month left without a line writes `recap.month_line` (month, candidates, too wide, taken); the `you` slide writes `recap.address` (mode, number of forms, shift month); every skipped slide writes its reason; the text pass, the identity step (mode, faces, "her" / not), the worker (queued, done, skipped, failed, paused, seconds) and each fallback of §6.5 leave breadcrumbs. Frontend decisions (poster placement side / size / `covers_face`, picker actions, save, choice set / reset) go through `memoriesLog` and are added to `memories_log_codes.json`.
- **i18n.** Every UI string is a key in en, ja, zh-TW, zh-CN and yue; the zh-TW wording of the previews is the reference. Topic labels of §7.5 and §7.6 are keys. Keys that 2.0 no longer uses (`recap.s01…s13`, most of `recap.share.*`, the old poster numbers and stubs) are deleted in all five locales together with their tests.
- **Design system.** Tokens and primitives of `frontend/src/design/` only; sizes that the recap needs outside the scale (the year numeral, the stepped sizes of fitted text) are added as named tokens, not arbitrary values. Group colour only for identity, state and the one primary action; ★ and danger keep their semantic colours. Topic icons come from the app's icon set, not emoji.

## 13. Verification

- **Backend unit tests** (synthetic archives via `memories_archive.py`, CJK and emoji throughout, `time-machine` for phases): sentence splitting and soft wraps; every row of the heart table; Q&A-like posts; signature phrases; the forms rule including a synthetic shift and a non-shift; asks, reminders, for-you weights (positive, hedged, promo); period and the three not-subscribed rules; pins and their order; months; letter and notes; §5.4 uniqueness; tiers and the four-slide floor.
- **Faces**: identity maths on synthetic embeddings (centred vs raw switch, reference clustering, thresholds), the video vote and score, the worker's priority / pause / failure paths with a fake detector, the 12 s budget and the `partial` / `unavailable` payloads. One integration test runs the real models when the files are present and is skipped otherwise. New modules are covered line for line.
- **Frontend** (vitest): each slide from fixtures including its thinnest valid data; the player's per-slide durations, cover gate and `months` still state; `fitPoster` cases (face left, right, centre, large, none; long and short text); pickers; choice persistence; nickname masking on the poster; i18n parity; the design guard; the v8 contract.
- **Real data** on a Windows build against the read-only verify archive: all 18 previewed members compared slide by slide with the approved previews, one `standard`-tier member, one member with faces switched off, first-run timing of the worker, the packaged build's installer size, that the installed `THIRD_PARTY_LICENSES.txt` names pywebview's Windows-only dependencies, that the installer is smaller than rc8 (184,933,441 bytes), and `SakaDesk.exe --self-check-faces` run once from a copy of the installed app under a folder with non-ASCII characters.

## 14. Delivery plan

Waves, each with its own plan and review; one acceptance at the end.

1. **R1 — text and period (backend).** `recap_lexicon`, `heart`, `recap_text`, `recap_period`, streak recording, slide builders with quality-only photos, payload v7, contract fixture. The recap is complete end to end without OpenCV after this wave.
2. **R2 — stage and slides (frontend).** Landscape stage, cover gate, the eleven slides, removal of the 1.0 slides. Runs in parallel with R3.
3. **R3 — faces (backend + packaging).** Dependencies, model fetch, detector, store, worker, identity, photo and video picks, packaged-build proof.
4. **R4 — poster.** Layouts, `fitPoster`, pickers, choices, share version (removed in R6), removal of the 1.0 share export.
5. **R5 — the rest.** Gacha parking, hub hero, opening slides in the new stage, five-locale copy, acceptance.

**If the schedule slips** (the owner decides), drop in this order: cover-video face scan (the cover stays a photo) → the all-photos picker (keep the 12 candidates) → the sentence filter → `months` playback (keep the static grid).

## 15. Decisions and open points

Decided by the owner on 2026-12-17: counts are not headlines; mine messages, photos, videos and voice for warm material; the poster's text must not cover her face; the share version is the blurred poster without the emoji card; keep the nickname toggle; poster text and photo can be swapped and picked; rule-based only, no AI; bundle the full face stack.

> **Note (2026-12-20):** the share version was removed before release (posters spec §3.6): the app saves one poster, with Soft focus and Show my nickname as the fan's own choices; there is no separate share export.

Proposed in this spec and approved by the owner in the spec review (2026-12-17):

1. The stage becomes landscape (every preview was landscape; the code on `dev` is 9:16).
2. The 1.0 slides listed as removed in §2 are gone, including the sealed Christmas stub and its notification.
3. GIF / WebM share export is removed; the share version is a PNG.
4. Poster defaults: original photo and nickname shown (a private keepsake); the share preset was removed in R6 (posters spec §3.6). The services' terms forbid redistributing message content, so sharing the unblurred poster is the fan's own call and the app says so.
5. Gacha is parked as "coming soon"; no other Memories page changes.
6. Members below 30 messages get the quiet-member card instead of a recap.
7. A real change in the pronoun she writes may be stated (§1, principle 4).
8. Model files are fetched at build time rather than committed.

Open: fictional demo data for public promotion (real messages and photos must not appear in marketing) is not part of this spec.

> **Note (2026-12-20):** item 3 as built: there is no share version; the poster is saved as a PNG (see the note above).

## Appendix A. Patterns (the validated set)

These are the patterns the 18 previews were built with; `recap_lexicon.py` starts from them verbatim. `PROMO` extends `lexicon.PROMO_WORDS_PATTERN`.

```python
CONT_END  = r"(?:[にをがはでとのもへて、,]|から|けど|って|し|たり|ので|より|まで|など|とか|ような|という)$"
SPLIT     = r"(?<=[。!?！？])(?![。!?！？])|(?<=[…‥])(?=[぀-ヿ㐀-鿿%％A-Za-z])|(?<=\.\.)(?=[぀-ヿ㐀-鿿%％A-Za-z])"
LEAD_MARK = r"^\s*([✉📩💌🐱🍥🌸🌟⭐️☆★■□◆◇●○・▶▷❶-❿①-⑳Q]|[0-9]{1,2}[.)、:])"
ANSWER    = r"^\s*(?:→|➡|⇨|⇒|A(?![a-zA-Z])|A[.:：])"
FAN_LINE  = r"^\s*(?:✉|📩|💌|Q(?![a-zA-Z]))"
PROMO_EXTRA = r"ブログ|更新しました|アーカイブ|見逃し|TVer|YouTube|インスタ|SHOWROOM|オンエア|お知らせ|出演|登場|掲載|配信"
EVENT     = r"ミーグリ|リアミ|ライブ|配信|公演|イベント|サイン会|部|番組|さん(?:に|、)?出演|ひな誕祭|フェス|ツアー|収録|撮影"
QUOTED    = r"[「『][^」』]*(?:[」』]|$)"
CTX_START = r"^(?:ということで|なので|だから|でも|それで|そして|あと|ちなみに|そんな|それ[はがをにも]|これ[はがをにも]|その|という|って|けど|ので|まぁ|まあ)"

# a second-person word needs an end; nothing is required before きみ (がんばるきみを)
_WORD_CHAR = r"\u3041-\u309f\u30a1-\u30fa\u30fc-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff々〆"  # kana, kanji, ー
_YOU_END  = (r"(?=[はがをにのもへとでや]|って|たち|だけ|こそ|より|から|しか|じゃ|なら"
             r"|だよ|だね|だか|だっ|です|さえ|まで|とか|なの|[^" + _WORD_CHAR + r"]|$)")
_KIMI     = r"きみ" + _YOU_END                       # not 好きみたい, 大好きみんな, きみどり
_KUN      = (r"(?<![\u30a1-\u30fa\u30fc\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff々A-Za-z0-9%％])"  # %%%君 is her name form, not the pronoun
             r"君(?!は0)(?:" + _YOU_END + r"|(?=達))")   # not 山田君, ユウ君
ADDR_YOU  = r"%%%|あなた|" + _KIMI + "|" + _KUN
ADDR_ALL  = r"みんな|皆さん|みなさん|みなさま|皆様|おひさま|Buddies|ファンの"
LOVE      = r"大好き|だいすき|だ[ぁあー〜~]+いすき|大すき|愛してる|好きだよ|すきだよ|好きです|すきです"
THIRD     = (r"(?:(?<!%%%)(?:ちゃん|くん|さん|先輩|(?<!疲れ)様)|「[^」]+」|[ァ-ヶー]{2,}|(?:ダンス|声|曲|歌|味|匂い|絵文字|時間|ところ|お菓子|ご飯|食べ物|フルーツ|ジュース))"
             r"(?:の?こと)?(?:が|も|は)?[^。!?\n、,%]{0,6}?(?:大好き|だいすき|大すき|好き)"
             r"|(?:大好き|だいすき|大すき|好き)な(?![のんよぁあー〜~])")
THANK_REL = r"(?:いて|支えて|応援して|見つけて|出会って|選んで|待ってて|待って|そばにいて|見て|読んで|聞いて|褒めて|来て|会いに来て|好きでいて|味方でいて)(?:くれて|くださって|くださり|下さって)|出会えて|会えて"
OKAGE     = r"おかげ|お陰"
THANKS    = r"ありがとう|ありがと|感謝"
PRESENCE  = r"そばに|傍に|隣に|となりに|一緒に|味方|ずっと|ずーっと|これからも|いつまでも|離れ|いなくなら"
WISH      = r"会いたい|会いたす|あいたい|話したい|待ってて|待っててね|待ってる|忘れないで|見ててね|見守って|いてほしい|いて欲しい|いてね|来てね|甘えて"
CARE      = r"無理しないで|無理せず|体調|ゆっくり休|温かくして|あったかくして|気をつけて|えらい|頑張ってる|頑張っている|お疲れ様|おつかれさま|自分のこと(?:を|も)?大切"
VOW       = r"幸せにする|幸せにしたい|幸せにでき|恩返し|頑張るから|届けるね|届けたい|守る|約束|誓|笑顔にしたい|笑顔にする|楽しませ"
VULN      = r"悔し|不安|泣い|涙|怖い|こわい|寂し|さみし|弱音|本音|正直|落ち込"
JOY       = r"嬉しい|うれしい|幸せ|しあわせ|楽しかった|救われ|頑張れた|頑張れる|元気(?:が|を)?(?:出|もら)"
REFLECT   = r"私は|私の|気持ち|思って|伝え|本当に|正直|これから|ここから"          # letter score
LETTER_PROMO = r"完売|受付|申し込み|応募|当選"                                      # letter score, with PROMO
THIRD_HON = r"(?<!%%%)(?<!みな)(?<!皆)(?<!お客)(?<!お母)(?<!お父)(?:さん|先輩)"     # letter score

NAME_FORM = r"(ねぇねぇ|ねえねえ|ねーねー|ねぇ|ねえ|ねー|ねね)?[、,\s]*%%%(さん|ちゃん|くん|君|様|たん|氏)?"
PRONOUN   = _KIMI + "|" + _KUN + "|あなた"                                          # 君 is counted as きみ
YOU_KIMI  = _KIMI + "|" + _KUN        # the form きみ inside a bubble line (``_form_of``)
ASK_TOPICS = {  # first match wins, in this order
    "eat": r"食べ|ご飯|ごはん|ランチ|朝ごはん|夜ご飯|お昼|夕飯", "day": r"どんな(一日|1日|日)|どうだった|元気|調子",
    "doing": r"何して|なにして|何する|なにする|何をして|予定", "sleep": r"寝|ねむ|眠|起き",
    "watch": r"見た|観た|みた|見てくれ|観てくれ|聴い|聞い|読ん", "like": r"好き|すき|派|どっち|どれ|どの"}
CARE_TOPICS = {
    "umbrella": r"傘(を|は|も|が)?(持|忘れ|さし|必要|いる)|折りたたみ傘",
    "warm": r"(暖かく|あったかく|温かく)(して|する|ね)|風邪(ひか|引か|に気|には気)|冷え(ない|て)",
    "water": r"水分|熱中症", "sleep": r"早く寝|ゆっくり休|休んでね|寝てね|寝なさい|いっぱい寝|よく寝",
    "easy": r"無理しない|無理せず|無理は(しない|禁物)|頑張りすぎ|がんばりすぎ|頑張らなくて",
    "monday": r"月曜.*(頑張|がんば|ファイト|偉い|えらい|お疲れ|憂鬱|味方)",
    "side": r"味方|応援して(る|ます|いる)|そばにいる(よ|から|ね)", "health": r"体調.{0,8}気をつけ|お身体|ご自愛"}
REQUEST   = r"てね|でね|なさい|ように|んだよ|なよ|ましょう|ください|からね"
MATA_ASHITA = r"また明日|またあした"                                # counted from 17:00 to 04:59 (§7.2)
QUIET_CAUSE = r"地震|余震|震度|津波|台風|豪雨|洪水|噴火|災害|被災|避難"  # disaster
              r"|事故|事件|火災|墜落|爆発"                            # accident or incident
              r"|訃報|ご冥福|お悔やみ|追悼|哀悼|黙祷|黙とう|逝去|亡くなら"  # mourning
              r"|自粛|お見舞い"                                      # restraint itself
# not cause words: 無事 心配 不安 祈 送れなくて 控え 大雨 大雪 停電

# for_you: prefilter, then weight
ADDR_YOU_PLAIN = r"%%%|あなた|" + _KIMI   # gift captions and notes: 君 left out
GIFT_GIVE = r"見せ|みせ|あげる|あげちゃう|プレゼント|だけ|壁紙|限定|特別|内緒|ないしょ|秘密|ひみつ|おすそわけ|お裾分け|送るね|送っちゃ|どうかな|似合"
_N, _MID  = r"(?:(?:%%%|あなた)(?:さん|ちゃん|くん)?|" + _KIMI + "|" + _KUN + ")", r"[^。！？!?\n]"  # きみ + suffix is a name; 君 only with its guard (山田君 is not the fan)
G_STRONG  = (rf"{_N}にだけ|{_N}だけ(?:に|の)|壁紙|{_N}に(?:可愛い|かわいい)って思われた"
             rf"|{_N}(?:に|へ)(?:は|も)?{_MID}{{0,14}}?(?:見せたかった|みせたかった|お見せ|見せちゃう|みせちゃう|見せるね|みせる(?!ら)|プレゼント|おすそわけ|お裾分け|あげちゃう)"
             rf"|{_N}に{_MID}{{0,12}}?(?:見て|みて)(?:ほし|欲し)")
G_MED     = (rf"{_N}(?:に|へ)(?:は|も)?{_MID}{{0,14}}?(?:送っちゃ|送るね|あげる)|特別に.{{0,3}}{_N}"
             rf"|{_N}に{_MID}{{0,12}}?(?:見て|みて)もらいた|似合って(?:る|ます)?(?:かな|？|\?)")
G_NOT     = r"あとで|いつか|できたら|よく|成長|見せられる|みせられる|ように"

# helpers added by recap_lexicon.py (not in the 18 previews' set)
WORDY     = r"[぀-ヿ㐀-鿿A-Za-z0-9%％]"
QUOTE_BLOCK = r"[「『][^」』]*?(?:[」』]|\n\s*\n|\Z)"
NICK      = r"%%%"
PHRASE_STOP = r"https?://|ご覧ください|ありがとうございました|よろしくお願い|お知らせ"
NAME_SUFFIX = r"%%%(?:さん|ちゃん|くん)?"
ONLY_NAME_NICK = r"%%%(?:さん|ちゃん|くん|たん)?"   # removed first, then ONLY_NAME_FILLER
ONLY_NAME_FILLER = r"(ねぇ|ねえ|ねー|ねね|ね|おーい|おい|ー|っ|よ|や|な|あ|の)+"
URL       = r"https?://|www\."
KANA_KANJI = r"[぀-ヿ㐀-鿿]"   # signature phrases: kana / kanji besides the name
CARE_WEIGHTS = {"umbrella": 3.0, "water": 3.0, "warm": 2.5, "monday": 2.0, "easy": 2.0, "sleep": 1.5, "health": 1.2, "side": 1.0}
SYSTEM_LINE = "入室しました"   # the room-entry system message, never her words
```

All matching is on NFKC text, so the full-width `％％％` is covered.

## Appendix B. Evidence from the preview rounds

- 18 members (317 – 6,270 messages), three rounds, every slide rendered and checked; owner feedback after each round is folded into §§5–8.
- Identity: 3,564 photos, 19 rooms. Raw SFace at 0.363: 62 % of other members pass. Centred at 0.30: 1.0 % pass, 16.1 % of own-room faces rejected. Raw at 0.60: 4.4 % / 19 %.
- Videos: six members with ★ videos; with the clip vote one pick changed, one member has no usable ★ video.
- Posters: all 18 default posters place the text without touching her face (16 vertical, sizes 16–30 px).
- Cost: ≈ 0.11 s per photo on one thread (i7-12700), ≈ 145 MB peak; OpenCV wheel 40–48 MB (116 MB installed), numpy wheel 12.6 MB, SFace 38.7 MB; current installer 110 MB.
- Baseline on `feat/recap-2` before any change: frontend 5,587 tests pass; backend 6,651 pass, 7 skipped.
