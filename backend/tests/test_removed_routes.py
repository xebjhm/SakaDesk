"""Routes that nothing called stay removed (audit 2026-12-25, API-8, and the
live letters route)."""

import pytest

from backend.main import app

REMOVED = [
    ("GET", "/api/content/talk_rooms"),
    ("GET", "/api/content/members"),
    ("GET", "/api/content/messages"),
    ("GET", "/api/content/talk_room_messages"),
    ("GET", "/api/sync/next_interval"),
    ("GET", "/api/sync/check"),
    ("POST", "/api/sync/older"),
    ("GET", "/api/notifications"),
    ("PUT", "/api/notifications"),
    ("POST", "/api/notifications/test"),
    ("GET", "/api/blogs/members"),
    ("POST", "/api/translation/translate-batch"),
    ("POST", "/api/read-states/batch"),
    ("GET", "/api/report/diagnostics"),
    ("GET", "/api/transcription/status"),
    ("GET", "/api/version/current"),
    ("GET", "/api/settings/service/{service}"),
    ("POST", "/api/settings/service/{service}"),
    ("POST", "/api/settings/service/{service}/init"),
    ("GET", "/api/chat/letters/{group_id}"),
]

# Next to a removed route and still used by the app.
KEPT = [
    ("GET", "/api/blogs/members-with-thumbnails"),
    ("POST", "/api/search/rebuild"),
    ("GET", "/api/settings"),
    ("PUT", "/api/read-states"),
    ("POST", "/api/report"),
    ("POST", "/api/translation/translate"),
    ("GET", "/api/version"),
    ("GET", "/api/chat/letters_local"),
]


def _registered() -> set[tuple[str, str]]:
    return {
        (method, getattr(route, "path", ""))
        for route in app.routes
        for method in getattr(route, "methods", None) or ()
    }


@pytest.mark.parametrize("route", REMOVED)
def test_a_removed_route_is_not_registered(route):
    assert route not in _registered()


@pytest.mark.parametrize("route", KEPT)
def test_its_neighbour_still_is(route):
    assert route in _registered()
