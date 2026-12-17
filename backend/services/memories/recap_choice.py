"""The fan's poster choice applied to a recap (spec §8.3, R4 decisions §2).

A rule module (``test_memories_recap_rules_version.RULE_MODULES``): a change
here bumps ``recap.RULES_VERSION``.

The story is built exactly as without a choice. ``apply`` is the last step of
``recap_slides.build_slides``: it replaces the sentence slide's sentence,
photo and mode, sets ``chosen_by_fan`` and fills ``poster.chosen``.
``poster.sentences`` / ``poster.photos`` keep the app's order.

A stored part resolves only against this build's year:

- the photo: a picture message of hers inside the period (``inp.items``)
  whose file exists (``photo_item`` checks the message;
  ``recap_inputs.build_inputs``, where the file I/O lives, checks the
  file);
- the sentence: a message of hers inside the period whose text, split by
  today's splitter (``heart.sentence_spans``), still has a sentence equal
  to the stored text.

A part that does not resolve is ignored for this build and logged
``recap.choice_stale`` (``part``; ids only); its row is kept. A build that
applies a part logs ``recap.choice_applied`` (``member_id``, ``year``,
``sentence``, ``photo``: booleans). Nothing here reads the store:
``recap.build_member_recap`` reads the row once.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Mapping, Sequence
from typing import TYPE_CHECKING, Any

import structlog

from backend.services.memories import heart
from backend.services.memories.recap_slides_base import (
    Item,
    SlideInputs,
    line_json,
    photo_json,
)
from backend.services.memories.recap_text import Line

if TYPE_CHECKING:
    from backend.services.memories.user_store import RecapChoice

logger = structlog.get_logger(__name__)

CHOICE_TEXT_MAX = 400  # the PUT route's bound on a stored sentence (characters)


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


def photo_item(
    choice: RecapChoice | None, items: Sequence[Item], paths: Mapping[str, str]
) -> Item | None:
    """The chosen photo's item, or ``None`` (no photo part, or it does not resolve).

    Pure: the caller checks that the item's file exists.
    """
    if choice is None or choice.photo is None:
        return None
    member_path, mid = choice.photo
    room = _room_of(paths, member_path)
    it = _item(items, room, mid) if room is not None else None
    if it is None or it[1].type != "picture" or not it[1].media_file:
        return None
    return it


def sentence_line(
    choice: RecapChoice | None,
    items: Sequence[Item],
    paths: Mapping[str, str],
    texts: Callable[[str, int], str],
) -> Line | None:
    """The chosen sentence as a ``Line`` of its message, or ``None``.

    Score and tags are not recomputed: the slide and the poster read only the
    text, date, key and ★ of a line.
    """
    if choice is None or choice.sentence is None:
        return None
    member_path, mid, text = choice.sentence
    room = _room_of(paths, member_path)
    it = _item(items, room, mid) if room is not None else None
    if it is None:
        return None
    body = heart.normalise_newlines(texts(it[0], it[1].id))
    if not any(sen.strip() == text for sen, _ in heart.sentence_spans(body)):
        return None
    return Line(
        text=text,
        date=it[1].jst_date,
        key=(it[0], it[1].id),
        score=0.0,
        tags=frozenset(),
        sig=heart.sig_key(text),
        favorited=it[1].favorited,
    )


def log_stale(
    choice: RecapChoice | None, photo: bool, line: bool, **ids: object
) -> None:
    """One ``recap.choice_stale`` per stored part that did not resolve."""
    if choice is None:
        return
    if choice.photo is not None and not photo:
        logger.info("recap.choice_stale", part="photo", **ids)
    if choice.sentence is not None and not line:
        logger.info("recap.choice_stale", part="sentence", **ids)


def apply(
    inp: SlideInputs, slides: list[dict[str, Any]], poster: dict[str, Any] | None
) -> None:
    """Put the resolved choice on the sentence slide and ``poster.chosen`` (in place)."""
    if poster is None:
        return
    # a poster implies the sentence slide (test pins it)
    slide = next(s for s in slides if s["key"] == "sentence")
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
