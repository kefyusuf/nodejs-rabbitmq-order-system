#!/bin/sh
set -e

# Only the dedicated migrate service sets MIGRATE_ON_BOOT=true (see
# Dockerfile.migrate); long-running services must not race migrations.
if [ "${MIGRATE_ON_BOOT:-false}" = "true" ]; then
  echo "Running database migrations..."
  npx prisma migrate deploy
fi

exec "$@"
