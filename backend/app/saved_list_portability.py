"""Versioned JSON export, read-only import preview, safe product matching, and
non-destructive transactional import for Pantrybox shared household saved lists.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from typing import Annotated, Literal
from uuid import UUID
import uuid

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from app.dashboard import done_flag
from app.saved_list_models import (
    MAX_SAFE_INT,
    ListName,
    ProductId,
    SavedListSummary,
    normalize_list_name,
    validate_list_name,
)

EXPORT_FORMAT = "pantrybox.saved-lists"
EXPORT_SCHEMA_VERSION = 1

# Unified portability limits shared by export, preview, and confirmation so any
# valid nonempty export is structurally accepted by import preview.
MAX_PORTABLE_LISTS = 50
MAX_PORTABLE_ITEMS_PER_LIST = 250
MAX_PORTABLE_TOTAL_ITEMS = 1000
MAX_PORTABLE_BYTES = 524_288  # 512 KiB

MAX_EXPORT_LISTS = MAX_PORTABLE_LISTS
MAX_IMPORT_LISTS = MAX_PORTABLE_LISTS
MAX_IMPORT_ITEMS_PER_LIST = MAX_PORTABLE_ITEMS_PER_LIST
MAX_IMPORT_TOTAL_ITEMS = MAX_PORTABLE_TOTAL_ITEMS
MAX_IMPORT_BYTES = MAX_PORTABLE_BYTES
MAX_CONFIRM_BYTES = MAX_PORTABLE_BYTES

MatchStatus = Literal[
    "exact_match",
    "name_unit_match",
    "ambiguous",
    "missing",
    "inactive",
    "grocy_unavailable",
]
ConflictStatus = Literal["none", "id_conflict", "name_conflict", "id_and_name_conflict"]
ImportListAction = Literal["create", "create_copy", "skip"]
ImportItemAction = Literal["map", "skip"]


class ExportedSavedListItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    position: Annotated[int, Field(ge=0, le=MAX_IMPORT_ITEMS_PER_LIST, strict=True)]
    grocy_product_id: ProductId
    product_name: str | None = Field(default=None, max_length=200)
    stock_unit_id: ProductId | None = None
    stock_unit_name: str | None = Field(default=None, max_length=100)


class ExportedSavedList(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: UUID
    name: ListName
    items: list[ExportedSavedListItem] = Field(max_length=MAX_IMPORT_ITEMS_PER_LIST)

    @field_validator("name")
    @classmethod
    def check_name(cls, value: str) -> str:
        return validate_list_name(value)

    @model_validator(mode="after")
    def validate_items(self) -> ExportedSavedList:
        seen_products: set[int] = set()
        for expected_pos, item in enumerate(self.items):
            if item.position != expected_pos:
                raise ValueError(
                    f"Item positions in '{self.name}' must be contiguous starting at 0."
                )
            if item.grocy_product_id in seen_products:
                raise ValueError(
                    f"Duplicate product ID {item.grocy_product_id} in '{self.name}'."
                )
            seen_products.add(item.grocy_product_id)
        return self


class SavedListExportDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: str
    schema_version: int
    exported_at: str = Field(min_length=1, max_length=64)
    grocy_metadata_complete: bool = True
    warnings: list[str] = Field(default_factory=list, max_length=100)
    lists: list[ExportedSavedList] = Field(max_length=MAX_EXPORT_LISTS)


class SavedListImportDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: str
    schema_version: int
    exported_at: str = Field(min_length=1, max_length=64)
    grocy_metadata_complete: bool = True
    warnings: list[str] = Field(default_factory=list, max_length=100)
    lists: list[ExportedSavedList] = Field(min_length=1, max_length=MAX_IMPORT_LISTS)

    @field_validator("format")
    @classmethod
    def check_format(cls, value: str) -> str:
        if value != EXPORT_FORMAT:
            raise ValueError(f"Unsupported file format. Expected '{EXPORT_FORMAT}'.")
        return value

    @field_validator("schema_version")
    @classmethod
    def check_version(cls, value: int) -> int:
        if isinstance(value, bool) or value != EXPORT_SCHEMA_VERSION:
            raise ValueError(
                f"Unsupported schema_version {value}. Only version {EXPORT_SCHEMA_VERSION} is supported."
            )
        return value

    @model_validator(mode="after")
    def validate_collection(self) -> SavedListImportDocument:
        seen_ids: set[str] = set()
        seen_names: set[str] = set()
        total_items = 0
        for entry in self.lists:
            uid = str(entry.id)
            if uid in seen_ids:
                raise ValueError(f"Duplicate list identifier '{uid}' inside import file.")
            seen_ids.add(uid)
            key = normalize_list_name(entry.name)
            if key in seen_names:
                raise ValueError(f"Duplicate list name '{entry.name}' inside import file.")
            seen_names.add(key)
            total_items += len(entry.items)
        if total_items > MAX_IMPORT_TOTAL_ITEMS:
            raise ValueError(
                f"Import file contains {total_items} items, exceeding the maximum of {MAX_IMPORT_TOTAL_ITEMS}."
            )
        return self


class ProductMatchCandidate(BaseModel):
    product_id: int
    name: str
    unit_id: int | None = None
    unit_name: str | None = None
    active: bool = True


class ImportPreviewItem(BaseModel):
    source_position: int
    source_grocy_product_id: int
    source_product_name: str | None = None
    source_stock_unit_id: int | None = None
    source_stock_unit_name: str | None = None
    match_status: MatchStatus
    proposed_product_id: int | None = None
    proposed_product_name: str | None = None
    proposed_unit_id: int | None = None
    proposed_unit_name: str | None = None
    requires_manual_resolution: bool
    note: str
    candidates: list[ProductMatchCandidate] = Field(default_factory=list)


class ImportPreviewList(BaseModel):
    source_id: str
    source_name: str
    conflict_status: ConflictStatus
    existing_list_id: str | None = None
    existing_list_name: str | None = None
    suggested_action: ImportListAction
    suggested_name: str
    items: list[ImportPreviewItem]


class SavedListImportPreview(BaseModel):
    format: str = EXPORT_FORMAT
    schema_version: int = EXPORT_SCHEMA_VERSION
    exported_at: str
    grocy_available: bool
    source_document_hash: str
    preview_fingerprint: str
    warnings: list[str] = Field(default_factory=list)
    verified_products: list[ProductMatchCandidate] = Field(default_factory=list)
    lists: list[ImportPreviewList]


class ImportPlanItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_position: Annotated[int, Field(ge=0, le=MAX_IMPORT_ITEMS_PER_LIST, strict=True)]
    source_grocy_product_id: ProductId
    action: ImportItemAction
    destination_product_id: ProductId | None = None

    @model_validator(mode="after")
    def check_mapping(self) -> ImportPlanItem:
        if self.action == "map" and self.destination_product_id is None:
            raise ValueError("Mapped items must include destination_product_id.")
        if self.action == "skip" and self.destination_product_id is not None:
            raise ValueError("Skipped items must not include destination_product_id.")
        return self


class ImportPlanList(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    source_id: UUID
    action: ImportListAction
    target_name: ListName
    items: list[ImportPlanItem] = Field(max_length=MAX_IMPORT_ITEMS_PER_LIST)

    @field_validator("target_name")
    @classmethod
    def check_target_name(cls, value: str) -> str:
        return validate_list_name(value)

    @model_validator(mode="after")
    def check_positions(self) -> ImportPlanList:
        seen_source_products: set[int] = set()
        for expected_pos, item in enumerate(self.items):
            if item.source_position != expected_pos:
                raise ValueError(
                    "Import plan items must preserve contiguous source positions starting at 0."
                )
            if item.source_grocy_product_id in seen_source_products:
                raise ValueError("Duplicate source_grocy_product_id in import plan list.")
            seen_source_products.add(item.source_grocy_product_id)
        return self


class SavedListImportConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_document_hash: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    preview_fingerprint: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    lists: list[ImportPlanList] = Field(min_length=1, max_length=MAX_IMPORT_LISTS)

    @model_validator(mode="after")
    def check_unique_sources(self) -> SavedListImportConfirmRequest:
        seen_ids: set[str] = set()
        total_items = 0
        for entry in self.lists:
            uid = str(entry.source_id)
            if uid in seen_ids:
                raise ValueError(f"Duplicate source_id '{uid}' in import plan.")
            seen_ids.add(uid)
            total_items += len(entry.items)
        if total_items > MAX_IMPORT_TOTAL_ITEMS:
            raise ValueError(
                f"Import plan exceeds the maximum of {MAX_IMPORT_TOTAL_ITEMS} total items."
            )
        return self


class SavedListImportResult(BaseModel):
    created_lists: list[SavedListSummary]
    skipped_list_count: int
    skipped_item_count: int


def _first_validation_message(exc: ValidationError, fallback: str) -> str:
    first = exc.errors()[0] if exc.errors() else None
    msg = first.get("msg", fallback) if first else fallback
    if isinstance(msg, str) and msg.startswith("Value error, "):
        msg = msg.removeprefix("Value error, ")
    return str(msg)


def parse_import_bytes(
    raw_bytes: bytes,
) -> tuple[SavedListImportDocument | None, tuple[str, str, int] | None]:
    """Parse and strictly validate bounded UTF-8 JSON import payloads."""
    if len(raw_bytes) > MAX_IMPORT_BYTES:
        return None, (
            "payload_too_large",
            f"Import file exceeds the {MAX_IMPORT_BYTES // 1024} KiB limit.",
            413,
        )
    if not raw_bytes.strip():
        return None, ("validation", "Import file is empty.", 422)
    try:
        parsed = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None, ("validation", "Import file is not valid UTF-8 JSON.", 422)
    if not isinstance(parsed, dict):
        return None, ("validation", "Import file must contain a JSON object.", 422)
    try:
        doc = SavedListImportDocument.model_validate(parsed)
    except ValidationError as exc:
        return None, ("validation", _first_validation_message(exc, "Import file failed validation."), 422)
    return doc, None


def parse_confirm_bytes(
    raw_bytes: bytes,
) -> tuple[SavedListImportConfirmRequest | None, tuple[str, str, int] | None]:
    """Parse and strictly validate bounded UTF-8 JSON confirmation payloads."""
    if len(raw_bytes) > MAX_CONFIRM_BYTES:
        return None, (
            "payload_too_large",
            f"Import confirmation exceeds the {MAX_CONFIRM_BYTES // 1024} KiB limit.",
            413,
        )
    if not raw_bytes.strip():
        return None, ("validation", "Import confirmation payload is empty.", 422)
    try:
        parsed = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None, ("validation", "Import confirmation payload is not valid UTF-8 JSON.", 422)
    if not isinstance(parsed, dict):
        return None, ("validation", "Import confirmation payload must be a JSON object.", 422)
    try:
        req = SavedListImportConfirmRequest.model_validate(parsed)
    except ValidationError as exc:
        return None, (
            "validation",
            _first_validation_message(exc, "Import confirmation failed validation."),
            422,
        )
    return req, None


def compute_source_document_hash(doc: SavedListImportDocument) -> str:
    """Canonical SHA-256 of the validated source document content."""
    canonical = {
        "format": doc.format,
        "schema_version": doc.schema_version,
        "lists": [
            {
                "id": str(entry.id),
                "name": entry.name,
                "items": [
                    [
                        item.position,
                        item.grocy_product_id,
                        item.product_name,
                        item.stock_unit_id,
                        item.stock_unit_name,
                    ]
                    for item in entry.items
                ],
            }
            for entry in doc.lists
        ],
    }
    return hashlib.sha256(
        json.dumps(canonical, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    ).hexdigest()


def source_structure_from_document(doc: SavedListImportDocument) -> list[dict[str, object]]:
    """Ordered source list IDs and (position, product_id) memberships."""
    return [
        {
            "source_id": str(entry.id),
            "items": [[item.position, item.grocy_product_id] for item in entry.items],
        }
        for entry in doc.lists
    ]


def source_structure_from_confirm(
    request: SavedListImportConfirmRequest,
) -> list[dict[str, object]]:
    """Reconstruct canonical source structure directly from the confirmation plan."""
    return [
        {
            "source_id": str(entry.source_id),
            "items": [[item.source_position, item.source_grocy_product_id] for item in entry.items],
        }
        for entry in request.lists
    ]


def compute_preview_fingerprint(
    source_document_hash: str,
    source_structure: list[dict[str, object]],
    existing_lists: list[tuple[str, str, int]],
    grocy_available: bool,
    products_by_id: dict[int, dict],
    units: dict[int, str],
) -> str:
    """Stateless integrity/freshness fingerprint binding the reviewed source document,
    source list/item structure, local SQLite saved-list state, and Grocy catalog.

    Note: This fingerprint detects state drift and mismatched confirmation plans;
    it is not an authentication or cryptographic signing mechanism.
    """
    list_state = sorted((uid, name_key, rev) for uid, name_key, rev in existing_lists)
    catalog_state: list[tuple[int, str, bool | None, int | None, str | None]] = []
    if grocy_available:
        for pid in sorted(products_by_id):
            prod = products_by_id[pid]
            try:
                active: bool | None = done_flag(prod.get("active", 1))
            except ValueError:
                active = None
            unit_id = _safe_unit_id(prod.get("qu_id_stock"))
            unit_name = normalize_list_name(units[unit_id]) if unit_id in units else None
            catalog_state.append(
                (
                    pid,
                    normalize_list_name(str(prod.get("name", ""))),
                    active,
                    unit_id,
                    unit_name,
                )
            )
    payload = json.dumps(
        {
            "source_document_hash": source_document_hash,
            "source_structure": source_structure,
            "lists": list_state,
            "grocy_available": grocy_available,
            "catalog": catalog_state,
        },
        separators=(",", ":"),
        ensure_ascii=True,
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _safe_unit_id(raw) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if 1 <= raw <= MAX_SAFE_INT else None
    if isinstance(raw, str) and raw.strip().isascii() and raw.strip().isdigit():
        val = int(raw.strip())
        return val if 1 <= val <= MAX_SAFE_INT else None
    return None


def _units_compatible(source_unit_name: str | None, dest_unit_name: str | None) -> bool:
    """Require normalized stock-unit name equality; numeric unit IDs alone are never sufficient."""
    if not source_unit_name or not dest_unit_name:
        return False
    src = normalize_list_name(source_unit_name)
    dst = normalize_list_name(dest_unit_name)
    return bool(src) and src == dst


@dataclass(frozen=True)
class ProductMatchIndex:
    """Precomputed destination catalog indexes built once per import preview."""

    active_by_id: dict[int, ProductMatchCandidate]
    inactive_by_id: dict[int, ProductMatchCandidate]
    active_by_name: dict[str, list[ProductMatchCandidate]]
    inactive_by_name: dict[str, list[ProductMatchCandidate]]
    active_by_name_and_unit: dict[tuple[str, str], list[ProductMatchCandidate]]

    @classmethod
    def build(cls, products_by_id: dict[int, dict], units: dict[int, str]) -> ProductMatchIndex:
        active_by_id: dict[int, ProductMatchCandidate] = {}
        inactive_by_id: dict[int, ProductMatchCandidate] = {}
        active_by_name: dict[str, list[ProductMatchCandidate]] = {}
        inactive_by_name: dict[str, list[ProductMatchCandidate]] = {}
        active_by_name_and_unit: dict[tuple[str, str], list[ProductMatchCandidate]] = {}

        for pid in sorted(products_by_id):
            prod = products_by_id[pid]
            try:
                is_active = done_flag(prod.get("active", 1))
            except ValueError:
                continue
            uid = _safe_unit_id(prod.get("qu_id_stock"))
            unit_name = units.get(uid) if uid is not None else None
            candidate = ProductMatchCandidate(
                product_id=pid,
                name=str(prod["name"]),
                unit_id=uid,
                unit_name=unit_name,
                active=is_active,
            )
            name_key = normalize_list_name(candidate.name)
            if is_active:
                active_by_id[pid] = candidate
                active_by_name.setdefault(name_key, []).append(candidate)
                if unit_name:
                    unit_key = normalize_list_name(unit_name)
                    if unit_key:
                        active_by_name_and_unit.setdefault((name_key, unit_key), []).append(candidate)
            else:
                inactive_by_id[pid] = candidate
                inactive_by_name.setdefault(name_key, []).append(candidate)

        return cls(
            active_by_id=active_by_id,
            inactive_by_id=inactive_by_id,
            active_by_name=active_by_name,
            inactive_by_name=inactive_by_name,
            active_by_name_and_unit=active_by_name_and_unit,
        )

    def lookup(self, product_id: int) -> ProductMatchCandidate | None:
        return self.active_by_id.get(product_id) or self.inactive_by_id.get(product_id)


def match_imported_item(
    item: ExportedSavedListItem,
    *,
    grocy_available: bool,
    index: ProductMatchIndex | None = None,
    products_by_id: dict[int, dict] | None = None,
    units: dict[int, str] | None = None,
) -> ImportPreviewItem:
    """Propose a safe destination product match using precomputed catalog indexes."""
    base = {
        "source_position": item.position,
        "source_grocy_product_id": item.grocy_product_id,
        "source_product_name": item.product_name,
        "source_stock_unit_id": item.stock_unit_id,
        "source_stock_unit_name": item.stock_unit_name,
    }
    if not grocy_available:
        return ImportPreviewItem(
            **base,
            match_status="grocy_unavailable",
            requires_manual_resolution=True,
            note="Grocy is unavailable; destination products cannot be verified right now.",
        )

    match_index = index or ProductMatchIndex.build(products_by_id or {}, units or {})
    src_name_key = normalize_list_name(item.product_name) if item.product_name else ""
    src_unit_key = normalize_list_name(item.stock_unit_name) if item.stock_unit_name else ""

    # 1. Exact ID + normalized name + compatible stock-unit name match.
    same_id_active = match_index.active_by_id.get(item.grocy_product_id)
    if (
        same_id_active is not None
        and src_name_key
        and normalize_list_name(same_id_active.name) == src_name_key
        and _units_compatible(item.stock_unit_name, same_id_active.unit_name)
    ):
        return ImportPreviewItem(
            **base,
            match_status="exact_match",
            proposed_product_id=same_id_active.product_id,
            proposed_product_name=same_id_active.name,
            proposed_unit_id=same_id_active.unit_id,
            proposed_unit_name=same_id_active.unit_name,
            requires_manual_resolution=False,
            note="Matches destination product ID, name, and stock unit.",
            candidates=[same_id_active],
        )

    # 2. Search active destination products via precomputed name/unit indexes.
    if src_name_key:
        name_matches = match_index.active_by_name.get(src_name_key, [])
        unit_compatible = (
            match_index.active_by_name_and_unit.get((src_name_key, src_unit_key), [])
            if src_unit_key
            else []
        )
        if len(name_matches) == 1 and len(unit_compatible) == 1:
            match = unit_compatible[0]
            return ImportPreviewItem(
                **base,
                match_status="name_unit_match",
                proposed_product_id=match.product_id,
                proposed_product_name=match.name,
                proposed_unit_id=match.unit_id,
                proposed_unit_name=match.unit_name,
                requires_manual_resolution=False,
                note=(
                    f"Matched unique destination product #{match.product_id} by name and stock unit "
                    f"(source ID was #{item.grocy_product_id})."
                ),
                candidates=[match],
            )
        if name_matches:
            reason = (
                "Multiple destination products share this name."
                if len(name_matches) > 1
                else "Destination product name matches, but stock unit could not be verified as compatible."
            )
            return ImportPreviewItem(
                **base,
                match_status="ambiguous",
                requires_manual_resolution=True,
                note=f"{reason} Choose a destination product manually or skip this item.",
                candidates=name_matches[:10],
            )

        # 3. Check inactive destination products matching the normalized name.
        inactive_matches = match_index.inactive_by_name.get(src_name_key, [])
        if inactive_matches:
            return ImportPreviewItem(
                **base,
                match_status="inactive",
                requires_manual_resolution=True,
                note="Matching destination product is inactive in Grocy. Choose an active product or skip this item.",
                candidates=inactive_matches[:5],
            )
    else:
        # Source product_name was omitted (e.g., metadata-only export when Grocy was offline).
        if same_id_active is not None:
            return ImportPreviewItem(
                **base,
                match_status="ambiguous",
                requires_manual_resolution=True,
                note=(
                    f"Source product name is missing; destination #{same_id_active.product_id} is "
                    f"'{same_id_active.name}'. Confirm manually or skip."
                ),
                candidates=[same_id_active],
            )
        same_id_inactive = match_index.inactive_by_id.get(item.grocy_product_id)
        if same_id_inactive is not None:
            return ImportPreviewItem(
                **base,
                match_status="inactive",
                requires_manual_resolution=True,
                note=(
                    f"Source product name is missing and destination #{same_id_inactive.product_id} "
                    f"('{same_id_inactive.name}') is inactive. Choose an active product or skip."
                ),
                candidates=[same_id_inactive],
            )

    # 4. No safe match found; explicitly call out conflicting numeric ID if another product uses it.
    if same_id_active is not None:
        note = (
            f"No matching product found. Destination product #{same_id_active.product_id} is "
            f"'{same_id_active.name}', not '{item.product_name}'. Select a product manually or skip."
        )
    else:
        note = "No matching active product found in Grocy. Select a destination product manually or skip."
    return ImportPreviewItem(
        **base,
        match_status="missing",
        requires_manual_resolution=True,
        note=note,
    )


def suggest_copy_name(source_name: str, taken_keys: set[str]) -> str:
    """Suggest a non-conflicting copy name within the 100-character limit."""
    suffix = " (imported)"
    base = source_name[: 100 - len(suffix)].rstrip()
    candidate = f"{base}{suffix}"
    if normalize_list_name(candidate) not in taken_keys:
        return candidate
    for idx in range(2, 100):
        numbered = f" (imported {idx})"
        trimmed = source_name[: 100 - len(numbered)].rstrip()
        candidate = f"{trimmed}{numbered}"
        if normalize_list_name(candidate) not in taken_keys:
            return candidate
    return f"{source_name[:90].rstrip()} {uuid.uuid4().hex[:8]}"


def export_filename(timestamp_iso: str) -> str:
    compact = (
        timestamp_iso.replace("-", "")
        .replace(":", "")
        .split(".")[0]
        .rstrip("Z")
    )
    return f"pantrybox-saved-lists-{compact}Z.json"


def serialized_export_size_bytes(doc: SavedListExportDocument) -> int:
    """Compute UTF-8 byte length of the pretty-printed export JSON file."""
    return len((json.dumps(doc.model_dump(mode="json"), indent=2) + "\n").encode("utf-8"))
