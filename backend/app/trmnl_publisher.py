"""Opt-in, one-shot outbound TRMNL webhook publisher (Phase 8B).

Reads a fresh household dashboard snapshot from Grocy using the existing
read-only app.dashboard.build_dashboard logic, projects and validates it via
app.trmnl_projection (schema v1), wraps it in TRMNL's documented
{"merge_variables": <projection>} envelope (default replace strategy), and
POSTs it over HTTPS only when explicitly enabled.

Safety invariants:
- Publishing is DISABLED by default (TRMNL_PUBLISH_ENABLED must be "true").
- Never writes to Grocy (enforced by a read-only client wrapper).
- Never sends household data to non-HTTPS or arbitrary URLs.
- Never follows HTTP redirects on outbound webhook requests.
- Never performs uncontrolled retries.
- Skips publishing if every dashboard section is unavailable so TRMNL keeps
  its last successful snapshot.
- Never logs secrets, webhook URLs, API keys, raw upstream bodies, or
  household item/meal names.
- Free-text dinner notes stay hidden unless TRMNL_INCLUDE_DINNER_NOTES is
  exactly "true" (Phase 9C). Missing or malformed values fail closed.
"""
import argparse
import asyncio
import json
import math
import os
import re
import sys
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Mapping
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from fastapi import HTTPException

from app.calendar_config import dinner_configuration
from app.dashboard import build_dashboard
from app.dependencies import grocy_config
from app.grocy_client import GrocyClient
from app.models import (
    Dashboard,
    Inventory,
    LowStockItem,
    Meal,
    MealDay,
    ShoppingItem,
    ShoppingList,
)
from app.trmnl_projection import (
    MAX_PAYLOAD_BYTES,
    TrmnlProjection,
    project_trmnl,
    serialize_trmnl_projection,
)

# Official TRMNL webhook hosts and path format:
#   https://trmnl.com/api/custom_plugins/<plugin-uuid>
#   https://usetrmnl.com/api/custom_plugins/<plugin-uuid>
ALLOWED_WEBHOOK_HOSTS = frozenset({"trmnl.com", "usetrmnl.com"})
WEBHOOK_PATH_RE = re.compile(r"^/api/custom_plugins/[A-Za-z0-9_-]{1,128}$")
DEFAULT_TIMEOUT_SECONDS = 10.0
MIN_TIMEOUT_SECONDS = 1.0
MAX_TIMEOUT_SECONDS = 60.0
# TRMNL standard webhook payload limit is 5 KiB; projections also enforce <= 2 KiB.
MAX_WEBHOOK_BODY_BYTES = 5120
SYNTHETIC_SCENARIOS = ("normal", "empty", "partial", "unavailable")

EXIT_OK = 0
EXIT_CONFIG_OR_DISABLED = 2
EXIT_SNAPSHOT_ERROR = 3
EXIT_UNAVAILABLE = 4
EXIT_DELIVERY_ERROR = 5


class PublisherConfigError(ValueError):
    """Sanitized configuration error (never includes secret values)."""


@dataclass(frozen=True)
class PublisherConfig:
    publish_enabled: bool
    webhook_url: str | None
    timeout_seconds: float
    timezone_name: str
    grocy_url: str | None
    grocy_api_key: str | None
    shopping_list_id: int | None
    dinner_section_id: int | None
    # Phase 9C: export free-text dinner notes instead of the privacy placeholder. Off by default.
    include_dinner_notes: bool = False


@dataclass(frozen=True)
class PublishReport:
    outcome: str
    config_valid: bool
    publish_enabled: bool
    webhook_configured: bool
    dry_run: bool
    would_publish: bool
    snapshot_source: str | None
    schema_version: int | None
    payload_bytes: int | None
    wrapper_bytes: int | None
    all_sections_unavailable: bool | None
    http_status: int | None
    reason: str
    exit_code: int
    # Whether this run's payload carried dinner-note text (never the text itself).
    dinner_notes_included: bool = False

    def to_safe_json(self) -> str:
        data = asdict(self)
        data.pop("exit_code", None)
        return json.dumps(data, ensure_ascii=False, sort_keys=True)


