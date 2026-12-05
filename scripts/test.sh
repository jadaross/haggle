#!/usr/bin/env bash
# Run both test suites. Usage: scripts/test.sh
# Backend DB tests need TEST_DATABASE_URL; if it's unset and a local Postgres
# has a `haggle_test` database, that one is used.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"

echo "== extension (vitest) =="
(cd "$root/extension" && { [ -d node_modules ] || npm ci --silent; } && npx vitest run)

echo "== backend (pytest) =="
if [ -z "${TEST_DATABASE_URL:-}" ] && command -v psql >/dev/null && psql -lqt 2>/dev/null | cut -d'|' -f1 | grep -qw haggle_test; then
  export TEST_DATABASE_URL="postgresql+asyncpg://localhost/haggle_test"
fi
py="$root/backend/.venv/bin/python"; [ -x "$py" ] || py=python3
(cd "$root/backend" && "$py" -m pytest -q)
