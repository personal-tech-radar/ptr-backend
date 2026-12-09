#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

docker compose -p ptr-e2e -f docker-compose.test.yml up -d --wait postgres redis mock-mail

export E2E_DB_TARGET=ptr-e2e
export DB_HOST=127.0.0.1
export DB_PORT=55432
export DB_USER=postgres
export DB_PASSWORD=postgres
export DB_NAME=ptr
export REDIS_HOST=127.0.0.1
export REDIS_PORT=56379
export RESEND_BASE_URL=http://127.0.0.1:3400
export RESEND_API_KEY=local-test-placeholder
export DIGEST_FROM_EMAIL=digest@example.test

# Keep the destructive migration gate behind the same explicit target checks as Jest. The
# wrapper owns only the disposable ptr-e2e database and never accepts caller-supplied targets.
if [ "$E2E_DB_TARGET" != "ptr-e2e" ] || [ "$DB_HOST" != "127.0.0.1" ] || [ "$DB_PORT" != "55432" ] || [ "$DB_NAME" != "ptr" ]; then
  echo 'Refusing isolated E2E setup: unsafe database target.' >&2
  exit 1
fi

# The migration chain contains a local-only reset migration. On a fresh disposable database
# it must be explicitly enabled; on an already migrated database TypeORM has no reset work to
# repeat. This command runs before Jest so a fresh ptr-e2e database is self-contained.
PTR_ALLOW_FULL_DATA_RESET=yes npm run migration:run

exec npx jest --config ./test/jest-e2e.json --runInBand "$@"
