#!/bin/bash
# SakaDesk Development Server Script
# Usage: ./dev.sh [start|stop|restart|status]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_PORT=8000
FRONTEND_PORT=5173
BACKEND_LOG="/tmp/sakadesk-backend.log"
FRONTEND_LOG="/tmp/sakadesk-frontend.log"
# How long a stop waits for a server to end. The app allows itself 24 s to quit
# while a sync is running (SERVER_JOIN_TIMEOUT_S in
# backend/services/desktop_runtime.py); the rest is for uv and the reloader.
STOP_WAIT_S=30

# One API token per launch (security audit 2026-11-13). 'start' and 'restart'
# draw a fresh token every time (ensure_api_token) and overwrite the git-ignored
# .dev-api-token (mode 600), so an old URL in the browser history stops working.
# An exported SAKADESK_API_TOKEN is used instead, unchanged (manual override).
# The browser gets the token only through the app URL's #t= fragment, which this
# script prints to the terminal (never to a log file). The rule matches the
# page's (frontend/src/core/api/launchAuth.ts): 16-128 of A-Z a-z 0-9 _ -.
TOKEN_FILE="$SCRIPT_DIR/.dev-api-token"
token_is_valid() {
    [[ "$1" =~ ^[A-Za-z0-9_-]{16,128}$ ]]
}
ensure_api_token() {
    if [ -n "${SAKADESK_API_TOKEN:-}" ]; then
        if ! token_is_valid "$SAKADESK_API_TOKEN"; then
            echo "ERROR: SAKADESK_API_TOKEN must be 16-128 characters of A-Z, a-z, 0-9, _ or -." >&2
            echo "       Unset it to use the generated .dev-api-token instead." >&2
            return 1
        fi
    else
        local token=""
        rm -f "$TOKEN_FILE"
        if ! (umask 077 && uv run python -c "import secrets; print(secrets.token_urlsafe(32))" > "$TOKEN_FILE"); then
            rm -f "$TOKEN_FILE"
            echo "ERROR: could not generate the dev API token (.dev-api-token)." >&2
            return 1
        fi
        token="$(tr -d '[:space:]' < "$TOKEN_FILE")"
        if ! token_is_valid "$token"; then
            rm -f "$TOKEN_FILE"
            echo "ERROR: the generated dev API token (.dev-api-token) is invalid." >&2
            return 1
        fi
        SAKADESK_API_TOKEN="$token"
    fi
    export SAKADESK_API_TOKEN
}

# The dev app URL. It carries the token: print it to the terminal only.
app_url() {
    echo "http://127.0.0.1:$FRONTEND_PORT/#t=$SAKADESK_API_TOKEN"
}

# True when something listens on the port. Listeners only: without the state
# filter lsof also lists clients, such as a browser with the dev page open.
# (lsof works on macOS and Linux; fuser is Linux-only.)
port_in_use() {
    lsof -ti "tcp:$1" -sTCP:LISTEN >/dev/null 2>&1
}

# Print a process id and the ids of all its descendants.
process_tree() {
    local child
    echo "$1"
    for child in $(pgrep -P "$1" 2>/dev/null); do
        process_tree "$child"
    done
}

# Print a process's command line, or nothing when there is no such process.
command_of() {
    local line
    read -r line <<< "$(ps -ww -o command= -p "$1" 2>/dev/null)"
    printf '%s' "$line"
}

# stop_started <pid file> <text in the launcher's command line> <name> <log>
# Ends only what this script started: the recorded launcher and its descendants
# (the uvicorn reload worker, vite). A start records the launcher's id; a stop
# adds the whole tree, one "id command line" per line, and the record stays
# until all of it has ended, so a later stop can go on. An id whose command
# line is not the recorded one is skipped: the system may have reused it.
# Returns 1 when something is still running after STOP_WAIT_S, or when the pid
# file is a link or another user's: /tmp is shared, so its ids are not trusted.
stop_started() {
    local pid recorded actual records alive pids="" waited=0
    if [ -L "$1" ] || { [ -e "$1" ] && [ ! -O "$1" ]; }; then
        echo "ERROR: $1 was not written by you; nothing was stopped. Remove it first." >&2
        return 1
    fi
    [ -f "$1" ] || return 0
    while read -r pid recorded || [ -n "$pid" ]; do
        case "$pid" in
            ''|*[!0-9]*) continue ;;
        esac
        actual="$(command_of "$pid")"
        [ -n "$actual" ] || continue
        if [ -n "$recorded" ]; then
            [ "$actual" = "$recorded" ] || continue
        else
            case "$actual" in
                *"$2"*) ;;
                *) continue ;;
            esac
        fi
        pids="$pids $(process_tree "$pid")"
    done < "$1"
    if [ -z "$pids" ]; then
        rm -f "$1"
        return 0
    fi
    pids="$(printf '%s\n' $pids | sort -un)"
    # Before the signal: once a parent ends, its children cannot be found.
    records="$(for pid in $pids; do echo "$pid $(command_of "$pid")"; done)"
    printf '%s\n' "$records" > "$1"
    kill $pids 2>/dev/null
    while :; do
        alive=""
        for pid in $pids; do
            kill -0 "$pid" 2>/dev/null && alive="$alive $pid"
        done
        if [ -z "$alive" ]; then
            rm -f "$1"
            return 0
        fi
        [ "$waited" -ge "$STOP_WAIT_S" ] && break
        sleep 1
        waited=$((waited + 1))
    done
    echo "ERROR: the $3 is still running after $STOP_WAIT_S s (process ids:$alive)." >&2
    echo "       It may still be saving data. Wait a little, then run './dev.sh stop' again:" >&2
    echo "       the ids are kept. If it never ends, read $4 and," >&2
    echo "       as a last resort, end it yourself: kill -9$alive" >&2
    return 1
}

