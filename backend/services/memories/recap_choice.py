"""The fan's poster choice applied to a recap (spec §8.3, R4 decisions §2).

A rule module (``test_memories_recap_rules_version.RULE_MODULES``): a change
here bumps ``recap.RULES_VERSION``.

The story is built exactly as without a choice. ``apply`` is the last step of
``recap_slides.build_slides``: it replaces the sentence slide's sentence,
photo and mode, sets ``chosen_by_fan`` and fills ``poster.chosen``.
``poster.sentences`` / ``poster.photos`` keep the app's order.

A stored part resolves only against this build's year:

- the photo: a picture message of hers inside the period (``inp.items``)
  whose file exists (``resolve_photo`` checks the message;
  ``recap_inputs.chosen_photo_item``, where the file I/O lives, checks the
  file);
- the sentence: a text the poster still takes (``recap_text.poster_text_ok``),
  of a message of hers inside the period whose text, split by today's
  splitter (``heart.sentence_spans``), still has a sentence equal to the
  stored text (``resolve_sentence``).

A part that does not resolve is ignored for this build and logged
``recap.choice_stale`` (``log_stale``: ``part`` and ``reason``, ids only).
The reasons: ``no_room`` (the stored path is none of her rooms),
``no_message`` (no message of hers with that id inside the period),
``not_picture`` (the message is not a picture with a media file),
``file_missing`` (its file does not exist), ``not_in_pool`` (the face step
did not return the pool photo; ``recap_inputs.build_inputs``) and
``not_sentence`` (today's splitter no longer makes the stored text from
it) and ``too_long`` (the stored text is longer than the poster takes,
``recap_text.poster_text_ok``; only a row stored under an older, wider bound
can be). The row is not touched here. A build that applies a part logs
``recap.choice_applied`` (``member_id``, ``year``, ``sentence``,
``photo``: booleans). A resolved part that is not applied logs
``recap.choice_skipped`` (``log_skipped``: ``reason`` ``no_poster`` when
the build has no poster, ``slide_floor`` when ``recap_slides.build_slides``
stops at the slide floor); a story without a sentence slide is left as it
is and logs ``recap.choice_skipped`` (``reason`` ``no_sentence_slide``).
Nothing here reads the store: ``recap.build_member_recap`` reads the row once.

The picker lists (spec §8.3), pure; ``recap.build_picker_lists`` builds
their inputs and the routes page them:

- ``picker_photos``: the pool (``inp.photos``) and the picker's extras
  (``inp.extra_photos``). ★ first (date, then message id, descending); then
  her photos (``recap_photos.is_her``) by ``base_score`` descending, then
  date, then message id descending; then the rest by date, then message id
  descending. The room folder breaks a last tie.
- ``picker_sentences``: ``year_text.candidates`` plus ``starred_low``,
  without the lines whose ``sig`` is longer than ``POSTER_SIG_MAX`` or whose
  text the poster cannot take (``recap_text.poster_text_ok``, the bound the
  ``PUT …/choice`` route applies), de-duplicated on ``(key, text)``; ★ first, then score descending, then
  date, then message id descending, then text, then the room folder.
- ``filter_sentences``: the lines whose text, NFKC-normalised and
  casefolded, contains the query so normalised (stripped first); an empty
  query keeps every line.
- ``page``: a slice of ``size`` from ``offset`` and the next offset
  (``None`` on the last page).
"""

from __future__ import annotations

import hashlib
import unicodedata
from collections.abc import Callable, Mapping, Sequence
from typing import TYPE_CHECKING, Any, TypeVar

import structlog

from backend.services.memories import heart
from backend.services.memories.recap_photos import Photo, base_score, is_her
from backend.services.memories.recap_slides_base import (
    Item,
    SlideInputs,
    line_json,
    photo_json,
)
from backend.services.memories.recap_text import POSTER_SIG_MAX, Line, poster_text_ok

if TYPE_CHECKING:
    from backend.services.memories.user_store import RecapChoice

logger = structlog.get_logger(__name__)

PHOTO_PAGE = 48  # photos per picker page
SENTENCE_PAGE = 50  # sentences per picker page
FILTER_MAX = 40  # the longest sentence filter (characters, after strip)

T = TypeVar("T")


def token(choice: RecapChoice | None) -> str:
    """The row's digest for the cache hash: ``"-"`` without a row.

    ``set_at`` is left out, so storing the same choice again keeps the cache.
    """
    if choice is None:
        return "-"
    p = choice.photo or ("", "")
    s = choice.sentence or ("", "", "")
    raw = "\0".join(str(x) for x in (*p, *s))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _room_of(paths: Mapping[str, str], member_path: str) -> str | None:
    """Her room folder for a payload ``member_path`` (``inp.paths`` inverted)."""
    for room, path in paths.items():
        if path == member_path:
            return room
    return None


def _item(items: Sequence[Item], room: str, message_id: int) -> Item | None:
    for it in items:
        if it[0] == room and it[1].id == message_id:
            return it
    return None


def _message(
    items: Sequence[Item], paths: Mapping[str, str], member_path: str, mid: int
) -> tuple[Item | None, str | None]:
    """Her message of the period at ``(member_path, mid)``, or ``None`` and why."""
    room = _room_of(paths, member_path)
    if room is None:
        return None, "no_room"
    it = _item(items, room, mid)
    return (it, None) if it is not None else (None, "no_message")


