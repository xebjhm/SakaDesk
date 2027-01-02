"""Tests for POST /api/client-log (whitelisted UI breadcrumbs)."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app

client = TestClient(app)


def _client_events(logs):
    return [e for e in logs if e.get("source") == "client"]


def test_valid_event_is_logged_with_client_source():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_ring",
                "fields": {
                    "service": "hinatazaka46",
                    "group_id": 43,
                    "member_id": 58,
                    "message_id": 123456,
                },
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["event"] == "call_ring"
    assert events[0]["log_level"] == "info"
    assert events[0]["service"] == "hinatazaka46"
    assert events[0]["message_id"] == 123456


def test_fields_may_be_omitted():
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": "call_timeout"})
    assert res.status_code == 204
    assert len(_client_events(logs)) == 1


def test_bool_value_is_accepted():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_skip",
                "fields": {"reason": "disabled", "ring_ms": True},
            },
        )
    assert res.status_code == 204
    assert _client_events(logs)[0]["ring_ms"] is True


def test_call_error_logs_at_warning():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_error",
                "fields": {"error_type": "playback_failed", "phase": "connected"},
            },
        )
    assert res.status_code == 204
    assert _client_events(logs)[0]["log_level"] == "warning"


def test_non_error_event_logs_at_info():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "call_skip", "fields": {"reason": "no_voice"}},
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["log_level"] == "info"


@pytest.mark.parametrize(
    "body",
    [
        {"event": "not_an_event"},
        {"event": "call_ring", "fields": {"member_name": "x"}},
        {"event": "call_ring", "fields": {"reason": "has space"}},
        {"event": "call_ring", "fields": {"reason": "空野"}},
        {"event": "call_ring", "fields": {"reason": "Upper"}},
        {"event": "call_ring", "fields": {"reason": "a" * 41}},
        {"event": "call_ring", "fields": {"reason": ""}},
        {"event": "call_ring", "fields": {"reason": "abc\n"}},
        {"event": "call_ring", "fields": {"ring_ms": 1.5}},
        {"event": "call_ring", "fields": {"ring_ms": None}},
        {"event": "call_ring", "fields": {"ring_ms": {"a": 1}}},
        {"event": "call_ring", "fields": {"ring_ms": [1]}},
        {"event": "call_ring", "fields": {"reason": "/api/content/media/x"}},
    ],
)
def test_invalid_body_is_rejected_and_not_logged(body):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json=body)
    assert res.status_code == 422
    assert _client_events(logs) == []


def test_notify_open_chat_event_is_accepted():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "notify_open_chat", "fields": {"service": "hinatazaka46"}},
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["event"] == "notify_open_chat"
    assert events[0]["log_level"] == "info"
    assert events[0]["service"] == "hinatazaka46"


def test_backend_sync_followed_event_is_accepted():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "backend_sync_followed",
                "fields": {"service": "hinatazaka46"},
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["event"] == "backend_sync_followed"
    assert events[0]["log_level"] == "info"
    assert events[0]["service"] == "hinatazaka46"


def test_backend_sync_skipped_event_is_accepted():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "backend_sync_skipped",
                "fields": {"service": "hinatazaka46", "reason": "already_handled"},
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["event"] == "backend_sync_skipped"
    assert events[0]["reason"] == "already_handled"


def test_call_popup_heard_applied_is_accepted_with_its_fields():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_popup_heard_applied",
                "fields": {
                    "service": "hinatazaka46",
                    "group_id": 34,
                    "member_id": 58,
                    "message_id": 10,
                    "changed": True,
                },
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["event"] == "call_popup_heard_applied"
    assert events[0]["log_level"] == "info"
    assert events[0]["changed"] is True
    assert events[0]["message_id"] == 10


@pytest.mark.parametrize("reason", ["already_heard", "not_ready", "malformed", "error"])
def test_call_popup_heard_ignored_is_accepted(reason):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_popup_heard_ignored",
                "fields": {"reason": reason},
            },
        )
    assert res.status_code == 204
    assert _client_events(logs)[0]["reason"] == reason


def test_call_ring_from_the_popup_carries_surface():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_ring",
                "fields": {"surface": "popup", "message_id": 10},
            },
        )
    assert res.status_code == 204
    assert _client_events(logs)[0]["surface"] == "popup"


def test_call_popup_start_accepts_call_id():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "call_popup_start", "fields": {"call_id": 1}},
        )
    assert res.status_code == 204
    assert _client_events(logs)[0]["call_id"] == 1


def test_call_popup_error_is_accepted_with_error_type():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_popup_error",
                "fields": {"call_id": 1, "error_type": "type_error"},
            },
        )
    assert res.status_code == 204
    assert _client_events(logs)[0]["error_type"] == "type_error"


def test_call_popup_events_still_reject_unknown_keys_and_bad_values():
    for body in (
        {"event": "call_popup_start", "fields": {"bogus": "x"}},
        {"event": "call_popup_error", "fields": {"error_type": "Has Space"}},
    ):
        with capture_logs() as logs:
            res = client.post("/api/client-log", json=body)
        assert res.status_code == 422
        assert _client_events(logs) == []


def test_app_load_failed_is_accepted_as_a_warning():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "app_load_failed", "fields": {"error_type": "load_failed"}},
        )
    assert res.status_code == 204
    (ev,) = _client_events(logs)
    assert (ev["event"], ev["log_level"], ev["error_type"]) == (
        "app_load_failed",
        "warning",
        "load_failed",
    )


def test_notify_open_chat_accepts_has_target():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "notify_open_chat",
                "fields": {"service": "hinatazaka46", "has_target": True},
            },
        )
    assert res.status_code == 204
    (event,) = _client_events(logs)
    assert event["has_target"] is True


def test_notify_open_login_accepts_delivered():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "notify_open_login",
                "fields": {"service": "sakurazaka46", "delivered": True},
            },
        )
    assert res.status_code == 204
    (event,) = _client_events(logs)
    assert event["delivered"] is True


def test_notify_open_memories_accepts_delivered_and_refusals():
    for fields in (
        {"service": "sakurazaka46", "delivered": True, "target": "on_this_day"},
        {"delivered": False, "reason": "unknown_service"},
        {"service": "sakurazaka46", "delivered": False, "reason": "onboarding"},
    ):
        with capture_logs() as logs:
            res = client.post(
                "/api/client-log",
                json={"event": "notify_open_memories", "fields": fields},
            )
        assert res.status_code == 204, fields
        (event,) = _client_events(logs)
        assert event["delivered"] is fields["delivered"]


@pytest.mark.parametrize(
    ("event", "fields", "level"),
    [
        ("design_tokens_applied", {"theme": "sakurazaka"}, "info"),
        ("design_tokens_fallback", {"reason": "unknown_service"}, "warning"),
        ("design_fonts_applied", {"target": "zh_tw"}, "info"),
        ("design_fonts_fallback", {"target": "zh_tw"}, "warning"),
        ("avatar_fallback", {"size": "md"}, "info"),
        ("avatar_fallback", {"surface": "member_select"}, "info"),
        ("display_density_change", {"dppx_pct": 175}, "info"),
        ("menu_item_blocked", {"target": "sent_letters"}, "info"),
        (
            "control_blocked",
            {"kind": "switch", "reason": "held", "target": "notify_new_message"},
            "info",
        ),
        ("menu_open_focus", {"target": "menu", "outcome": "container"}, "info"),
        ("blog_fallback", {"target": "card_thumb", "reason": "image_error"}, "info"),
        (
            "blog_fallback",
            {"target": "timeline_thumb", "reason": "image_error"},
            "info",
        ),
        (
            "group_marker_fallback",
            {"target": "add_service", "reason": "unknown_service"},
            "info",
        ),
        (
            "group_marker_fallback",
            {"target": "sync_row", "reason": "unknown_service"},
            "info",
        ),
        ("entry_validation", {"surface": "setup", "reason": "missing_folder"}, "info"),
        ("output_folder_pick_failed", {"reason": "http_500"}, "info"),
        ("output_folder_pick_failed", {"error_type": "typeerror"}, "info"),
        ("output_folder_pick_ignored", {"reason": "superseded"}, "info"),
        ("setup_save_failed", {"reason": "save_refused"}, "info"),
        ("download_refused", {"reason": "not_app_url"}, "info"),
        ("rail_reorder", {"target": "move_down", "outcome": "moved"}, "info"),
        ("rail_reorder", {"target": "move_up", "outcome": "blocked"}, "info"),
        ("auth_recheck_failed", {"reason": "check_threw"}, "warning"),
        ("auth_recheck_failed", {"reason": "check_failed"}, "warning"),
        ("archive_stats_load", {"outcome": "ok"}, "info"),
        ("archive_stats_load", {"outcome": "failed"}, "info"),
        ("celebration", {"target": "first_sync", "outcome": "shown"}, "info"),
        (
            "celebration",
            {"target": "first_sync", "outcome": "skipped", "reason": "sync_failed"},
            "info",
        ),
        (
            "celebration",
            {"target": "milestone_messages", "outcome": "shown", "count": 5000},
            "info",
        ),
        ("celebration", {"target": "milestone_days", "outcome": "seeded"}, "info"),
        ("favorite_video_error", {}, "info"),
        ("favorite_video_error", {"phase": "load"}, "info"),
        ("favorite_video_lazy_unsupported", {}, "info"),
    ],
)
def test_design_system_events_are_accepted(event, fields, level):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert res.status_code == 204
    entry = _client_events(logs)[0]
    assert entry["event"] == event
    assert entry["log_level"] == level
    for key, value in fields.items():
        assert entry[key] == value


def test_timeline_jump_is_accepted_with_its_fields():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "timeline_jump",
                "fields": {
                    "target": "first_unread",
                    "index": 2500,
                    "corrections": 1,
                    "outcome": "landed",
                    "jump_ms": 140,
                },
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["event"] == "timeline_jump"
    assert events[0]["log_level"] == "info"
    assert events[0]["outcome"] == "landed"
    assert events[0]["corrections"] == 1


def test_timeline_jump_accepts_the_path_field():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "timeline_jump",
                "fields": {"target": "date", "path": "far_unsettled"},
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert len(events) == 1
    assert events[0]["path"] == "far_unsettled"


def test_timeline_jump_rejects_text_in_its_fields():
    res = client.post(
        "/api/client-log",
        json={"event": "timeline_jump", "fields": {"target": "風間 花音"}},
    )
    assert res.status_code == 422


@pytest.mark.parametrize(
    ("event", "fields"),
    [
        ("letters_load", {"outcome": "ok", "count": 3}),
        ("letters_load", {"outcome": "skipped_group"}),
        ("account_profile_load", {"outcome": "error"}),
        ("letter_avatar", {"count": 3, "history": 2, "fallback": 1}),
        ("streak_load", {"outcome": "ok"}),
        ("letters_load", {"outcome": "timeout"}),
        ("letters_load", {"outcome": "late", "count": 2}),
        ("letters_load", {"outcome": "dropped", "count": 1}),
        ("streak_load", {"outcome": "cache_hit"}),
        ("streak_load", {"outcome": "skipped_group"}),
        ("streak_load", {"outcome": "skipped_no_id"}),
    ],
)
def test_letter_breadcrumbs_are_accepted(event, fields):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == event
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize(
    "fields",
    [
        {"phase": "open", "surface": "sent_letters"},
        {"phase": "open", "surface": "timeline"},
        {"phase": "fallback", "surface": "timeline", "reason": "no_image"},
        {"phase": "fallback", "surface": "sent_letters", "reason": "image_error"},
        {"phase": "skip", "surface": "timeline", "reason": "not_found"},
    ],
)
def test_letter_viewer_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "letter_viewer", "fields": fields}
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "letter_viewer"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize("surface", ["sent_letters", "timeline"])
def test_letter_jump_breadcrumb_is_accepted(surface):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "letter_jump", "fields": {"surface": surface}},
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "letter_jump"
    assert entry["surface"] == surface


def test_letter_viewer_rejects_letter_text():
    res = client.post(
        "/api/client-log",
        json={"event": "letter_viewer", "fields": {"surface": "いつもありがとう🌸"}},
    )
    assert res.status_code == 422


def test_blog_load_breadcrumb_is_accepted():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "blog_load",
                "fields": {"target": "content", "outcome": "cache_hit", "count": 3},
            },
        )
    assert res.status_code == 204
    event = _client_events(logs)[0]
    assert event["event"] == "blog_load"
    assert event["log_level"] == "info"
    assert event["target"] == "content"
    assert event["outcome"] == "cache_hit"
    assert event["count"] == 3


def test_dialog_breadcrumbs_are_accepted():
    with capture_logs() as logs:
        a = client.post(
            "/api/client-log",
            json={
                "event": "dialog",
                "fields": {
                    "surface": "media_viewer",
                    "phase": "close",
                    "reason": "escape",
                },
            },
        )
        b = client.post(
            "/api/client-log",
            json={
                "event": "dialog_load",
                "fields": {
                    "surface": "blog_gallery",
                    "outcome": "partial",
                    "count": 12,
                },
            },
        )
    assert a.status_code == 204
    assert b.status_code == 204
    events = _client_events(logs)
    assert [e["event"] for e in events] == ["dialog", "dialog_load"]
    assert events[0]["reason"] == "escape"
    assert events[1]["count"] == 12
    assert all(e["log_level"] == "info" for e in events)


def test_dialog_breadcrumb_rejects_free_text():
    res = client.post(
        "/api/client-log",
        json={
            "event": "dialog",
            "fields": {"surface": "Settings Dialog!", "phase": "open"},
        },
    )
    assert res.status_code == 422


def test_call_layer_breadcrumb_is_accepted():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "call_layer", "fields": {"phase": "lifted", "count": 1}},
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert events[0]["event"] == "call_layer"
    assert events[0]["phase"] == "lifted"
    assert events[0]["count"] == 1


@pytest.mark.parametrize("reason", ["polling", "starting"])
def test_sync_start_skipped_breadcrumb_is_accepted(reason):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "sync_start_skipped", "fields": {"reason": reason}},
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert events[0]["event"] == "sync_start_skipped"
    assert events[0]["reason"] == reason


@pytest.mark.parametrize("outcome", ["restored", "kept", "dropped"])
def test_call_layer_focus_breadcrumb_is_accepted(outcome):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "call_layer",
                "fields": {"phase": "focus", "outcome": outcome},
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert events[0]["phase"] == "focus"
    assert events[0]["outcome"] == outcome


def test_login_after_login_error_breadcrumb_is_accepted():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "dialog_load",
                "fields": {
                    "surface": "login",
                    "outcome": "error",
                    "reason": "after_login",
                },
            },
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert events[0]["surface"] == "login"
    assert events[0]["reason"] == "after_login"


@pytest.mark.parametrize("outcome", ["ok", "skipped"])
def test_login_not_stored_breadcrumb_is_accepted(outcome):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": "dialog_load",
                "fields": {
                    "surface": "login",
                    "outcome": outcome,
                    "reason": "not_stored",
                },
            },
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "dialog_load"
    assert entry["log_level"] == "info"
    assert entry["outcome"] == outcome
    assert entry["reason"] == "not_stored"


@pytest.mark.parametrize("phase", ["shown", "withdrawn"])
def test_startup_notice_breadcrumb_is_accepted(phase):
    fields = {"kind": "sign_in_run_only", "phase": phase}
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "startup_notice", "fields": fields}
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "startup_notice"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize(
    "event, fields",
    [
        ("tour", {"phase": "invite", "outcome": "shown"}),
        ("key_card", {"kind": "photo", "phase": "shown"}),
    ],
)
def test_tour_breadcrumbs_are_accepted(event, fields):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == event
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize("outcome", ["all_complete", "partial", "none", "cancelled"])
def test_sync_sequence_breadcrumb_is_accepted(outcome):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "sync_sequence", "fields": {"outcome": outcome, "count": 1}},
        )
    assert res.status_code == 204
    events = _client_events(logs)
    assert events[0]["event"] == "sync_sequence"
    assert events[0]["outcome"] == outcome
    assert events[0]["count"] == 1


@pytest.mark.parametrize(
    "fields",
    [
        {"outcome": "pending", "phase": "load"},
        {"outcome": "ready", "phase": "refresh"},
        {"outcome": "ready", "phase": "poll", "count": 3},
        {"outcome": "failed", "phase": "poll", "count": 1},
        {"outcome": "error", "phase": "poll", "count": 2},
        {"outcome": "abandoned", "phase": "poll", "count": 4},
    ],
)
def test_diagnostics_disk_usage_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "diagnostics_disk_usage", "fields": fields},
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "diagnostics_disk_usage"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


def test_diagnostics_disk_usage_rejects_paths():
    res = client.post(
        "/api/client-log",
        json={
            "event": "diagnostics_disk_usage",
            "fields": {"outcome": "D:\\SakaDesk Output"},
        },
    )
    assert res.status_code == 422


@pytest.mark.parametrize(
    "fields",
    [
        {"phase": "open", "count": 7},
        {"phase": "select", "has_target": True},
        {"phase": "select", "has_target": False},
        {"phase": "back", "reason": "escape"},
        {"phase": "back", "reason": "button"},
    ],
)
def test_calendar_picker_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "calendar_picker", "fields": fields}
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "calendar_picker"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


def test_calendar_picker_rejects_holiday_text():
    res = client.post(
        "/api/client-log",
        json={"event": "calendar_picker", "fields": {"reason": "文化の日"}},
    )
    assert res.status_code == 422


@pytest.mark.parametrize(
    "fields",
    [
        {
            "phase": "waiting",
            "surface": "video",
            "ready_state": 2,
            "network_state": 2,
            "error_code": 0,
        },
        {
            "phase": "stalled",
            "surface": "voice",
            "ready_state": 1,
            "network_state": 2,
            "error_code": 0,
            "outcome": "paused",
        },
        {
            "phase": "error",
            "surface": "video",
            "ready_state": 0,
            "network_state": 3,
            "error_code": 2,
        },
        {
            "phase": "play_rejected",
            "surface": "voice",
            "ready_state": 4,
            "network_state": 1,
            "error_code": 0,
            "error_type": "notallowederror",
        },
        {
            "phase": "recovered",
            "surface": "video",
            "ready_state": 3,
            "network_state": 2,
            "error_code": 0,
            "reason": "waiting",
        },
        {
            "phase": "retry",
            "surface": "video",
            "ready_state": 0,
            "network_state": 3,
            "error_code": 4,
        },
        {"phase": "amp_connect_failed", "error_type": "invalidstateerror"},
        {"phase": "amp_resume_failed", "error_type": "notallowederror"},
        {
            "phase": "summary",
            "surface": "video",
            "ready_state": 4,
            "network_state": 1,
            "error_code": 0,
            "count": 7,
            "aborted": 0,
        },
        {
            "phase": "summary",
            "surface": "voice",
            "ready_state": 0,
            "network_state": 0,
            "error_code": 0,
            "count": 1,
            "aborted": 2,
        },
        {"surface": "voice", "phase": "row_left", "outcome": "kept"},
        {"surface": "voice", "phase": "row_back", "outcome": "resumed"},
        {"surface": "voice", "outcome": "ended"},
        {"surface": "voice", "outcome": "stopped", "reason": "scrolled_away"},
        {"surface": "voice", "outcome": "stopped", "reason": "place_unknown"},
        {"surface": "voice", "outcome": "stopped", "reason": "room_changed"},
        {"surface": "voice", "outcome": "stopped", "reason": "list_closed"},
        {"surface": "voice", "outcome": "stopped", "reason": "message_gone"},
        {"surface": "voice", "outcome": "stopped", "reason": "row_without_player"},
        {"surface": "voice", "outcome": "stopped", "reason": "row_rebuilt"},
        {"surface": "voice", "outcome": "stopped", "reason": "paused"},
        {
            "surface": "voice",
            "outcome": "stopped",
            "reason": "error",
            "error_code": 2,
        },
    ],
)
def test_media_playback_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "media_playback", "fields": fields}
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "media_playback"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize(
    "fields",
    [
        {"phase": "error", "path": "/api/content/media/hinatazaka46/v.mp4"},
        {"phase": "error", "surface": "https://example.com/v.mp4"},
        {"phase": "error", "src": "v.mp4"},
    ],
)
def test_media_playback_rejects_urls_and_unknown_keys(fields):
    res = client.post(
        "/api/client-log", json={"event": "media_playback", "fields": fields}
    )
    assert res.status_code == 422


@pytest.mark.parametrize(
    ("event", "fields", "level"),
    [
        (
            "poll_timeout",
            {"key": "sync_progress_hinatazaka46", "timeout_ms": 4000},
            "warning",
        ),
        ("poll_skipped", {"key": "groups", "count": 3}, "info"),
        ("poll_skipped", {"key": "groups_a46", "reason": "stale_service"}, "info"),
        ("poll_failed", {"key": "groups", "error_type": "typeerror"}, "warning"),
        ("poll_failed", {"key": "groups", "error_code": 500}, "warning"),
        ("poll_retry", {"key": "sync_progress_hinatazaka46", "count": 1}, "info"),
        ("poll_gave_up", {"key": "sync_progress_hinatazaka46", "count": 3}, "warning"),
        (
            "translation_batch_failed",
            {"count": 12, "error_type": "typeerror"},
            "warning",
        ),
        (
            "translation_batch_failed",
            {"count": 1, "error_type": "error", "caller": "trigger"},
            "warning",
        ),
    ],
)
def test_poll_breadcrumbs_are_accepted(event, fields, level):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == event
    assert entry["log_level"] == level
    assert {key: entry[key] for key in fields} == fields


def test_poll_breadcrumb_rejects_a_url_as_key():
    res = client.post(
        "/api/client-log",
        json={
            "event": "poll_timeout",
            "fields": {"key": "/api/sync/progress?service=x"},
        },
    )
    assert res.status_code == 422


def test_allowed_fields_never_shadow_log_call_keywords():
    """Field keys are splatted into ``log(event, source="client", **fields)``.

    A field named like one of those keywords would raise ``TypeError`` and turn
    the breadcrumb into a 500, so the allow-list must never contain them.
    """
    from backend.api.client_log import ALLOWED_FIELDS

    assert not ALLOWED_FIELDS & {"source", "event"}


@pytest.mark.parametrize(
    ("event", "fields", "level"),
    [
        (
            "conv_hydrate_retry",
            {"index": 1, "error_type": "appstatehttperror", "error_code": 503},
            "info",
        ),
        ("conv_hydrate_retry", {"index": 2, "error_type": "typeerror"}, "info"),
        (
            "conv_hydrate_retry",
            {
                "index": 5,
                "phase": "background",
                "error_type": "appstatehttperror",
                "error_code": 503,
            },
            "info",
        ),
        ("conv_hydrate_recovered", {"count": 6}, "info"),
        (
            "conv_hydrate_failed",
            {"count": 4, "error_type": "appstatehttperror", "error_code": 500},
            "warning",
        ),
        (
            "conv_write_failed",
            {"error_type": "appstatehttperror", "error_code": 500},
            "warning",
        ),
        ("read_state_pending_flushed", {"written": 1, "dropped": 0}, "info"),
        (
            "read_state_save_deferred",
            {
                "reason": "not_ready",
                "service": "hinatazaka46",
                "group_id": 34,
                "member_id": 58,
            },
            "info",
        ),
        ("read_state_sync_failed", {"error_type": "typeerror"}, "warning"),
        (
            "read_state_sync_failed",
            {"error_type": "http", "error_code": 500},
            "warning",
        ),
    ],
)
def test_read_progress_breadcrumbs_are_accepted(event, fields, level):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == event
    assert entry["log_level"] == level
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize(
    "fields",
    [
        {"service": "hinatazaka46", "reason": "rejected", "outcome": "error_state"},
        {"service": "hinatazaka46", "reason": "failed", "outcome": "kept_list"},
        {"service": "hinatazaka46", "outcome": "retry"},
    ],
)
def test_sidebar_load_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "sidebar_load", "fields": fields}
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "sidebar_load"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize(
    "fields",
    [
        {"outcome": "kept_room", "reason": "error", "error_code": 500},
        {"outcome": "kept_room", "reason": "timeout"},
        {"outcome": "error_state", "reason": "error", "error_code": 404},
        {"outcome": "error_state", "reason": "timeout"},
    ],
)
def test_chat_load_breadcrumb_is_accepted(fields):
    """L5: a failed room load; a background refresh keeps the room (kept_room)."""
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "chat_load", "fields": fields}
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "chat_load"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


def test_chat_load_rejects_a_path_as_a_field_value():
    res = client.post(
        "/api/client-log",
        json={
            "event": "chat_load",
            "fields": {
                "outcome": "kept_room",
                "reason": "日向坂46/messages/58 空野 ひかり",
            },
        },
    )
    assert res.status_code == 422


def test_oshi_mirror_failed_is_allowlisted():
    r = client.post(
        "/api/client-log",
        json={"event": "oshi_mirror_failed", "fields": {"error_type": "typeerror"}},
    )
    assert r.status_code == 204


def test_memories_events_are_allowlisted():
    for event, fields in (
        ("memories_open", {"service": "hinatazaka46"}),
        ("memories_page", {"target": "recap"}),
    ):
        r = client.post("/api/client-log", json={"event": event, "fields": fields})
        assert r.status_code == 204


def test_memories_core_events_are_allowlisted():
    for event, fields in (
        ("memories_load", {"target": "album", "outcome": "ok", "count": 12}),
        (
            "memories_load",
            {"target": "on_this_day", "outcome": "error", "error_code": 404},
        ),
        ("memories_load", {"target": "hub", "outcome": "timeout"}),
        ("memories_jump", {"target": "favorites", "has_target": True}),
        ("memories_toggle", {"target": "other_services", "outcome": "on"}),
        (
            "memories_skip",
            {"target": "film_strip", "reason": "focus_missing", "message_id": 123},
        ),
    ):
        r = client.post("/api/client-log", json={"event": event, "fields": fields})
        assert r.status_code == 204


def test_memories_jump_rejects_a_member_path():
    r = client.post(
        "/api/client-log",
        json={
            "event": "memories_jump",
            "fields": {
                "target": "日向坂46/messages/34 空野 ひかり",
                "has_target": True,
            },
        },
    )
    assert r.status_code == 422


def test_recap_events_are_allowlisted():
    for event, fields in (
        (
            "recap_load",
            {"target": "member", "outcome": "ok", "count": 4, "member_id": "58"},
        ),
        ("recap_load", {"target": "members", "outcome": "rejected", "error_code": 500}),
        (
            "recap_play",
            {
                "phase": "step",
                "index": 1,
                "key": "s02_name",
                "reason": "key",
                "member_id": "58",
            },
        ),
        ("recap_play", {"phase": "skip", "key": "s03_clock", "reason": "not_built"}),
    ):
        r = client.post("/api/client-log", json={"event": event, "fields": fields})
        assert r.status_code == 204


def test_recap_opening_events_are_allowlisted():
    for fields in (
        {"phase": "show", "count": 4},
        {"phase": "skip", "reason": "single_member", "count": 1},
        {"phase": "skip", "reason": "list_shown", "count": 2},
        {"phase": "end", "count": 2},
        {"phase": "close", "index": 0},
    ):
        r = client.post(
            "/api/client-log", json={"event": "recap_opening", "fields": fields}
        )
        assert r.status_code == 204, fields


def test_recap_years_load_is_allowlisted():
    r = client.post(
        "/api/client-log",
        json={
            "event": "recap_load",
            "fields": {"target": "years", "outcome": "ok", "count": 3},
        },
    )
    assert r.status_code == 204


def test_recap_poster_events_are_allowlisted():
    """The R4 poster page's vocabulary: ids, codes and counts only."""
    for fields in (
        {"phase": "open", "surface": "end", "member_id": "58"},
        {"phase": "open", "surface": "cover", "member_id": "58"},
        {"phase": "close", "member_id": "58"},
        {"phase": "layout", "reason": "vertical_left", "size": 24, "member_id": "58"},
        {"phase": "layout", "reason": "paper", "size": 18},
        {"phase": "swap", "reason": "photo", "member_id": "58"},
        {"phase": "pick", "reason": "sentence", "member_id": "58"},
        {"phase": "reset", "member_id": "58"},
        {
            "phase": "choice_failed",
            "error_code": "store_unavailable",
            "member_id": "58",
        },
        {"phase": "save", "outcome": "handed_off", "member_id": "58"},
        {"phase": "save_failed", "reason": "render_failed", "member_id": "58"},
        {
            "phase": "save_failed",
            "reason": "write_failed",
            "error_code": "export_too_large",
            "member_id": "58",
        },
        {"phase": "font_fallback", "fallback": "font_embed_timeout"},
        {
            "phase": "font_fallback",
            "fallback": "font_truncated",
            "count": 70,
            "dropped": 6,
            "member_id": "58",
        },
        {"phase": "soft_failed", "member_id": "58"},
        {"phase": "choice_failed", "error_code": "timeout", "member_id": "58"},
        {
            "phase": "save_failed",
            "reason": "render_failed",
            "error_code": "no_node",
            "member_id": "58",
        },
        {"phase": "photo_wait", "outcome": "settled", "count": 1, "member_id": "58"},
        {"phase": "photo_wait", "outcome": "gave_up", "count": 4, "member_id": "58"},
        {
            "phase": "photo_wait",
            "outcome": "cancelled",
            "count": 0,
            "member_id": "58",
        },
        {"phase": "picker_failed", "reason": "photo", "error_code": "404"},
        {
            "phase": "picker_failed",
            "reason": "sentence",
            "error_code": "timeout",
            "count": 3,
            "member_id": "58",
        },
    ):
        r = client.post(
            "/api/client-log", json={"event": "recap_poster", "fields": fields}
        )
        assert r.status_code == 204, fields


