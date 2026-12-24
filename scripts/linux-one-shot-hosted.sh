#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND="$ROOT/backend"

APP_PORT="${APP_PORT:-4000}"
DB_NAME="${TMS_DB_NAME:-tms_db}"
DB_USER="${TMS_DB_USER:-tms_user}"
DB_PASSWORD="${TMS_DB_PASSWORD:-}"
DB_HOST="${TMS_DB_HOST:-127.0.0.1}"
DB_PORT="${TMS_DB_PORT:-5432}"


say() {
  printf '\n\033[1;32m==>\033[0m %s\n' "$1"
}

warn() {
  printf '\n\033[1;33mWARN:\033[0m %s\n' "$1"
}

fail() {
  printf '\n\033[1;31mERROR:\033[0m %s\n' "$1" >&2
  exit 1
}

sql_quote() {
  printf "%s" "$1" | sed "s/'/''/g"
}

need_command() {
  command -v "$1" >/dev/null 2>&1
}

run_sudo() {
  if [ "${1:-}" = "-u" ]; then
    local target_user="$2"
    shift 2
    if need_command sudo; then
      sudo -u "$target_user" "$@"
    elif need_command runuser; then
      runuser -u "$target_user" -- "$@"
    else
      fail "Need sudo or runuser to execute commands as ${target_user}"
    fi
    return
  fi

  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif need_command sudo; then
    sudo "$@"
  else
    fail "This step needs admin rights. Install sudo or run the script as root."
  fi
}

install_apt_prereqs() {
  if ! need_command apt-get; then
    warn "apt-get not found. Install Node.js 20+, npm, PostgreSQL, curl, and git manually, then rerun this script."
    return
  fi

  say "Installing base packages with apt"
  run_sudo apt-get update
  run_sudo apt-get install -y ca-certificates curl gnupg git postgresql postgresql-contrib

  local node_major="0"
  if need_command node; then
    node_major="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
  fi

  if [ "$node_major" -lt 20 ]; then
    say "Installing Node.js 20 LTS"
    curl -fsSL https://deb.nodesource.com/setup_20.x | run_sudo bash -
    run_sudo apt-get install -y nodejs
  fi
}

start_postgres() {
  say "Starting PostgreSQL"
  if need_command systemctl; then
    run_sudo systemctl enable --now postgresql || true
  fi
  if need_command service; then
    run_sudo service postgresql start || true
  fi

  if ! run_sudo -u postgres psql -c 'SELECT 1;' >/dev/null 2>&1; then
    fail "PostgreSQL is installed but not reachable as postgres user. Check: sudo service postgresql status"
  fi
}

ensure_database() {
  say "Creating/updating PostgreSQL database and user"
  local role_exists
  role_exists="$(run_sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'" || true)"
  if [ "$role_exists" != "1" ]; then
    run_sudo -u postgres psql -c "CREATE ROLE ${DB_USER} WITH LOGIN PASSWORD '$(sql_quote "$DB_PASSWORD")';"
  else
    run_sudo -u postgres psql -c "ALTER ROLE ${DB_USER} WITH LOGIN PASSWORD '$(sql_quote "$DB_PASSWORD")';"
  fi

  local db_exists
  db_exists="$(run_sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" || true)"
  if [ "$db_exists" != "1" ]; then
    run_sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
  fi

  run_sudo -u postgres psql -d "$DB_NAME" -c "GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};" >/dev/null
}

write_env_file() {
  local url="postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}"
  if [ -f "$BACKEND/.env" ]; then
    # It holds other settings by now. Only the example database address is replaced.
    say "Pointing backend/.env at the new database. The old file is kept as backend/.env.before"
    cp -p "$BACKEND/.env" "$BACKEND/.env.before"
    sed -i "s#^DATABASE_URL=.*#DATABASE_URL=${url}#" "$BACKEND/.env"
  else
    say "Writing backend/.env"
    sed "s#^DATABASE_URL=.*#DATABASE_URL=${url}#; s#^PORT=.*#PORT=${APP_PORT}#; s#^NODE_ENV=.*#NODE_ENV=production#; s#^SERVE_FRONTEND=.*#SERVE_FRONTEND=true#" "$BACKEND/.env.example" > "$BACKEND/.env"
  fi
  chmod 600 "$BACKEND/.env"
}

main() {
  say "Coal TMS one-shot Linux hosted setup"
  install_apt_prereqs

  need_command node || fail "Node.js is missing"
  need_command npm || fail "npm is missing"
  need_command psql || fail "psql is missing"

  local node_major
  node_major="$(node -p "Number(process.versions.node.split('.')[0])")"
  if [ "$node_major" -lt 20 ]; then
    fail "Node.js 20+ is required. Current: $(node --version)"
  fi

  start_postgres
  local current=""
  [ -f "$BACKEND/.env" ] && current="$(grep '^DATABASE_URL=' "$BACKEND/.env" | head -1 | cut -d= -f2-)"
  if [ -n "$current" ] && psql "$current" -tAc 'SELECT 1' >/dev/null 2>&1; then
    say "Keeping the database and settings already in backend/.env"
  elif [ -n "$current" ] && [ "DATABASE_URL=$current" != "$(grep '^DATABASE_URL=' "$BACKEND/.env.example")" ]; then
    fail "The database in backend/.env does not answer. Start it, or correct DATABASE_URL, then run this again. Nothing was changed."
  else
    if [ -z "$DB_PASSWORD" ]; then
      DB_PASSWORD="$(node -e "console.log(require('crypto').randomBytes(18).toString('hex'))")"
    fi
    case "$DB_PASSWORD" in *[!A-Za-z0-9_-]*) fail "Use only letters, numbers, - and _ in TMS_DB_PASSWORD" ;; esac
    ensure_database
    write_env_file
  fi
  node "$ROOT/scripts/app.mjs" start
}

main "$@"
