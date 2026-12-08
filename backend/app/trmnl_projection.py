"""Read-only TRMNL projection of the household dashboard (Phase 8A1).

This module is pure: it performs no I/O, reads no clock, and never contacts
Grocy. Callers supply a Dashboard already built by app.dashboard.build_dashboard
and a timezone-aware timestamp. Output text is plain (not HTML-escaped);
presenters must escape it for their own markup.

Snapshot time: `updated_at` (and the household `date`) are derived solely from
the timestamp the caller supplies; this module cannot know when the Dashboard was
actually read. A publisher (planned for Phase 8B) must therefore obtain a fresh
dashboard read for every snapshot and pass the time that read was captured, not
re-project an older Dashboard with a newer timestamp.

Privacy: meal-plan entries of type "note" are household free text. By default only
recipe and product names are exported; every other dinner entry is replaced by
NOTE_PLACEHOLDER, which still marks the dinner as planned. A caller may opt in to
exporting note text (Phase 9C, `include_dinner_notes=True`); the text then passes
through the same normalization and length limit as recipe names. Unrecognized
entry types stay hidden regardless. The interactive dashboard is unaffected.
"""
import json
import unicodedata
from datetime import date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo
from pydantic import BaseModel, ConfigDict, Field
from app.models import Dashboard, Meal, MealDay

SCHEMA_VERSION = 1
UPCOMING_DAYS = 3
TONIGHT_MEAL_LIMIT = 3
UPCOMING_MEAL_LIMIT = 2
LOW_STOCK_NAME_LIMIT = 2
NAME_MAX_CHARS = 32
MAX_PAYLOAD_BYTES = 2048
UNTITLED = "Untitled"
NOTE_PLACEHOLDER = "Dinner note (hidden)"
# Meal types whose names come from Grocy catalog objects rather than free text.
NAMED_MEAL_TYPES = frozenset({"recipe", "product"})
ELLIPSIS = "…"
# Bidirectional embedding/override/isolate controls can reorder surrounding text.
BIDI_CONTROLS = frozenset("‎‏‪‫‬‭‮⁦⁧⁨⁩")