def test_recap_poster_fixture_has_the_r4_vocabulary():
    """The fixture the frontend keeps equal to ``memoriesLog.ts`` (no 1.0 phases)."""
    fixture = Path(__file__).parent / "fixtures" / "memories_log_codes.json"
    codes = json.loads(fixture.read_text(encoding="utf-8"))
    assert codes["recap_poster.phase"] == [
        "open",
        "close",
        "layout",
        "swap",
        "pick",
        "reset",
        "choice_failed",
        "save",
        "save_failed",
        "font_fallback",
        "soft_failed",
        "photo_wait",
        "picker_failed",
        "photo_error",
        "choice_decided",
        "choice_unapplied",
        "style",
        "no_poster",
        "save_released",
        "flush",
        "photo_unshown",
        "save_recapture",
    ]
    assert codes["recap_poster.surface"] == ["end", "cover"]
    assert codes["recap_poster.style"] == [
        "sentence",
        "title_page",
        "year_map",
        "twelve_months",
    ]
    assert "paper" in codes["recap_poster.reason"]
    assert "photo_unreadable" in codes["recap_poster.reason"]
    assert codes["recap_poster.outcome"] == [
        "handed_off",
        "settled",
        "gave_up",
        "cancelled",
        "stored",
        "not_stored",
        "unknown",
        "clean",
        "failed",
    ]


