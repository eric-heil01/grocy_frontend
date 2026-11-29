# Phase 8B — Opt-in Outbound TRMNL Webhook Publisher

Pantrybox includes a lightweight, one-shot Python publisher (`backend/app/trmnl_publisher.py`) that pushes a read-only, privacy-filtered household dashboard snapshot to a TRMNL Private Plugin webhook when explicitly enabled.

> **Disabled by default.** Nothing in this repository sends requests to TRMNL unless you explicitly set `TRMNL_PUBLISH_ENABLED=true`, configure a valid HTTPS TRMNL webhook URL in your private `.env`, and run or enable the publisher on your Ubuntu server.

## How the publisher works

Each invocation of `python -m app.trmnl_publisher` performs one bounded attempt and exits:

1. **Fail-closed authorization & config validation:** checks `TRMNL_PUBLISH_ENABLED` (must be `true`), `TRMNL_WEBHOOK_URL` (must be `https://trmnl.com/api/custom_plugins/<id>` or `https://usetrmnl.com/api/custom_plugins/<id>`, no query string, fragment, credentials, or custom port), `TRMNL_TIMEOUT_SECONDS` (1–60s, default 10s), `HOUSEHOLD_TIMEZONE`, and Grocy dashboard configuration (`GROCY_URL`, `GROCY_API_KEY`, optional `GROCY_SHOPPING_LIST_ID` and `GROCY_DINNER_SECTION_ID`).
2. **Fresh read-only snapshot capture:** captures the current instant in `HOUSEHOLD_TIMEZONE` and calls the existing `app.dashboard.build_dashboard` through a read-only wrapper (`ReadOnlyGrocyClient` allows `GET` only). No dashboard business logic is duplicated and Grocy is never modified.
3. **Phase 8A1 projection & validation:** runs `project_trmnl` and `serialize_trmnl_projection` (schema v1). Free-text dinner notes are replaced with `Dinner note (hidden)`, text is normalized/truncated, only allowlisted fields are included, and the 2 KiB payload budget is enforced. `updated_at` records the actual Grocy capture instant, never a retransmitted timestamp.
4. **All-unavailable safeguard:** if *every* dashboard section (`tonight`, all 3 `upcoming` days, `groceries`, and `low_stock`) is `unavailable`, the publisher **skips transmission** and exits nonzero so TRMNL retains the last good snapshot instead of overwriting the display with an all-unavailable screen. Partial availability (some sections available, others unavailable) is published normally with accurate per-section states.
5. **Outbound HTTPS POST:** wraps the validated projection in TRMNL's documented JSON envelope `{"merge_variables": <projection>}` (using TRMNL's default **replace** strategy, never `deep_merge` or `stream`) and sends a single HTTPS `POST` with redirects disabled and no uncontrolled retries.
6. **Sanitized reporting:** prints one compact JSON diagnostic record containing only safe metadata and exits with a structured status code.

## Why no public Pantrybox endpoint is required

TRMNL's **Webhook** Private Plugin strategy accepts outbound HTTPS `POST` requests pushed from your home network directly to TRMNL. Because Pantrybox pushes the small projected summary outward:

- **Grocy stays private** on your local network or Docker network.
- **Pantrybox stays private** (bound to loopback/LAN, with no TRMNL route registered in FastAPI).
- No port forwarding, reverse proxy exposure, dynamic DNS, or inbound authentication to your home server is needed.

## Configuration variables (disabled by default)

Configure these in `.env` (for Docker Compose) or `.env.local` (for native development). Keep `.env` private (`chmod 600 .env`) and never commit real credentials or webhook URLs.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TRMNL_PUBLISH_ENABLED` | `false` | Explicit opt-in switch. Only `true` enables live outbound publishing; absent, blank, or `false` disables publishing and fails closed. |
| `TRMNL_WEBHOOK_URL` | *(blank)* | Secret TRMNL Private Plugin webhook URL (`https://trmnl.com/api/custom_plugins/<uuid>` or `https://usetrmnl.com/api/custom_plugins/<uuid>`). Required when enabled. |
| `TRMNL_TIMEOUT_SECONDS` | `10` | Per-request HTTP timeout in seconds (`1` to `60`) for Grocy reads and the TRMNL POST. |

The publisher also uses the existing backend dashboard variables: `GROCY_URL`, `GROCY_API_KEY`, `HOUSEHOLD_TIMEZONE`, `GROCY_SHOPPING_LIST_ID`, and `GROCY_DINNER_SECTION_ID`.

## Safe synthetic dry runs (zero outbound traffic)

You can validate the publisher and inspect its sanitized diagnostics using built-in synthetic dashboards (`normal`, `empty`, `partial`, `unavailable`) without any Grocy credentials or TRMNL network traffic. `--synthetic` is rejected unless paired with `--dry-run`.

Native Python (from `backend/`):

```powershell
.venv/Scripts/python -m app.trmnl_publisher --dry-run --synthetic normal
.venv/Scripts/python -m app.trmnl_publisher --dry-run --synthetic partial
.venv/Scripts/python -m app.trmnl_publisher --dry-run --synthetic unavailable
```

