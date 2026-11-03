#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"
RUNTIME="$ROOT/runtime"

APP_PORT="${APP_PORT:-4000}"
DB_NAME="${TMS_DB_NAME:-tms_db}"
DB_USER="${TMS_DB_USER:-tms_user}"
DB_PASSWORD="${TMS_DB_PASSWORD:-tms_password}"
DB_HOST="${TMS_DB_HOST:-127.0.0.1}"
DB_PORT="${TMS_DB_PORT:-5432}"

mkdir -p "$RUNTIME"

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
    warn "apt-get not found. Install Node.js 18+, npm, PostgreSQL, curl, and git manually, then rerun this script."
    return
  fi

  say "Installing base packages with apt"
  run_sudo apt-get update
  run_sudo apt-get install -y ca-certificates curl gnupg git postgresql postgresql-contrib

  local node_major="0"
  if need_command node; then
    node_major="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
  fi

  if [ "$node_major" -lt 18 ]; then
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

write_env_files() {
  say "Writing production env files"
  local ip_address
  ip_address="$(hostname -I 2>/dev/null | awk '{print $1}')"
  if [ -z "$ip_address" ]; then
    ip_address="127.0.0.1"
  fi

  local jwt_secret
  if need_command openssl; then
    jwt_secret="$(openssl rand -hex 32)"
  else
    jwt_secret="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  fi

  cat > "$BACKEND/.env" <<EOF_ENV
NODE_ENV=production
PORT=${APP_PORT}
DATABASE_URL=postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}
DATABASE_SSL=false
JWT_SECRET=${jwt_secret}
JWT_EXPIRES_IN=8h
CLIENT_ORIGIN=http://localhost:${APP_PORT},http://127.0.0.1:${APP_PORT},http://${ip_address}:${APP_PORT}
SERVE_FRONTEND=true
FRONTEND_DIST=../frontend/dist
WHEELSEYE_PORTAL_URL=https://wheelseye.com/portal/
WHEELSEYE_API_BASE_URL=
WHEELSEYE_API_TOKEN=
EOF_ENV

  cat > "$FRONTEND/.env" <<'EOF_ENV'
VITE_API_URL=
EOF_ENV

  chmod 600 "$BACKEND/.env" || true
}

install_node_modules() {
  say "Installing backend packages"
  (cd "$BACKEND" && npm ci --omit=dev)

  say "Installing frontend packages"
  (cd "$FRONTEND" && npm ci)
}

setup_database_schema() {
  say "Applying database schema and seed"
  (cd "$BACKEND" && npm run db:setup)
}

build_frontend() {
  say "Building frontend for low-RAM hosted mode"
  (cd "$FRONTEND" && NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1024}" npm run build)
}

start_app() {
  say "Starting hosted app"
  "$ROOT/scripts/start-hosted.sh"
}

smoke_test() {
  say "Smoke testing app"
  sleep 3
  if ! curl -fsS "http://127.0.0.1:${APP_PORT}/health" >/dev/null; then
    warn "Health check failed. Last backend error log:"
    tail -n 80 "$RUNTIME/backend.err.log" 2>/dev/null || true
    fail "Backend did not pass health check."
  fi

  local ip_address
  ip_address="$(hostname -I 2>/dev/null | awk '{print $1}')"
  if [ -z "$ip_address" ]; then
    ip_address="127.0.0.1"
  fi

  printf '\n\033[1;32mCoal TMS is ready.\033[0m\n'
  printf 'Local:   http://127.0.0.1:%s\n' "$APP_PORT"
  printf 'Network: http://%s:%s\n' "$ip_address" "$APP_PORT"
  printf '\nLogin: admin@coal-tms.local. First-run password is printed above in database setup.\n'
  printf 'Forgot it? Run: cd %s && npm run admin:password\n' "$BACKEND"
  printf 'Logs:  %s/backend.out.log and %s/backend.err.log\n' "$RUNTIME" "$RUNTIME"
}

main() {
  say "Coal TMS one-shot Linux hosted setup"
  install_apt_prereqs

  need_command node || fail "Node.js is missing"
  need_command npm || fail "npm is missing"
  need_command psql || fail "psql is missing"

  local node_major
  node_major="$(node -p "Number(process.versions.node.split('.')[0])")"
  if [ "$node_major" -lt 18 ]; then
    fail "Node.js 18+ is required. Current: $(node --version)"
  fi

  start_postgres
  ensure_database
  write_env_files
  install_node_modules
  setup_database_schema
  build_frontend
  start_app
  smoke_test
}

main "$@"