def test_recap_poster_save_carries_the_variant_as_booleans():
    """``save`` names what was saved (soft focus, nickname shown) as booleans only."""
    r = client.post(
        "/api/client-log",
        json={
            "event": "recap_poster",
            "fields": {
                "phase": "save",
                "outcome": "handed_off",
                "soft": True,
                "nickname_shown": False,
                "member_id": "58",
            },
        },
    )
    assert r.status_code == 204


def test_recap_poster_carries_the_style():
    r = client.post(
        "/api/client-log",
        json={
            "event": "recap_poster",
            "fields": {"phase": "style", "style": "year_map", "member_id": "58"},
        },
    )
    assert r.status_code == 204


def test_recap_poster_no_longer_takes_blur():
    r = client.post(
        "/api/client-log",
        json={"event": "recap_poster", "fields": {"phase": "save", "blur": True}},
    )
    assert r.status_code == 422


def test_recap_poster_rejects_file_names():
    r = client.post(
        "/api/client-log",
        json={
            "event": "recap_poster",
            "fields": {"phase": "save", "outcome": "sakadesk-recap-2026-58.png"},
        },
    )
    assert r.status_code == 422


def test_recap_share_is_no_longer_an_event():
    r = client.post(
        "/api/client-log", json={"event": "recap_share", "fields": {"phase": "open"}}
    )
    assert r.status_code == 422