# Call it once our own processes have ended: whatever still listens is not
# ours, and is never killed.
report_stopped() {
    if port_in_use "$2"; then
        echo "WARNING: port $2 is still in use by a process this script did not start." >&2
        echo "         Find it with: lsof -i tcp:$2 -sTCP:LISTEN" >&2
    else
        echo "$1 stopped"
    fi
}

require_free_port() {
    if port_in_use "$1"; then
        echo "ERROR: port $1 ($2) is in use; nothing was started." >&2
        return 1
    fi
}

# Needs SAKADESK_API_TOKEN from ensure_api_token (called once per start/restart).
start_backend() {
    if [ -z "${SAKADESK_API_TOKEN:-}" ]; then
        echo "ERROR: no API token prepared for the backend." >&2
        return 1
    fi
    echo "Starting backend on port $BACKEND_PORT..."
    cd "$SCRIPT_DIR"
    # Keep-alive must match KEEP_ALIVE_TIMEOUT_S in desktop.py (outlast the
    # browser's 300 s idle sockets so the server never closes a reused one).
    # Graceful shutdown must match GRACEFUL_SHUTDOWN_TIMEOUT_S in
    # desktop_runtime.py: STOP_WAIT_S counts on it. It holds for every --reload
    # restart too: saving a backend file cancels requests open for more than 2 s.
    nohup uv run uvicorn backend.main:app --port $BACKEND_PORT --reload \
        --timeout-keep-alive 600 --timeout-graceful-shutdown 2 > "$BACKEND_LOG" 2>&1 &
    echo $! > /tmp/sakadesk-backend.pid
    sleep 2
    if curl -s "http://127.0.0.1:$BACKEND_PORT/health" > /dev/null 2>&1; then
        echo "Backend started successfully"
    else
        echo "Backend starting... (check $BACKEND_LOG for details)"
    fi
}

start_frontend() {
    echo "Starting frontend on port $FRONTEND_PORT..."
    cd "$SCRIPT_DIR/frontend"
    # Vite binds 127.0.0.1 (vite.config.ts) and never reads the token.
    nohup npm run dev -- --port $FRONTEND_PORT --strictPort > "$FRONTEND_LOG" 2>&1 &
    echo $! > /tmp/sakadesk-frontend.pid
    sleep 3
    if curl -s "http://127.0.0.1:$FRONTEND_PORT/" > /dev/null 2>&1; then
        echo "Frontend started on http://127.0.0.1:$FRONTEND_PORT"
    else
        echo "Frontend starting... (check $FRONTEND_LOG for details)"
    fi
}

# Terminal only (not redirected): the URL carries this run's API token.
show_app_url() {
    echo "Open SakaDesk: $(app_url)"
    echo "(The backend has a new token: reopen the app tab with this URL; an old tab gets 401 on changes.)"
}

stop_backend() {
    echo "Stopping backend..."
    stop_started /tmp/sakadesk-backend.pid "uvicorn backend.main:app" backend "$BACKEND_LOG" || return 1
    report_stopped Backend $BACKEND_PORT
}

stop_frontend() {
    echo "Stopping frontend..."
    stop_started /tmp/sakadesk-frontend.pid "npm run dev" frontend "$FRONTEND_LOG" || return 1
    report_stopped Frontend $FRONTEND_PORT
}

# Stops both, also when the first one fails.
stop_all() {
    local failed=0
    stop_backend || failed=1
    stop_frontend || failed=1
    return $failed
}

status() {
    echo "=== SakaDesk Dev Server Status ==="
    if port_in_use $BACKEND_PORT; then
        echo "Backend:  RUNNING on port $BACKEND_PORT"
    else
        echo "Backend:  STOPPED"
    fi
    if port_in_use $FRONTEND_PORT; then
        echo "Frontend: RUNNING on port $FRONTEND_PORT"
    else
        echo "Frontend: STOPPED"
    fi
    echo ""
    echo "Logs:"
    echo "  Backend:  $BACKEND_LOG"
    echo "  Frontend: $FRONTEND_LOG"
}

case "${1:-start}" in
    start|restart)
        # Draw this launch's token (or validate the exported one) before
        # stopping anything that is running; the backend restarts with it.
        # Rewriting the file first is harmless: a running backend keeps the
        # token it was started with until it is stopped below.
        ensure_api_token || exit 1
        # A backend that is still quitting still writes: never start a second
        # one beside it, even when its port is free already.
        if ! stop_all; then
            echo "Nothing was started." >&2
            exit 1
        fi
        sleep 1
        require_free_port $BACKEND_PORT backend || exit 1
        require_free_port $FRONTEND_PORT frontend || exit 1
        start_backend || exit 1
        start_frontend || exit 1
        echo ""
        if [ "$1" = "restart" ]; then
            echo "=== Dev servers restarted ==="
        else
            echo "=== Dev servers started ==="
        fi
        echo "Frontend: http://127.0.0.1:$FRONTEND_PORT"
        echo "Backend:  http://127.0.0.1:$BACKEND_PORT"
        show_app_url
        ;;
    stop)
        stop_all || exit 1
        ;;
    status)
        status
        ;;
    *)
        echo "Usage: $0 {start|stop|restart|status}"
        exit 1
        ;;
esac
