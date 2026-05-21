#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"
RUNTIME="$ROOT/runtime"
APP_PORT="${APP_PORT:-4000}"

mkdir -p "$RUNTIME"

if [ -f "$BACKEND/.env" ]; then
  env_port="$(grep -E '^PORT=' "$BACKEND/.env" | tail -n 1 | cut -d= -f2- || true)"
  if [ -n "${env_port:-}" ] && [ "${APP_PORT}" = "4000" ]; then
    APP_PORT="$env_port"
  fi
fi

if [ -f "$RUNTIME/hosted.pid" ]; then
  old_pid="$(cat "$RUNTIME/hosted.pid" 2>/dev/null || true)"
  if [ -n "${old_pid:-}" ] && kill -0 "$old_pid" 2>/dev/null; then
    kill "$old_pid" 2>/dev/null || true
    sleep 1
  fi
  rm -f "$RUNTIME/hosted.pid"
fi

if command -v pm2 >/dev/null 2>&1 && pm2 describe coal-tms >/dev/null 2>&1; then
  pm2 delete coal-tms >/dev/null || true
  pm2 save >/dev/null 2>&1 || true
fi

pkill -f "$BACKEND/src/server.js" 2>/dev/null || true
pkill -f "node .*${BACKEND}/src/server.js" 2>/dev/null || true
if command -v fuser >/dev/null 2>&1; then
  fuser -k "${APP_PORT}/tcp" >/dev/null 2>&1 || true
fi

if [ ! -d "$BACKEND/node_modules" ]; then
  echo "Backend dependencies missing. Run ./scripts/linux-one-shot-hosted.sh first."
  exit 1
fi

if [ ! -d "$FRONTEND/dist" ]; then
  (cd "$FRONTEND" && NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1024}" node ./node_modules/vite/bin/vite.js build)
fi

sleep 1
: > "$RUNTIME/backend.out.log"
: > "$RUNTIME/backend.err.log"

if command -v pm2 >/dev/null 2>&1; then
  (
    cd "$BACKEND"
    if [ -f ".env" ]; then
      set -a
      # shellcheck disable=SC1091
      . ./.env
      set +a
    fi
    SERVE_FRONTEND=true NODE_ENV="${NODE_ENV:-production}" PORT="${PORT:-$APP_PORT}" pm2 start src/server.js --name coal-tms --update-env --output "$RUNTIME/backend.out.log" --error "$RUNTIME/backend.err.log" --time >/dev/null
    pm2 save >/dev/null 2>&1 || true
    pm2 pid coal-tms > "$RUNTIME/hosted.pid"
  )
else
  (
    cd "$BACKEND"
    if [ -f ".env" ]; then
      set -a
      # shellcheck disable=SC1091
      . ./.env
      set +a
    fi
    SERVE_FRONTEND=true NODE_ENV="${NODE_ENV:-production}" PORT="${PORT:-$APP_PORT}" nohup node src/server.js > "$RUNTIME/backend.out.log" 2> "$RUNTIME/backend.err.log" &
    echo $! > "$RUNTIME/hosted.pid"
  )
fi

sleep 1
new_pid="$(cat "$RUNTIME/hosted.pid" 2>/dev/null || true)"
if [ -z "${new_pid:-}" ] || ! kill -0 "$new_pid" 2>/dev/null; then
  echo "Hosted backend failed to stay running. Last errors:" >&2
  tail -n 80 "$RUNTIME/backend.err.log" 2>/dev/null >&2 || true
  exit 1
fi

echo "Hosted mode is running."
echo "Open: http://127.0.0.1:${APP_PORT}"
echo "Logs: $RUNTIME/backend.out.log, $RUNTIME/backend.err.log"
