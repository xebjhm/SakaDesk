"""Frontend breadcrumb sink.

The webview has no log file of its own, so UI decision paths (such as the
incoming-call flow) POST structured events here and they land in debug.log.
Only whitelisted event names, field keys and code-like values are accepted,
so free text, names, URLs or paths can never reach the log.
"""

from typing import Annotated, Literal, Union

import structlog
from fastapi import APIRouter, Response
from pydantic import (
    BaseModel,
    Field,
    StrictBool,
    StrictInt,
    StringConstraints,
    field_validator,
    model_validator,
)

router = APIRouter(prefix="/api/client-log", tags=["client-log"])
logger = structlog.get_logger(__name__)

ClientEvent = Literal[
    "call_ring",
    "call_skip",
    "call_answer",
    "call_decline",
    "call_timeout",
    "call_end",
    "call_cancel",
    "call_error",
    "call_popup_start",
    "call_popup_error",
    "call_popup_heard_applied",
    "call_popup_heard_ignored",
    "app_load_failed",
    "notify_open_chat",
    "notify_open_login",
    "notify_open_memories",
    "backend_sync_followed",
    "backend_sync_skipped",
    "design_tokens_applied",
    "design_tokens_fallback",
    "design_fonts_applied",
    "design_fonts_fallback",
    "avatar_fallback",
    "timeline_jump",
    "letters_load",
    "account_profile_load",
    "letter_avatar",
    "streak_load",
    "blog_load",
    "dialog",
    "dialog_load",
    "call_layer",
    "sync_start_skipped",
    "menu_item_blocked",
    "menu_open_focus",
    "blog_fallback",
    "group_marker_fallback",
    "entry_validation",
    "archive_stats_load",
    "celebration",
    "sync_sequence",
    "sync_sequence_resumed",
    "sync_start_all_failed",
    "sync_cancel_failed",
    "letter_viewer",
    "letter_jump",
    "display_density_change",
    "favorite_video_error",
    "favorite_video_lazy_unsupported",
    "diagnostics_disk_usage",
    "calendar_picker",
    "media_playback",
    "poll_timeout",
    "poll_skipped",
    "poll_failed",
    "poll_retry",
    "poll_gave_up",
    "translation_batch_failed",
    "translation_legacy_reuse",
    "translation_legacy_resave_failed",
    # a Translate control is not shown because there is no target language
    # (hooks/useTranslationTarget.ts): `surface` and `reason` codes
    "translation_hidden",
    "conv_hydrate_retry",
    "conv_hydrate_failed",
    "oshi_mirror_failed",
    "conv_hydrate_recovered",
    "conv_write_failed",
    "read_state_save_deferred",
    "read_state_pending_flushed",
    "read_state_sync_failed",
    "sidebar_load",
    "chat_load",
    "memories_open",
    "memories_page",
    "memories_load",
    "memories_jump",
    "memories_toggle",
    "memories_skip",
    "memories_radio",
    "memories_gacha",
    "memories_capsule",
    "recap_load",
    "recap_play",
    "recap_poster",
    "recap_opening",
    "recap_personal",
    "ui_wait",
    "media_grid",
    "media_poster",
    "external_link",
    "csp_violation",
    "output_folder_pick_failed",
    "output_folder_pick_ignored",
    "setup_save_failed",
    "download_refused",
    "rail_reorder",
    "auth_recheck_failed",
    # a press swallowed by a held Button, IconButton, Pill or Switch (design/primitives/heldPress.ts)
    "control_blocked",
    # the report dialog: `phase` and `reason` codes only (design/dialog/dialogLog.ts `logReport`)
    "report_flow",
    # the start-up notice's line about a sign-in held for this run only starts to
    # show, or goes because no such sign-in is left on the page's record
    # (shell/hooks/useStartupNotices.ts): `kind` and `phase` codes
    "startup_notice",
    # the feature tour and the viewers' key cards: `phase`, `target`, `reason`,
    # `kind`, `index` and `outcome` codes
    "tour",
    "key_card",
    # the first-run screens: the first-sync gate and the buttons on it, a sync that
    # stops moving, script errors (class name and position, never the message),
    # the Chrome check and a failed sign-in
    "first_sync_gate",
    "sync_stall",
    "gate_action",
    "js_error",
    "js_rejection",
    "chrome_preflight",
    "login_failure",
]

