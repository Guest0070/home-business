#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME="$ROOT/runtime"
PORT="${APP_PORT:-4000}"

if [ -f "$ROOT/backend/.env" ]; then
  env_port="$(grep -E '^PORT=' "$ROOT/backend/.env" | tail -n 1 | cut -d= -f2- || true)"
  if [ -n "${env_port:-}" ] && [ "${PORT}" = "4000" ]; then
    PORT="$env_port"
  fi
fi

if [ -f "$RUNTIME/hosted.pid" ]; then
  pid="$(cat "$RUNTIME/hosted.pid" 2>/dev/null || true)"
  if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    sleep 1
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$RUNTIME/hosted.pid"
fi

if command -v pm2 >/dev/null 2>&1 && pm2 describe coal-tms >/dev/null 2>&1; then
  pm2 delete coal-tms >/dev/null || true
  pm2 save >/dev/null 2>&1 || true
fi

pkill -f "$ROOT/backend/src/server.js" 2>/dev/null || true
pkill -f "node .*${ROOT}/backend/src/server.js" 2>/dev/null || true

if command -v fuser >/dev/null 2>&1; then
  fuser -k "${PORT}/tcp" >/dev/null 2>&1 || true
fi

echo "Hosted backend stopped."
