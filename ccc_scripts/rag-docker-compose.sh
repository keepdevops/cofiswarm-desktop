#!/usr/bin/env bash
# pgvector stack wrapper — the RAG store's only supported lifecycle entrypoint.
#
# ccc_inf/orchestration/lifecycle/full.py shells out to `up` then `wait` during
# `brewctl up`, and to `down` during `brewctl down --full`. The sidecar on :8001
# connects to this container at startup and dies if it is not reachable, so a
# silent no-op here surfaces later as an opaque "sidecar never bound :8001".
# Every failure path below therefore prints why and exits non-zero.
#
# Subcommands: up · down · restart · logs · status · wait · psql · nuke
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 1
COMPOSE_FILE="$REPO/ccc_docker/pgvector/docker-compose.yml"

# Pinned to match ccc_docker/pgvector/docker-compose.yml. Overridable for a
# side-by-side store, but the compose file is the source of truth — change both.
PROJECT="${RAG_PG_PROJECT:-matrix-rag}"
CONTAINER="${RAG_PG_CONTAINER:-matrix-pgvector}"
PGUSER_="${RAG_PG_USER:-matrix}"
PGDB="${RAG_PG_DB:-matrix_rag}"
WAIT_SECS="${RAG_PG_WAIT_SECS:-90}"

# $1 is the message, $2 the optional exit code — "$*" would print the code as
# part of the message.
die() { echo "FATAL: $1" >&2; exit "${2:-1}"; }

# `docker compose` (v2+ plugin) vs the legacy standalone `docker-compose`.
# Resolved once into an array so quoting survives the two-word form.
COMPOSE=()
resolve_compose() {
    command -v docker >/dev/null 2>&1 || \
        die "docker not found on PATH — install Docker to run the pgvector store" 2
    # The remedy differs per OS, so name the right one rather than the Linux
    # one everywhere — there is no docker group on macOS.
    if ! docker info >/dev/null 2>&1; then
        case "$(uname -s)" in
            Darwin) die "docker daemon unreachable — start Docker Desktop" 2 ;;
            *)      die "docker daemon unreachable — is the engine running, and is $USER in the docker group?" 2 ;;
        esac
    fi
    [ -f "$COMPOSE_FILE" ] || die "compose file missing at $COMPOSE_FILE" 2

    if docker compose version >/dev/null 2>&1; then
        COMPOSE=(docker compose)
    elif command -v docker-compose >/dev/null 2>&1; then
        COMPOSE=(docker-compose)
    else
        die "neither 'docker compose' nor 'docker-compose' is available" 2
    fi
    # -p pins the project name so the data volume keeps a stable identity no
    # matter which directory the caller invoked us from.
    COMPOSE+=(-f "$COMPOSE_FILE" -p "$PROJECT")
}