On Linux/macOS use `.venv/bin/python`.

Inside the existing API Docker image (from the repository root):

```sh
docker compose run --rm --no-deps -T api python -m app.trmnl_publisher --dry-run --synthetic normal
```

Example sanitized output:

```json
{"all_sections_unavailable": false, "config_valid": true, "dry_run": true, "http_status": null, "outcome": "dry_run", "payload_bytes": 491, "publish_enabled": false, "reason": "Dry run succeeded; live publishing is disabled by configuration.", "schema_version": 1, "snapshot_source": "synthetic:normal", "webhook_configured": false, "would_publish": false, "wrapper_bytes": 511}
```

You can also run `--dry-run` without `--synthetic` against a **disposable local/test Grocy** instance to verify Grocy connectivity, timezone, shopping list scope, dinner section, and payload size while still guaranteeing **zero outbound requests to TRMNL**.

## Manual TRMNL account setup (performed later when ready)

Do not perform these steps until you are ready to connect your TRMNL account:

1. Sign in to [trmnl.com](https://trmnl.com/) and create a new **Private Plugin** named **Pantrybox** using the **Webhook** strategy.
2. Import `trmnl/src/full.liquid` and `trmnl/src/settings.yml` (or paste `trmnl/src/full.liquid` into the **Full** markup editor and match `framework_version: 3.4.0`, `refresh_interval: 60`, `no_screen_padding: no`, `dark_mode: no`).
3. Copy the generated Private Plugin **Webhook URL** (`https://trmnl.com/api/custom_plugins/<uuid>`).
4. Add the plugin to your TRMNL playlist and adjust plugin/device refresh intervals as desired in the TRMNL UI.
5. On the Ubuntu server, add `TRMNL_WEBHOOK_URL=<copied-url>` and `TRMNL_PUBLISH_ENABLED=true` to the private `.env` file (`chmod 600 .env`) only when ready to enable publishing.

## Hourly scheduling with Ubuntu systemd (templates only — not installed)

Templates are prepared in [`deploy/systemd/`](../deploy/systemd/):

- [`deploy/systemd/run-trmnl-publisher.sh`](../deploy/systemd/run-trmnl-publisher.sh) — POSIX `sh` wrapper that validates `PANTRYBOX_REPO_DIR` and `PANTRYBOX_COMPOSE_FILES`, resolves absolute Compose file paths against `PANTRYBOX_REPO_DIR` regardless of the initial working directory (systemd defaults to `/`), and supports `--verify-config` and `--dry-run` non-production checks.
- [`deploy/systemd/pantrybox-trmnl-publish.service`](../deploy/systemd/pantrybox-trmnl-publish.service) — `Type=oneshot` service that invokes `run-trmnl-publisher.sh` under `flock -n` overlap protection (`TimeoutStartSec=90`, `Restart=no`), running a single short-lived API container (`docker compose ... run --rm --no-deps -T api python -m app.trmnl_publisher`).
- [`deploy/systemd/pantrybox-trmnl-publish.timer`](../deploy/systemd/pantrybox-trmnl-publish.timer) — triggers hourly (`OnCalendar=hourly`, `RandomizedDelaySec=120`, `Persistent=false`).
- [`deploy/systemd/pantrybox-trmnl-publish.env.example`](../deploy/systemd/pantrybox-trmnl-publish.env.example) — optional non-secret path/Compose override file (`/etc/pantrybox/trmnl-publish.env`).

No new always-running container, polling daemon, or database is introduced.

### Non-production path & Compose verification (safe from any working directory)

Before installing or enabling systemd units, verify that the wrapper resolves `compose.yaml` (and optionally `compose.grocy-network.yaml`) from an unrelated working directory such as `/tmp` without starting any container, contacting Grocy, or transmitting to TRMNL:

```sh
# Using a disposable .env copied from .env.docker.example in a non-production checkout:
(
  cd /tmp
  PANTRYBOX_REPO_DIR=/path/to/grocy_frontend \
  PANTRYBOX_COMPOSE_FILES="compose.yaml" \
    /bin/sh -eu /path/to/grocy_frontend/deploy/systemd/run-trmnl-publisher.sh \
      --verify-config --env-file /path/to/grocy_frontend/.env.docker.example

  GROCY_DOCKER_NETWORK=ci-validation-only \
  PANTRYBOX_REPO_DIR=/path/to/grocy_frontend \
  PANTRYBOX_COMPOSE_FILES="compose.yaml compose.grocy-network.yaml" \
    /bin/sh -eu /path/to/grocy_frontend/deploy/systemd/run-trmnl-publisher.sh \
      --verify-config --env-file /path/to/grocy_frontend/.env.docker.example
)
```

You can also run a synthetic container dry run through the exact same wrapper (`--dry-run --synthetic normal`), which performs zero Grocy or TRMNL requests.

### Installation (after authorization)

Run on the Ubuntu server once Pantrybox is deployed and tested:

```sh
# 1. Create the optional non-secret path/Compose override file
sudo install -d -m 755 /etc/pantrybox
sudo cp deploy/systemd/pantrybox-trmnl-publish.env.example /etc/pantrybox/trmnl-publish.env
sudo nano /etc/pantrybox/trmnl-publish.env
# Set PANTRYBOX_REPO_DIR to your actual absolute checkout path.
# If using Option B (shared Grocy Docker network), set:
#   PANTRYBOX_COMPOSE_FILES=compose.yaml compose.grocy-network.yaml

# 2. Install the unit templates
sudo cp deploy/systemd/pantrybox-trmnl-publish.service /etc/systemd/system/
sudo cp deploy/systemd/pantrybox-trmnl-publish.timer /etc/systemd/system/

# 3. Replace REPLACE_WITH_SERVICE_USER with the non-root Ubuntu user in the docker group
sudo nano /etc/systemd/system/pantrybox-trmnl-publish.service

# 4. Reload systemd and verify unit syntax before enabling
sudo systemctl daemon-reload
sudo systemd-analyze verify /etc/systemd/system/pantrybox-trmnl-publish.service /etc/systemd/system/pantrybox-trmnl-publish.timer

# 5. Verify path/Compose resolution from /tmp, run a synthetic dry run, then enable the hourly timer
sudo systemctl enable --now pantrybox-trmnl-publish.timer
```

### Start, stop, disable, and kill switch

```sh
# Check timer schedule and next trigger
systemctl list-timers pantrybox-trmnl-publish.timer
systemctl status pantrybox-trmnl-publish.timer pantrybox-trmnl-publish.service

# Trigger one immediate attempt manually
sudo systemctl start pantrybox-trmnl-publish.service

# Pause or permanently disable scheduled publishing
sudo systemctl stop pantrybox-trmnl-publish.timer
sudo systemctl disable pantrybox-trmnl-publish.timer
```

**Immediate kill switch:** set `TRMNL_PUBLISH_ENABLED=false` in `.env`. Even if the timer fires or the command is invoked manually, the publisher fails closed without reading Grocy or contacting TRMNL.

### Inspecting sanitized logs and troubleshooting

```sh
journalctl -u pantrybox-trmnl-publish.service -n 50 --no-pager
```

Each run writes one compact JSON line containing `outcome`, `config_valid`, `publish_enabled`, `webhook_configured`, `schema_version`, `payload_bytes`, `wrapper_bytes`, `all_sections_unavailable`, `http_status`, and a static sanitized `reason`. Logs never include webhook URLs, API keys, raw upstream responses, dinner names, grocery items, or household notes.

| Exit code | Typical `outcome` values | Meaning and next check |
| --- | --- | --- |
| `0` | `published`, `dry_run` | Snapshot published (HTTP 2xx) or dry run completed cleanly. |
| `2` | `disabled`, `config_error` | Publishing disabled (`TRMNL_PUBLISH_ENABLED` ≠ `true`) or invalid/missing webhook, timezone, or Grocy config. |
| `3` | `snapshot_error` | Projection validation or 2 KiB / 5 KiB payload size check failed. |
| `4` | `skipped_unavailable` | All dashboard sections were unavailable (likely Grocy unreachable); webhook was skipped to preserve the previous TRMNL snapshot. |
| `5` | `rate_limited`, `http_error`, `timeout`, `network_error`, `unexpected_response` | TRMNL HTTP delivery failed (e.g. HTTP 429/4xx/5xx, redirect, timeout, TLS/network error, or non-JSON HTML proxy response). No automatic retry occurred; next attempt happens at the next hourly timer tick. |

## How the three refresh mechanisms interact

1. **Publisher frequency (Ubuntu `systemd` timer, hourly):** reads Grocy and updates TRMNL's stored `merge_variables` (and the footer's `Updated …` capture timestamp).
2. **Plugin refresh interval (TRMNL Private Plugin `refresh_interval`, initially `60` minutes in `trmnl/src/settings.yml`, freely editable in TRMNL):** controls how often TRMNL's servers re-render the e-ink bitmap from the stored `merge_variables`.
3. **Device / playlist check-in frequency (TRMNL device & playlist settings):** controls how often the physical Original TRMNL wakes up to fetch and display the latest rendered bitmap.

TRMNL's standard webhook rate limit is 12 requests/hour (30/hour on TRMNL+); hourly publishing stays well below that limit.

## Remaining Phase 8C steps (physical-device verification)

The following items remain deferred to Phase 8C after manual TRMNL setup and Ubuntu deployment:

- Confirm the Private Plugin imports cleanly and renders identically in TRMNL's hosted Liquid engine (`framework_version: 3.4.0`).
- Verify real-world appearance on the physical **Original TRMNL (800 × 480)** e-ink display: contrast, 1-bit/2-bit dithering (especially the title bar), ghosting across refreshes, and legibility at normal kitchen viewing distance.
- Observe live hourly publishing end to end with real household data: verify `updated_at` household timezone formatting, DST behavior, hidden dinner notes, partial-availability recovery, and sleep-schedule / playlist check-in timing.
- Confirm journald log rotation and failure alerting behavior on the Ubuntu server.