def test_every_memories_code_the_frontend_emits_is_allowlisted():
    """Post every page, view, toggle and phase code the Memories UI can send.

    The fixture mirrors the TS constants in ``memoriesLog.ts`` (``memoriesLog.test.ts``
    fails when they drift), so a camelCase code can never be dropped silently again.
    """
    fixture = Path(__file__).parent / "fixtures" / "memories_log_codes.json"
    codes = json.loads(fixture.read_text(encoding="utf-8"))
    assert codes
    for key, values in codes.items():
        event, field = key.split(".")
        assert values, key
        for value in values:
            r = client.post(
                "/api/client-log", json={"event": event, "fields": {field: value}}
            )
            assert r.status_code == 204, (key, value)


def test_a_camel_case_page_code_is_rejected():
    r = client.post(
        "/api/client-log",
        json={"event": "memories_page", "fields": {"target": "onThisDay"}},
    )
    assert r.status_code == 422


def test_translation_legacy_events_are_allowlisted():
    for event, fields in (
        ("translation_legacy_reuse", {"count": 1}),
        ("translation_legacy_resave_failed", {"error_type": "typeerror"}),
    ):
        with capture_logs() as logs:
            r = client.post("/api/client-log", json={"event": event, "fields": fields})
        assert r.status_code == 204
        level = "warning" if event.endswith("_failed") else "info"
        assert logs[-1]["log_level"] == level


