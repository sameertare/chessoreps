#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$ROOT_DIR/.tools/node/bin:$ROOT_DIR/.tools/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"

echo "1/3 Starting PostgreSQL 17 (pgvector) and Redis..."
docker compose -f "$ROOT_DIR/docker-compose.yml" up -d

echo "Waiting for PostgreSQL to be ready..."
until docker exec chessopreps-postgres pg_isready -U chessopreps -d chessopreps >/dev/null 2>&1; do
  sleep 1
done

echo "2/3 Starting FastAPI backend on http://localhost:8000 ..."
(
  cd "$ROOT_DIR/apps/api"
  exec "$ROOT_DIR/apps/api/.venv/bin/uvicorn" app.main:app --reload --port 8000
) &
API_PID=$!

echo "3/3 Starting Next.js frontend on http://localhost:3000 ..."
(
  cd "$ROOT_DIR/apps/web"
  exec npm run dev
) &
WEB_PID=$!

cleanup() {
  echo ""
  echo "Stopping API and Web servers..."
  kill "$API_PID" "$WEB_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "ChessOpreps is starting up:"
echo "  Frontend: http://localhost:3000"
echo "  API docs: http://localhost:8000/docs"
echo "Press Ctrl+C to stop API and Web servers (Docker containers stay running)."

wait
