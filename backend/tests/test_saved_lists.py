from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch
import uuid

from fastapi import HTTPException
from fastapi.testclient import TestClient
import httpx

from app.database import (
    LATEST_SCHEMA_VERSION,
    UnsupportedSchemaError,
    initialize_database,
)
from app.main import create_app
from app.saved_list_portability import ProductMatchIndex
from app.saved_lists import SavedListStore
from app.stock_status import ResolvedStock, classify_stock_status, resolve_product_stock_totals
from decimal import Decimal
from mock_grocy import MockGrocy


class SavedListTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.db_path = Path(self.tmpdir.name) / "pantrybox.db"
        self.fixture = MockGrocy()
        self.app = create_app()
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.client = TestClient(self.app)
        self.env = patch.dict(
            os.environ,
            {
                "GROCY_URL": "http://mock",
                "GROCY_API_KEY": "test",
                "PANTRYBOX_DB_PATH": str(self.db_path),
            },
            clear=True,
        )
        self.env.start()
        self.addCleanup(self.env.stop)

    def create_list(self, name="Household essentials"):
        response = self.client.post("/api/saved-lists", json={"name": name})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def assert_no_grocy_writes(self):
        writes = [req for req in self.fixture.requests if req[0] != "GET"]
        self.assertEqual(writes, [])

    def test_first_start_repeated_init_and_reopen_persistence(self):
        self.assertFalse(self.db_path.exists())
        first = initialize_database(self.db_path)
        self.assertEqual(first, self.db_path)
        self.assertTrue(self.db_path.exists())

        with closing(sqlite3.connect(self.db_path)) as conn:
            journal = conn.execute("PRAGMA journal_mode").fetchone()[0]
            self.assertEqual(journal.lower(), "wal")
            versions = [r[0] for r in conn.execute("SELECT version FROM schema_migrations").fetchall()]
            self.assertEqual(versions, [LATEST_SCHEMA_VERSION])

        created = self.create_list("Baking supplies")
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{created['id']}/products", json={"grocy_product_id": 10}).status_code,
            201,
        )

        # Repeated initialization preserves all data and schema records.
        initialize_database(self.db_path)

        # A fresh app instance reopening the same file sees persisted lists and memberships.
        reopened_app = create_app()
        reopened_app.state.grocy_transport = httpx.MockTransport(self.fixture)
        reopened_client = TestClient(reopened_app)
        listed = reopened_client.get("/api/saved-lists")
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(listed.headers.get("cache-control"), "no-store")
        self.assertEqual(len(listed.json()), 1)
        self.assertEqual(listed.json()[0]["id"], created["id"])
        self.assertEqual(listed.json()[0]["product_ids"], [10])
        self.assertEqual(listed.json()[0]["revision"], 2)
        self.assert_no_grocy_writes()

    def test_uuid_lifecycle_duplicate_names_validation_and_revisions(self):
        created = self.create_list("Breakfast supplies")
        parsed_uuid = uuid.UUID(created["id"])
        self.assertEqual(parsed_uuid.version, 4)
        self.assertEqual(created["revision"], 1)
        self.assertEqual(created["product_ids"], [])
        self.assertEqual(created["item_count"], 0)

        # Normalized duplicates (case, extra spaces, NFKC full-width) are rejected.
        for dup_name in ("  breakfast   SUPPLIES ", "ＢＲＥＡＫＦＡＳＴ supplies"):
            dup = self.client.post("/api/saved-lists", json={"name": dup_name})
            self.assertEqual(dup.status_code, 409, dup_name)
            self.assertEqual(dup.json()["detail"]["code"], "duplicate")

        # Invalid names, unknown fields, and invalid UUIDs are rejected with 422.
        for bad in (
            {"name": "   "},
            {"name": "Bad\nName"},
            {"name": "Bad\x00Name"},
            {"name": "x" * 101},
            {"name": "Ok", "extra": 1},
        ):
            self.assertEqual(self.client.post("/api/saved-lists", json=bad).status_code, 422, bad)
        self.assertEqual(self.client.get("/api/saved-lists/not-a-uuid").status_code, 422)

        # No-op rename with exact same display name does not increment revision.
        noop = self.client.patch(
            f"/api/saved-lists/{created['id']}",
            json={"name": "Breakfast supplies", "expected_revision": 1},
        )
        self.assertEqual(noop.status_code, 200)
        self.assertEqual(noop.json()["revision"], 1)
        self.assertEqual(noop.json()["updated_at"], created["updated_at"])

        # Meaningful rename increments revision.
        renamed = self.client.patch(
            f"/api/saved-lists/{created['id']}",
            json={"name": "Morning staples", "expected_revision": 1},
        )
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.json()["name"], "Morning staples")
        self.assertEqual(renamed.json()["revision"], 2)

        # Stale revision rejected on rename and delete.
        stale_rename = self.client.patch(
            f"/api/saved-lists/{created['id']}",
            json={"name": "Other", "expected_revision": 1},
        )
        self.assertEqual(stale_rename.status_code, 409)
        self.assertEqual(stale_rename.json()["detail"]["code"], "stale")

        stale_delete = self.client.delete(f"/api/saved-lists/{created['id']}", params={"expected_revision": 1})
        self.assertEqual(stale_delete.status_code, 409)
        self.assertEqual(stale_delete.json()["detail"]["code"], "stale")

        # Missing expected_revision on delete rejected with 422.
        self.assertEqual(self.client.delete(f"/api/saved-lists/{created['id']}").status_code, 422)

        # Valid delete removes list.
        deleted = self.client.delete(f"/api/saved-lists/{created['id']}", params={"expected_revision": 2})
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json(), {"ok": True, "id": created["id"]})
        self.assertEqual(self.client.get(f"/api/saved-lists/{created['id']}").status_code, 404)
        self.assert_no_grocy_writes()

    def test_many_to_many_memberships_cascade_and_grocy_independent_deletion(self):
        list_a = self.create_list("Essentials")
        list_b = self.create_list("Morning")

        # Same product (Milk=10) can belong to multiple lists; Tea=11 added to list A too.
        r1 = self.client.post(f"/api/saved-lists/{list_a['id']}/products", json={"grocy_product_id": 10})
        self.assertEqual(r1.status_code, 201)
        self.assertEqual(r1.json()["revision"], 2)
        self.assertEqual(r1.json()["product_ids"], [10])

        r2 = self.client.post(f"/api/saved-lists/{list_a['id']}/products", json={"grocy_product_id": 11})
        self.assertEqual(r2.status_code, 201)
        self.assertEqual(r2.json()["revision"], 3)
        self.assertEqual(r2.json()["product_ids"], [10, 11])

        r3 = self.client.post(f"/api/saved-lists/{list_b['id']}/products", json={"grocy_product_id": 10})
        self.assertEqual(r3.status_code, 201)
        self.assertEqual(r3.json()["revision"], 2)

        # Duplicate membership is rejected cleanly without changing revision.
        dup = self.client.post(f"/api/saved-lists/{list_a['id']}/products", json={"grocy_product_id": 10})
        self.assertEqual(dup.status_code, 409)
        self.assertEqual(dup.json()["detail"]["code"], "duplicate")

        # Individual removal works even when Grocy is completely unavailable.
        self.fixture.failure = 500
        removed = self.client.delete(f"/api/saved-lists/{list_a['id']}/products/11")
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertEqual(removed.json()["product_ids"], [10])
        self.assertEqual(removed.json()["revision"], 4)

        # Removing a non-member returns 404.
        self.assertEqual(self.client.delete(f"/api/saved-lists/{list_a['id']}/products/11").status_code, 404)

        # Deleting list A works while Grocy is down, cascades A's rows only, and keeps list B intact.
        deleted = self.client.delete(f"/api/saved-lists/{list_a['id']}", params={"expected_revision": 4})
        self.assertEqual(deleted.status_code, 200)
        with closing(sqlite3.connect(self.db_path)) as conn:
            rows = conn.execute("SELECT list_id, grocy_product_id FROM saved_list_products").fetchall()
        self.assertEqual(rows, [(list_b["id"], 10)])
        self.assertEqual(len(self.fixture.products), 3)
        self.assert_no_grocy_writes()

    def test_deterministic_ordering_reorder_validation_and_noop(self):
        created = self.create_list("Cleaning")
        self.client.post(f"/api/saved-lists/{created['id']}/products", json={"grocy_product_id": 11})
        added = self.client.post(f"/api/saved-lists/{created['id']}/products", json={"grocy_product_id": 10}).json()
        self.assertEqual(added["product_ids"], [11, 10])
        self.assertEqual(added["revision"], 3)

        # Invalid reorders: missing ID, unexpected ID, duplicate ID, stale revision.
        for bad_ids in ([11], [11, 10, 99], [11, 11], []):
            res = self.client.put(
                f"/api/saved-lists/{created['id']}/order",
                json={"product_ids": bad_ids, "expected_revision": 3},
            )
            self.assertEqual(res.status_code, 422, bad_ids)

        stale = self.client.put(
            f"/api/saved-lists/{created['id']}/order",
            json={"product_ids": [10, 11], "expected_revision": 2},
        )
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["detail"]["code"], "stale")

        # No-op reorder preserves revision.
        noop = self.client.put(
            f"/api/saved-lists/{created['id']}/order",
            json={"product_ids": [11, 10], "expected_revision": 3},
        )
        self.assertEqual(noop.status_code, 200)
        self.assertEqual(noop.json()["revision"], 3)

        # Actual reorder updates positions deterministically and increments revision.
        reordered = self.client.put(
            f"/api/saved-lists/{created['id']}/order",
            json={"product_ids": [10, 11], "expected_revision": 3},
        )
        self.assertEqual(reordered.status_code, 200)
        self.assertEqual(reordered.json()["product_ids"], [10, 11])
        self.assertEqual(reordered.json()["revision"], 4)

        detail = self.client.get(f"/api/saved-lists/{created['id']}").json()
        self.assertEqual([item["grocy_product_id"] for item in detail["items"]], [10, 11])
        self.assertEqual([item["display_position"] for item in detail["items"]], [0, 1])
        self.assert_no_grocy_writes()

    def test_product_verification_and_hydration_states(self):
        created = self.create_list("Pantry check")
        list_id = created["id"]

        # Reject missing Grocy product (404) and inactive Grocy product (422).
        missing_add = self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 999})
        self.assertEqual(missing_add.status_code, 404)
        self.assertEqual(missing_add.json()["detail"]["code"], "product_not_found")

        inactive_add = self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 12})
        self.assertEqual(inactive_add.status_code, 422)
        self.assertEqual(inactive_add.json()["detail"]["code"], "inactive_product")

        # Reject unverified addition when Grocy is unreachable.
        self.fixture.failure = "timeout"
        down_add = self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 10})
        self.assertEqual(down_add.status_code, 502)
        self.assertNotIn("SECRET", down_add.text)
        self.fixture.failure = None

        # Add Milk (10) and Tea (11) while active.
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 10}).status_code, 201
        )
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 11}).status_code, 201
        )
        # Simulate Tea becoming inactive and an existing reference (999) whose product was deleted in Grocy.
        self.fixture.products[1]["active"] = "0"
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute(
                "INSERT INTO saved_list_products (list_id, grocy_product_id, display_position, added_at) VALUES (?, ?, ?, ?)",
                (list_id, 999, 2, "2026-01-01T00:00:00Z"),
            )
            conn.commit()

        before_reads = len(self.fixture.requests)
        detail = self.client.get(f"/api/saved-lists/{list_id}")
        self.assertEqual(detail.status_code, 200, detail.text)
        body = detail.json()
        self.assertTrue(body["grocy_available"])
        self.assertEqual(
            [(item["grocy_product_id"], item["status"], item["name"]) for item in body["items"]],
            [
                (10, "active", "Milk"),
                (11, "inactive", "Tea"),
                (999, "missing", None),
            ],
        )
        # Catalog hydration uses bulk reads rather than per-product calls.
        new_paths = [p for _, p, _ in self.fixture.requests[before_reads:]]
        self.assertEqual(set(new_paths), {"objects/products", "objects/quantity_units", "objects/locations"})
        self.assertEqual(len(new_paths), 3)

        # When Grocy is unavailable, list metadata & memberships are preserved with status="unavailable".
        self.fixture.failure = 500
        degraded = self.client.get(f"/api/saved-lists/{list_id}")
        self.assertEqual(degraded.status_code, 200)
        degraded_body = degraded.json()
        self.assertFalse(degraded_body["grocy_available"])
        self.assertEqual(degraded_body["product_ids"], [10, 11, 999])
        self.assertEqual([item["status"] for item in degraded_body["items"]], ["unavailable", "unavailable", "unavailable"])
        self.assert_no_grocy_writes()

    def test_concurrent_updates_preserve_sqlite_integrity(self):
        created = self.create_list("Shared list")
        list_id = created["id"]
        store = SavedListStore(self.db_path)

        # Two concurrent renames with the same expected_revision: exactly one succeeds, one gets 409 stale.
        barrier = threading.Barrier(2)

        def run_rename(new_name):
            barrier.wait()
            try:
                return ("ok", store.rename(list_id, new_name, 1))
            except HTTPException as exc:
                return ("err", exc.status_code, exc.detail["code"])

        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(run_rename, "Alpha")
            f2 = pool.submit(run_rename, "Beta")
            outcomes = [f1.result(), f2.result()]
        self.assertEqual(sum(1 for o in outcomes if o[0] == "ok"), 1)
        self.assertEqual(sum(1 for o in outcomes if o == ("err", 409, "stale")), 1)

        # Two concurrent duplicate adds of the same product: one succeeds, one gets 409 duplicate.
        barrier2 = threading.Barrier(2)

        def run_add(pid):
            barrier2.wait()
            try:
                return ("ok", store.add_product(list_id, pid))
            except HTTPException as exc:
                return ("err", exc.status_code, exc.detail["code"])

        with ThreadPoolExecutor(max_workers=2) as pool:
            a1 = pool.submit(run_add, 10)
            a2 = pool.submit(run_add, 10)
            add_outcomes = [a1.result(), a2.result()]
        self.assertEqual(sum(1 for o in add_outcomes if o[0] == "ok"), 1)
        self.assertEqual(sum(1 for o in add_outcomes if o == ("err", 409, "duplicate")), 1)

        # Two concurrent adds of distinct products: both succeed without overwriting each other.
        barrier3 = threading.Barrier(2)

        def run_distinct(pid):
            barrier3.wait()
            return store.add_product(list_id, pid)

        with ThreadPoolExecutor(max_workers=2) as pool:
            d1 = pool.submit(run_distinct, 11)
            d2 = pool.submit(run_distinct, 12)
            d1.result()
            d2.result()

        final = store.list_all()[0]
        self.assertEqual(set(final.product_ids), {10, 11, 12})
        self.assertEqual(final.item_count, 3)

    def test_database_unavailability_and_unsupported_schema_isolate_failures(self):
        # 1. Invalid path (points to a directory) -> sanitized 503; unrelated routes still succeed.
        with patch.dict(os.environ, {"PANTRYBOX_DB_PATH": self.tmpdir.name}):
            failed = self.client.get("/api/saved-lists")
            self.assertEqual(failed.status_code, 503)
            self.assertEqual(failed.json()["detail"]["code"], "storage_unavailable")
            self.assertNotIn(self.tmpdir.name, failed.text)
            self.assertEqual(self.client.get("/health").status_code, 200)
            self.assertEqual(self.client.get("/api/shopping-lists").status_code, 200)

        # 2. :memory: path is rejected (never silently falls back to ephemeral in-memory DB).
        with patch.dict(os.environ, {"PANTRYBOX_DB_PATH": ":memory:"}):
            self.assertEqual(self.client.get("/api/saved-lists").status_code, 503)

        # 3. Unsupported newer schema version returns 503 and leaves the database untouched on disk.
        newer_db = Path(self.tmpdir.name) / "future.db"
        with closing(sqlite3.connect(newer_db)) as conn:
            conn.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)")
            conn.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (99, '2030-01-01T00:00:00Z')")
            conn.commit()
        before_bytes = newer_db.read_bytes()

        with self.assertRaises(UnsupportedSchemaError):
            initialize_database(newer_db)

        with patch.dict(os.environ, {"PANTRYBOX_DB_PATH": str(newer_db)}):
            res = self.client.get("/api/saved-lists")
            self.assertEqual(res.status_code, 503)
            self.assertEqual(res.json()["detail"]["code"], "storage_unavailable")
            self.assertEqual(self.client.get("/api/product-catalog").status_code, 200)

        self.assertEqual(newer_db.read_bytes(), before_bytes)
        self.assert_no_grocy_writes()

    def test_oversized_invalid_product_ids_and_error_cache_control_headers(self):
        created = self.create_list("Safe range")
        list_id = created["id"]
        oversized = 9_007_199_254_740_992  # JS Number.MAX_SAFE_INTEGER + 1
        huge = 2**64

        for bad_id in (0, -1, True, oversized, huge):
            res = self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": bad_id})
            self.assertEqual(res.status_code, 422, bad_id)
            self.assertEqual(res.headers.get("cache-control"), "no-store")

            reorder = self.client.put(
                f"/api/saved-lists/{list_id}/order",
                json={"product_ids": [bad_id], "expected_revision": 1},
            )
            self.assertEqual(reorder.status_code, 422, bad_id)
            self.assertEqual(reorder.headers.get("cache-control"), "no-store")

        for path_bad in (0, oversized, huge):
            rem = self.client.delete(f"/api/saved-lists/{list_id}/products/{path_bad}")
            self.assertEqual(rem.status_code, 422, path_bad)
            self.assertEqual(rem.headers.get("cache-control"), "no-store")

        # Verify Cache-Control: no-store across 404, 409, 422, 502, and 503 error responses.
        not_found = self.client.get(f"/api/saved-lists/{uuid.uuid4()}")
        self.assertEqual(not_found.status_code, 404)
        self.assertEqual(not_found.headers.get("cache-control"), "no-store")

        invalid_uuid = self.client.get("/api/saved-lists/not-a-uuid")
        self.assertEqual(invalid_uuid.status_code, 422)
        self.assertEqual(invalid_uuid.headers.get("cache-control"), "no-store")

        duplicate = self.client.post("/api/saved-lists", json={"name": "Safe range"})
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(duplicate.headers.get("cache-control"), "no-store")

        stale = self.client.patch(f"/api/saved-lists/{list_id}", json={"name": "Other", "expected_revision": 99})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.headers.get("cache-control"), "no-store")

        self.fixture.failure = "timeout"
        grocy_err = self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 10})
        self.assertEqual(grocy_err.status_code, 502)
        self.assertEqual(grocy_err.headers.get("cache-control"), "no-store")
        self.fixture.failure = None

        with patch.dict(os.environ, {"PANTRYBOX_DB_PATH": self.tmpdir.name}):
            storage_err = self.client.get("/api/saved-lists")
            self.assertEqual(storage_err.status_code, 503)
            self.assertEqual(storage_err.headers.get("cache-control"), "no-store")

        self.assert_no_grocy_writes()

    def test_malformed_grocy_unit_and_location_metadata_does_not_fail_hydration(self):
        created = self.create_list("Hydration guard")
        list_id = created["id"]
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 10}).status_code,
            201,
        )

        # Inject malformed measurement/location identifiers into Grocy responses.
        self.fixture.products[0]["qu_id_stock"] = "not-an-int"
        self.fixture.products[0]["location_id"] = True
        self.fixture.units.append({"id": "bad", "name": "broken-unit"})
        self.fixture.locations.append({"id": None, "name": 123})

        detail = self.client.get(f"/api/saved-lists/{list_id}")
        self.assertEqual(detail.status_code, 200, detail.text)
        body = detail.json()
        self.assertTrue(body["grocy_available"])
        self.assertEqual(len(body["items"]), 1)
        milk = body["items"][0]
        self.assertEqual(milk["status"], "active")
        self.assertEqual(milk["name"], "Milk")
        self.assertIsNone(milk["unit_id"])
        self.assertIsNone(milk["unit_name"])
        self.assertIsNone(milk["location_id"])
        self.assertIsNone(milk["location_name"])
        self.assert_no_grocy_writes()

    def test_stock_status_classification_rules(self):
        cases = [
            ("active", Decimal("0"), Decimal("0"), ("out_of_stock", True)),
            ("active", Decimal("0"), Decimal("5"), ("out_of_stock", True)),
            ("active", Decimal("0"), None, ("out_of_stock", True)),
            ("active", Decimal("0.000000000001"), Decimal("0"), ("in_stock", False)),
            ("active", Decimal("0.000000000001"), Decimal("1"), ("running_low", True)),
            ("active", Decimal("2"), Decimal("5"), ("running_low", True)),
            ("active", Decimal("5"), Decimal("5"), ("in_stock", False)),
            ("active", Decimal("10"), Decimal("5"), ("in_stock", False)),
            ("active", Decimal("5"), None, ("unavailable", None)),
            ("active", None, Decimal("5"), ("unavailable", None)),
            ("inactive", Decimal("3"), Decimal("0"), ("inactive", None)),
            ("missing", None, None, ("missing", None)),
            ("unavailable", None, None, ("unavailable", None)),
        ]
        for prod_status, stock, minimum, expected in cases:
            with self.subTest(prod_status=prod_status, stock=stock, minimum=minimum):
                self.assertEqual(
                    classify_stock_status(
                        product_status=prod_status,
                        current_stock=stock,
                        min_stock_amount=minimum,
                    ),
                    expected,
                )

    def test_reconcile_stock_agreement_contradictions_and_malformed_records(self):
        products = {
            10: {"id": 10, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            11: {"id": 11, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            12: {"id": 12, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            13: {"id": 13, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            14: {"id": 14, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            15: {"id": 15, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            16: {"id": 16, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            17: {"id": 17, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
        }
        raw_entries = [
            {"id": 101, "product_id": 10, "amount": "1.25"},
            {"id": 102, "product_id": 10, "amount": "0.75"},
            {"id": 103, "product_id": 11, "amount": "3"},
            {"id": 104, "product_id": 12, "amount": "4"},
            {"id": 105, "product_id": 13, "amount": "1"},
            {"id": 106, "product_id": 15, "amount": "2"},
            {"id": 107, "product_id": 16, "amount": "2"},
            {"id": 108, "product_id": 17, "amount": "2"},
        ]
        raw_stock = [
            # Exact Decimal agreement (1.25 + 0.75 == 2.00)
            {"product_id": 10, "amount": "2.00", "amount_aggregated": "2.00", "is_aggregated_amount": 0},
            # Contradictory own stock (GET stock says 2, objects/stock says 3) -> isolated unavailable
            {"product_id": 11, "amount": "2", "amount_aggregated": "2", "is_aggregated_amount": 0},
            # Duplicate GET stock rows for product 12 -> isolated unavailable
            {"product_id": 12, "amount": "4", "amount_aggregated": "4", "is_aggregated_amount": 0},
            {"product_id": 12, "amount": "4", "amount_aggregated": "4", "is_aggregated_amount": 0},
            # Malformed amount field for product 13 -> isolated unavailable
            {"product_id": 13, "amount": "not-a-number", "amount_aggregated": "1"},
            # Product 14 absent from both -> verified zero
            # Incomplete native stock rows -> isolated unavailable
            {"product_id": 15},
            {"product_id": 16, "amount": "2"},
            {"product_id": 17, "amount_aggregated": "2"},
        ]
        resolved = resolve_product_stock_totals(raw_stock, raw_entries, products)
        self.assertEqual(resolved[10], ResolvedStock(Decimal("2.00"), False))
        self.assertEqual(resolved[11], ResolvedStock(None, False))
        self.assertEqual(resolved[12], ResolvedStock(None, False))
        self.assertEqual(resolved[13], ResolvedStock(None, False))
        self.assertEqual(resolved[14], ResolvedStock(Decimal("0"), False))
        self.assertEqual(resolved[15], ResolvedStock(None, False))
        self.assertEqual(resolved[16], ResolvedStock(None, False))
        self.assertEqual(resolved[17], ResolvedStock(None, False))

        # Product present in objects/stock with positive amount but omitted from GET stock -> unavailable
        omitted = resolve_product_stock_totals(
            [], [{"id": 201, "product_id": 10, "amount": "1"}], {10: products[10]}
        )
        self.assertEqual(omitted[10], ResolvedStock(None, False))

        # Corrupt objects/stock row invalidates snapshot completeness (raises ValueError -> stock_available=False)
        with self.assertRaises(ValueError):
            resolve_product_stock_totals(
                [], [{"id": 202, "product_id": 10, "amount": "-5"}], {10: products[10]}
            )

    def test_duplicate_and_legitimate_raw_stock_batches(self):
        products = {
            10: {"id": 10, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            11: {"id": 11, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            12: {"id": 12, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            13: {"id": 13, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            14: {"id": 14, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
        }
        raw_entries = [
            # Product 10: two legitimate separate batches with identical quantities (distinct ids).
            {"id": 301, "product_id": 10, "amount": "2"},
            {"id": 302, "product_id": 10, "amount": "2"},
            # Product 11: duplicate stock-entry id repeated for same product -> unavailable (never counted twice).
            {"id": 303, "product_id": 11, "amount": "2"},
            {"id": 303, "product_id": 11, "amount": "2"},
            # Products 12 & 13: colliding stock-entry id across products -> both unavailable.
            {"id": 304, "product_id": 12, "amount": "1"},
            {"id": 304, "product_id": 13, "amount": "1"},
            # Product 14: missing/malformed stock-entry id -> unavailable.
            {"id": "bad-id", "product_id": 14, "amount": "1"},
        ]
        raw_stock = [
            {"product_id": 10, "amount": "4", "amount_aggregated": "4", "is_aggregated_amount": 0},
            {"product_id": 11, "amount": "2", "amount_aggregated": "2", "is_aggregated_amount": 0},
            {"product_id": 12, "amount": "1", "amount_aggregated": "1", "is_aggregated_amount": 0},
            {"product_id": 13, "amount": "1", "amount_aggregated": "1", "is_aggregated_amount": 0},
            {"product_id": 14, "amount": "1", "amount_aggregated": "1", "is_aggregated_amount": 0},
        ]
        resolved = resolve_product_stock_totals(raw_stock, raw_entries, products)
        self.assertEqual(resolved[10], ResolvedStock(Decimal("4"), False))
        self.assertEqual(resolved[11], ResolvedStock(None, False))
        self.assertEqual(resolved[12], ResolvedStock(None, False))
        self.assertEqual(resolved[13], ResolvedStock(None, False))
        self.assertEqual(resolved[14], ResolvedStock(None, False))

    def test_linked_product_aggregation_prevents_double_counting_and_rejects_cycles_and_cross_unit(self):
        # 3-level same-unit hierarchy: 20 (grandparent, own 0) -> 13 (parent, own 2) -> 10 (child, own 3).
        # Intermediate parent 13 carries amount_aggregated=5; grandparent must total 5, NEVER 5 + 3 = 8.
        products = {
            20: {"id": 20, "active": 1, "qu_id_stock": 5, "no_own_stock": 1},
            13: {"id": 13, "active": 1, "qu_id_stock": 5, "no_own_stock": 0, "parent_product_id": 20},
            10: {"id": 10, "active": 1, "qu_id_stock": 5, "no_own_stock": 0, "parent_product_id": 13},
            # Unrelated healthy product must stay unaffected by errors in other hierarchies.
            99: {"id": 99, "active": 1, "qu_id_stock": 5, "no_own_stock": 0},
            # Cyclic pair 30 <-> 31 and self-parent 32 -> 32.
            30: {"id": 30, "active": 1, "qu_id_stock": 5, "no_own_stock": 0, "parent_product_id": 31},
            31: {"id": 31, "active": 1, "qu_id_stock": 5, "no_own_stock": 0, "parent_product_id": 30},
            32: {"id": 32, "active": 1, "qu_id_stock": 5, "no_own_stock": 0, "parent_product_id": 32},
            # no_own_stock=1 with unexpected own stock -> unavailable.
            40: {"id": 40, "active": 1, "qu_id_stock": 5, "no_own_stock": 1},
            # Cross-unit child (qu 6 under parent qu 5) -> parent unavailable even if Grocy sends amount_aggregated.
            50: {"id": 50, "active": 1, "qu_id_stock": 5, "no_own_stock": 1},
            51: {"id": 51, "active": 1, "qu_id_stock": 6, "no_own_stock": 0, "parent_product_id": 50},
            # Parent 60 with descendant 61 whose positive own stock is NOT corroborated by GET stock.
            60: {"id": 60, "active": 1, "qu_id_stock": 5, "no_own_stock": 1},
            61: {"id": 61, "active": 1, "qu_id_stock": 5, "no_own_stock": 0, "parent_product_id": 60},
            # Parent 70 omitted from GET stock even though child 71 has corroborated stock -> parent unavailable.
            70: {"id": 70, "active": 1, "qu_id_stock": 5, "no_own_stock": 1},
            71: {"id": 71, "active": 1, "qu_id_stock": 5, "no_own_stock": 0, "parent_product_id": 70},
        }
        raw_entries = [
            {"id": 401, "product_id": 13, "amount": "2"},
            {"id": 402, "product_id": 10, "amount": "3"},
            {"id": 403, "product_id": 99, "amount": "4"},
            {"id": 404, "product_id": 40, "amount": "1"},
            {"id": 405, "product_id": 51, "amount": "2"},
            {"id": 406, "product_id": 61, "amount": "3"},
            {"id": 407, "product_id": 71, "amount": "2"},
        ]
        raw_stock = [
            {"product_id": 20, "amount": "0", "amount_aggregated": "5", "is_aggregated_amount": 1},
            {"product_id": 13, "amount": "2", "amount_aggregated": "5", "is_aggregated_amount": 1},
            {"product_id": 10, "amount": "3", "amount_aggregated": "3", "is_aggregated_amount": 0},
            {"product_id": 99, "amount": "4", "amount_aggregated": "4", "is_aggregated_amount": 0},
            {"product_id": 40, "amount": "1", "amount_aggregated": "1", "is_aggregated_amount": 0},
            {"product_id": 50, "amount": "0", "amount_aggregated": "2", "is_aggregated_amount": 1},
            {"product_id": 51, "amount": "2", "amount_aggregated": "2", "is_aggregated_amount": 0},
            {"product_id": 60, "amount": "0", "amount_aggregated": "3", "is_aggregated_amount": 1},
            # Note: product 61 intentionally omitted from GET stock (uncorroborated descendant!).
            {"product_id": 71, "amount": "2", "amount_aggregated": "2", "is_aggregated_amount": 0},
            # Note: product 70 intentionally omitted from GET stock.
        ]
        resolved = resolve_product_stock_totals(raw_stock, raw_entries, products)
        self.assertEqual(resolved[20], ResolvedStock(Decimal("5"), True))
        self.assertEqual(resolved[13], ResolvedStock(Decimal("5"), True))
        self.assertEqual(resolved[10], ResolvedStock(Decimal("3"), False))
        self.assertEqual(resolved[99], ResolvedStock(Decimal("4"), False))
        self.assertEqual(resolved[30], ResolvedStock(None, False))
        self.assertEqual(resolved[31], ResolvedStock(None, False))
        self.assertEqual(resolved[32], ResolvedStock(None, False))
        self.assertEqual(resolved[40], ResolvedStock(None, False))
        self.assertEqual(resolved[50], ResolvedStock(None, False))
        self.assertEqual(resolved[51], ResolvedStock(Decimal("2"), False))
        self.assertEqual(resolved[60], ResolvedStock(None, False))
        self.assertEqual(resolved[61], ResolvedStock(None, False))
        self.assertEqual(resolved[70], ResolvedStock(None, False))
        self.assertEqual(resolved[71], ResolvedStock(Decimal("2"), False))

        # Native amount_aggregated conflicting with deduplicated own-stock sum -> unavailable.
        raw_stock[0] = {"product_id": 20, "amount": "0", "amount_aggregated": "8", "is_aggregated_amount": 1}
        conflicting = resolve_product_stock_totals(raw_stock, raw_entries, products)
        self.assertEqual(conflicting[20], ResolvedStock(None, False))

    def test_missing_and_malformed_minimum_and_no_volatile_override(self):
        created = self.create_list("Minimum checks")
        list_id = created["id"]
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 10}).status_code,
            201,
        )
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 11}).status_code,
            201,
        )

        # Missing min_stock_amount: Milk (stock 3) preserves quantity with unavailable status;
        # Tea (stock 0) is still confirmed out_of_stock even without a known minimum.
        self.fixture.products[0].pop("min_stock_amount", None)
        self.fixture.products[1].pop("min_stock_amount", None)
        res = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"})
        self.assertEqual(res.status_code, 200, res.text)
        by_id = {item["grocy_product_id"]: item for item in res.json()["items"]}
        self.assertEqual(by_id[10]["current_stock"], 3.0)
        self.assertIsNone(by_id[10]["min_stock_amount"])
        self.assertEqual(by_id[10]["stock_status"], "unavailable")
        self.assertIsNone(by_id[10]["needs_attention"])
        self.assertEqual(by_id[11]["current_stock"], 0.0)
        self.assertIsNone(by_id[11]["min_stock_amount"])
        self.assertEqual(by_id[11]["stock_status"], "out_of_stock")
        self.assertTrue(by_id[11]["needs_attention"])

        # Malformed min_stock_amount must remain unknown (never fabricated as 0).
        self.fixture.products[0]["min_stock_amount"] = "not-a-number"
        malformed = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"}).json()
        milk_bad = next(item for item in malformed["items"] if item["grocy_product_id"] == 10)
        self.assertEqual(milk_bad["current_stock"], 3.0)
        self.assertIsNone(milk_bad["min_stock_amount"])
        self.assertEqual(milk_bad["stock_status"], "unavailable")
        self.assertIsNone(milk_bad["needs_attention"])

        # Grocy volatile missing_products must NOT override Pantrybox's approved attention rule.
        self.fixture.products[0]["min_stock_amount"] = "3"
        def with_conflicting_volatile(request):
            if request.url.path.endswith("/stock/volatile"):
                return httpx.Response(200, json={"missing_products": [{"id": 10, "name": "Milk", "amount_missing": 1}]})
            return self.fixture(request)

        self.app.state.grocy_transport = httpx.MockTransport(with_conflicting_volatile)
        checked = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"}).json()
        milk_ok = next(item for item in checked["items"] if item["grocy_product_id"] == 10)
        self.assertEqual((milk_ok["current_stock"], milk_ok["stock_status"], milk_ok["needs_attention"]), (3.0, "in_stock", False))
        self.assert_no_grocy_writes()

    def test_include_stock_hydration_out_of_stock_low_linked_and_unavailable(self):
        created = self.create_list("Kitchen check")
        list_id = created["id"]
        # Add Milk (10: 3 bottles in stock) and Tea (11: 0 bottles, min 0).
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 10}).status_code,
            201,
        )
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 11}).status_code,
            201,
        )
        # Insert an inactive product (12) and missing product (999) directly to test all statuses.
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute(
                "INSERT INTO saved_list_products (list_id, grocy_product_id, display_position, added_at) VALUES (?, ?, ?, ?)",
                (list_id, 12, 2, "2026-01-01T00:00:00Z"),
            )
            conn.execute(
                "INSERT INTO saved_list_products (list_id, grocy_product_id, display_position, added_at) VALUES (?, ?, ?, ?)",
                (list_id, 999, 3, "2026-01-01T00:00:00Z"),
            )
            conn.commit()

        # Milk min=3 -> in_stock (3 == 3); Tea min=0, stock=0 -> out_of_stock.
        self.fixture.products[0]["min_stock_amount"] = "3"
        res = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"})
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertTrue(body["stock_available"])
        by_id = {item["grocy_product_id"]: item for item in body["items"]}
        self.assertEqual((by_id[10]["current_stock"], by_id[10]["stock_status"], by_id[10]["needs_attention"]), (3.0, "in_stock", False))
        self.assertEqual((by_id[11]["current_stock"], by_id[11]["stock_status"], by_id[11]["needs_attention"]), (0.0, "out_of_stock", True))
        self.assertEqual((by_id[12]["stock_status"], by_id[12]["needs_attention"]), ("inactive", None))
        self.assertEqual((by_id[999]["stock_status"], by_id[999]["needs_attention"]), ("missing", None))

        # Raise Milk minimum to 5 -> running_low (3 < 5).
        self.fixture.products[0]["min_stock_amount"] = "5"
        low = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"}).json()
        milk_low = next(item for item in low["items"] if item["grocy_product_id"] == 10)
        self.assertEqual((milk_low["current_stock"], milk_low["stock_status"], milk_low["needs_attention"]), (3.0, "running_low", True))

        # Failed stock endpoint never reports active items as zero stock.
        def fail_stock(request):
            if request.url.path.endswith("/objects/stock"):
                return httpx.Response(500, text="SECRET stock failure")
            return self.fixture(request)

        self.app.state.grocy_transport = httpx.MockTransport(fail_stock)
        unavail = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"})
        self.assertEqual(unavail.status_code, 200)
        unavail_body = unavail.json()
        self.assertTrue(unavail_body["grocy_available"])
        self.assertFalse(unavail_body["stock_available"])
        u_by_id = {item["grocy_product_id"]: item for item in unavail_body["items"]}
        self.assertEqual((u_by_id[10]["current_stock"], u_by_id[10]["stock_status"]), (None, "unavailable"))
        self.assertEqual((u_by_id[11]["current_stock"], u_by_id[11]["stock_status"]), (None, "unavailable"))
        self.assertEqual(u_by_id[12]["stock_status"], "inactive")
        self.assertEqual(u_by_id[999]["stock_status"], "missing")

        # Linked parent product with no_own_stock inherits same-unit child stock; cross-unit child without
        # amount_aggregated degrades to unavailable rather than zero.
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.fixture.products.append({
            "id": "13", "name": "Dairy parent", "qu_id_stock": "5", "qu_id_purchase": "5",
            "location_id": "1", "min_stock_amount": "1", "default_best_before_days": "0",
            "active": "1", "no_own_stock": 1, "enable_tare_weight_handling": 0, "due_type": 1,
        })
        self.fixture.products[0]["parent_product_id"] = "13"
        self.assertEqual(
            self.client.post(f"/api/saved-lists/{list_id}/products", json={"grocy_product_id": 13}).status_code,
            201,
        )
        linked = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"}).json()
        parent = next(item for item in linked["items"] if item["grocy_product_id"] == 13)
        self.assertEqual((parent["current_stock"], parent["stock_status"]), (3.0, "in_stock"))

        # Mismatched child unit without Grocy amount_aggregated -> unavailable, never 0.
        self.fixture.products[0]["qu_id_stock"] = "6"
        mismatched = self.client.get(f"/api/saved-lists/{list_id}", params={"include_stock": "true"}).json()
        parent_unavail = next(item for item in mismatched["items"] if item["grocy_product_id"] == 13)
        self.assertEqual((parent_unavail["current_stock"], parent_unavail["stock_status"]), (None, "unavailable"))
        self.assert_no_grocy_writes()

    def test_dashboard_bulk_endpoint_single_hydration_overlap_order_and_missing_lists(self):
        first = self.create_list("Morning")
        second = self.create_list("Essentials")
        empty = self.create_list("Empty list")
        deleted_id = str(uuid.uuid4())

        # Morning: [10 (Milk), 11 (Tea)]; Essentials: [11 (Tea), 10 (Milk)] (overlapping in opposite order).
        self.assertEqual(self.client.post(f"/api/saved-lists/{first['id']}/products", json={"grocy_product_id": 10}).status_code, 201)
        self.assertEqual(self.client.post(f"/api/saved-lists/{first['id']}/products", json={"grocy_product_id": 11}).status_code, 201)
        self.assertEqual(self.client.post(f"/api/saved-lists/{second['id']}/products", json={"grocy_product_id": 11}).status_code, 201)
        self.assertEqual(self.client.post(f"/api/saved-lists/{second['id']}/products", json={"grocy_product_id": 10}).status_code, 201)

        # Unknown minimum on Milk -> current_stock preserved (3.0) with unavailable status; Tea -> out_of_stock (0).
        self.fixture.products[0].pop("min_stock_amount", None)
        self.fixture.requests.clear()

        res = self.client.get(
            "/api/saved-lists/dashboard",
            params=[
                ("list_ids", first["id"]),
                ("list_ids", second["id"]),
                ("list_ids", empty["id"]),
                ("list_ids", deleted_id),
                ("list_ids", first["id"]),  # duplicate ID deduplicated cleanly
            ],
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.headers.get("cache-control"), "no-store")
        body = res.json()
        self.assertTrue(body["grocy_available"])
        self.assertTrue(body["stock_available"])
        self.assertEqual(body["missing_list_ids"], [deleted_id])
        self.assertEqual([entry["id"] for entry in body["lists"]], [first["id"], second["id"], empty["id"]])

        # Membership order preserved independently per list despite shared assessment cache.
        self.assertEqual([item["grocy_product_id"] for item in body["lists"][0]["items"]], [10, 11])
        self.assertEqual([item["grocy_product_id"] for item in body["lists"][1]["items"]], [11, 10])
        self.assertEqual(body["lists"][0]["attention_count"], 1)
        self.assertEqual(body["lists"][0]["unavailable_count"], 1)
        self.assertEqual(body["lists"][1]["attention_count"], 1)
        self.assertEqual(body["lists"][1]["unavailable_count"], 1)
        self.assertEqual((body["lists"][2]["item_count"], body["lists"][2]["attention_count"], body["lists"][2]["unavailable_count"]), (0, 0, 0))

        # Single Grocy hydration pass across all 3 lists (no per-list or per-product calls).
        paths = [path for _, path, _ in self.fixture.requests]
        for expected_path in ("objects/products", "objects/quantity_units", "objects/locations", "system/config", "stock", "objects/stock"):
            self.assertEqual(paths.count(expected_path), 1, f"Expected single fetch of {expected_path}, got {paths}")
        self.assert_no_grocy_writes()

        # Requesting only empty/deleted lists skips Grocy calls completely.
        self.fixture.requests.clear()
        empty_only = self.client.get(
            "/api/saved-lists/dashboard",
            params=[("list_ids", empty["id"]), ("list_ids", deleted_id)],
        )
        self.assertEqual(empty_only.status_code, 200)
        self.assertEqual(self.fixture.requests, [])

    def test_dashboard_bulk_validation_and_failure_isolation(self):
        created = self.create_list("Isolated")
        self.assertEqual(self.client.post(f"/api/saved-lists/{created['id']}/products", json={"grocy_product_id": 10}).status_code, 201)

        # Invalid UUID, empty list_ids, and > 25 list_ids rejected with 422 + no-store.
        bad_uuid = self.client.get("/api/saved-lists/dashboard", params=[("list_ids", "not-a-uuid")])
        self.assertEqual(bad_uuid.status_code, 422)
        self.assertEqual(bad_uuid.headers.get("cache-control"), "no-store")
        self.assertEqual(self.client.get("/api/saved-lists/dashboard").status_code, 422)
        too_many = self.client.get(
            "/api/saved-lists/dashboard",
            params=[("list_ids", str(uuid.uuid4())) for _ in range(26)],
        )
        self.assertEqual(too_many.status_code, 422)

        # Grocy failure returns degraded 200 without fabricating zero stock.
        self.fixture.failure = 502
        degraded = self.client.get("/api/saved-lists/dashboard", params=[("list_ids", created["id"])])
        self.assertEqual(degraded.status_code, 200)
        degraded_body = degraded.json()
        self.assertFalse(degraded_body["grocy_available"])
        self.assertFalse(degraded_body["stock_available"])
        self.assertEqual(degraded_body["lists"][0]["attention_count"], 0)
        self.assertEqual(degraded_body["lists"][0]["unavailable_count"], 1)
        self.assertIsNone(degraded_body["lists"][0]["items"][0]["current_stock"])
        self.fixture.failure = None

        # Storage failure returns 503 storage_unavailable without breaking /api/dashboard.
        self.app.state.db_path = Path(self.tmpdir.name)  # directory path cannot be opened as SQLite DB
        broken = self.client.get("/api/saved-lists/dashboard", params=[("list_ids", created["id"])])
        self.assertEqual(broken.status_code, 503)
        self.assertEqual(broken.headers.get("cache-control"), "no-store")
        self.assertEqual(broken.json()["detail"]["code"], "storage_unavailable")
        dash = self.client.get("/api/dashboard")
        self.assertEqual(dash.status_code, 200)
        self.assert_no_grocy_writes()

    def test_export_all_selected_ordering_grocy_unavailable_and_excludes_sensitive_data(self):
        first = self.create_list("Morning")
        second = self.create_list("Essentials")
        self.assertEqual(self.client.post(f"/api/saved-lists/{first['id']}/products", json={"grocy_product_id": 11}).status_code, 201)
        self.assertEqual(self.client.post(f"/api/saved-lists/{first['id']}/products", json={"grocy_product_id": 10}).status_code, 201)
        self.assertEqual(self.client.post(f"/api/saved-lists/{second['id']}/products", json={"grocy_product_id": 10}).status_code, 201)

        # All-lists export
        res = self.client.get("/api/saved-lists/export")
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.headers.get("cache-control"), "no-store")
        self.assertRegex(
            res.headers.get("content-disposition", ""),
            r'^attachment; filename="pantrybox-saved-lists-\d{8}T\d{6}Z\.json"$',
        )
        body = res.json()
        self.assertEqual(body["format"], "pantrybox.saved-lists")
        self.assertEqual(body["schema_version"], 1)
        self.assertTrue(body["grocy_metadata_complete"])
        self.assertEqual(len(body["lists"]), 2)
        morning = next(item for item in body["lists"] if item["id"] == first["id"])
        self.assertEqual(
            [(i["position"], i["grocy_product_id"], i["product_name"], i["stock_unit_name"]) for i in morning["items"]],
            [(0, 11, "Tea", "bottle"), (1, 10, "Milk", "bottle")],
        )
        # Sensitive config and unrelated domain data must never appear in exported JSON.
        raw_text = res.text.lower()
        for forbidden in ("grocy_api_key", "http://mock", "trmnl", "current_stock", "shopping_list", "recipes", "preferences"):
            self.assertNotIn(forbidden, raw_text)

        # Selected-lists export preserves requested list subset and rejects missing ID with 404.
        selected = self.client.get("/api/saved-lists/export", params=[("list_ids", first["id"])])
        self.assertEqual(selected.status_code, 200)
        self.assertEqual([item["id"] for item in selected.json()["lists"]], [first["id"]])
        self.assertEqual(
            self.client.get("/api/saved-lists/export", params=[("list_ids", str(uuid.uuid4()))]).status_code,
            404,
        )

        # Grocy unavailable permits metadata-only export with explicit warning and no fabricated names.
        self.fixture.failure = 502
        offline = self.client.get("/api/saved-lists/export")
        self.assertEqual(offline.status_code, 200)
        offline_body = offline.json()
        self.assertFalse(offline_body["grocy_metadata_complete"])
        self.assertTrue(any("Grocy was unavailable" in w for w in offline_body["warnings"]))
        offline_morning = next(item for item in offline_body["lists"] if item["id"] == first["id"])
        self.assertIsNone(offline_morning["items"][0]["product_name"])
        self.assertIsNone(offline_morning["items"][0]["stock_unit_name"])
        self.fixture.failure = None
        self.assert_no_grocy_writes()

    def test_import_preview_validation_limits_and_safe_product_matching(self):
        # Invalid JSON, unsupported version, oversized payload (> 512 KiB), duplicate list/product, bad positions.
        self.assertEqual(
            self.client.post("/api/saved-lists/import/preview", content=b"{not-json").status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/saved-lists/import/preview",
                json={"format": "pantrybox.saved-lists", "schema_version": 99, "exported_at": "2026-01-01T00:00:00Z", "lists": []},
            ).status_code,
            422,
        )
        oversized = self.client.post("/api/saved-lists/import/preview", content=b" " * (524_288 + 10))
        self.assertEqual(oversized.status_code, 413)
        self.assertEqual(oversized.json()["detail"]["code"], "payload_too_large")

        too_many_lists = {
            "format": "pantrybox.saved-lists",
            "schema_version": 1,
            "exported_at": "2026-01-01T00:00:00Z",
            "lists": [{"id": str(uuid.uuid4()), "name": f"List {i}", "items": []} for i in range(51)],
        }
        self.assertEqual(self.client.post("/api/saved-lists/import/preview", json=too_many_lists).status_code, 422)

        # Add duplicate-named active products and a different-unit product to test matching rules thoroughly.
        self.fixture.products.extend([
            {"id": "20", "name": "Oats", "qu_id_stock": "5", "qu_id_purchase": "5", "location_id": "2", "min_stock_amount": "0", "default_best_before_days": "0", "active": "1"},
            {"id": "21", "name": "Oats ", "qu_id_stock": "6", "qu_id_purchase": "6", "location_id": "2", "min_stock_amount": "0", "default_best_before_days": "0", "active": "1"},
            {"id": "22", "name": "Sugar", "qu_id_stock": "6", "qu_id_purchase": "6", "location_id": "2", "min_stock_amount": "0", "default_best_before_days": "0", "active": "1"},
        ])

        doc = {
            "format": "pantrybox.saved-lists",
            "schema_version": 1,
            "exported_at": "2026-01-01T00:00:00Z",
            "grocy_metadata_complete": True,
            "warnings": [],
            "lists": [
                {
                    "id": str(uuid.uuid4()),
                    "name": "Cross-install",
                    "items": [
                        # 0: Exact match (ID 10, Milk, bottle)
                        {"position": 0, "grocy_product_id": 10, "product_name": "Milk", "stock_unit_id": 5, "stock_unit_name": "bottle"},
                        # 1: Different ID (#999) -> unique name+unit match to Tea (#11, bottle)
                        {"position": 1, "grocy_product_id": 999, "product_name": "tea", "stock_unit_id": 99, "stock_unit_name": "Bottle"},
                        # 2: Conflicting numeric ID (#10 is Milk in dest, Coffee in source) -> missing, never trusted by ID alone!
                        {"position": 2, "grocy_product_id": 10, "product_name": "Coffee", "stock_unit_id": 5, "stock_unit_name": "bottle"},
                        # 3: Ambiguous multiple destination products named Oats
                        {"position": 3, "grocy_product_id": 500, "product_name": "Oats", "stock_unit_id": 5, "stock_unit_name": "bottle"},
                        # 4: Same name (Sugar) + matching numeric stock_unit_id (6) but DIFFERENT unit name -> ambiguous!
                        {"position": 4, "grocy_product_id": 22, "product_name": "Sugar", "stock_unit_id": 6, "stock_unit_name": "kg"},
                        # 5: Inactive product match
                        {"position": 5, "grocy_product_id": 12, "product_name": "Inactive product", "stock_unit_id": 5, "stock_unit_name": "bottle"},
                    ],
                }
            ],
        }
        # Note: item 0 and item 2 share grocy_product_id 10 -> duplicate source product ID rejected!
        self.assertEqual(self.client.post("/api/saved-lists/import/preview", json=doc).status_code, 422)

        # Fix item 2 to use source ID 11 (Tea in dest, Coffee in source) to test conflicting numeric ID cleanly.
        doc["lists"][0]["items"][2]["grocy_product_id"] = 11
        prev_res = self.client.post("/api/saved-lists/import/preview", json=doc)
        self.assertEqual(prev_res.status_code, 200, prev_res.text)
        items = prev_res.json()["lists"][0]["items"]
        self.assertEqual((items[0]["match_status"], items[0]["proposed_product_id"]), ("exact_match", 10))
        self.assertEqual((items[1]["match_status"], items[1]["proposed_product_id"]), ("name_unit_match", 11))
        self.assertEqual((items[2]["match_status"], items[2]["proposed_product_id"]), ("missing", None))
        self.assertIn("Tea", items[2]["note"])
        self.assertEqual((items[3]["match_status"], items[3]["proposed_product_id"]), ("ambiguous", None))
        self.assertEqual(len(items[3]["candidates"]), 2)
        self.assertEqual((items[4]["match_status"], items[4]["proposed_product_id"]), ("ambiguous", None))
        self.assertEqual((items[5]["match_status"], items[5]["proposed_product_id"]), ("inactive", None))

        # Preview must not create any lists in SQLite or mutate Grocy.
        self.assertEqual(self.client.get("/api/saved-lists").json(), [])
        self.assert_no_grocy_writes()

    def test_import_confirm_roundtrip_conflicts_staleness_duplicates_and_atomic_rollback(self):
        # Round trip: create -> export -> delete -> preview -> confirm restores UUID, name, and order.
        orig = self.create_list("Roundtrip")
        self.assertEqual(self.client.post(f"/api/saved-lists/{orig['id']}/products", json={"grocy_product_id": 11}).status_code, 201)
        self.assertEqual(self.client.post(f"/api/saved-lists/{orig['id']}/products", json={"grocy_product_id": 10}).status_code, 201)
        exported = self.client.get("/api/saved-lists/export").json()
        latest = self.client.get(f"/api/saved-lists/{orig['id']}").json()
        self.assertEqual(self.client.delete(f"/api/saved-lists/{orig['id']}?expected_revision={latest['revision']}").status_code, 200)

        prev = self.client.post("/api/saved-lists/import/preview", json=exported).json()
        self.assertEqual(prev["lists"][0]["conflict_status"], "none")
        confirm_payload = {
            "source_document_hash": prev["source_document_hash"],
            "preview_fingerprint": prev["preview_fingerprint"],
            "lists": [
                {
                    "source_id": orig["id"],
                    "action": "create",
                    "target_name": "Roundtrip",
                    "items": [
                        {"source_position": 0, "source_grocy_product_id": 11, "action": "map", "destination_product_id": 11},
                        {"source_position": 1, "source_grocy_product_id": 10, "action": "map", "destination_product_id": 10},
                    ],
                }
            ],
        }
        confirmed = self.client.post("/api/saved-lists/import/confirm", json=confirm_payload)
        self.assertEqual(confirmed.status_code, 201, confirmed.text)
        created = confirmed.json()["created_lists"][0]
        self.assertEqual(created["id"], orig["id"])
        self.assertEqual(created["product_ids"], [11, 10])
        self.assertEqual(created["revision"], 1)

        # Duplicate destination product within one list is rejected (never silently collapsed).
        prev2 = self.client.post("/api/saved-lists/import/preview", json=exported).json()
        self.assertEqual(prev2["lists"][0]["conflict_status"], "id_and_name_conflict")
        dup_dest = self.client.post(
            "/api/saved-lists/import/confirm",
            json={
                "source_document_hash": prev2["source_document_hash"],
                "preview_fingerprint": prev2["preview_fingerprint"],
                "lists": [
                    {
                        "source_id": orig["id"],
                        "action": "create_copy",
                        "target_name": "Roundtrip copy",
                        "items": [
                            {"source_position": 0, "source_grocy_product_id": 11, "action": "map", "destination_product_id": 10},
                            {"source_position": 1, "source_grocy_product_id": 10, "action": "map", "destination_product_id": 10},
                        ],
                    }
                ],
            },
        )
        self.assertEqual(dup_dest.status_code, 422)
        self.assertEqual(dup_dest.json()["detail"]["code"], "duplicate_destination_product")

        # Atomic rollback: 2-list import where list 2 conflicts with existing list -> list 1 rolled back cleanly!
        fresh_id = str(uuid.uuid4())
        two_list_doc = {
            **exported,
            "lists": [
                {"id": fresh_id, "name": "Should rollback", "items": []},
                {"id": orig["id"], "name": "Distinct name", "items": []},
            ],
        }
        prev_two = self.client.post("/api/saved-lists/import/preview", json=two_list_doc).json()
        two_list_payload = {
            "source_document_hash": prev_two["source_document_hash"],
            "preview_fingerprint": prev_two["preview_fingerprint"],
            "lists": [
                {"source_id": fresh_id, "action": "create", "target_name": "Should rollback", "items": []},
                {"source_id": orig["id"], "action": "create", "target_name": "Distinct name", "items": []},
            ],
        }
        rolled = self.client.post("/api/saved-lists/import/confirm", json=two_list_payload)
        self.assertEqual(rolled.status_code, 409)
        self.assertEqual(rolled.json()["detail"]["code"], "conflict")
        self.assertEqual([l["name"] for l in self.client.get("/api/saved-lists").json()], ["Roundtrip"])

        # Copy with skipped item succeeds with fresh UUID, preserving existing list intact.
        copy_res = self.client.post(
            "/api/saved-lists/import/confirm",
            json={
                "source_document_hash": prev2["source_document_hash"],
                "preview_fingerprint": prev2["preview_fingerprint"],
                "lists": [
                    {
                        "source_id": orig["id"],
                        "action": "create_copy",
                        "target_name": "Roundtrip copy",
                        "items": [
                            {"source_position": 0, "source_grocy_product_id": 11, "action": "skip", "destination_product_id": None},
                            {"source_position": 1, "source_grocy_product_id": 10, "action": "map", "destination_product_id": 10},
                        ],
                    }
                ],
            },
        )
        self.assertEqual(copy_res.status_code, 201, copy_res.text)
        copy_body = copy_res.json()
        self.assertNotEqual(copy_body["created_lists"][0]["id"], orig["id"])
        self.assertEqual(copy_body["created_lists"][0]["product_ids"], [10])
        self.assertEqual(copy_body["skipped_item_count"], 1)

        # Stale preview rejected after household state changed since prev2!
        stale_res = self.client.post(
            "/api/saved-lists/import/confirm",
            json={
                "source_document_hash": prev2["source_document_hash"],
                "preview_fingerprint": prev2["preview_fingerprint"],
                "lists": [
                    {
                        "source_id": orig["id"],
                        "action": "create_copy",
                        "target_name": "Late import",
                        "items": [
                            {"source_position": 0, "source_grocy_product_id": 11, "action": "skip", "destination_product_id": None},
                            {"source_position": 1, "source_grocy_product_id": 10, "action": "skip", "destination_product_id": None},
                        ],
                    }
                ],
            },
        )
        self.assertEqual(stale_res.status_code, 409)
        self.assertEqual(stale_res.json()["detail"]["code"], "stale_preview")

        # Confirm with mapped items blocked when Grocy is unavailable.
        prev3 = self.client.post("/api/saved-lists/import/preview", json=exported).json()
        self.fixture.failure = 502
        blocked = self.client.post(
            "/api/saved-lists/import/confirm",
            json={
                "source_document_hash": prev3["source_document_hash"],
                "preview_fingerprint": prev3["preview_fingerprint"],
                "lists": [
                    {
                        "source_id": orig["id"],
                        "action": "create_copy",
                        "target_name": "Offline blocked",
                        "items": [
                            {"source_position": 0, "source_grocy_product_id": 11, "action": "map", "destination_product_id": 11},
                            {"source_position": 1, "source_grocy_product_id": 10, "action": "skip", "destination_product_id": None},
                        ],
                    }
                ],
            },
        )
        self.assertEqual(blocked.status_code, 502)
        self.assertEqual(blocked.json()["detail"]["code"], "grocy_unavailable")
        self.fixture.failure = None
        self.assert_no_grocy_writes()

    def test_portability_limits_source_binding_bounded_confirm_and_matching_index_reuse(self):
        # 1. Empty household export returns 200 with clear warning; importing it is rejected with 422.
        empty_exp = self.client.get("/api/saved-lists/export")
        self.assertEqual(empty_exp.status_code, 200)
        self.assertEqual(empty_exp.json()["lists"], [])
        self.assertTrue(any("Empty export" in w for w in empty_exp.json()["warnings"]))
        self.assertEqual(self.client.post("/api/saved-lists/import/preview", json=empty_exp.json()).status_code, 422)

        # 2. Oversized individual list (251 items) returns controlled 422 export_limit_exceeded (never 500).
        big_list = self.create_list("Big list")
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.executemany(
                "INSERT INTO saved_list_products (list_id, grocy_product_id, display_position, added_at) VALUES (?, ?, ?, ?)",
                [(big_list["id"], 1000 + i, i, "2026-01-01T00:00:00Z") for i in range(251)],
            )
            conn.commit()
        big_exp = self.client.get("/api/saved-lists/export")
        self.assertEqual(big_exp.status_code, 422)
        self.assertEqual(big_exp.json()["detail"]["code"], "export_limit_exceeded")

        # 3. Oversized household collection (51 lists) returns 422 export_limit_exceeded without silent truncation,
        #    while selecting <= 50 normal lists exports cleanly and is accepted by import preview.
        big_latest = self.client.get(f"/api/saved-lists/{big_list['id']}").json()
        self.assertEqual(self.client.delete(f"/api/saved-lists/{big_list['id']}?expected_revision={big_latest['revision']}").status_code, 200)
        created_ids = []
        with closing(sqlite3.connect(self.db_path)) as conn:
            for i in range(51):
                uid = str(uuid.uuid4())
                created_ids.append(uid)
                conn.execute(
                    "INSERT INTO saved_lists (id, name, name_key, revision, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
                    (uid, f"List {i}", f"list {i}", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"),
                )
            conn.commit()
        too_many_exp = self.client.get("/api/saved-lists/export")
        self.assertEqual(too_many_exp.status_code, 422)
        self.assertEqual(too_many_exp.json()["detail"]["code"], "export_limit_exceeded")

        fifty_exp = self.client.get("/api/saved-lists/export", params=[("list_ids", uid) for uid in created_ids[:50]])
        self.assertEqual(fifty_exp.status_code, 200, fifty_exp.text)
        self.assertEqual(len(fifty_exp.json()["lists"]), 50)
        self.assertEqual(self.client.post("/api/saved-lists/import/preview", json=fifty_exp.json()).status_code, 200)

        # 4. Source binding: omitted membership without explicit skip, unexpected source list, or altered source hash
        #    all fail confirmation with 409 stale_preview.
        sample_id = str(uuid.uuid4())
        sample_doc = {
            "format": "pantrybox.saved-lists",
            "schema_version": 1,
            "exported_at": "2026-12-12T00:00:00Z",
            "grocy_metadata_complete": True,
            "warnings": [],
            "lists": [
                {
                    "id": sample_id,
                    "name": "Bound list",
                    "items": [
                        {"position": 0, "grocy_product_id": 10, "product_name": "Milk", "stock_unit_id": 5, "stock_unit_name": "bottle"},
                        {"position": 1, "grocy_product_id": 11, "product_name": "Tea", "stock_unit_id": 5, "stock_unit_name": "bottle"},
                    ],
                }
            ],
        }
        # Also verify ProductMatchIndex.build is invoked ONCE per preview across all items and verify_product_ids works.
        with patch.object(ProductMatchIndex, "build", wraps=ProductMatchIndex.build) as build_spy:
            prev_res = self.client.post(
                "/api/saved-lists/import/preview",
                params=[("verify_product_ids", 10), ("verify_product_ids", 12)],
                json=sample_doc,
            )
            self.assertEqual(prev_res.status_code, 200, prev_res.text)
            self.assertEqual(build_spy.call_count, 1)
        prev = prev_res.json()
        verified_by_id = {p["product_id"]: p for p in prev["verified_products"]}
        self.assertEqual((verified_by_id[10]["name"], verified_by_id[10]["active"]), ("Milk", True))
        self.assertEqual((verified_by_id[12]["name"], verified_by_id[12]["active"]), ("Inactive product", False))

        # Omitted membership (only item 0 sent instead of items 0 and 1) -> rejected with 409 stale_preview!
        omitted_item = self.client.post(
            "/api/saved-lists/import/confirm",
            json={
                "source_document_hash": prev["source_document_hash"],
                "preview_fingerprint": prev["preview_fingerprint"],
                "lists": [
                    {
                        "source_id": sample_id,
                        "action": "create",
                        "target_name": "Bound list",
                        "items": [
                            {"source_position": 0, "source_grocy_product_id": 10, "action": "map", "destination_product_id": 10},
                        ],
                    }
                ],
            },
        )
        self.assertEqual(omitted_item.status_code, 409)
        self.assertEqual(omitted_item.json()["detail"]["code"], "stale_preview")

        # Unexpected / substituted source list ID -> rejected with 409 stale_preview!
        substituted_list = self.client.post(
            "/api/saved-lists/import/confirm",
            json={
                "source_document_hash": prev["source_document_hash"],
                "preview_fingerprint": prev["preview_fingerprint"],
                "lists": [
                    {
                        "source_id": str(uuid.uuid4()),
                        "action": "create",
                        "target_name": "Injected list",
                        "items": [
                            {"source_position": 0, "source_grocy_product_id": 10, "action": "map", "destination_product_id": 10},
                            {"source_position": 1, "source_grocy_product_id": 11, "action": "map", "destination_product_id": 11},
                        ],
                    }
                ],
            },
        )
        self.assertEqual(substituted_list.status_code, 409)
        self.assertEqual(substituted_list.json()["detail"]["code"], "stale_preview")

        # Altered source_document_hash -> rejected with 409 stale_preview!
        altered_hash = self.client.post(
            "/api/saved-lists/import/confirm",
            json={
                "source_document_hash": "0" * 64,
                "preview_fingerprint": prev["preview_fingerprint"],
                "lists": [
                    {
                        "source_id": sample_id,
                        "action": "create",
                        "target_name": "Bound list",
                        "items": [
                            {"source_position": 0, "source_grocy_product_id": 10, "action": "map", "destination_product_id": 10},
                            {"source_position": 1, "source_grocy_product_id": 11, "action": "map", "destination_product_id": 11},
                        ],
                    }
                ],
            },
        )
        self.assertEqual(altered_hash.status_code, 409)
        self.assertEqual(altered_hash.json()["detail"]["code"], "stale_preview")

        # 5. Bounded confirmation request body: > 512 KiB rejected with 413 + no-store; malformed JSON -> 422 + no-store.
        oversized_confirm = self.client.post("/api/saved-lists/import/confirm", content=b" " * (524_288 + 10))
        self.assertEqual(oversized_confirm.status_code, 413)
        self.assertEqual(oversized_confirm.headers.get("cache-control"), "no-store")
        self.assertEqual(oversized_confirm.json()["detail"]["code"], "payload_too_large")

        bad_json_confirm = self.client.post("/api/saved-lists/import/confirm", content=b"{invalid")
        self.assertEqual(bad_json_confirm.status_code, 422)
        self.assertEqual(bad_json_confirm.headers.get("cache-control"), "no-store")
        self.assert_no_grocy_writes()