def resolve_photo(
    choice: RecapChoice | None, items: Sequence[Item], paths: Mapping[str, str]
) -> tuple[Item | None, str | None]:
    """The chosen photo's item, or ``None`` and the stale reason.

    The reason is ``None`` without a photo part, else ``no_room`` /
    ``no_message`` / ``not_picture`` (module docstring). Pure: the caller
    (``recap_inputs.chosen_photo_item``) checks that the item's file exists.
    """
    if choice is None or choice.photo is None:
        return None, None
    it, why = _message(items, paths, *choice.photo)
    if it is None:
        return None, why
    if it[1].type != "picture" or not it[1].media_file:
        return None, "not_picture"
    return it, None


def resolve_sentence(
    choice: RecapChoice | None,
    items: Sequence[Item],
    paths: Mapping[str, str],
    texts: Callable[[str, int], str],
) -> tuple[Line | None, str | None]:
    """The chosen sentence as a ``Line`` of its message, or ``None`` and the stale reason.

    The reason is ``None`` without a sentence part, else ``too_long`` (the
    text is not one the poster takes, ``recap_text.poster_text_ok``; checked
    first, before the message is looked up) / ``no_room`` / ``no_message`` /
    ``not_sentence``. Score and tags are not recomputed: the slide and the
    poster read only the text, date, key and ★ of a line.
    """
    if choice is None or choice.sentence is None:
        return None, None
    member_path, mid, text = choice.sentence
    if not poster_text_ok(text):
        # Stored under an older, wider bound: the poster cannot draw it whole.
        return None, "too_long"
    it, why = _message(items, paths, member_path, mid)
    if it is None:
        return None, why
    body = heart.normalise_newlines(texts(it[0], it[1].id))
    if not any(sen.strip() == text for sen, _ in heart.sentence_spans(body)):
        return None, "not_sentence"
    line = Line(
        text=text,
        date=it[1].jst_date,
        key=(it[0], it[1].id),
        score=0.0,
        tags=frozenset(),
        sig=heart.sig_key(text),
        favorited=it[1].favorited,
    )
    return line, None


def log_stale(photo_why: str | None, sentence_why: str | None, **ids: object) -> None:
    """One ``recap.choice_stale`` (``part``, ``reason``) per stored part that did not resolve."""
    if photo_why is not None:
        logger.info("recap.choice_stale", part="photo", reason=photo_why, **ids)
    if sentence_why is not None:
        logger.info("recap.choice_stale", part="sentence", reason=sentence_why, **ids)


def log_skipped(inp: SlideInputs, reason: str) -> None:
    """``recap.choice_skipped`` when a resolved part is not applied (``reason``)."""
    if inp.chosen_photo is not None or inp.chosen_line is not None:
        logger.info(
            "recap.choice_skipped",
            reason=reason,
            member_id=inp.member_id,
            year=inp.year,
        )


def apply(
    inp: SlideInputs, slides: list[dict[str, Any]], poster: dict[str, Any] | None
) -> None:
    """Put the resolved choice on the sentence slide and ``poster.chosen`` (in place)."""
    if poster is None:
        log_skipped(inp, "no_poster")
        return
    # a poster implies the sentence slide (test pins it); guard all the same
    slide = next((s for s in slides if s["key"] == "sentence"), None)
    if slide is None:
        logger.info(
            "recap.choice_skipped",
            reason="no_sentence_slide",
            member_id=inp.member_id,
            year=inp.year,
        )
        return
    data = slide["data"]
    photo, line = inp.chosen_photo, inp.chosen_line
    if line is not None:
        data["mode"] = "sentence"
        data.pop("phrase_count", None)
        data["sentence"] = line_json(inp, line)
    if photo is not None:
        data["photo"] = photo_json(inp, photo)
    chosen = {"sentence": line is not None, "photo": photo is not None}
    data["chosen_by_fan"] = chosen["sentence"] or chosen["photo"]
    poster["chosen"] = chosen
    if photo is not None or line is not None:
        logger.info(
            "recap.choice_applied", member_id=inp.member_id, year=inp.year, **chosen
        )


# --- the picker lists ------------------------------------------------------------


def _photo_order(p: Photo) -> tuple[int, float, int, int, str]:
    if p.favorited:
        group, score = 0, 0.0
    elif is_her(p):
        group, score = 1, -base_score(p)
    else:
        group, score = 2, 0.0
    return (group, score, -p.date.toordinal(), -p.key[1], p.key[0])


def picker_photos(inp: SlideInputs) -> list[Photo]:
    """Every listed picture of the period in the picker's order (module docstring)."""
    return sorted((*inp.photos, *inp.extra_photos), key=_photo_order)


def picker_sentences(inp: SlideInputs) -> list[Line]:
    """Every sentence the picker offers, in its order (module docstring)."""
    yt = inp.year_text
    lines = [
        x
        for x in (*yt.candidates, *yt.starred_low)
        if len(x.sig) <= POSTER_SIG_MAX and poster_text_ok(x.text)
    ]
    ranked = sorted(
        lines,
        key=lambda x: (
            not x.favorited,
            -x.score,
            -x.date.toordinal(),
            -x.key[1],
            x.text,
            x.key[0],
        ),
    )
    seen: set[tuple[tuple[str, int], str]] = set()
    out: list[Line] = []
    for x in ranked:
        if (x.key, x.text) not in seen:
            seen.add((x.key, x.text))
            out.append(x)
    return out


def _fold(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


def filter_sentences(lines: Sequence[Line], q: str) -> list[Line]:
    """The lines whose folded text contains the folded, stripped ``q`` (all when empty)."""
    needle = _fold(q.strip())
    if not needle:
        return list(lines)
    return [x for x in lines if needle in _fold(x.text)]


def page(items: Sequence[T], offset: int, size: int) -> tuple[list[T], int | None]:
    """``items[offset:offset + size]`` and the next page's offset (``None`` at the end)."""
    end = offset + size
    return list(items[offset:end]), end if end < len(items) else None