class ReadOnlyGrocyClient:
    """Defense-in-depth wrapper around GrocyClient allowing GET requests only."""

    def __init__(self, inner: GrocyClient):
        self._inner = inner

    async def get(self, path, params=None):
        return await self._inner.get(path, params=params)

    async def post(self, *args, **kwargs):
        raise RuntimeError("TRMNL publisher is strictly read-only; POST is forbidden")

    async def put(self, *args, **kwargs):
        raise RuntimeError("TRMNL publisher is strictly read-only; PUT is forbidden")

    async def delete(self, *args, **kwargs):
        raise RuntimeError("TRMNL publisher is strictly read-only; DELETE is forbidden")

    async def request(self, method, *args, **kwargs):
        if str(method).upper() != "GET":
            raise RuntimeError("TRMNL publisher is strictly read-only")
        return await self._inner.get(*args, **kwargs)


def parse_publish_enabled(raw: str | None) -> bool:
    if raw is None:
        return False
    normalized = raw.strip().lower()
    if normalized in ("", "false"):
        return False
    if normalized == "true":
        return True
    raise PublisherConfigError("TRMNL_PUBLISH_ENABLED must be 'true' or 'false'.")


def parse_include_dinner_notes(raw: str | None) -> bool:
    """TRMNL_INCLUDE_DINNER_NOTES: only the exact word "true" (any case) opts in.

    Missing or blank keeps the default (hidden). Any other value is a configuration
    error so a typo can never enable disclosure.
    """
    if raw is None:
        return False
    normalized = raw.strip().lower()
    if normalized in ("", "false"):
        return False
    if normalized == "true":
        return True
    raise PublisherConfigError("TRMNL_INCLUDE_DINNER_NOTES must be 'true' or 'false'.")


def validate_webhook_url(raw: str | None) -> str | None:
    if raw is None or not raw.strip():
        return None
    if any(ord(ch) < 32 or ord(ch) > 126 for ch in raw):
        raise PublisherConfigError("TRMNL_WEBHOOK_URL contains unsupported characters.")
    url = raw.strip()
    if any(ch.isspace() for ch in url):
        raise PublisherConfigError("TRMNL_WEBHOOK_URL contains unsupported characters.")
    try:
        parsed = urlsplit(url)
        hostname = (parsed.hostname or "").lower()
        username = parsed.username
        password = parsed.password
        port = parsed.port
        httpx.URL(url)
    except (ValueError, httpx.InvalidURL):
        raise PublisherConfigError("TRMNL_WEBHOOK_URL is not a valid URL.") from None
    if "[" in parsed.netloc or "]" in parsed.netloc:
        raise PublisherConfigError("TRMNL_WEBHOOK_URL is not a valid URL.")
    if parsed.scheme != "https":
        raise PublisherConfigError("TRMNL_WEBHOOK_URL must use HTTPS.")
    if hostname not in ALLOWED_WEBHOOK_HOSTS:
        raise PublisherConfigError("TRMNL_WEBHOOK_URL host is not an allowed TRMNL domain.")
    if username or password or parsed.query or parsed.fragment:
        raise PublisherConfigError("TRMNL_WEBHOOK_URL must not include credentials, query, or fragment.")
    if port not in (None, 443):
        raise PublisherConfigError("TRMNL_WEBHOOK_URL must use the standard HTTPS port.")
    if not WEBHOOK_PATH_RE.fullmatch(parsed.path):
        raise PublisherConfigError("TRMNL_WEBHOOK_URL path must match /api/custom_plugins/<id>.")
    return url


def parse_timeout_seconds(raw: str | None) -> float:
    if raw is None or not raw.strip():
        return DEFAULT_TIMEOUT_SECONDS
    try:
        value = float(raw.strip())
    except ValueError:
        raise PublisherConfigError("TRMNL_TIMEOUT_SECONDS must be a finite number.") from None
    if not math.isfinite(value) or value < MIN_TIMEOUT_SECONDS or value > MAX_TIMEOUT_SECONDS:
        raise PublisherConfigError(
            f"TRMNL_TIMEOUT_SECONDS must be between {int(MIN_TIMEOUT_SECONDS)} and {int(MAX_TIMEOUT_SECONDS)} seconds."
        )
    return value


