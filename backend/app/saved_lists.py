"""Transactional SQLite persistence and read-only Grocy hydration for saved lists."""
import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
import sqlite3
from typing import NoReturn
import uuid

from fastapi import HTTPException
import httpx

from app.dashboard import done_flag, rows
from app.database import (
    DatabaseError,
    configured_db_path,
    ensure_ready,
    open_connection,
    read_transaction,
    utc_now,
    write_transaction,
)
from app.dependencies import grocy_config
from app.grocy_client import GrocyClient, GrocyUnavailable
from app.saved_list_models import (
    MAX_DASHBOARD_LISTS,
    MAX_SAFE_INT,
    SavedListDashboardEntry,
    SavedListDashboardResponse,
    SavedListDeleteResult,
    SavedListDetail,
    SavedListProduct,
    SavedListSummary,
    normalize_list_name,
)
from app.saved_list_portability import (
    EXPORT_FORMAT,
    EXPORT_SCHEMA_VERSION,
    MAX_EXPORT_LISTS,
    MAX_PORTABLE_BYTES,
    MAX_PORTABLE_ITEMS_PER_LIST,
    MAX_PORTABLE_TOTAL_ITEMS,
    ExportedSavedList,
    ExportedSavedListItem,
    ImportPreviewList,
    ProductMatchCandidate,
    ProductMatchIndex,
    SavedListExportDocument,
    SavedListImportConfirmRequest,
    SavedListImportPreview,
    SavedListImportResult,
    compute_preview_fingerprint,
    compute_source_document_hash,
    export_filename,
    match_imported_item,
    parse_confirm_bytes,
    parse_import_bytes,
    serialized_export_size_bytes,
    source_structure_from_confirm,
    source_structure_from_document,
    suggest_copy_name,
)
from app.stock_status import (
    ResolvedStock,
    classify_stock_status,
    parse_nonnegative_decimal,
    resolve_product_stock_totals,
    stock_enabled_in_config,
)


def fail(code: str, message: str, status: int) -> NoReturn:
    raise HTTPException(
        status,
        {"code": code, "message": message},
        headers={"Cache-Control": "no-store"},
    )


def _safe_positive_id(value) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if 1 <= value <= MAX_SAFE_INT else None
    if isinstance(value, str):
        stripped = value.strip()
        if stripped.isascii() and stripped.isdigit():
            parsed = int(stripped)
            return parsed if 1 <= parsed <= MAX_SAFE_INT else None
    return None


def _safe_named_map(raw) -> dict[int, str]:
    try:
        entries = rows(raw)
    except ValueError:
        return {}
    result: dict[int, str] = {}
    for item in entries:
        item_id = _safe_positive_id(item.get("id"))
        name = item.get("name")
        if item_id is not None and isinstance(name, str) and name:
            result[item_id] = name
    return result


def _validate_stored_list_row(row: sqlite3.Row) -> tuple[str, str, int, str, str]:
    try:
        list_id = str(uuid.UUID(str(row["id"])))
        name = row["name"]
        revision = row["revision"]
        created_at = row["created_at"]
        updated_at = row["updated_at"]
    except (ValueError, KeyError, TypeError) as exc:
        raise DatabaseError("Corrupt saved_lists row.") from exc
    if (
        not isinstance(name, str)
        or isinstance(revision, bool)
        or not isinstance(revision, int)
        or revision < 1
        or not isinstance(created_at, str)
        or not isinstance(updated_at, str)
    ):
        raise DatabaseError("Corrupt saved_lists row.")
    return list_id, name, revision, created_at, updated_at


def _load_summary(conn: sqlite3.Connection, list_id: str) -> SavedListSummary:
    row = conn.execute(
        "SELECT id, name, revision, created_at, updated_at FROM saved_lists WHERE id = ?",
        (list_id,),
    ).fetchone()
    if row is None:
        fail("not_found", "Saved list not found.", 404)
    uid, name, revision, created_at, updated_at = _validate_stored_list_row(row)
    members = conn.execute(
        """
        SELECT grocy_product_id
        FROM saved_list_products
        WHERE list_id = ?
        ORDER BY display_position ASC, grocy_product_id ASC
        """,
        (list_id,),
    ).fetchall()
    product_ids = [int(item["grocy_product_id"]) for item in members]
    return SavedListSummary(
        id=uid,
        name=name,
        revision=revision,
        product_ids=product_ids,
        item_count=len(product_ids),
        created_at=created_at,
        updated_at=updated_at,
    )