DinnerStatus = Literal["planned", "not_planned", "unavailable"]
SectionStatus = Literal["available", "empty", "unavailable"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class TrmnlDinnerDay(_Strict):
    date: date
    status: DinnerStatus
    meals: list[str]
    more: int = Field(ge=0)


class TrmnlGroceries(_Strict):
    status: SectionStatus
    outstanding: int | None
    total: int | None


class TrmnlLowStock(_Strict):
    status: SectionStatus
    count: int | None
    names: list[str]


class TrmnlProjection(_Strict):
    schema_version: Literal[1]
    date: date
    # Caller-supplied snapshot capture time in the household timezone (see module docstring).
    updated_at: str
    tonight: TrmnlDinnerDay
    upcoming: list[TrmnlDinnerDay]
    groceries: TrmnlGroceries
    low_stock: TrmnlLowStock


def display_text(value):
    """Normalize to single-line NFC text of at most NAME_MAX_CHARS code points."""
    text = unicodedata.normalize("NFC", str(value))
    text = "".join(ch for ch in text if ch.isspace() or not (
        unicodedata.category(ch) in ("Cc", "Cs") or ch in BIDI_CONTROLS))
    text = " ".join(text.split())
    if len(text) > NAME_MAX_CHARS:
        # Drop a trailing zero-width joiner so it cannot fuse with the ellipsis.
        text = text[:NAME_MAX_CHARS - 1].rstrip().rstrip("‍").rstrip() + ELLIPSIS
    return text or UNTITLED


NOTE_MEAL_TYPE = "note"


def meal_label(meal: Meal, include_dinner_notes: bool = False) -> str:
    # Allowlist: notes are exported only on explicit opt-in; unrecognized types never are.
    if meal.type in NAMED_MEAL_TYPES:
        return display_text(meal.name)
    if meal.type == NOTE_MEAL_TYPE and include_dinner_notes is True:
        return display_text(meal.note if meal.note is not None else meal.name)
    return NOTE_PLACEHOLDER


def dinner_day(day: date, source: MealDay | None, limit: int, include_dinner_notes: bool = False) -> TrmnlDinnerDay:
    # Fail closed: a missing day or inconsistent planned/meals state is unavailable, never "not planned".
    if source is None or not source.available or source.planned is None or source.planned != bool(source.meals):
        return TrmnlDinnerDay(date=day, status="unavailable", meals=[], more=0)
    if not source.meals:
        return TrmnlDinnerDay(date=day, status="not_planned", meals=[], more=0)
    names = [meal_label(meal, include_dinner_notes) for meal in source.meals[:limit]]
    return TrmnlDinnerDay(date=day, status="planned", meals=names, more=len(source.meals) - len(names))


def groceries(dashboard: Dashboard) -> TrmnlGroceries:
    grocery = dashboard.shopping_list
    remaining, total = grocery.remaining_items, grocery.total_items
    # Fail closed: missing, negative, or contradictory counts are unavailable, never "empty".
    if not grocery.available or remaining is None or total is None or not 0 <= remaining <= total:
        return TrmnlGroceries(status="unavailable", outstanding=None, total=None)
    status = "empty" if grocery.total_items == 0 else "available"
    return TrmnlGroceries(status=status, outstanding=grocery.remaining_items, total=grocery.total_items)


def low_stock(dashboard: Dashboard) -> TrmnlLowStock:
    inventory = dashboard.inventory
    if not inventory.available:
        return TrmnlLowStock(status="unavailable", count=None, names=[])
    items = inventory.low_stock
    return TrmnlLowStock(status="available" if items else "empty", count=len(items),
                         names=[display_text(item.name) for item in items[:LOW_STOCK_NAME_LIMIT]])


def project_trmnl(dashboard: Dashboard, now: datetime, *, include_dinner_notes: bool = False) -> TrmnlProjection:
    """Project a Dashboard for TRMNL as of `now`, a timezone-aware instant.

    `now` must be the capture time of the read that produced `dashboard`; it
    becomes `updated_at` verbatim (to the second), so a stale Dashboard paired
    with a fresh timestamp would be misreported as current.
    The household date comes from `now` in the dashboard's household timezone.
    Dinners are matched by calendar date, so dates outside the dashboard's
    window are reported as unavailable rather than shifted or guessed.
    `include_dinner_notes` must be exactly True to export note text; any other
    value keeps the privacy placeholder.
    """
    include_dinner_notes = include_dinner_notes is True
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Projection timestamp must be timezone-aware")
    try:
        if not isinstance(dashboard.timezone, str) or not dashboard.timezone.strip():
            raise ValueError()
        zone = ZoneInfo(dashboard.timezone)
    except (KeyError, ValueError, TypeError):
        raise ValueError("Dashboard timezone is invalid") from None
    local = now.astimezone(zone).replace(microsecond=0)
    today = local.date()
    days = {day.date: day for day in dashboard.upcoming_meals}
    days.setdefault(dashboard.dinner_tonight.date, dashboard.dinner_tonight)
    upcoming = [today + timedelta(days=offset) for offset in range(1, UPCOMING_DAYS + 1)]
    return TrmnlProjection(
        schema_version=SCHEMA_VERSION,
        date=today,
        updated_at=local.isoformat(),
        tonight=dinner_day(today, days.get(today), TONIGHT_MEAL_LIMIT, include_dinner_notes),
        upcoming=[dinner_day(day, days.get(day), UPCOMING_MEAL_LIMIT, include_dinner_notes) for day in upcoming],
        groceries=groceries(dashboard),
        low_stock=low_stock(dashboard),
    )


def _validate_dinner_day(day: TrmnlDinnerDay, expected_date: date, meal_limit: int) -> None:
    if day.date != expected_date:
        raise ValueError("TRMNL projection dinner date does not match snapshot window")
    if day.status == "planned":
        if not day.meals or len(day.meals) > meal_limit or day.more < 0:
            raise ValueError("TRMNL projection planned dinner day is invalid")
        if any(not isinstance(m, str) or not m.strip() or len(m) > NAME_MAX_CHARS for m in day.meals):
            raise ValueError("TRMNL projection dinner meal label is invalid")
    elif day.status in ("not_planned", "unavailable"):
        if day.meals or day.more != 0:
            raise ValueError("TRMNL projection non-planned dinner day must have no meals")
    else:
        raise ValueError("TRMNL projection dinner status is invalid")


def validate_trmnl_projection(projection: TrmnlProjection) -> None:
    """Enforce schema-v1 invariants so malformed projections fail closed."""
    if not isinstance(projection, TrmnlProjection):
        raise ValueError("Expected a TrmnlProjection instance")
    if projection.schema_version != SCHEMA_VERSION:
        raise ValueError("Unsupported TRMNL projection schema version")
    try:
        if not isinstance(projection.updated_at, str) or "T" not in projection.updated_at:
            raise ValueError()
        parsed_ts = datetime.fromisoformat(projection.updated_at)
    except (ValueError, TypeError):
        raise ValueError("TRMNL projection updated_at must be a valid ISO timestamp") from None
    if parsed_ts.tzinfo is None or parsed_ts.utcoffset() is None or parsed_ts.microsecond != 0:
        raise ValueError("TRMNL projection updated_at must be timezone-aware to whole seconds")
    if parsed_ts.date() != projection.date:
        raise ValueError("TRMNL projection date must match updated_at date")

    _validate_dinner_day(projection.tonight, projection.date, TONIGHT_MEAL_LIMIT)
    if len(projection.upcoming) != UPCOMING_DAYS:
        raise ValueError("TRMNL projection must include exactly three upcoming days")
    for offset, day in enumerate(projection.upcoming, start=1):
        _validate_dinner_day(day, projection.date + timedelta(days=offset), UPCOMING_MEAL_LIMIT)

    grocery = projection.groceries
    if grocery.status == "available":
        if (grocery.outstanding is None or grocery.total is None
                or grocery.total < 1 or not 0 <= grocery.outstanding <= grocery.total):
            raise ValueError("TRMNL projection available groceries must have valid counts")
    elif grocery.status == "empty":
        if grocery.outstanding != 0 or grocery.total != 0:
            raise ValueError("TRMNL projection empty groceries must have zero counts")
    elif grocery.status == "unavailable":
        if grocery.outstanding is not None or grocery.total is not None:
            raise ValueError("TRMNL projection unavailable groceries must have null counts")
    else:
        raise ValueError("TRMNL projection groceries status is invalid")

    low = projection.low_stock
    if low.status == "available":
        if (low.count is None or low.count < 1 or not low.names
                or len(low.names) > min(low.count, LOW_STOCK_NAME_LIMIT)):
            raise ValueError("TRMNL projection available low_stock must have valid count and names")
        if any(not isinstance(n, str) or not n.strip() or len(n) > NAME_MAX_CHARS for n in low.names):
            raise ValueError("TRMNL projection low_stock name is invalid")
    elif low.status == "empty":
        if low.count != 0 or low.names:
            raise ValueError("TRMNL projection empty low_stock must have zero count and no names")
    elif low.status == "unavailable":
        if low.count is not None or low.names:
            raise ValueError("TRMNL projection unavailable low_stock must have null count and no names")
    else:
        raise ValueError("TRMNL projection low_stock status is invalid")


def serialize_trmnl_projection(projection: TrmnlProjection) -> bytes:
    """Validate and serialize to canonical compact UTF-8 JSON within MAX_PAYLOAD_BYTES."""
    validate_trmnl_projection(projection)
    payload = json.dumps(projection.model_dump(mode="json"), ensure_ascii=False,
                         separators=(",", ":"), sort_keys=True).encode("utf-8")
    if len(payload) > MAX_PAYLOAD_BYTES:
        raise ValueError("TRMNL projection exceeds its payload budget")
    return payload