def parse_timezone_name(raw: str | None) -> str:
    tz_name = "UTC" if raw is None else raw.strip()
    if not tz_name:
        raise PublisherConfigError("HOUSEHOLD_TIMEZONE is not configured correctly.")
    try:
        ZoneInfo(tz_name)
    except (ValueError, ZoneInfoNotFoundError):
        raise PublisherConfigError("HOUSEHOLD_TIMEZONE is not a valid IANA timezone.") from None
    return tz_name


def parse_optional_int(raw: str | None, name: str) -> int | None:
    if raw is None or not raw.strip():
        return None
    try:
        return int(raw.strip())
    except ValueError:
        raise PublisherConfigError(f"{name} must be an integer.") from None


def _load_grocy_settings(env: Mapping[str, str]) -> tuple[str, str, int | None, int | None]:
    # Reuse the existing backend config parsers against the supplied env mapping.
    prev = {
        k: os.environ.get(k)
        for k in ("GROCY_URL", "GROCY_API_KEY", "GROCY_DINNER_SECTION_ID")
    }
    try:
        for key in prev:
            if key in env:
                os.environ[key] = env[key]
            else:
                os.environ.pop(key, None)
        try:
            grocy_url, grocy_api_key = grocy_config()
            dinner_section_id = dinner_configuration()
        except HTTPException:
            raise PublisherConfigError("Grocy or dinner-section configuration is invalid or missing.") from None
    finally:
        for key, old_value in prev.items():
            if old_value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = old_value
    shopping_list_id = parse_optional_int(env.get("GROCY_SHOPPING_LIST_ID"), "GROCY_SHOPPING_LIST_ID")
    if shopping_list_id is not None and shopping_list_id <= 0:
        raise PublisherConfigError("GROCY_SHOPPING_LIST_ID must be a positive integer.")
    return grocy_url, grocy_api_key, shopping_list_id, dinner_section_id


def load_config(
    env: Mapping[str, str],
    *,
    require_grocy: bool,
) -> PublisherConfig:
    publish_enabled = parse_publish_enabled(env.get("TRMNL_PUBLISH_ENABLED"))
    webhook_url = validate_webhook_url(env.get("TRMNL_WEBHOOK_URL"))
    timeout_seconds = parse_timeout_seconds(env.get("TRMNL_TIMEOUT_SECONDS"))
    timezone_name = parse_timezone_name(env.get("HOUSEHOLD_TIMEZONE"))
    include_dinner_notes = parse_include_dinner_notes(env.get("TRMNL_INCLUDE_DINNER_NOTES"))

    if publish_enabled and webhook_url is None:
        raise PublisherConfigError(
            "TRMNL_WEBHOOK_URL is required when TRMNL_PUBLISH_ENABLED=true."
        )

    grocy_url = None
    grocy_api_key = None
    shopping_list_id = None
    dinner_section_id = None
    if require_grocy:
        grocy_url, grocy_api_key, shopping_list_id, dinner_section_id = _load_grocy_settings(env)

    return PublisherConfig(
        publish_enabled=publish_enabled,
        webhook_url=webhook_url,
        timeout_seconds=timeout_seconds,
        timezone_name=timezone_name,
        grocy_url=grocy_url,
        grocy_api_key=grocy_api_key,
        shopping_list_id=shopping_list_id,
        dinner_section_id=dinner_section_id,
        include_dinner_notes=include_dinner_notes,
    )


def is_entirely_unavailable(projection: TrmnlProjection) -> bool:
    return (
        projection.tonight.status == "unavailable"
        and all(day.status == "unavailable" for day in projection.upcoming)
        and projection.groceries.status == "unavailable"
        and projection.low_stock.status == "unavailable"
    )


