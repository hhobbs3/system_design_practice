#!/bin/sh
# Clone the primary once, then keep streaming WAL. A later start uses the
# volume already in PGDATA, including after the promotion drill removes
# standby.signal and this server is itself a primary.
set -eu

PGDATA="${PGDATA:-/var/lib/postgresql/data}"
PRIMARY_HOST="${PRIMARY_HOST:-postgres-primary}"
DIRECTORY_PASSWORD="${DIRECTORY_PASSWORD:-directory}"
REPLICATOR_USER="${REPLICATOR_USER:-replicator}"
REPLICATOR_PASSWORD="${REPLICATOR_PASSWORD:-replicator}"
SLOT_NAME="${SLOT_NAME:-replica_slot}"

mkdir -p "$PGDATA"
chown postgres:postgres "$PGDATA"
chmod 700 "$PGDATA"

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "waiting for the primary to accept TCP connections"
  until PGPASSWORD="$DIRECTORY_PASSWORD" psql -h "$PRIMARY_HOST" -U directory -d directory -tAc "SELECT 1" >/dev/null 2>&1; do
    sleep 1
  done

  echo "cloning the primary"
  find "$PGDATA" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  # -C creates the replication slot. A wiped replica volume leaves the slot
  # on the primary, so the second attempt reuses it.
  if ! su-exec postgres env PGPASSWORD="$REPLICATOR_PASSWORD" pg_basebackup \
    -h "$PRIMARY_HOST" \
    -U "$REPLICATOR_USER" \
    -D "$PGDATA" \
    -Fp -Xs -P -R -c fast \
    -C -S "$SLOT_NAME"
  then
    echo "replication slot already exists; cloning with it"
    find "$PGDATA" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    su-exec postgres env PGPASSWORD="$REPLICATOR_PASSWORD" pg_basebackup \
      -h "$PRIMARY_HOST" \
      -U "$REPLICATOR_USER" \
      -D "$PGDATA" \
      -Fp -Xs -P -R -c fast \
      -S "$SLOT_NAME"
  fi

  # Visible in pg_stat_replication.application_name on the primary.
  sed -i "s/primary_conninfo = '/primary_conninfo = 'application_name=postgres-replica /" "$PGDATA/postgresql.auto.conf"
else
  echo "replica data directory already present"
fi

echo "starting postgres"
exec su-exec postgres postgres \
  -c 'listen_addresses=*' \
  -c hot_standby=on \
  -c hot_standby_feedback=on
