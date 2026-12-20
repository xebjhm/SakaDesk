"""The shared "last day the fan was still receiving her messages" (``reach.py``)."""

from __future__ import annotations

from datetime import date

from backend.services.memories import reach as rc
from backend.services.memories.recap_period import Streak

TODAY = date(2026, 11, 10)
LAST_OWN = date(2025, 12, 3)


def streak(start: str, seen_to: str) -> Streak:
    return Streak(
        date.fromisoformat(start),
        date.fromisoformat(start),
        date.fromisoformat(seen_to),
    )


def test_last_sighting_is_the_latest_seen_to():
    assert rc.last_sighting(()) is None
    rows = (streak("2024-07-24", "2025-03-01"), streak("2025-06-01", "2026-01-31"))
    assert rc.last_sighting(rows) == date(2026, 1, 31)


def test_an_ended_subscription_reaches_to_the_last_sighting():
    gone = rc.ended_of(False, False, LAST_OWN, seen_to=date(2026, 8, 1))
    assert gone == rc.Ended(rc.UNSUBSCRIBED, LAST_OWN, date(2026, 8, 1))
    assert rc.reached_until(gone, TODAY) == date(2026, 8, 1)
    assert gone.by_sighting


def test_her_last_message_wins_when_it_is_later():
    gone = rc.ended_of(False, False, LAST_OWN, seen_to=date(2025, 11, 1))
    assert rc.reached_until(gone, TODAY) == LAST_OWN
    assert not gone.by_sighting


def test_without_a_streak_it_is_her_last_message_as_before():
    gone = rc.ended_of(False, False, LAST_OWN)
    assert rc.reached_until(gone, TODAY) == LAST_OWN
    assert not gone.by_sighting
    assert rc.reached_until(rc.ended_of(False, False, None), TODAY) is None


def test_a_sighting_without_her_message_still_reaches():
    gone = rc.ended_of(False, False, None, seen_to=date(2026, 2, 1))
    assert rc.reached_until(gone, TODAY) == date(2026, 2, 1)
    assert gone.by_sighting


def test_a_sighting_after_today_is_capped():
    gone = rc.ended_of(False, False, LAST_OWN, seen_to=date(2027, 1, 5))
    assert rc.reached_until(gone, TODAY) == TODAY


def test_a_graduated_member_ignores_the_sighting():
    grad = rc.ended_of(True, False, LAST_OWN, seen_to=date(2026, 8, 1))
    assert grad.reason == rc.AFTER_GRADUATION
    assert rc.reached_until(grad, TODAY) == LAST_OWN
    assert not grad.by_sighting


def test_a_running_subscription_is_today():
    assert rc.ended_of(False, True, LAST_OWN, seen_to=date(2026, 8, 1)) is None
    assert rc.reached_until(None, TODAY) == TODAY
