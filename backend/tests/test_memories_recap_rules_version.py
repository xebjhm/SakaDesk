"""Ratchet: a changed recap rule module must bump ``recap.RULES_VERSION``.

A cached recap is rebuilt when ``RULES_VERSION`` changes (it is folded into
the cache hash). This test pins the version together with a SHA-256 digest
of the rule modules' sources, so a change to any of them fails here until
the version is bumped and the new pair is pinned.
"""

import hashlib
from pathlib import Path

from backend.services.memories import recap

RULE_MODULES = (
    "recap_lexicon.py",
    "heart.py",
    "recap_text.py",
    "recap_period.py",
    "recap_photos.py",
    "recap_slides_base.py",
    "recap_slides_year.py",
    "recap_slides_fan.py",
    "recap_slides.py",
    "recap_inputs.py",
    "recap.py",
)
PINNED = (7, "8bb0981842bd1e1629742f167bd897ce1f2b8d4461337d1a7c9ca112e1932271")


def rules_digest() -> str:
    """SHA-256 over the rule modules' sources, in order, line ends as ``\\n``."""
    root = Path(recap.__file__).parent
    h = hashlib.sha256()
    for name in RULE_MODULES:
        text = (root / name).read_text(encoding="utf-8").replace("\r\n", "\n")
        h.update(name.encode("utf-8") + b"\0" + text.encode("utf-8") + b"\0")
    return h.hexdigest()


def test_rules_version_matches_the_rule_modules():
    pair = (recap.RULES_VERSION, rules_digest())
    assert pair == PINNED, (
        "a recap rule module changed: bump RULES_VERSION in recap.py, then pin "
        f"the new pair here: PINNED = ({recap.RULES_VERSION}, {pair[1]!r})"
    )