class SavedListStore:
    """Synchronous SQLite operations intended to run off the event loop via asyncio.to_thread."""

    def __init__(self, path: Path):
        self.path = path

    def list_all(self) -> list[SavedListSummary]:
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with read_transaction(conn):
                    list_rows = conn.execute(
                        """
                        SELECT id, name, revision, created_at, updated_at
                        FROM saved_lists
                        ORDER BY name_key ASC, id ASC
                        """
                    ).fetchall()
                    member_rows = conn.execute(
                        """
                        SELECT list_id, grocy_product_id
                        FROM saved_list_products
                        ORDER BY list_id ASC, display_position ASC, grocy_product_id ASC
                        """
                    ).fetchall()
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not read saved lists.") from exc

        by_list: dict[str, list[int]] = {}
        for member in member_rows:
            by_list.setdefault(str(member["list_id"]), []).append(int(member["grocy_product_id"]))

        result: list[SavedListSummary] = []
        for row in list_rows:
            uid, name, revision, created_at, updated_at = _validate_stored_list_row(row)
            product_ids = by_list.get(uid, [])
            result.append(
                SavedListSummary(
                    id=uid,
                    name=name,
                    revision=revision,
                    product_ids=product_ids,
                    item_count=len(product_ids),
                    created_at=created_at,
                    updated_at=updated_at,
                )
            )
        return result

    def get_raw(self, list_id: str) -> tuple[SavedListSummary, list[tuple[int, int, str]]]:
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with read_transaction(conn):
                    row = conn.execute(
                        "SELECT id, name, revision, created_at, updated_at FROM saved_lists WHERE id = ?",
                        (list_id,),
                    ).fetchone()
                    if row is None:
                        fail("not_found", "Saved list not found.", 404)
                    uid, name, revision, created_at, updated_at = _validate_stored_list_row(row)
                    member_rows = conn.execute(
                        """
                        SELECT grocy_product_id, display_position, added_at
                        FROM saved_list_products
                        WHERE list_id = ?
                        ORDER BY display_position ASC, grocy_product_id ASC
                        """,
                        (list_id,),
                    ).fetchall()
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not read saved list details.") from exc

        memberships = [
            (int(item["grocy_product_id"]), int(item["display_position"]), str(item["added_at"]))
            for item in member_rows
        ]
        product_ids = [pid for pid, _, _ in memberships]
        summary = SavedListSummary(
            id=uid,
            name=name,
            revision=revision,
            product_ids=product_ids,
            item_count=len(product_ids),
            created_at=created_at,
            updated_at=updated_at,
        )
        return summary, memberships

    def get_many_raw(
        self, list_ids: list[str]
    ) -> tuple[list[tuple[SavedListSummary, list[tuple[int, int, str]]]], list[str]]:
        unique_ids = list(dict.fromkeys(list_ids))
        if not unique_ids or len(unique_ids) > MAX_DASHBOARD_LISTS:
            fail("validation", "Request between 1 and 25 saved lists.", 422)
        placeholders = ", ".join("?" for _ in unique_ids)
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with read_transaction(conn):
                    list_rows = conn.execute(
                        f"""
                        SELECT id, name, revision, created_at, updated_at
                        FROM saved_lists
                        WHERE id IN ({placeholders})
                        """,
                        unique_ids,
                    ).fetchall()
                    found_rows: dict[str, tuple[str, str, int, str, str]] = {}
                    for row in list_rows:
                        validated = _validate_stored_list_row(row)
                        found_rows[validated[0]] = validated

                    members_by_list: dict[str, list[tuple[int, int, str]]] = {
                        uid: [] for uid in found_rows
                    }
                    if found_rows:
                        found_ids = list(found_rows)
                        member_placeholders = ", ".join("?" for _ in found_ids)
                        member_rows = conn.execute(
                            f"""
                            SELECT list_id, grocy_product_id, display_position, added_at
                            FROM saved_list_products
                            WHERE list_id IN ({member_placeholders})
                            ORDER BY list_id ASC, display_position ASC, grocy_product_id ASC
                            """,
                            found_ids,
                        ).fetchall()
                        for item in member_rows:
                            members_by_list[str(item["list_id"])].append(
                                (
                                    int(item["grocy_product_id"]),
                                    int(item["display_position"]),
                                    str(item["added_at"]),
                                )
                            )
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not read saved lists.") from exc

        found_entries: list[tuple[SavedListSummary, list[tuple[int, int, str]]]] = []
        missing_ids: list[str] = []
        for requested_id in unique_ids:
            row_tuple = found_rows.get(requested_id)
            if row_tuple is None:
                missing_ids.append(requested_id)
                continue
            uid, name, revision, created_at, updated_at = row_tuple
            memberships = members_by_list[uid]
            product_ids = [pid for pid, _, _ in memberships]
            summary = SavedListSummary(
                id=uid,
                name=name,
                revision=revision,
                product_ids=product_ids,
                item_count=len(product_ids),
                created_at=created_at,
                updated_at=updated_at,
            )
            found_entries.append((summary, memberships))
        return found_entries, missing_ids

    def export_raw(
        self, list_ids: list[str] | None = None
    ) -> list[tuple[SavedListSummary, list[tuple[int, int, str]]]]:
        if list_ids is not None:
            unique_ids = list(dict.fromkeys(list_ids))
            if not unique_ids or len(unique_ids) > MAX_EXPORT_LISTS:
                fail(
                    "export_limit_exceeded",
                    f"Select between 1 and {MAX_EXPORT_LISTS} saved lists to export.",
                    422,
                )
        else:
            unique_ids = None

        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with read_transaction(conn):
                    if unique_ids is None:
                        list_rows = conn.execute(
                            """
                            SELECT id, name, revision, created_at, updated_at
                            FROM saved_lists
                            ORDER BY name_key ASC, id ASC
                            LIMIT ?
                            """,
                            (MAX_EXPORT_LISTS + 1,),
                        ).fetchall()
                        if len(list_rows) > MAX_EXPORT_LISTS:
                            fail(
                                "export_limit_exceeded",
                                f"More than {MAX_EXPORT_LISTS} saved lists exist; select up to {MAX_EXPORT_LISTS} saved lists to export.",
                                422,
                            )
                        ordered_validated = [_validate_stored_list_row(row) for row in list_rows]
                    else:
                        placeholders = ", ".join("?" for _ in unique_ids)
                        list_rows = conn.execute(
                            f"""
                            SELECT id, name, revision, created_at, updated_at
                            FROM saved_lists
                            WHERE id IN ({placeholders})
                            """,
                            unique_ids,
                        ).fetchall()
                        by_id: dict[str, tuple[str, str, int, str, str]] = {}
                        for row in list_rows:
                            validated = _validate_stored_list_row(row)
                            by_id[validated[0]] = validated
                        missing = [uid for uid in unique_ids if uid not in by_id]
                        if missing:
                            fail("not_found", "One or more selected saved lists were not found.", 404)
                        ordered_validated = [by_id[uid] for uid in unique_ids]

                    found_ids = [item[0] for item in ordered_validated]
                    members_by_list: dict[str, list[tuple[int, int, str]]] = {uid: [] for uid in found_ids}
                    if found_ids:
                        placeholders = ", ".join("?" for _ in found_ids)
                        member_rows = conn.execute(
                            f"""
                            SELECT list_id, grocy_product_id, display_position, added_at
                            FROM saved_list_products
                            WHERE list_id IN ({placeholders})
                            ORDER BY list_id ASC, display_position ASC, grocy_product_id ASC
                            """,
                            found_ids,
                        ).fetchall()
                        for item in member_rows:
                            members_by_list[str(item["list_id"])].append(
                                (
                                    int(item["grocy_product_id"]),
                                    int(item["display_position"]),
                                    str(item["added_at"]),
                                )
                            )
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not read saved lists for export.") from exc

        result: list[tuple[SavedListSummary, list[tuple[int, int, str]]]] = []
        total_items = 0
        for uid, name, revision, created_at, updated_at in ordered_validated:
            memberships = members_by_list[uid]
            if len(memberships) > MAX_PORTABLE_ITEMS_PER_LIST:
                fail(
                    "export_limit_exceeded",
                    f"Saved list '{name}' has {len(memberships)} items, exceeding the {MAX_PORTABLE_ITEMS_PER_LIST}-item portability limit. Export other lists separately or reduce items before exporting.",
                    422,
                )
            total_items += len(memberships)
            if total_items > MAX_PORTABLE_TOTAL_ITEMS:
                fail(
                    "export_limit_exceeded",
                    f"Selected saved lists exceed the {MAX_PORTABLE_TOTAL_ITEMS}-item portability limit. Export fewer saved lists at a time.",
                    422,
                )
            product_ids = [pid for pid, _, _ in memberships]
            summary = SavedListSummary(
                id=uid,
                name=name,
                revision=revision,
                product_ids=product_ids,
                item_count=len(product_ids),
                created_at=created_at,
                updated_at=updated_at,
            )
            result.append((summary, memberships))
        return result

    def snapshot_list_headers(self) -> list[tuple[str, str, str, int]]:
        """Return (id, name, name_key, revision) for all existing lists in one snapshot."""
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with read_transaction(conn):
                    rows_db = conn.execute(
                        "SELECT id, name, name_key, revision FROM saved_lists ORDER BY name_key ASC, id ASC"
                    ).fetchall()
        except DatabaseError:
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not read existing saved lists.") from exc
        return [
            (str(r["id"]), str(r["name"]), str(r["name_key"]), int(r["revision"]))
            for r in rows_db
        ]

    def import_lists_atomic(
        self,
        request: SavedListImportConfirmRequest,
        *,
        grocy_available: bool,
        products_by_id: dict[int, dict],
        units: dict[int, str],
    ) -> SavedListImportResult:
        """Revalidate fingerprint & conflicts and insert all selected lists in ONE SQLite transaction."""
        now = utc_now()
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with write_transaction(conn):
                    existing_rows = conn.execute(
                        "SELECT id, name, name_key, revision FROM saved_lists ORDER BY name_key ASC, id ASC"
                    ).fetchall()
                    existing_headers = [
                        (str(r["id"]), str(r["name_key"]), int(r["revision"]))
                        for r in existing_rows
                    ]
                    current_fp = compute_preview_fingerprint(
                        request.source_document_hash,
                        source_structure_from_confirm(request),
                        existing_headers,
                        grocy_available,
                        products_by_id,
                        units,
                    )
                    if current_fp != request.preview_fingerprint:
                        fail(
                            "stale_preview",
                            "Household saved lists or Grocy products changed since preview. Run Preview again before confirming.",
                            409,
                        )

                    existing_ids = {uid for uid, _, _ in existing_headers}
                    existing_keys = {key for _, key, _ in existing_headers}
                    batch_ids: set[str] = set()
                    batch_keys: set[str] = set()

                    created_ids: list[str] = []
                    skipped_lists = 0
                    skipped_items = 0

                    for plan in request.lists:
                        if plan.action == "skip":
                            skipped_lists += 1
                            continue

                        name_key = normalize_list_name(plan.target_name)
                        if name_key in existing_keys or name_key in batch_keys:
                            fail(
                                "conflict",
                                f"A saved list named '{plan.target_name}' already exists. Rename or skip it before importing.",
                                409,
                            )

                        if plan.action == "create":
                            target_id = str(plan.source_id)
                            if target_id in existing_ids or target_id in batch_ids:
                                fail(
                                    "conflict",
                                    f"Saved list ID for '{plan.target_name}' already exists. Import it as a new copy or skip it.",
                                    409,
                                )
                        else:
                            target_id = str(uuid.uuid4())
                            while target_id in existing_ids or target_id in batch_ids:
                                target_id = str(uuid.uuid4())

                        batch_ids.add(target_id)
                        batch_keys.add(name_key)

                        try:
                            conn.execute(
                                """
                                INSERT INTO saved_lists (id, name, name_key, revision, created_at, updated_at)
                                VALUES (?, ?, ?, 1, ?, ?)
                                """,
                                (target_id, plan.target_name, name_key, now, now),
                            )
                        except sqlite3.IntegrityError:
                            fail(
                                "conflict",
                                f"Saved list '{plan.target_name}' conflicted with an existing list. Refresh and preview again.",
                                409,
                            )

                        ordered_items = sorted(plan.items, key=lambda item: item.source_position)
                        pos = 0
                        for item in ordered_items:
                            if item.action == "skip":
                                skipped_items += 1
                                continue
                            try:
                                conn.execute(
                                    """
                                    INSERT INTO saved_list_products (list_id, grocy_product_id, display_position, added_at)
                                    VALUES (?, ?, ?, ?)
                                    """,
                                    (target_id, item.destination_product_id, pos, now),
                                )
                            except sqlite3.IntegrityError:
                                fail(
                                    "duplicate_destination_product",
                                    f"Duplicate destination product in '{plan.target_name}'. Resolve duplicate mappings before confirming.",
                                    422,
                                )
                            pos += 1
                        created_ids.append(target_id)

                    created_summaries = [_load_summary(conn, uid) for uid in created_ids]
                    return SavedListImportResult(
                        created_lists=created_summaries,
                        skipped_list_count=skipped_lists,
                        skipped_item_count=skipped_items,
                    )
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not import saved lists.") from exc

    def create(self, name: str) -> SavedListSummary:
        list_id = str(uuid.uuid4())
        key = normalize_list_name(name)
        now = utc_now()
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with write_transaction(conn):
                    existing = conn.execute(
                        "SELECT id FROM saved_lists WHERE name_key = ?",
                        (key,),
                    ).fetchone()
                    if existing is not None:
                        fail("duplicate", "A saved list with this name already exists.", 409)
                    try:
                        conn.execute(
                            """
                            INSERT INTO saved_lists (id, name, name_key, revision, created_at, updated_at)
                            VALUES (?, ?, ?, 1, ?, ?)
                            """,
                            (list_id, name, key, now, now),
                        )
                    except sqlite3.IntegrityError:
                        fail("duplicate", "A saved list with this name already exists.", 409)
                    return _load_summary(conn, list_id)
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not create saved list.") from exc

    def rename(self, list_id: str, name: str, expected_revision: int) -> SavedListSummary:
        key = normalize_list_name(name)
        now = utc_now()
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with write_transaction(conn):
                    row = conn.execute(
                        "SELECT id, name, revision FROM saved_lists WHERE id = ?",
                        (list_id,),
                    ).fetchone()
                    if row is None:
                        fail("not_found", "Saved list not found.", 404)
                    if row["revision"] != expected_revision:
                        fail("stale", "This saved list changed. Refresh and review it before renaming.", 409)
                    if row["name"] == name:
                        return _load_summary(conn, list_id)
                    duplicate = conn.execute(
                        "SELECT id FROM saved_lists WHERE name_key = ? AND id != ?",
                        (key, list_id),
                    ).fetchone()
                    if duplicate is not None:
                        fail("duplicate", "A saved list with this name already exists.", 409)
                    try:
                        cursor = conn.execute(
                            """
                            UPDATE saved_lists
                            SET name = ?, name_key = ?, revision = revision + 1, updated_at = ?
                            WHERE id = ? AND revision = ?
                            """,
                            (name, key, now, list_id, expected_revision),
                        )
                    except sqlite3.IntegrityError:
                        fail("duplicate", "A saved list with this name already exists.", 409)
                    if cursor.rowcount != 1:
                        fail("stale", "This saved list changed. Refresh and review it before renaming.", 409)
                    return _load_summary(conn, list_id)
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not rename saved list.") from exc

    def delete(self, list_id: str, expected_revision: int) -> SavedListDeleteResult:
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with write_transaction(conn):
                    row = conn.execute(
                        "SELECT revision FROM saved_lists WHERE id = ?",
                        (list_id,),
                    ).fetchone()
                    if row is None:
                        fail("not_found", "Saved list not found.", 404)
                    if row["revision"] != expected_revision:
                        fail("stale", "This saved list changed. Refresh and review it before deleting.", 409)
                    cursor = conn.execute(
                        "DELETE FROM saved_lists WHERE id = ? AND revision = ?",
                        (list_id, expected_revision),
                    )
                    if cursor.rowcount != 1:
                        fail("stale", "This saved list changed. Refresh and review it before deleting.", 409)
                    return SavedListDeleteResult(ok=True, id=list_id)
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not delete saved list.") from exc

    def check_can_add_product(self, list_id: str, product_id: int) -> None:
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with read_transaction(conn):
                    exists = conn.execute(
                        "SELECT 1 FROM saved_lists WHERE id = ?",
                        (list_id,),
                    ).fetchone()
                    if exists is None:
                        fail("not_found", "Saved list not found.", 404)
                    duplicate = conn.execute(
                        """
                        SELECT 1 FROM saved_list_products
                        WHERE list_id = ? AND grocy_product_id = ?
                        """,
                        (list_id, product_id),
                    ).fetchone()
                    if duplicate is not None:
                        fail("duplicate", "This product is already in the saved list.", 409)
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not inspect saved list membership.") from exc

    def add_product(self, list_id: str, product_id: int) -> SavedListSummary:
        now = utc_now()
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with write_transaction(conn):
                    exists = conn.execute(
                        "SELECT 1 FROM saved_lists WHERE id = ?",
                        (list_id,),
                    ).fetchone()
                    if exists is None:
                        fail("not_found", "Saved list not found.", 404)
                    pos_row = conn.execute(
                        "SELECT COALESCE(MAX(display_position) + 1, 0) AS next_pos FROM saved_list_products WHERE list_id = ?",
                        (list_id,),
                    ).fetchone()
                    next_pos = int(pos_row["next_pos"])
                    try:
                        conn.execute(
                            """
                            INSERT INTO saved_list_products (list_id, grocy_product_id, display_position, added_at)
                            VALUES (?, ?, ?, ?)
                            """,
                            (list_id, product_id, next_pos, now),
                        )
                    except sqlite3.IntegrityError:
                        fail("duplicate", "This product is already in the saved list.", 409)
                    conn.execute(
                        "UPDATE saved_lists SET revision = revision + 1, updated_at = ? WHERE id = ?",
                        (now, list_id),
                    )
                    return _load_summary(conn, list_id)
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not add product to saved list.") from exc

    def remove_product(self, list_id: str, product_id: int) -> SavedListSummary:
        now = utc_now()
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with write_transaction(conn):
                    exists = conn.execute(
                        "SELECT 1 FROM saved_lists WHERE id = ?",
                        (list_id,),
                    ).fetchone()
                    if exists is None:
                        fail("not_found", "Saved list not found.", 404)
                    cursor = conn.execute(
                        "DELETE FROM saved_list_products WHERE list_id = ? AND grocy_product_id = ?",
                        (list_id, product_id),
                    )
                    if cursor.rowcount == 0:
                        fail("membership_not_found", "That product is not in this saved list.", 404)
                    conn.execute(
                        "UPDATE saved_lists SET revision = revision + 1, updated_at = ? WHERE id = ?",
                        (now, list_id),
                    )
                    return _load_summary(conn, list_id)
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not remove product from saved list.") from exc

    def reorder(self, list_id: str, product_ids: list[int], expected_revision: int) -> SavedListSummary:
        now = utc_now()
        try:
            with open_connection(self.path) as conn:
                ensure_ready(conn)
                with write_transaction(conn):
                    row = conn.execute(
                        "SELECT revision FROM saved_lists WHERE id = ?",
                        (list_id,),
                    ).fetchone()
                    if row is None:
                        fail("not_found", "Saved list not found.", 404)
                    if row["revision"] != expected_revision:
                        fail("stale", "This saved list changed. Refresh and review it before reordering.", 409)
                    current_rows = conn.execute(
                        """
                        SELECT grocy_product_id
                        FROM saved_list_products
                        WHERE list_id = ?
                        ORDER BY display_position ASC, grocy_product_id ASC
                        """,
                        (list_id,),
                    ).fetchall()
                    current_ids = [int(item["grocy_product_id"]) for item in current_rows]
                    if len(product_ids) != len(current_ids) or set(product_ids) != set(current_ids):
                        fail("validation", "Reorder must include every current list item exactly once.", 422)
                    if product_ids == current_ids:
                        return _load_summary(conn, list_id)
                    conn.executemany(
                        """
                        UPDATE saved_list_products
                        SET display_position = ?
                        WHERE list_id = ? AND grocy_product_id = ?
                        """,
                        [(position, list_id, pid) for position, pid in enumerate(product_ids)],
                    )
                    cursor = conn.execute(
                        """
                        UPDATE saved_lists
                        SET revision = revision + 1, updated_at = ?
                        WHERE id = ? AND revision = ?
                        """,
                        (now, list_id, expected_revision),
                    )
                    if cursor.rowcount != 1:
                        fail("stale", "This saved list changed. Refresh and review it before reordering.", 409)
                    return _load_summary(conn, list_id)
        except (DatabaseError, HTTPException):
            raise
        except sqlite3.Error as exc:
            raise DatabaseError("Could not reorder saved list.") from exc