ALLOWED_FIELDS = frozenset(
    {
        "service",
        "group_id",
        "member_id",
        "message_id",
        "reason",
        "phase",
        "ring_ms",
        "talk_ms",
        "error_type",
        "surface",
        "call_id",
        "changed",
        "has_target",
        "delivered",
        "theme",
        "size",
        "target",
        "index",
        "corrections",
        "outcome",
        "jump_ms",
        "path",
        "count",
        "history",
        "fallback",
        "dppx_pct",
        "ready_state",
        "network_state",
        "error_code",
        "aborted",
        "key",
        "timeout_ms",
        "caller",
        "written",
        "dropped",
        "kind",
        "wait_ms",
        "grid",
        "first_tile_ms",
        "visible",
        # recap_poster `save` / `save_failed` (both) and recap_personal `save` /
        # `save_failed` (`nickname_shown`): the variant saved, as booleans
        "soft",
        "nickname_shown",
        # recap_poster: the member poster style opened, chosen or saved
        "style",
        # recap_load: which read of the home's recap years or the hero's personal poster
        # (0 the first, 1 the quiet re-read after a failure that can heal by itself)
        "attempt",
        # first_sync_gate: what the gate shows and for how many services
        "state",
        "services",
        # sync_stall: how long the sync has not moved
        "seconds",
        # gate_action: the button pressed
        "action",
        # js_error / js_rejection: the error's class name and where it was thrown
        # (``script`` is the script file's base name; ``source`` is the log's own key)
        "name",
        "script",
        "line",
        "col",
        # chrome_preflight
        "result",
    }
)
WARNING_EVENTS = frozenset(
    {
        "csp_violation",
        "call_error",
        "app_load_failed",
        "design_tokens_fallback",
        "design_fonts_fallback",
        "poll_timeout",
        "poll_failed",
        "poll_gave_up",
        "translation_batch_failed",
        "translation_legacy_resave_failed",
        "conv_hydrate_failed",
        "conv_write_failed",
        "read_state_sync_failed",
        "auth_recheck_failed",
        "sync_stall",
        "js_error",
        "js_rejection",
    }
)

# The loading-UX wait breadcrumb (frontend design/loading.ts `logWait`): a slow, very slow,
# timed-out or cancelled wait, with its surface code and how long it had waited.
UI_WAIT_PHASES = frozenset({"slow", "very_slow", "timeout", "cancelled"})
UI_WAIT_FIELDS = frozenset({"surface", "phase", "wait_ms"})

# Measured numbers: a non-negative integer on every event, never a code string such as "180".
# ``wait_ms`` is the loading-UX wait; ``first_tile_ms`` and ``visible`` are the media grid's
# first-paint breadcrumb (``media_grid``, media pipeline 0.5.0); ``attempt`` numbers a recap read;
# ``services``, ``seconds``, ``line`` and ``col`` belong to the first-run screens.
NON_NEGATIVE_INT_FIELDS = frozenset(
    {
        "wait_ms",
        "first_tile_ms",
        "visible",
        "attempt",
        "services",
        "seconds",
        "line",
        "col",
    }
)

# Fields that take only the listed codes on one event. The same key may carry other codes on
# other events (``reason``), so each set is tied to its event; an omitted field is not checked.
EVENT_FIELD_VALUES: dict[tuple[str, str], frozenset[str]] = {
    ("first_sync_gate", "state"): frozenset(
        {"locked", "opened", "folder_missing", "unknown"}
    ),
    ("gate_action", "action"): frozenset(
        {"retry", "sign_in", "sign_out", "report", "quit", "change_folder"}
    ),
    ("chrome_preflight", "result"): frozenset({"present", "missing", "unknown"}),
    ("login_failure", "reason"): frozenset(
        {"closed", "timeout", "offline", "failed", "chrome_not_found"}
    ),
}

CodeStr = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,40}$")]
FieldValue = Union[StrictBool, StrictInt, CodeStr]


class ClientLogEntry(BaseModel):
    event: ClientEvent
    fields: dict[str, FieldValue] = Field(default_factory=dict)

    @field_validator("fields")
    @classmethod
    def _only_known_keys(cls, value: dict[str, FieldValue]) -> dict[str, FieldValue]:
        # Do not echo the offending keys back: they are client-supplied text.
        if not set(value) <= ALLOWED_FIELDS:
            raise ValueError("unknown field key")
        for key in NON_NEGATIVE_INT_FIELDS & set(value):
            number = value[key]
            if isinstance(number, bool) or not isinstance(number, int) or number < 0:
                raise ValueError(f"{key} must be a non-negative integer")
        return value

    @model_validator(mode="after")
    def _enumerated_values(self) -> "ClientLogEntry":
        # Do not echo the value back: it is client-supplied text.
        for (event, key), allowed in EVENT_FIELD_VALUES.items():
            if self.event == event and key in self.fields:
                if self.fields[key] not in allowed:
                    raise ValueError(f"unknown {event} {key}")
        return self

    @model_validator(mode="after")
    def _ui_wait_is_complete(self) -> "ClientLogEntry":
        # A wait breadcrumb is only useful with all three fields. Do not echo values back:
        # they are client-supplied text.
        if self.event != "ui_wait":
            return self
        if not UI_WAIT_FIELDS <= set(self.fields):
            raise ValueError("ui_wait needs surface, phase and wait_ms")
        if self.fields["phase"] not in UI_WAIT_PHASES:
            raise ValueError("unknown ui_wait phase")
        return self


@router.post("", status_code=204)
async def post_client_log(entry: ClientLogEntry) -> Response:
    """Record one whitelisted UI breadcrumb in the backend log."""
    log = logger.warning if entry.event in WARNING_EVENTS else logger.info
    log(entry.event, source="client", **entry.fields)
    return Response(status_code=204)