@pytest.mark.parametrize("surface", ["message", "blog"])
def test_translation_hidden_breadcrumb_is_accepted(surface):
    fields = {"surface": surface, "reason": "no_target"}
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "translation_hidden", "fields": fields}
        )
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == "translation_hidden"
    assert entry["log_level"] == "info"
    assert {key: entry[key] for key in fields} == fields


def test_the_memories_fun_events_post_every_fixture_code():
    """The fun-wave events (radio, gacha, capsule) are allowlisted with each code.

    ``memoriesLog.test.ts`` keeps the fixture equal to the TS constants; here every
    new ``event.field`` key must be present and each of its values accepted.
    """
    fixture = Path(__file__).parent / "fixtures" / "memories_log_codes.json"
    codes = json.loads(fixture.read_text(encoding="utf-8"))
    for key in (
        "memories_radio.phase",
        "memories_radio.kind",
        "memories_radio.reason",
        "memories_radio.outcome",
        "memories_gacha.phase",
        "memories_gacha.kind",
        "memories_gacha.reason",
        "memories_gacha.outcome",
        "memories_capsule.phase",
        "memories_capsule.kind",
        "memories_capsule.outcome",
        "memories_capsule.error_code",
        "memories_toggle.reason",
    ):
        assert codes.get(key), key
        event, field = key.split(".")
        for value in codes[key]:
            r = client.post(
                "/api/client-log", json={"event": event, "fields": {field: value}}
            )
            assert r.status_code == 204, (key, value)
    for page in ("radio", "gacha", "calendar", "day"):
        assert page in codes["memories_page.target"], page


