"""Minimal Pantrybox-owned SQLite metadata database and versioned migrations.

Grocy remains the authoritative store for products, stock, groceries, recipes,
and meals. This module stores only Pantrybox-owned metadata (starting with
saved-list definitions and product ID memberships).
"""
from contextlib import contextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
import sqlite3

LATEST_SCHEMA_VERSION = 1
BUSY_TIMEOUT_MS = 5000
DEFAULT_NATIVE_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "pantrybox.db"

MIGRATIONS: tuple[tuple[int, tuple[str, ...]], ...] = (
    (
        1,
        (
            """
            CREATE TABLE IF NOT EXISTS saved_lists (
                id TEXT PRIMARY KEY NOT NULL,
                name TEXT NOT NULL,
                name_key TEXT NOT NULL UNIQUE,
                revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS saved_list_products (
                list_id TEXT NOT NULL REFERENCES saved_lists(id) ON DELETE CASCADE,
                grocy_product_id INTEGER NOT NULL CHECK(grocy_product_id > 0),
                display_position INTEGER NOT NULL DEFAULT 0 CHECK(display_position >= 0),
                added_at TEXT NOT NULL,
                PRIMARY KEY (list_id, grocy_product_id)
            )
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_saved_list_products_product
                ON saved_list_products (grocy_product_id)
            """,
        ),
    ),
)


class DatabaseError(Exception):
    """Raised when Pantrybox's local SQLite metadata store is unavailable or invalid."""


class UnsupportedSchemaError(DatabaseError):
    """Raised when the database contains a schema version newer than this application supports."""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def configured_db_path(override: str | os.PathLike[str] | None = None) -> Path:
    raw = os.fspath(override) if override is not None else os.environ.get("PANTRYBOX_DB_PATH", "")
    text = raw.strip()
    if not text:
        return DEFAULT_NATIVE_DB_PATH
    lowered = text.lower()
    if "\x00" in text or lowered == ":memory:" or lowered.startswith("file:"):
        raise DatabaseError("Configured database path is not a supported filesystem path.")
    path = Path(text)
    if path.exists() and path.is_dir():
        raise DatabaseError("Configured database path points to a directory.")
    return path


def _read_schema_state(conn: sqlite3.Connection) -> tuple[bool, set[int]]:
    try:
        has_migrations = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
        ).fetchone() is not None
        if has_migrations:
            rows = conn.execute("SELECT version FROM schema_migrations").fetchall()
            versions: set[int] = set()
            for row in rows:
                version = row["version"]
                if isinstance(version, bool) or not isinstance(version, int) or version < 1:
                    raise DatabaseError("Corrupt schema_migrations version entry.")
                versions.add(version)
            if versions and max(versions) > LATEST_SCHEMA_VERSION:
                raise UnsupportedSchemaError(
                    f"Database schema version {max(versions)} is newer than supported version {LATEST_SCHEMA_VERSION}."
                )
            return True, versions
        existing_tables = conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
        if existing_tables:
            raise DatabaseError("Existing database has an unrecognized schema without schema_migrations.")
        return False, set()
    except DatabaseError:
        raise
    except sqlite3.Error as exc:
        raise DatabaseError("Could not inspect database schema.") from exc


@contextmanager
def open_connection(path: Path):
    conn: sqlite3.Connection | None = None
    try:
        if path.exists() and path.is_dir():
            raise DatabaseError("Database path points to a directory.")
        existed = path.exists() and path.stat().st_size > 0
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(
            str(path),
            timeout=BUSY_TIMEOUT_MS / 1000.0,
            isolation_level=None,
            check_same_thread=False,
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
        # Inspect an existing non-empty database before enabling WAL so an
        # unsupported newer schema is never modified on disk.
        if existed:
            _read_schema_state(conn)
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
    except DatabaseError:
        if conn is not None:
            conn.close()
        raise
    except (OSError, sqlite3.Error) as exc:
        if conn is not None:
            conn.close()
        raise DatabaseError("Pantrybox database is unavailable.") from exc

    try:
        yield conn
    finally:
        conn.close()


@contextmanager
def read_transaction(conn: sqlite3.Connection):
    try:
        conn.execute("BEGIN DEFERRED")
    except sqlite3.Error as exc:
        raise DatabaseError("Could not start a database read transaction.") from exc
    try:
        yield conn
        if conn.in_transaction:
            conn.execute("COMMIT")
    except Exception:
        if conn.in_transaction:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
        raise


@contextmanager
def write_transaction(conn: sqlite3.Connection):
    try:
        conn.execute("BEGIN IMMEDIATE")
    except sqlite3.Error as exc:
        raise DatabaseError("Could not start a database write transaction.") from exc
    try:
        yield conn
        conn.execute("COMMIT")
    except Exception:
        if conn.in_transaction:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
        raise


def ensure_ready(conn: sqlite3.Connection) -> None:
    has_migrations, applied = _read_schema_state(conn)
    if has_migrations and all(version in applied for version, _ in MIGRATIONS):
        return

    with write_transaction(conn):
        has_migrations, applied = _read_schema_state(conn)
        if not has_migrations:
            try:
                conn.execute(
                    """
                    CREATE TABLE schema_migrations (
                        version INTEGER PRIMARY KEY NOT NULL,
                        applied_at TEXT NOT NULL
                    )
                    """
                )
            except sqlite3.Error as exc:
                raise DatabaseError("Could not create schema_migrations table.") from exc
        for version, statements in MIGRATIONS:
            if version in applied:
                continue
            try:
                for statement in statements:
                    conn.execute(statement)
                conn.execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
                    (version, utc_now()),
                )
            except sqlite3.Error as exc:
                raise DatabaseError(f"Could not apply database migration {version}.") from exc


def initialize_database(path: str | os.PathLike[str] | None = None) -> Path:
    target = configured_db_path(path)
    with open_connection(target) as conn:
        ensure_ready(conn)
    return target
