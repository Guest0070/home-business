#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME="$ROOT/runtime"
PORT="${APP_PORT:-4000}"

echo "Coal TMS status"
echo "Root: $ROOT"

if [ -f "$RUNTIME/hosted.pid" ]; then
  pid="$(cat "$RUNTIME/hosted.pid" 2>/dev/null || true)"
  if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
    echo "Backend: running (pid $pid)"
  else
    echo "Backend: pid file exists but process is not running"
  fi
else
  echo "Backend: no pid file"
fi

if command -v pm2 >/dev/null 2>&1 && pm2 describe coal-tms >/dev/null 2>&1; then
  pm2_status="$(pm2 jlist 2>/dev/null | node -e "let data='';process.stdin.on('data',d=>data+=d);process.stdin.on('end',()=>{const app=JSON.parse(data).find(x=>x.name==='coal-tms'); console.log(app ? app.pm2_env.status : 'unknown');})" 2>/dev/null || echo unknown)"
  echo "PM2 coal-tms: $pm2_status"
fi

if command -v ss >/dev/null 2>&1; then
  listener="$(ss -ltnp 2>/dev/null | grep -E ":${PORT}\\b" | head -n 1 || true)"
  if [ -n "$listener" ]; then
    echo "Port ${PORT}: listening"
  else
    echo "Port ${PORT}: not listening"
  fi
fi

if command -v curl >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null; then
  echo "Health: OK"
else
  echo "Health: failed"
fi

echo
echo "Last backend errors:"
tail -n 40 "$RUNTIME/backend.err.log" 2>/dev/null || echo "No backend error log yet."