def test_the_memories_fun_events_take_their_numeric_fields():
    for event, fields in (
        (
            "memories_radio",
            {"phase": "track", "kind": "oyasumi", "index": 2, "count": 9},
        ),
        (
            "memories_gacha",
            {"phase": "reveal", "kind": "sr", "index": 0, "message_id": 42},
        ),
        ("memories_capsule", {"phase": "save", "kind": "day", "count": 1}),
        (
            "memories_toggle",
            {
                "target": "album_cover",
                "outcome": "off",
                "reason": "not_in_month",
                "error_code": 400,
            },
        ),
    ):
        r = client.post("/api/client-log", json={"event": event, "fields": fields})
        assert r.status_code == 204, event


def test_the_capsule_event_rejects_a_body_field():
    r = client.post(
        "/api/client-log",
        json={"event": "memories_capsule", "fields": {"phase": "save", "body": "x"}},
    )
    assert r.status_code == 422


@pytest.mark.parametrize("phase", ["slow", "very_slow", "timeout", "cancelled"])
def test_ui_wait_breadcrumb_is_accepted(phase):
    with capture_logs() as logs:
        r = client.post(
            "/api/client-log",
            json={
                "event": "ui_wait",
                "fields": {"surface": "chat_room", "phase": phase, "wait_ms": 3000},
            },
        )
    assert r.status_code == 204
    event = _client_events(logs)[0]
    assert event["event"] == "ui_wait"
    assert event["log_level"] == "info"
    assert event["surface"] == "chat_room"
    assert event["phase"] == phase
    assert event["wait_ms"] == 3000


