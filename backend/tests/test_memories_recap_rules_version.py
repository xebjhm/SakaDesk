"""Ratchet: a changed recap rule module must bump ``recap.RULES_VERSION``.

A cached recap is rebuilt when ``RULES_VERSION`` changes (it is folded into
the cache hash). This test pins the version together with a SHA-256 digest
of the rule modules' sources, so a change to any of them fails here until
the version is bumped and the new pair is pinned. The version is bumped
when the rules change; within one unpushed fix round the digest may be
re-pinned again at the round's version.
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
    "faces/identity.py",
    "recap_slides_base.py",
    "recap_slides_year.py",
    "recap_slides_fan.py",
    "recap_choice.py",
    "recap_slides.py",
    "recap_inputs.py",
    "recap.py",
    "recap_personal.py",
    "reach.py",
    "subscription_state.py",
)
PINNED = (35, "4becb3722545d4dbaa5bf28f6006ef035076054c148370505470fbf16b085998")


def rules_digest() -> str:
    """SHA-256 over the rule modules' sources, in order, line ends as ``\\n``."""
    root = Path(recap.__file__).parent
    h = hashlib.sha256()
    for name in RULE_MODULES:
        text = (root / name).read_text(encoding="utf-8").replace("\r\n", "\n")
        h.update(name.encode("utf-8") + b"\0" + text.encode("utf-8") + b"\0")
    return h.hexdigest()


def ratchet_problem(version: int, digest: str, pinned: tuple[int, str]) -> str | None:
    """What is wrong with ``(version, digest)`` against the pinned pair, if anything.

    While the digest differs and the version is still the pinned one, the
    message asks for a bump and offers no pair (so nobody re-pins without
    bumping); once the version is greater, it gives the pair to pin.
    """
    if (version, digest) == pinned:
        return None
    if version < pinned[0]:
        return f"RULES_VERSION {version} is lower than the pinned {pinned[0]}"
    if version == pinned[0]:
        return (
            "a recap rule module changed: bump RULES_VERSION in recap.py "
            f"(now {version}), then run this test again for the pair to pin"
        )
    return f"RULES_VERSION was bumped: pin the new pair here: PINNED = ({version}, {digest!r})"


def test_rules_version_matches_the_rule_modules():
    problem = ratchet_problem(recap.RULES_VERSION, rules_digest(), PINNED)
    assert problem is None, problem


def test_the_ratchet_asks_for_a_bump_before_offering_a_pair():
    pinned = (3, "a" * 64)
    assert ratchet_problem(3, "a" * 64, pinned) is None
    changed = ratchet_problem(3, "b" * 64, pinned)
    assert changed is not None and "bump RULES_VERSION" in changed
    assert "b" * 64 not in changed  # no pair to paste before the bump
    bumped = ratchet_problem(4, "b" * 64, pinned)
    assert bumped is not None and f"PINNED = (4, {'b' * 64!r})" in bumped
    behind = ratchet_problem(2, "a" * 64, pinned)
    assert behind is not None and "lower than the pinned" in behind


def test_no_rule_module_line_is_wider_than_100_columns():
    """Rule modules stay within 100 display columns (a wide CJK character is
    two), so a re-wrap never has to wait for a digest re-pin."""
    import unicodedata

    root = Path(recap.__file__).parent
    wide = [
        f"{name}:{i}"
        for name in RULE_MODULES
        for i, line in enumerate(
            (root / name).read_text(encoding="utf-8").splitlines(), 1
        )
        if sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in line) > 100
    ]
    assert wide == []
