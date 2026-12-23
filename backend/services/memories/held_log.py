"""Info lines a background step holds back until it knows they are worth writing.

The recap preparation (``recap_prep``) runs one member at a time inside
:func:`hold`. While it is held, a call site that writes its line through
:func:`info` adds the line to the held list instead of writing it; the
preparation then writes the held lines with :func:`release` for a member that
was built, is waiting or failed, and drops them for a member whose stored
row was current, so a pass over unchanged data costs no line per member.

The held list lives in a context variable, so it follows the step into the
worker threads ``asyncio.to_thread`` starts (it copies the context) and into
a task created inside it, and nowhere else: the page's own requests run in
their own contexts and write every line as before. A line is held with its
logger, event and fields, and written with the same ones.

A released line is written when :func:`release` runs (for the preparation,
when the member's step ends) and carries that time, not the time it was
made: lines written meanwhile outside the hold (another module's warning,
for one) come before it in the log although they were made after it.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

HeldLine = tuple[Any, str, dict[str, Any]]

_held: ContextVar[list[HeldLine] | None] = ContextVar(
    "memories_held_lines", default=None
)


def info(log: Any, event: str, **fields: Any) -> None:
    """``log.info(event, **fields)``, or held while a :func:`hold` is open."""
    held = _held.get()
    if held is None:
        log.info(event, **fields)
    else:
        held.append((log, event, fields))  # list.append is atomic across threads


@contextmanager
def hold() -> Iterator[list[HeldLine]]:
    """Hold the :func:`info` lines of this context until the block ends."""
    lines: list[HeldLine] = []
    token = _held.set(lines)
    try:
        yield lines
    finally:
        _held.reset(token)


def release(lines: list[HeldLine]) -> None:
    """Write the held ``lines`` now (with the time of this call), in the
    order they were held."""
    for log, event, fields in lines:
        log.info(event, **fields)