def test_ui_wait_accepts_zero_wait():
    r = client.post(
        "/api/client-log",
        json={
            "event": "ui_wait",
            "fields": {"surface": "login", "phase": "cancelled", "wait_ms": 0},
        },
    )
    assert r.status_code == 204


@pytest.mark.parametrize(
    "fields",
    [
        {"surface": "Chat Room", "phase": "slow", "wait_ms": 3000},
        {"surface": "読み込み中🌸", "phase": "slow", "wait_ms": 3000},
        {"surface": "chat_room", "phase": "stalled", "wait_ms": 3000},
        {"surface": "chat_room", "phase": "slow", "wait_ms": -1},
        {"surface": "chat_room", "phase": "slow", "wait_ms": True},
        {"surface": "chat_room", "phase": "slow", "wait_ms": "3000"},
    ],
)
def test_ui_wait_rejects_text_unknown_phases_and_bad_waits(fields):
    with capture_logs() as logs:
        r = client.post("/api/client-log", json={"event": "ui_wait", "fields": fields})
    assert r.status_code == 422
    assert _client_events(logs) == []


def test_wait_ms_is_never_negative_on_any_event():
    r = client.post(
        "/api/client-log",
        json={"event": "dialog_load", "fields": {"wait_ms": -5}},
    )
    assert r.status_code == 422


@pytest.mark.parametrize("missing", ["surface", "phase", "wait_ms"])
def test_ui_wait_requires_surface_phase_and_wait(missing):
    fields = {"surface": "chat_room", "phase": "slow", "wait_ms": 3000}
    del fields[missing]
    r = client.post("/api/client-log", json={"event": "ui_wait", "fields": fields})
    assert r.status_code == 422


# --- media pipeline (0.5.0, Task M5): the shared grid and the client poster capture ---


@pytest.mark.parametrize(
    "fields",
    [
        {"grid": "messages", "first_tile_ms": 180, "visible": 12, "count": 340},
        {"grid": "blogs", "first_tile_ms": 0, "visible": 0, "count": 0},
        {"grid": "album", "first_tile_ms": 95, "visible": 18, "count": 13518},
        {"reason": "meta_failed", "count": 200},
        {"grid": "album", "reason": "tile_failed", "count": 3},
    ],
)
def test_media_grid_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        r = client.post(
            "/api/client-log", json={"event": "media_grid", "fields": fields}
        )
    assert r.status_code == 204
    event = _client_events(logs)[0]
    assert event["event"] == "media_grid"
    assert event["log_level"] == "info"
    for key, value in fields.items():
        assert event[key] == value


@pytest.mark.parametrize(
    "fields",
    [
        {"outcome": "captured"},
        {"outcome": "failed", "reason": "timeout"},
        {"outcome": "failed", "reason": "decode"},
        {"outcome": "failed", "reason": "upload"},
        {"outcome": "skipped", "reason": "limit"},
        {"outcome": "skipped", "reason": "hidden"},
    ],
)
def test_media_poster_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        r = client.post(
            "/api/client-log", json={"event": "media_poster", "fields": fields}
        )
    assert r.status_code == 204
    assert _client_events(logs)[0]["event"] == "media_poster"


@pytest.mark.parametrize(
    ("event", "fields"),
    [
        ("media_grid", {"grid": "Messages Gallery"}),
        ("media_grid", {"grid": "画像🌸"}),
        ("media_grid", {"grid": "messages", "url": "x"}),
        ("media_grid", {"grid": "/api/content/media/hinatazaka46/a.jpg"}),
        ("media_grid", {"first_tile_ms": "180"}),
        ("media_grid", {"visible": 1.5}),
        ("media_grid", {"first_tile_ms": -1}),
        ("media_grid", {"visible": True}),
        ("media_poster", {"outcome": "failed", "reason": "Network error"}),
        ("media_poster", {"outcome": "failed", "path": "hinatazaka46/messages/a.mp4"}),
    ],
)
def test_media_breadcrumbs_reject_text_and_unknown_keys(event, fields):
    with capture_logs() as logs:
        r = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert r.status_code == 422
    assert _client_events(logs) == []


@pytest.mark.parametrize(
    "fields",
    [
        {"surface": "blog_post", "outcome": "opened"},
        {"surface": "report", "outcome": "opened"},
        {"surface": "message", "outcome": "blocked", "reason": "scheme"},
        {"surface": "blog_post", "outcome": "blocked", "reason": "same_origin"},
    ],
)
def test_external_link_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log", json={"event": "external_link", "fields": fields}
        )
    assert res.status_code == 204
    entry = _client_events(logs)[0]
    assert entry["event"] == "external_link"
    assert entry["log_level"] == "info"


def test_external_link_breadcrumb_rejects_a_url():
    res = client.post(
        "/api/client-log",
        json={"event": "external_link", "fields": {"surface": "https://evil.example"}},
    )
    assert res.status_code == 422


def test_csp_violation_breadcrumb_is_a_warning():
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={"event": "csp_violation", "fields": {"target": "img_src"}},
        )
    assert res.status_code == 204
    entry = _client_events(logs)[0]
    assert entry["event"] == "csp_violation"
    assert entry["log_level"] == "warning"
    assert entry["target"] == "img_src"