# True while the container exists AND is running — `docker ps` alone would miss
# an exited container, which is a different problem than a missing one.
is_running() {
    [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" = "true" ]
}

cmd_up() {
    resolve_compose
    if is_running; then
        echo "pgvector already running (container=$CONTAINER)"
        return 0
    fi
    # The store moved from the Debian pgvector image to an Alpine build on a new
    # volume. Starting it over an un-migrated old volume would silently bring
    # RAG up empty, so refuse and name the migration (which sets the bypass).
    if [ "${RAG_PG_MIGRATING:-0}" != "1" ] \
       && docker volume inspect "${PROJECT}_pgvector_data" >/dev/null 2>&1 \
       && ! docker volume inspect "${PROJECT}_pgvector_data_alpine" >/dev/null 2>&1; then
        die "the RAG store is still on the old volume ${PROJECT}_pgvector_data — migrate it first: bash $REPO/ccc_scripts/pgvector-migrate.sh (stack down)" 2
    fi
    # First run builds the image from ccc_docker/pgvector/Dockerfile (a minute
    # or two) and seeds the DB from ccc_inf/orchestration/rag/migrations via
    # /docker-entrypoint-initdb.d, so the port can take a while. Not a hang.
    echo "  compose up -d (project=$PROJECT)"
    "${COMPOSE[@]}" up -d || die "compose up failed — see the output above"
    echo "  container=$CONTAINER started"
}

cmd_down() {
    resolve_compose
    echo "  compose down (project=$PROJECT, volume preserved)"
    "${COMPOSE[@]}" down || die "compose down failed — see the output above"
}

cmd_restart() {
    cmd_down
    cmd_up
}

cmd_logs() {
    resolve_compose
    "${COMPOSE[@]}" logs "$@"
}

cmd_status() {
    resolve_compose
    "${COMPOSE[@]}" ps
    if is_running; then
        # Readiness is not the same as running: the initdb pass can still be
        # replaying migrations while the container is up.
        if docker exec "$CONTAINER" pg_isready -U "$PGUSER_" -d "$PGDB" >/dev/null 2>&1; then
            echo "pgvector: ready ($PGUSER_@$PGDB)"
        else
            echo "pgvector: running but NOT accepting connections yet"
            return 1
        fi
    else
        echo "pgvector: not running"
        return 1
    fi
}

# Blocks until postgres accepts connections. full.py calls this straight after
# `up`, and treats a non-zero exit as "pgvector did not become ready".
cmd_wait() {
    resolve_compose
    local deadline=$((SECONDS + WAIT_SECS))
    echo "  waiting up to ${WAIT_SECS}s for $PGUSER_@$PGDB ..."
    while [ "$SECONDS" -lt "$deadline" ]; do
        if is_running && \
           docker exec "$CONTAINER" pg_isready -U "$PGUSER_" -d "$PGDB" >/dev/null 2>&1; then
            echo "  pgvector ready"
            return 0
        fi
        sleep 1
    done
    # Name the log command rather than dumping it — the caller may be mid-launch.
    echo "FATAL: pgvector not ready after ${WAIT_SECS}s" >&2
    echo "  container running: $(is_running && echo yes || echo no)" >&2
    echo "  inspect with: bash ${BASH_SOURCE[0]} logs" >&2
    return 1
}

cmd_psql() {
    resolve_compose
    is_running || die "pgvector is not running — start it with: $0 up"
    # -t only when stdin is a TTY, so this stays pipeable from a script.
    if [ -t 0 ]; then
        docker exec -it "$CONTAINER" psql -U "$PGUSER_" -d "$PGDB" "$@"
    else
        docker exec -i "$CONTAINER" psql -U "$PGUSER_" -d "$PGDB" "$@"
    fi
}

# Destructive: drops the data volume, so every indexed chunk is gone and the
# next `up` replays the migrations into an empty DB. Confirm unless RAG_PG_FORCE=1.
cmd_nuke() {
    resolve_compose
    if [ "${RAG_PG_FORCE:-0}" != "1" ]; then
        echo "This DELETES the pgvector data volume for project '$PROJECT'."
        echo "Every indexed document must be re-ingested afterwards."
        read -r -p "Type 'nuke' to confirm: " reply
        [ "$reply" = "nuke" ] || { echo "Aborted — nothing was deleted."; return 1; }
    fi
    echo "  compose down -v (project=$PROJECT)"
    "${COMPOSE[@]}" down -v || die "compose down -v failed — the volume may still exist"
    echo "  pgvector volume removed"
}

usage() {
    cat <<EOF
usage: $(basename "${BASH_SOURCE[0]}") <command>

  up       Start the pgvector container (builds the image on first run)
  wait     Block until postgres accepts connections (${WAIT_SECS}s cap)
  status   Show compose state + readiness
  logs     Tail compose logs (extra args passed through, e.g. -f)
  psql     Open a psql shell on $PGDB
  restart  down then up
  down     Stop the container, keep the data volume
  nuke     Stop the container AND delete the data volume (destructive)

env: RAG_PG_PROJECT RAG_PG_CONTAINER RAG_PG_USER RAG_PG_DB RAG_PG_WAIT_SECS RAG_PG_FORCE
compose file: $COMPOSE_FILE
EOF
}

case "${1:-}" in
    up)      shift; cmd_up "$@" ;;
    down)    shift; cmd_down "$@" ;;
    restart) shift; cmd_restart "$@" ;;
    logs)    shift; cmd_logs "$@" ;;
    status)  shift; cmd_status "$@" ;;
    wait)    shift; cmd_wait "$@" ;;
    psql)    shift; cmd_psql "$@" ;;
    nuke)    shift; cmd_nuke "$@" ;;
    -h|--help|help) usage ;;
    "")      usage; exit 1 ;;
    *)       echo "unknown command: $1" >&2; usage >&2; exit 1 ;;
esac