@dataclass(frozen=True)
class _HydrationContext:
    grocy_available: bool
    stock_available: bool | None
    products_by_id: dict[int, dict]
    units: dict[int, str]
    locations: dict[int, str]
    stock_totals: dict[int, ResolvedStock]


class SavedListService:
    """Async facade coordinating SQLite metadata persistence and read-only Grocy lookups."""

    def __init__(self, write_lock: asyncio.Lock, db_override=None, grocy_transport=None):
        self.write_lock = write_lock
        self.db_override = db_override
        self.grocy_transport = grocy_transport

    def _store(self) -> SavedListStore:
        try:
            return SavedListStore(configured_db_path(self.db_override))
        except DatabaseError:
            fail(
                "storage_unavailable",
                "Saved-list storage is currently unavailable. Other Grocy features remain available.",
                503,
            )

    async def _run_read(self, fn, *args, **kwargs):
        try:
            return await asyncio.to_thread(fn, *args, **kwargs)
        except DatabaseError:
            fail(
                "storage_unavailable",
                "Saved-list storage is currently unavailable. Other Grocy features remain available.",
                503,
            )

    async def _run_write(self, fn, *args, **kwargs):
        async with self.write_lock:
            try:
                return await asyncio.to_thread(fn, *args, **kwargs)
            except DatabaseError:
                fail(
                    "storage_unavailable",
                    "Saved-list storage is currently unavailable. Other Grocy features remain available.",
                    503,
                )

    @asynccontextmanager
    async def _grocy_client(self):
        url, key = grocy_config()
        options = {"transport": self.grocy_transport} if self.grocy_transport is not None else {}
        async with httpx.AsyncClient(
            base_url=f"{url}/api/",
            headers={"GROCY-API-KEY": key},
            timeout=10.0,
            **options,
        ) as http:
            yield GrocyClient(http)

    async def _verify_active_grocy_product(self, product_id: int) -> None:
        try:
            async with self._grocy_client() as client:
                record = await client.get(f"objects/products/{product_id}")
        except HTTPException as exc:
            if exc.status_code == 503:
                fail("grocy_unavailable", "Grocy connection is not configured.", 503)
            raise
        except GrocyUnavailable as exc:
            if exc.status_code == 404:
                fail("product_not_found", "That Grocy product does not exist.", 404)
            fail(
                "grocy_unavailable",
                "Could not verify the product in Grocy. Try again when Grocy is available.",
                502,
            )

        if not isinstance(record, dict):
            fail("grocy_unavailable", "Grocy returned unsupported product data.", 502)
        try:
            if _safe_positive_id(record.get("id")) != product_id:
                raise ValueError("Unexpected product identifier")
            active = done_flag(record.get("active", 1))
        except (KeyError, TypeError, ValueError):
            fail("grocy_unavailable", "Grocy returned unsupported product data.", 502)
        if not active:
            fail("inactive_product", "Inactive Grocy products cannot be added to a saved list.", 422)

    async def list_all(self) -> list[SavedListSummary]:
        store = self._store()
        return await self._run_read(store.list_all)

    async def create(self, name: str) -> SavedListSummary:
        store = self._store()
        return await self._run_write(store.create, name)

    async def _load_hydration_context(self, *, include_stock: bool) -> _HydrationContext:
        stock_available: bool | None = False if include_stock else None
        stock_totals: dict[int, ResolvedStock] = {}
        try:
            async with self._grocy_client() as client:
                raw_products, raw_units, raw_locations = await asyncio.gather(
                    client.get("objects/products"),
                    client.get("objects/quantity_units"),
                    client.get("objects/locations"),
                )
                units = _safe_named_map(raw_units)
                locations = _safe_named_map(raw_locations)
                products_by_id: dict[int, dict] = {}
                for product in rows(raw_products):
                    pid = _safe_positive_id(product.get("id"))
                    if pid is None or not isinstance(product.get("name"), str):
                        raise ValueError("Invalid product record")
                    products_by_id[pid] = product

                if include_stock:
                    try:
                        raw_config, raw_stock, raw_entries = await asyncio.gather(
                            client.get("system/config"),
                            client.get("stock"),
                            client.get("objects/stock"),
                        )
                        if stock_enabled_in_config(raw_config):
                            stock_totals = resolve_product_stock_totals(
                                raw_stock,
                                raw_entries,
                                products_by_id,
                            )
                            stock_available = True
                        else:
                            stock_available = False
                    except (HTTPException, GrocyUnavailable, ValueError, TypeError, KeyError):
                        stock_available = False
        except (HTTPException, GrocyUnavailable, ValueError, TypeError, KeyError):
            return _HydrationContext(
                grocy_available=False,
                stock_available=False if include_stock else None,
                products_by_id={},
                units={},
                locations={},
                stock_totals={},
            )

        return _HydrationContext(
            grocy_available=True,
            stock_available=stock_available,
            products_by_id=products_by_id,
            units=units,
            locations=locations,
            stock_totals=stock_totals,
        )

    @staticmethod
    def _hydrate_product_fields(
        pid: int,
        ctx: _HydrationContext,
        *,
        include_stock: bool,
    ) -> dict[str, object]:
        if not ctx.grocy_available:
            return {
                "status": "unavailable",
                "stock_status": "unavailable" if include_stock else None,
                "needs_attention": None,
            }
        product = ctx.products_by_id.get(pid)
        if product is None:
            return {
                "status": "missing",
                "stock_status": "missing" if include_stock else None,
                "needs_attention": None,
            }
        try:
            active = done_flag(product.get("active", 1))
        except ValueError:
            return {
                "status": "unavailable",
                "stock_status": "unavailable" if include_stock else None,
                "needs_attention": None,
            }
        unit_id = _safe_positive_id(product.get("qu_id_stock"))
        location_id = _safe_positive_id(product.get("location_id"))
        product_status = "active" if active else "inactive"
        fields: dict[str, object] = {
            "status": product_status,
            "name": product["name"],
            "unit_id": unit_id,
            "unit_name": ctx.units.get(unit_id) if unit_id is not None else None,
            "location_id": location_id,
            "location_name": ctx.locations.get(location_id) if location_id is not None else None,
            "active": active,
        }
        if include_stock:
            # Never fabricate a minimum of 0 when min_stock_amount is missing or malformed.
            min_stock = parse_nonnegative_decimal(product.get("min_stock_amount"))
            resolved = ctx.stock_totals.get(pid) if ctx.stock_available else None
            current_stock = resolved.amount if resolved is not None else None
            is_aggregated = (
                resolved.is_aggregated
                if resolved is not None and current_stock is not None and active
                else None
            )
            status_val, attention = classify_stock_status(
                product_status=product_status,
                current_stock=current_stock,
                min_stock_amount=min_stock,
            )
            fields.update(
                {
                    "current_stock": float(current_stock) if current_stock is not None and active else None,
                    "min_stock_amount": float(min_stock) if min_stock is not None else None,
                    "stock_status": status_val,
                    "needs_attention": attention,
                    "is_aggregated_stock": is_aggregated,
                }
            )
        return fields

    async def detail(self, list_id: str, *, include_stock: bool = False) -> SavedListDetail:
        store = self._store()
        summary, memberships = await self._run_read(store.get_raw, list_id)
        if not memberships:
            return SavedListDetail(
                **summary.model_dump(),
                grocy_available=True,
                stock_available=True if include_stock else None,
                items=[],
            )

        ctx = await self._load_hydration_context(include_stock=include_stock)
        items = [
            SavedListProduct(
                grocy_product_id=pid,
                display_position=pos,
                added_at=added_at,
                **self._hydrate_product_fields(pid, ctx, include_stock=include_stock),
            )
            for pid, pos, added_at in memberships
        ]
        return SavedListDetail(
            **summary.model_dump(),
            grocy_available=ctx.grocy_available,
            stock_available=ctx.stock_available,
            items=items,
        )

    async def dashboard(self, list_ids: list[str]) -> SavedListDashboardResponse:
        store = self._store()
        found_entries, missing_ids = await self._run_read(store.get_many_raw, list_ids)
        has_members = any(bool(memberships) for _, memberships in found_entries)
        if not has_members:
            return SavedListDashboardResponse(
                grocy_available=True,
                stock_available=True,
                lists=[
                    SavedListDashboardEntry(
                        **summary.model_dump(),
                        grocy_available=True,
                        stock_available=True,
                        items=[],
                        attention_count=0,
                        unavailable_count=0,
                    )
                    for summary, _ in found_entries
                ],
                missing_list_ids=missing_ids,
            )

        ctx = await self._load_hydration_context(include_stock=True)
        # Assess each unique Grocy product once and reuse across overlapping lists.
        assessed_cache: dict[int, dict[str, object]] = {}
        entries: list[SavedListDashboardEntry] = []
        for summary, memberships in found_entries:
            items: list[SavedListProduct] = []
            for pid, pos, added_at in memberships:
                base = assessed_cache.get(pid)
                if base is None:
                    base = self._hydrate_product_fields(pid, ctx, include_stock=True)
                    assessed_cache[pid] = base
                items.append(
                    SavedListProduct(
                        grocy_product_id=pid,
                        display_position=pos,
                        added_at=added_at,
                        **base,
                    )
                )
            attention_count = sum(1 for item in items if item.needs_attention is True)
            unavailable_count = sum(1 for item in items if item.stock_status == "unavailable")
            entries.append(
                SavedListDashboardEntry(
                    **summary.model_dump(),
                    grocy_available=ctx.grocy_available,
                    stock_available=bool(ctx.stock_available),
                    items=items,
                    attention_count=attention_count,
                    unavailable_count=unavailable_count,
                )
            )
        return SavedListDashboardResponse(
            grocy_available=ctx.grocy_available,
            stock_available=bool(ctx.stock_available),
            lists=entries,
            missing_list_ids=missing_ids,
        )

    async def rename(self, list_id: str, name: str, expected_revision: int) -> SavedListSummary:
        store = self._store()
        return await self._run_write(store.rename, list_id, name, expected_revision)

    async def delete(self, list_id: str, expected_revision: int) -> SavedListDeleteResult:
        store = self._store()
        return await self._run_write(store.delete, list_id, expected_revision)

    async def add_product(self, list_id: str, product_id: int) -> SavedListSummary:
        store = self._store()
        # Keep SQLite write transactions closed while awaiting Grocy HTTP I/O.
        await self._run_read(store.check_can_add_product, list_id, product_id)
        await self._verify_active_grocy_product(product_id)
        return await self._run_write(store.add_product, list_id, product_id)

    async def remove_product(self, list_id: str, product_id: int) -> SavedListSummary:
        store = self._store()
        return await self._run_write(store.remove_product, list_id, product_id)

    async def reorder(self, list_id: str, product_ids: list[int], expected_revision: int) -> SavedListSummary:
        store = self._store()
        return await self._run_write(store.reorder, list_id, product_ids, expected_revision)

    async def _load_catalog_metadata(self) -> tuple[bool, dict[int, dict], dict[int, str]]:
        """Read-only bulk Grocy product + stock-unit metadata fetch for export/import."""
        try:
            async with self._grocy_client() as client:
                raw_products, raw_units = await asyncio.gather(
                    client.get("objects/products"),
                    client.get("objects/quantity_units"),
                )
                units = _safe_named_map(raw_units)
                products_by_id: dict[int, dict] = {}
                for product in rows(raw_products):
                    pid = _safe_positive_id(product.get("id"))
                    if pid is None or not isinstance(product.get("name"), str):
                        raise ValueError("Invalid product record")
                    products_by_id[pid] = product
                return True, products_by_id, units
        except (HTTPException, GrocyUnavailable, ValueError, TypeError, KeyError):
            return False, {}, {}

    async def export_lists(
        self, list_ids: list[str] | None = None
    ) -> tuple[SavedListExportDocument, str]:
        store = self._store()
        exported_at = utc_now()
        entries = await self._run_read(store.export_raw, list_ids)
        has_members = any(bool(memberships) for _, memberships in entries)

        warnings: list[str] = []
        grocy_ok = True
        grocy_complete = True
        products_by_id: dict[int, dict] = {}
        units: dict[int, str] = {}

        if has_members:
            grocy_ok, products_by_id, units = await self._load_catalog_metadata()
            if not grocy_ok:
                grocy_complete = False
                warnings.append(
                    "Grocy was unavailable during export. Product names and stock units are omitted; "
                    "importing into another Grocy installation will require manual product selection."
                )

        missing_count = 0
        inactive_count = 0
        exported_lists: list[ExportedSavedList] = []

        for summary, memberships in entries:
            items: list[ExportedSavedListItem] = []
            for pos, (pid, _, _) in enumerate(memberships):
                product = products_by_id.get(pid) if grocy_ok else None
                if product is None:
                    if grocy_ok:
                        missing_count += 1
                        grocy_complete = False
                    items.append(
                        ExportedSavedListItem(
                            position=pos,
                            grocy_product_id=pid,
                            product_name=None,
                            stock_unit_id=None,
                            stock_unit_name=None,
                        )
                    )
                    continue
                try:
                    if not done_flag(product.get("active", 1)):
                        inactive_count += 1
                except ValueError:
                    grocy_complete = False
                unit_id = _safe_positive_id(product.get("qu_id_stock"))
                unit_name = units.get(unit_id) if unit_id is not None else None
                if unit_id is None or unit_name is None:
                    grocy_complete = False
                items.append(
                    ExportedSavedListItem(
                        position=pos,
                        grocy_product_id=pid,
                        product_name=product["name"],
                        stock_unit_id=unit_id,
                        stock_unit_name=unit_name,
                    )
                )
            exported_lists.append(
                ExportedSavedList(id=uuid.UUID(summary.id), name=summary.name, items=items)
            )

        if missing_count > 0:
            warnings.append(
                f"{missing_count} referenced product(s) were missing in Grocy during export and have no name or unit metadata."
            )
        if inactive_count > 0:
            warnings.append(
                f"{inactive_count} referenced product(s) are inactive in Grocy."
            )

        if not exported_lists:
            warnings.append(
                "No saved lists exist to export. Empty export files cannot be imported."
            )

        doc = SavedListExportDocument(
            format=EXPORT_FORMAT,
            schema_version=EXPORT_SCHEMA_VERSION,
            exported_at=exported_at,
            grocy_metadata_complete=grocy_complete,
            warnings=warnings,
            lists=exported_lists,
        )
        if serialized_export_size_bytes(doc) > MAX_PORTABLE_BYTES:
            fail(
                "export_limit_exceeded",
                f"Exported JSON exceeds the {MAX_PORTABLE_BYTES // 1024} KiB portability limit. Select fewer saved lists to export.",
                422,
            )
        return doc, export_filename(exported_at)

    async def preview_import(
        self, raw_bytes: bytes, *, verify_product_ids: list[int] | None = None
    ) -> SavedListImportPreview:
        doc, error = parse_import_bytes(raw_bytes)
        if error is not None or doc is None:
            code, message, status = error or ("validation", "Invalid import file.", 422)
            fail(code, message, status)

        store = self._store()
        existing_headers = await self._run_read(store.snapshot_list_headers)
        grocy_ok, products_by_id, units = await self._load_catalog_metadata()

        source_doc_hash = compute_source_document_hash(doc)
        source_struct = source_structure_from_document(doc)
        fingerprint = compute_preview_fingerprint(
            source_doc_hash,
            source_struct,
            [(uid, key, rev) for uid, _, key, rev in existing_headers],
            grocy_ok,
            products_by_id,
            units,
        )

        match_index = ProductMatchIndex.build(products_by_id, units) if grocy_ok else None
        verified_products: list[ProductMatchCandidate] = []
        if grocy_ok and match_index is not None and verify_product_ids:
            for pid in dict.fromkeys(verify_product_ids):
                found = match_index.lookup(pid)
                if found is not None:
                    verified_products.append(found)

        existing_by_id = {uid: name for uid, name, _, _ in existing_headers}
        existing_by_key = {key: (uid, name) for uid, name, key, _ in existing_headers}
        taken_keys = set(existing_by_key)

        warnings: list[str] = []
        if not doc.grocy_metadata_complete:
            warnings.append(
                "This export file was created with incomplete Grocy product metadata. Review all product mappings carefully."
            )
        if not grocy_ok:
            warnings.append(
                "Grocy is currently unavailable. Destination products cannot be verified, so importing lists with products is paused."
            )

        preview_lists: list[ImportPreviewList] = []
        for entry in doc.lists:
            src_id = str(entry.id)
            src_key = normalize_list_name(entry.name)
            id_hit = src_id in existing_by_id
            name_hit = src_key in existing_by_key

            if id_hit and name_hit:
                conflict_status = "id_and_name_conflict"
                existing_id = src_id
                existing_name = existing_by_id[src_id]
            elif id_hit:
                conflict_status = "id_conflict"
                existing_id = src_id
                existing_name = existing_by_id[src_id]
            elif name_hit:
                conflict_status = "name_conflict"
                existing_id, existing_name = existing_by_key[src_key]
            else:
                conflict_status = "none"
                existing_id = None
                existing_name = None

            if conflict_status == "none":
                suggested_action = "create"
                suggested_name = entry.name
                taken_keys.add(src_key)
            else:
                suggested_action = "create_copy"
                suggested_name = suggest_copy_name(entry.name, taken_keys)
                taken_keys.add(normalize_list_name(suggested_name))

            preview_items = [
                match_imported_item(
                    item,
                    grocy_available=grocy_ok,
                    index=match_index,
                )
                for item in entry.items
            ]
            preview_lists.append(
                ImportPreviewList(
                    source_id=src_id,
                    source_name=entry.name,
                    conflict_status=conflict_status,
                    existing_list_id=existing_id,
                    existing_list_name=existing_name,
                    suggested_action=suggested_action,
                    suggested_name=suggested_name,
                    items=preview_items,
                )
            )

        return SavedListImportPreview(
            format=EXPORT_FORMAT,
            schema_version=EXPORT_SCHEMA_VERSION,
            exported_at=doc.exported_at,
            grocy_available=grocy_ok,
            source_document_hash=source_doc_hash,
            preview_fingerprint=fingerprint,
            warnings=warnings,
            verified_products=verified_products,
            lists=preview_lists,
        )

    async def confirm_import_bytes(self, raw_bytes: bytes) -> SavedListImportResult:
        request, error = parse_confirm_bytes(raw_bytes)
        if error is not None or request is None:
            code, message, status = error or ("validation", "Invalid import confirmation.", 422)
            fail(code, message, status)
        return await self.confirm_import(request)

    async def confirm_import(
        self, request: SavedListImportConfirmRequest
    ) -> SavedListImportResult:
        active_plans = [plan for plan in request.lists if plan.action != "skip"]
        if not active_plans:
            fail("nothing_to_import", "Select at least one saved list to import.", 422)

        # Pre-validate duplicate destination products per list and duplicate target names across lists.
        seen_names: set[str] = set()
        mapped_product_ids: set[int] = set()
        for plan in active_plans:
            key = normalize_list_name(plan.target_name)
            if key in seen_names:
                fail(
                    "duplicate_in_import",
                    f"Two imported lists share the name '{plan.target_name}'. Choose distinct names before confirming.",
                    409,
                )
            seen_names.add(key)

            seen_dest: set[int] = set()
            for item in plan.items:
                if item.action == "map":
                    assert item.destination_product_id is not None
                    if item.destination_product_id in seen_dest:
                        fail(
                            "duplicate_destination_product",
                            f"Multiple items map to the same destination product in '{plan.target_name}'. Skip or remap duplicates before confirming.",
                            422,
                        )
                    seen_dest.add(item.destination_product_id)
                    mapped_product_ids.add(item.destination_product_id)

        # Verify destination products against fresh Grocy data OUTSIDE the SQLite write transaction.
        grocy_ok, products_by_id, units = await self._load_catalog_metadata()
        if mapped_product_ids and not grocy_ok:
            fail(
                "grocy_unavailable",
                "Grocy could not be reached to verify destination products. No saved lists were imported.",
                502,
            )

        for dest_id in mapped_product_ids:
            prod = products_by_id.get(dest_id)
            if prod is None:
                fail(
                    "stale_preview",
                    f"Destination product #{dest_id} is no longer present in Grocy. Preview the import again.",
                    409,
                )
            try:
                active = done_flag(prod.get("active", 1))
            except ValueError:
                active = False
            if not active:
                fail(
                    "stale_preview",
                    f"Destination product '{prod['name']}' is inactive in Grocy and cannot be imported. Preview again.",
                    409,
                )

        store = self._store()
        return await self._run_write(
            store.import_lists_atomic,
            request,
            grocy_available=grocy_ok,
            products_by_id=products_by_id,
            units=units,
        )