def build_webhook_payload(projection: TrmnlProjection) -> tuple[bytes, bytes]:
    """Return (projection_bytes, webhook_body_bytes) using default replace mode."""
    projection_bytes = serialize_trmnl_projection(projection)
    if len(projection_bytes) > MAX_PAYLOAD_BYTES:
        raise ValueError("TRMNL projection exceeds its payload budget")
    envelope = {"merge_variables": json.loads(projection_bytes.decode("utf-8"))}
    wrapper_bytes = json.dumps(
        envelope,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    if len(wrapper_bytes) > MAX_WEBHOOK_BODY_BYTES:
        raise ValueError("TRMNL webhook payload exceeds maximum size")
    return projection_bytes, wrapper_bytes


def build_synthetic_dashboard(scenario: str, today: date, timezone_name: str) -> Dashboard:
    """Pure synthetic dashboards for safe local/container --dry-run checks."""
    if scenario not in SYNTHETIC_SCENARIOS:
        raise ValueError(f"Unsupported synthetic scenario: {scenario}")

    def meal_days(plans: dict[int, list[Meal]], available: bool = True) -> list[MealDay]:
        return [
            MealDay(
                date=today + timedelta(days=i),
                available=available,
                planned=bool(plans.get(i)) if available else None,
                meals=plans.get(i, []) if available else [],
            )
            for i in range(7)
        ]

    if scenario == "unavailable":
        days = meal_days({}, available=False)
        return Dashboard(
            today=today,
            timezone=timezone_name,
            dinner_tonight=days[0],
            shopping_list=ShoppingList(available=False),
            upcoming_meals=days,
            inventory=Inventory(available=False),
            notices=["Synthetic unavailable dashboard"],
        )

    if scenario == "empty":
        days = meal_days({})
        return Dashboard(
            today=today,
            timezone=timezone_name,
            dinner_tonight=days[0],
            shopping_list=ShoppingList(
                available=True, id=1, name="Synthetic list", remaining_items=0, total_items=0, items=[]
            ),
            upcoming_meals=days,
            inventory=Inventory(available=True, low_stock=[]),
            notices=[],
        )

    if scenario == "partial":
        days = meal_days({
            0: [Meal(id=1, name="Lentil soup", recipe_id=1, type="recipe")],
            2: [Meal(id=2, name="Pizza night", recipe_id=2, type="recipe")],
        })
        return Dashboard(
            today=today,
            timezone=timezone_name,
            dinner_tonight=days[0],
            shopping_list=ShoppingList(available=False),
            upcoming_meals=days,
            inventory=Inventory(available=False),
            notices=["Synthetic partial availability"],
        )

    # scenario == "normal"
    days = meal_days({
        0: [
            Meal(id=1, name="Turkey chili", recipe_id=1, type="recipe"),
            Meal(id=2, name="Cornbread", recipe_id=2, type="recipe"),
        ],
        1: [Meal(id=3, name="Sheet-pan gnocchi", recipe_id=3, type="recipe")],
        3: [
            Meal(id=4, name="Mushroom risotto", recipe_id=4, type="recipe"),
            Meal(id=5, name="Synthetic private note", type="note"),
        ],
    })
    items = [
        ShoppingItem(id=1, name="Milk", done=False),
        ShoppingItem(id=2, name="Eggs", done=False),
        ShoppingItem(id=3, name="Bread", done=True),
    ]
    low = [
        LowStockItem(id=101, name="Coffee beans", amount_missing=1),
        LowStockItem(id=102, name="Basmati rice", amount_missing=1),
        LowStockItem(id=103, name="Olive oil", amount_missing=1),
    ]
    return Dashboard(
        today=today,
        timezone=timezone_name,
        dinner_tonight=days[0],
        shopping_list=ShoppingList(
            available=True,
            id=1,
            name="Synthetic list",
            remaining_items=2,
            total_items=3,
            items=items,
        ),
        upcoming_meals=days,
        inventory=Inventory(available=True, low_stock=low),
        notices=[],
    )


def _check_webhook_response(response: httpx.Response) -> tuple[str, str, int]:
    status = response.status_code
    if status == 429:
        retry_after = response.headers.get("retry-after", "").strip()
        if retry_after.isdigit():
            return "rate_limited", f"TRMNL webhook rate limited (HTTP 429; Retry-After {retry_after}s).", EXIT_DELIVERY_ERROR
        return "rate_limited", "TRMNL webhook rate limited (HTTP 429).", EXIT_DELIVERY_ERROR
    if 400 <= status < 500:
        return "http_error", f"TRMNL webhook rejected the request (HTTP {status}).", EXIT_DELIVERY_ERROR
    if 500 <= status < 600:
        return "http_error", f"TRMNL webhook server error (HTTP {status}).", EXIT_DELIVERY_ERROR
    if not 200 <= status < 300:
        return "unexpected_response", f"TRMNL webhook returned unexpected HTTP status {status}.", EXIT_DELIVERY_ERROR

    if status == 204 or not response.content:
        return "published", f"Snapshot published to TRMNL webhook (HTTP {status}).", EXIT_OK

    content_type = (response.headers.get("content-type") or "").lower()
    if "html" in content_type:
        return "unexpected_response", f"TRMNL webhook returned unexpected HTML content (HTTP {status}).", EXIT_DELIVERY_ERROR
    if "json" in content_type or response.content.lstrip().startswith((b"{", b"[")):
        try:
            body = response.json()
        except ValueError:
            return "unexpected_response", f"TRMNL webhook returned malformed JSON (HTTP {status}).", EXIT_DELIVERY_ERROR
        if isinstance(body, dict) and (body.get("error") or body.get("errors")):
            return "unexpected_response", f"TRMNL webhook reported an error payload (HTTP {status}).", EXIT_DELIVERY_ERROR
    return "published", f"Snapshot published to TRMNL webhook (HTTP {status}).", EXIT_OK


async def run_publisher(
    *,
    env: Mapping[str, str] | None = None,
    dry_run: bool = False,
    synthetic: str | None = None,
    clock: Callable[[], datetime] | None = None,
    grocy_transport: httpx.AsyncBaseTransport | None = None,
    webhook_transport: httpx.AsyncBaseTransport | None = None,
) -> PublishReport:
    """Execute one read-only snapshot capture and optional webhook publish."""
    source_env = os.environ if env is None else env
    now_fn = clock or (lambda: datetime.now(timezone.utc))

    if synthetic is not None and not dry_run:
        return PublishReport(
            outcome="config_error",
            config_valid=False,
            publish_enabled=False,
            webhook_configured=False,
            dry_run=False,
            would_publish=False,
            snapshot_source=f"synthetic:{synthetic}",
            schema_version=None,
            payload_bytes=None,
            wrapper_bytes=None,
            all_sections_unavailable=None,
            http_status=None,
            reason="Synthetic scenarios may only be used with --dry-run.",
            exit_code=EXIT_CONFIG_OR_DISABLED,
        )

    if synthetic is not None and synthetic not in SYNTHETIC_SCENARIOS:
        return PublishReport(
            outcome="config_error",
            config_valid=False,
            publish_enabled=False,
            webhook_configured=False,
            dry_run=dry_run,
            would_publish=False,
            snapshot_source=None,
            schema_version=None,
            payload_bytes=None,
            wrapper_bytes=None,
            all_sections_unavailable=None,
            http_status=None,
            reason="Unsupported synthetic scenario.",
            exit_code=EXIT_CONFIG_OR_DISABLED,
        )

    # Check publish flag early for live runs so disabled default fails closed
    # without touching Grocy or any network.
    try:
        enabled_preview = parse_publish_enabled(source_env.get("TRMNL_PUBLISH_ENABLED"))
    except PublisherConfigError as exc:
        return PublishReport(
            outcome="config_error",
            config_valid=False,
            publish_enabled=False,
            webhook_configured=bool((source_env.get("TRMNL_WEBHOOK_URL") or "").strip()),
            dry_run=dry_run,
            would_publish=False,
            snapshot_source=f"synthetic:{synthetic}" if synthetic else None,
            schema_version=None,
            payload_bytes=None,
            wrapper_bytes=None,
            all_sections_unavailable=None,
            http_status=None,
            reason=str(exc),
            exit_code=EXIT_CONFIG_OR_DISABLED,
        )

    if not dry_run and not enabled_preview:
        return PublishReport(
            outcome="disabled",
            config_valid=True,
            publish_enabled=False,
            webhook_configured=bool((source_env.get("TRMNL_WEBHOOK_URL") or "").strip()),
            dry_run=False,
            would_publish=False,
            snapshot_source=None,
            schema_version=None,
            payload_bytes=None,
            wrapper_bytes=None,
            all_sections_unavailable=None,
            http_status=None,
            reason="TRMNL publishing is disabled (set TRMNL_PUBLISH_ENABLED=true to opt in).",
            exit_code=EXIT_CONFIG_OR_DISABLED,
        )

    try:
        config = load_config(source_env, require_grocy=(synthetic is None))
    except PublisherConfigError as exc:
        return PublishReport(
            outcome="config_error",
            config_valid=False,
            publish_enabled=enabled_preview,
            webhook_configured=bool((source_env.get("TRMNL_WEBHOOK_URL") or "").strip()),
            dry_run=dry_run,
            would_publish=False,
            snapshot_source=f"synthetic:{synthetic}" if synthetic else "grocy",
            schema_version=None,
            payload_bytes=None,
            wrapper_bytes=None,
            all_sections_unavailable=None,
            http_status=None,
            reason=str(exc),
            exit_code=EXIT_CONFIG_OR_DISABLED,
        )

    # Capture snapshot instant in household timezone before building the fresh snapshot.
    captured_at = now_fn()
    if not isinstance(captured_at, datetime) or captured_at.tzinfo is None or captured_at.utcoffset() is None:
        return PublishReport(
            outcome="snapshot_error",
            config_valid=True,
            publish_enabled=config.publish_enabled,
            dinner_notes_included=config.include_dinner_notes,
            webhook_configured=config.webhook_url is not None,
            dry_run=dry_run,
            would_publish=False,
            snapshot_source=f"synthetic:{synthetic}" if synthetic else "grocy",
            schema_version=None,
            payload_bytes=None,
            wrapper_bytes=None,
            all_sections_unavailable=None,
            http_status=None,
            reason="Snapshot capture timestamp must be timezone-aware.",
            exit_code=EXIT_SNAPSHOT_ERROR,
        )

    zone = ZoneInfo(config.timezone_name)
    today = captured_at.astimezone(zone).date()

    if synthetic is not None:
        snapshot_source = f"synthetic:{synthetic}"
        dashboard = build_synthetic_dashboard(synthetic, today, config.timezone_name)
    else:
        snapshot_source = "grocy"
        client_kwargs = {"transport": grocy_transport} if grocy_transport is not None else {}
        async with httpx.AsyncClient(
            base_url=f"{config.grocy_url}/api/",
            headers={"GROCY-API-KEY": config.grocy_api_key or ""},
            timeout=config.timeout_seconds,
            follow_redirects=False,
            **client_kwargs,
        ) as http:
            dashboard = await build_dashboard(
                ReadOnlyGrocyClient(GrocyClient(http)),
                today,
                config.timezone_name,
                config.shopping_list_id,
                config.dinner_section_id,
            )

    try:
        projection = project_trmnl(dashboard, captured_at, include_dinner_notes=config.include_dinner_notes)
        projection_bytes, wrapper_bytes = build_webhook_payload(projection)
    except ValueError:
        return PublishReport(
            outcome="snapshot_error",
            config_valid=True,
            publish_enabled=config.publish_enabled,
            dinner_notes_included=config.include_dinner_notes,
            webhook_configured=config.webhook_url is not None,
            dry_run=dry_run,
            would_publish=False,
            snapshot_source=snapshot_source,
            schema_version=None,
            payload_bytes=None,
            wrapper_bytes=None,
            all_sections_unavailable=None,
            http_status=None,
            reason="Snapshot projection or payload validation failed.",
            exit_code=EXIT_SNAPSHOT_ERROR,
        )

    all_unavailable = is_entirely_unavailable(projection)
    would_publish = config.publish_enabled and config.webhook_url is not None and not all_unavailable

    if dry_run:
        if all_unavailable:
            reason = "Dry run succeeded; live publishing would be skipped because all sections are unavailable."
        elif not config.publish_enabled:
            reason = "Dry run succeeded; live publishing is disabled by configuration."
        elif config.webhook_url is None:
            reason = "Dry run succeeded; webhook URL is not configured."
        else:
            reason = "Dry run succeeded; live run would POST the validated projection to TRMNL."
        return PublishReport(
            outcome="dry_run",
            config_valid=True,
            publish_enabled=config.publish_enabled,
            dinner_notes_included=config.include_dinner_notes,
            webhook_configured=config.webhook_url is not None,
            dry_run=True,
            would_publish=would_publish,
            snapshot_source=snapshot_source,
            schema_version=projection.schema_version,
            payload_bytes=len(projection_bytes),
            wrapper_bytes=len(wrapper_bytes),
            all_sections_unavailable=all_unavailable,
            http_status=None,
            reason=reason,
            exit_code=EXIT_OK,
        )

    if all_unavailable:
        return PublishReport(
            outcome="skipped_unavailable",
            config_valid=True,
            publish_enabled=config.publish_enabled,
            dinner_notes_included=config.include_dinner_notes,
            webhook_configured=config.webhook_url is not None,
            dry_run=False,
            would_publish=False,
            snapshot_source=snapshot_source,
            schema_version=projection.schema_version,
            payload_bytes=len(projection_bytes),
            wrapper_bytes=len(wrapper_bytes),
            all_sections_unavailable=True,
            http_status=None,
            reason="Skipped publishing because the entire dashboard is unavailable; preserving previous TRMNL snapshot.",
            exit_code=EXIT_UNAVAILABLE,
        )

    # Live one-shot HTTPS POST (single attempt, no retries, no redirects).
    webhook_kwargs = {"transport": webhook_transport} if webhook_transport is not None else {}
    try:
        async with httpx.AsyncClient(
            timeout=config.timeout_seconds,
            follow_redirects=False,
            **webhook_kwargs,
        ) as http:
            response = await http.post(
                config.webhook_url or "",
                content=wrapper_bytes,
                headers={"Content-Type": "application/json; charset=utf-8"},
            )
    except httpx.TimeoutException:
        return PublishReport(
            outcome="timeout",
            config_valid=True,
            publish_enabled=config.publish_enabled,
            dinner_notes_included=config.include_dinner_notes,
            webhook_configured=True,
            dry_run=False,
            would_publish=True,
            snapshot_source=snapshot_source,
            schema_version=projection.schema_version,
            payload_bytes=len(projection_bytes),
            wrapper_bytes=len(wrapper_bytes),
            all_sections_unavailable=False,
            http_status=None,
            reason="TRMNL webhook request timed out.",
            exit_code=EXIT_DELIVERY_ERROR,
        )
    except httpx.HTTPError:
        return PublishReport(
            outcome="network_error",
            config_valid=True,
            publish_enabled=config.publish_enabled,
            dinner_notes_included=config.include_dinner_notes,
            webhook_configured=True,
            dry_run=False,
            would_publish=True,
            snapshot_source=snapshot_source,
            schema_version=projection.schema_version,
            payload_bytes=len(projection_bytes),
            wrapper_bytes=len(wrapper_bytes),
            all_sections_unavailable=False,
            http_status=None,
            reason="TRMNL webhook request failed due to a network or TLS error.",
            exit_code=EXIT_DELIVERY_ERROR,
        )

    outcome, reason, exit_code = _check_webhook_response(response)
    return PublishReport(
        outcome=outcome,
        config_valid=True,
        publish_enabled=config.publish_enabled,
        dinner_notes_included=config.include_dinner_notes,
        webhook_configured=True,
        dry_run=False,
        would_publish=True,
        snapshot_source=snapshot_source,
        schema_version=projection.schema_version,
        payload_bytes=len(projection_bytes),
        wrapper_bytes=len(wrapper_bytes),
        all_sections_unavailable=False,
        http_status=response.status_code,
        reason=reason,
        exit_code=exit_code,
    )


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.trmnl_publisher",
        description="One-shot, opt-in Pantrybox TRMNL webhook publisher.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate configuration and build the payload without sending any HTTP request to TRMNL.",
    )
    parser.add_argument(
        "--synthetic",
        choices=SYNTHETIC_SCENARIOS,
        default=None,
        help="Use a built-in synthetic dashboard instead of reading Grocy (requires --dry-run).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    report = asyncio.run(run_publisher(dry_run=args.dry_run, synthetic=args.synthetic))
    stream = sys.stdout if report.exit_code == EXIT_OK else sys.stderr
    print(report.to_safe_json(), file=stream)
    return report.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