def test_csp_violation_breadcrumb_rejects_a_url():
    res = client.post(
        "/api/client-log",
        json={"event": "csp_violation", "fields": {"target": "https://evil.example/x"}},
    )
    assert res.status_code == 422


# --- recap reads read once more, quietly (0.5.1): `attempt` 0 the first read, 1 the re-read ---


@pytest.mark.parametrize(
    "fields",
    [
        {"target": "years", "outcome": "rejected", "error_code": 503, "attempt": 0},
        {"target": "years", "outcome": "ok", "count": 2, "attempt": 1},
        {"target": "personal", "outcome": "timeout", "surface": "home", "attempt": 1},
    ],
)
def test_recap_load_attempt_is_accepted(fields):
    with capture_logs() as logs:
        r = client.post(
            "/api/client-log", json={"event": "recap_load", "fields": fields}
        )
    assert r.status_code == 204
    event = _client_events(logs)[0]
    assert event["attempt"] == fields["attempt"]


@pytest.mark.parametrize("attempt", [-1, "1", True, 1.5])
def test_recap_load_attempt_must_be_a_non_negative_integer(attempt):
    with capture_logs() as logs:
        r = client.post(
            "/api/client-log",
            json={
                "event": "recap_load",
                "fields": {"target": "years", "outcome": "ok", "attempt": attempt},
            },
        )
    assert r.status_code == 422
    assert _client_events(logs) == []


@pytest.mark.parametrize(
    "fields",
    [
        {"phase": "preview_built"},
        {"phase": "preview_refused", "reason": "redaction_unavailable"},
        {"phase": "preview_expired", "reason": "save"},
        {"phase": "copy_failed"},
        {"phase": "save_opened"},
        {"phase": "sent"},
        {"phase": "not_sent", "reason": "way_out"},
        {"phase": "send_dropped"},
        {"phase": "send_recalled", "reason": "unknown"},
        {"phase": "send_recalled", "reason": "pending"},
        {"phase": "copy_failed", "reason": "timeout"},
        {"phase": "github_notice"},
        {"phase": "github_opened"},
        {"phase": "github_blocked"},
    ],
)
def test_report_flow_breadcrumb_is_accepted(fields):
    with capture_logs() as logs:
        r = client.post(
            "/api/client-log", json={"event": "report_flow", "fields": fields}
        )
    assert r.status_code == 204
    event = _client_events(logs)[0]
    assert event["log_level"] == "info"
    for key, value in fields.items():
        assert event[key] == value


@pytest.mark.parametrize(
    "fields",
    [
        {"phase": "preview_refused", "reason": "写真が出ません 🌸"},
        {"phase": "copied", "text": "typed"},
        {"phase": "copied", "contact": "fan"},
        {"phase": "save_opened", "id": "abc"},
        {"phase": "sent", "ref": "R-7K2M"},
        {"phase": "not_sent", "reason": "R-7K2M"},
    ],
)
def test_report_flow_breadcrumb_rejects_typed_text_contact_and_id(fields):
    with capture_logs() as logs:
        r = client.post(
            "/api/client-log", json={"event": "report_flow", "fields": fields}
        )
    assert r.status_code == 422
    assert _client_events(logs) == []


# --- first-run screens: the gate, stalls, script errors, Chrome check, sign-in ---


@pytest.mark.parametrize(
    ("event", "fields", "level"),
    [
        *(
            ("first_sync_gate", {"state": state, "services": 2}, "info")
            for state in ("locked", "opened", "folder_missing", "unknown")
        ),
        (
            "first_sync_gate",
            {"state": "locked", "services": 0, "reason": "no_service"},
            "info",
        ),
        ("sync_stall", {"phase": "media", "seconds": 90}, "warning"),
        *(
            ("gate_action", {"action": action}, "info")
            for action in (
                "retry",
                "sign_in",
                "sign_out",
                "report",
                "quit",
                "change_folder",
            )
        ),
        (
            "js_error",
            {"name": "typeerror", "script": "index_4f2a", "line": 12, "col": 345},
            "warning",
        ),
        (
            "js_rejection",
            {"name": "aborterror", "script": "vendor", "line": 0, "col": 0},
            "warning",
        ),
        *(
            ("chrome_preflight", {"result": result}, "info")
            for result in ("present", "missing", "unknown")
        ),
        *(
            ("login_failure", {"reason": reason}, "info")
            for reason in (
                "closed",
                "timeout",
                "offline",
                "failed",
                "chrome_not_found",
            )
        ),
    ],
)
def test_first_run_events_are_accepted(event, fields, level):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert res.status_code == 204
    [entry] = _client_events(logs)
    assert entry["event"] == event
    assert entry["log_level"] == level
    assert {key: entry[key] for key in fields} == fields


@pytest.mark.parametrize("event", ["js_error", "js_rejection"])
def test_script_error_breadcrumbs_reject_a_message(event):
    with capture_logs() as logs:
        res = client.post(
            "/api/client-log",
            json={
                "event": event,
                "fields": {"name": "typeerror", "message": "x_is_undefined"},
            },
        )
    assert res.status_code == 422
    assert _client_events(logs) == []


@pytest.mark.parametrize(
    ("event", "fields"),
    [
        ("first_sync_gate", {"state": "closed"}),
        ("first_sync_gate", {"services": -1}),
        ("first_sync_gate", {"services": "2"}),
        ("sync_stall", {"seconds": True}),
        ("gate_action", {"action": "delete"}),
        ("js_error", {"name": "Cannot read 空野 ひかり"}),
        ("js_error", {"line": "12"}),
        ("js_error", {"script": "index.js"}),
        ("js_error", {"source": "index"}),
        ("js_rejection", {"source": "index"}),
        ("js_rejection", {"col": -1}),
        ("chrome_preflight", {"result": "installed"}),
        ("login_failure", {"reason": "wrong_password"}),
    ],
)
def test_first_run_events_reject_unknown_codes_and_text(event, fields):
    with capture_logs() as logs:
        res = client.post("/api/client-log", json={"event": event, "fields": fields})
    assert res.status_code == 422
    assert _client_events(logs) == []
