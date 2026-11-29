#!/bin/sh
# One-shot wrapper for Pantrybox's systemd TRMNL webhook publisher (Phase 8B).
#
# Resolves Docker Compose files against PANTRYBOX_REPO_DIR regardless of the
# process's initial working directory (systemd defaults to /), validates the
# deployment paths before invoking Docker Compose, and supports non-production
# verification without starting containers or transmitting to TRMNL.
#
# Usage:
#   run-trmnl-publisher.sh                                  # normal one-shot run (systemd)
#   run-trmnl-publisher.sh --verify-config [--env-file P]   # non-production path & Compose check
#   run-trmnl-publisher.sh --dry-run [--synthetic SCENARIO] # synthetic container dry run
set -eu

MODE="publish"
VERIFY_ENV_FILE=""
SYNTHETIC_SCENARIO="normal"

while [ "$#" -gt 0 ]; do
    case "$1" in
        --verify-config)
            MODE="verify-config"
            shift
            ;;
        --dry-run)
            MODE="dry-run"
            shift
            ;;
        --env-file)
            if [ "$#" -lt 2 ]; then
                echo "Error: --env-file requires a path argument." >&2
                exit 2
            fi
            VERIFY_ENV_FILE="$2"
            shift 2
            ;;
        --synthetic)
            if [ "$#" -lt 2 ]; then
                echo "Error: --synthetic requires a scenario name." >&2
                exit 2
            fi
            SYNTHETIC_SCENARIO="$2"
            shift 2
            ;;
        *)
            echo "Error: unsupported argument." >&2
            exit 2
            ;;
    esac
done

REPO_DIR="${PANTRYBOX_REPO_DIR:-}"
COMPOSE_FILES="${PANTRYBOX_COMPOSE_FILES:-compose.yaml}"
DOCKER_CMD="${PANTRYBOX_DOCKER_BIN:-}"

if [ -z "$DOCKER_CMD" ]; then
    if [ -x /usr/bin/docker ]; then
        DOCKER_CMD="/usr/bin/docker"
    else
        DOCKER_CMD="docker"
    fi
fi

# Validate deployment repository directory.
if [ -z "$REPO_DIR" ]; then
    echo "Error: PANTRYBOX_REPO_DIR must be set to an absolute directory path." >&2
    exit 2
fi
case "$REPO_DIR" in
    /*) ;;
    *)
        echo "Error: PANTRYBOX_REPO_DIR must be an absolute path." >&2
        exit 2
        ;;
esac
if [ ! -d "$REPO_DIR" ]; then
    echo "Error: PANTRYBOX_REPO_DIR does not exist or is not a directory." >&2
    exit 2
fi

REPO_DIR="${REPO_DIR%/}"
if [ -z "$REPO_DIR" ]; then
    echo "Error: PANTRYBOX_REPO_DIR must not be the root directory." >&2
    exit 2
fi

if [ ! -f "${REPO_DIR}/compose.yaml" ]; then
    echo "Error: PANTRYBOX_REPO_DIR does not contain compose.yaml." >&2
    exit 2
fi

# Validate and resolve PANTRYBOX_COMPOSE_FILES against REPO_DIR into absolute -f args.
if [ -z "$COMPOSE_FILES" ]; then
    echo "Error: PANTRYBOX_COMPOSE_FILES must specify at least one Compose file." >&2
    exit 2
fi

set --
FILE_COUNT=0
for entry in $COMPOSE_FILES; do
    case "$entry" in
        -*)
            echo "Error: PANTRYBOX_COMPOSE_FILES entries must be file paths, not flags." >&2
            exit 2
            ;;
        ..|../*|*/..|*/../*)
            echo "Error: PANTRYBOX_COMPOSE_FILES must not contain parent-directory traversal." >&2
            exit 2
            ;;
        /*)
            resolved="$entry"
            ;;
        *)
            resolved="${REPO_DIR}/${entry}"
            ;;
    esac
    if [ ! -f "$resolved" ]; then
        echo "Error: Compose file not found: ${resolved}" >&2
        exit 2
    fi
    set -- "$@" -f "$resolved"
    FILE_COUNT=$((FILE_COUNT + 1))
done

if [ "$FILE_COUNT" -eq 0 ]; then
    echo "Error: PANTRYBOX_COMPOSE_FILES must specify at least one Compose file." >&2
    exit 2
fi

# Change into REPO_DIR in addition to passing --project-directory and explicit absolute -f paths
# so Compose configuration and relative paths resolve reliably from any initial working directory.
cd "$REPO_DIR"

if [ "$MODE" = "verify-config" ]; then
    if [ ! -f "${REPO_DIR}/.env" ]; then
        echo "Error: ${REPO_DIR}/.env is required by compose.yaml (for disposable checks, copy .env.docker.example to .env first)." >&2
        exit 2
    fi
    if [ -n "$VERIFY_ENV_FILE" ]; then
        if [ ! -f "$VERIFY_ENV_FILE" ]; then
            echo "Error: verification env file not found." >&2
            exit 2
        fi
        exec "$DOCKER_CMD" compose --project-directory "$REPO_DIR" --env-file "$VERIFY_ENV_FILE" "$@" config --no-env-resolution --quiet
    fi
    exec "$DOCKER_CMD" compose --project-directory "$REPO_DIR" "$@" config --no-env-resolution --quiet
fi

if [ ! -f "${REPO_DIR}/.env" ]; then
    echo "Error: ${REPO_DIR}/.env is required before running the publisher." >&2
    exit 2
fi

if [ "$MODE" = "dry-run" ]; then
    exec "$DOCKER_CMD" compose --project-directory "$REPO_DIR" "$@" run --rm --no-deps -T api python -m app.trmnl_publisher --dry-run --synthetic "$SYNTHETIC_SCENARIO"
fi

exec "$DOCKER_CMD" compose --project-directory "$REPO_DIR" "$@" run --rm --no-deps -T api python -m app.trmnl_publisher
