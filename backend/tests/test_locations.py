import asyncio
import copy
import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import create_app
from mock_grocy import MockGrocy


class LocationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = MockGrocy()
        self.app = create_app()
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.env = patch.dict(os.environ, {"GROCY_URL": "http://mock", "GROCY_API_KEY": "test-secret-key"}, clear=True)
        self.env.start()
        self.client = TestClient(self.app)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.env.stop()

    def create(self, **overrides):
        return self.client.post("/api/locations", json={"name": "Pantry"} | overrides)

    def detail(self, location_id=1):
        response = self.client.get(f"/api/locations/{location_id}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def update(self, changes, location_id=1, version=None):
        return self.client.patch(
            f"/api/locations/{location_id}",
            json={"expected_version": version or self.detail(location_id)["version"]} | changes,
        )

    def test_retrieve_locations_sorted_no_store_and_detail(self):
        self.fixture.locations.append(
            {"id": "3", "name": "Basement Freezer", "description": "Chest freezer", "is_freezer": "1", "active": "0"}
        )
        listed = self.client.get("/api/locations")
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertEqual(listed.headers.get("cache-control"), "no-store")
        body = listed.json()
        self.assertEqual([(l["id"], l["name"]) for l in body], [(3, "Basement Freezer"), (2, "Cupboard"), (1, "Fridge")])
        self.assertEqual(body[0]["description"], "Chest freezer")
        self.assertTrue(body[0]["is_freezer"])
        self.assertFalse(body[0]["active"])
        self.assertEqual(len(body[0]["version"]), 64)
        self.assertNotIn("userfields", body[0])

        single = self.detail(3)
        self.assertEqual(single, body[0])
        self.assertTrue(all(method == "GET" for method, *_ in self.fixture.requests))

    def test_list_version_matches_detail_when_userfields_omitted_from_list(self):
        def with_single_userfields(request):
            response = self.fixture(request)
            if request.method == "GET" and request.url.path.endswith("/locations/1"):
                return httpx.Response(200, json=self.fixture.locations[0] | {"userfields": None})
            return response

        self.app.state.grocy_transport = httpx.MockTransport(with_single_userfields)
        listed = self.client.get("/api/locations").json()
        fridge_from_list = next(loc for loc in listed if loc["id"] == 1)
        fridge_from_detail = self.detail(1)
        self.assertEqual(fridge_from_list["version"], fridge_from_detail["version"])
        self.assertEqual(self.update({"name": "Main Fridge"}, location_id=1, version=fridge_from_list["version"]).status_code, 200)

    def test_create_valid_location_trims_and_reads_back_without_side_effects(self):
        products, stock, items = copy.deepcopy((self.fixture.products, self.fixture.stock, self.fixture.items))
        response = self.create(name="  Garage Freezer  ", description="  Bottom shelf  ", is_freezer=True)
        self.assertEqual(response.status_code, 201, response.text)
        created = response.json()
        self.assertEqual(created["name"], "Garage Freezer")
        self.assertEqual(created["description"], "Bottom shelf")
        self.assertTrue(created["is_freezer"])
        self.assertTrue(created["active"])
        self.assertEqual(len(created["version"]), 64)

        writes = [r for r in self.fixture.requests if r[0] != "GET"]
        self.assertEqual(
            writes,
            [("POST", "objects/locations", {"name": "Garage Freezer", "is_freezer": 1, "active": 1, "description": "Bottom shelf"})],
        )
        self.assertEqual((products, stock, items), (self.fixture.products, self.fixture.stock, self.fixture.items))
        self.assertEqual(self.detail(created["id"]), created)

        # Default optional fields create a non-freezer location with null description.
        plain = self.create(name="Spice Rack", description="   ")
        self.assertEqual(plain.status_code, 201, plain.text)
        self.assertIsNone(plain.json()["description"])
        self.assertFalse(plain.json()["is_freezer"])

    def test_invalid_and_duplicate_names_and_unsupported_fields(self):
        # Inactive location should still block confusingly equivalent names.
        self.fixture.locations.append({"id": "9", "name": "Old Cellar", "active": "0"})

        for bad in (
            {"name": ""},
            {"name": "   "},
            {"name": "\t\n"},
            {"name": "Bad\x00name"},
            {"name": "Line\nBreak"},
            {"name": "."},
            {"name": "---"},
            {"name": "x" * 101},
            {"name": "Valid", "description": "Bad\x00desc"},
            {"name": "Valid", "description": "x" * 501},
            {"name": "Valid", "is_freezer": 1},
            {"name": "Valid", "is_freezer": "true"},
            {"name": "Valid", "is_freezer": None},
            {"name": "Valid", "active": False},
            {"name": "Valid", "id": 99},
            {"name": "Valid", "userfields": {"shelf": "top"}},
            {"name": "Valid", "row_created_timestamp": "2026-01-01"},
        ):
            self.assertEqual(self.create(**bad).status_code, 422, bad)

        for duplicate_name in ("Fridge", "  fRiDgE ", "ＦＲＩＤＧＥ", "Fri-dge", "old   cellar", "Old_Cellar"):
            res = self.create(name=duplicate_name)
            self.assertEqual(res.status_code, 409, (duplicate_name, res.text))
            self.assertEqual(res.json()["detail"]["code"], "duplicate")
            self.assertIn("location_id", res.json()["detail"])

        for bad_patch in (
            {},
            {"name": None},
            {"name": "   "},
            {"name": "..."},
            {"is_freezer": None},
            {"is_freezer": 1},
            {"active": False},
            {"id": 99},
            {"userfields": {"a": "b"}},
            {"expected_version": "not-a-sha256", "name": "Other"},
        ):
            self.assertEqual(self.update(bad_patch).status_code, 422, bad_patch)

        self.assertFalse(any(method != "GET" for method, *_ in self.fixture.requests))

    def test_edit_preserves_id_and_untouched_properties_and_allows_self_rename(self):
        self.fixture.locations[0].update(
            description="Main kitchen unit",
            is_freezer=0,
            active=1,
            userfields={"keep": "yes"},
            row_created_timestamp="2026-01-01 00:00:00",
        )
        before = copy.deepcopy(self.fixture.locations[0])
        old_version = self.detail(1)["version"]

        # Partial rename sends only name and preserves ID and untouched fields.
        renamed = self.update({"name": "  Kitchen Fridge  "}, location_id=1, version=old_version)
        self.assertEqual(renamed.status_code, 200, renamed.text)
        body = renamed.json()
        self.assertEqual(body["id"], 1)
        self.assertEqual(body["name"], "Kitchen Fridge")
        self.assertEqual(body["description"], "Main kitchen unit")
        self.assertFalse(body["is_freezer"])
        self.assertTrue(body["active"])
        self.assertNotEqual(body["version"], old_version)
        self.assertEqual(self.fixture.locations[0], before | {"name": "Kitchen Fridge"})
        self.assertEqual(
            [r for r in self.fixture.requests if r[0] == "PUT"],
            [("PUT", "objects/locations/1", {"name": "Kitchen Fridge"})],
        )

        # Case-only edit on the same location is permitted.
        recased = self.update({"name": "kitchen fridge"}, location_id=1, version=body["version"])
        self.assertEqual(recased.status_code, 200, recased.text)
        self.assertEqual(recased.json()["id"], 1)
        self.assertEqual(recased.json()["name"], "kitchen fridge")

        # Duplicate rename colliding with another location (id=2 Cupboard) is rejected.
        dup = self.update({"name": "  CUP-BOARD "}, location_id=1, version=recased.json()["version"])
        self.assertEqual(dup.status_code, 409)
        self.assertEqual(dup.json()["detail"]["code"], "duplicate")
        self.assertEqual(dup.json()["detail"]["location_id"], 2)

        # Updating is_freezer and clearing description via null / empty string works cleanly.
        toggled = self.update({"is_freezer": True, "description": None}, location_id=1, version=recased.json()["version"])
        self.assertEqual(toggled.status_code, 200, toggled.text)
        self.assertTrue(toggled.json()["is_freezer"])
        self.assertIsNone(toggled.json()["description"])

        added_desc = self.update({"description": "Door shelves"}, location_id=1, version=toggled.json()["version"])
        self.assertEqual(added_desc.status_code, 200, added_desc.text)
        self.assertEqual(added_desc.json()["description"], "Door shelves")

        cleared_empty = self.update({"description": "   "}, location_id=1, version=added_desc.json()["version"])
        self.assertEqual(cleared_empty.status_code, 200, cleared_empty.text)
        self.assertIsNone(cleared_empty.json()["description"])

    def test_stale_update_and_concurrent_mutations(self):
        old_version = self.detail(1)["version"]
        self.fixture.locations[0]["description"] = "Changed externally in Grocy"
        stale = self.update({"name": "New Name"}, location_id=1, version=old_version)
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["detail"]["code"], "stale")
        self.assertEqual(self.fixture.locations[0]["name"], "Fridge")
        self.assertFalse(any(method == "PUT" for method, *_ in self.fixture.requests))

        # Two concurrent PATCHes using the same version: lock serializes them so only one writes.
        current_version = self.detail(1)["version"]
        async def race_updates():
            transport = httpx.ASGITransport(app=self.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                return await asyncio.gather(
                    ac.patch("/api/locations/1", json={"expected_version": current_version, "name": "Alpha Fridge"}),
                    ac.patch("/api/locations/1", json={"expected_version": current_version, "name": "Beta Fridge"}),
                )

        first, second = asyncio.run(race_updates())
        statuses = sorted([first.status_code, second.status_code])
        self.assertEqual(statuses, [200, 409])
        self.assertEqual(sum(1 for m, *_ in self.fixture.requests if m == "PUT"), 1)

        # Two concurrent POSTs with equivalent names: lock serializes them so only one writes.
        async def race_creates():
            transport = httpx.ASGITransport(app=self.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                return await asyncio.gather(
                    ac.post("/api/locations", json={"name": "Pantry"}),
                    ac.post("/api/locations", json={"name": "  pantry "}),
                )

        c1, c2 = asyncio.run(race_creates())
        self.assertEqual(sorted([c1.status_code, c2.status_code]), [201, 409])
        self.assertEqual(sum(1 for m, *_ in self.fixture.requests if m == "POST"), 1)

    def test_missing_and_invalid_location_ids(self):
        for bad_id in ("0", "-1", "abc"):
            self.assertEqual(self.client.get(f"/api/locations/{bad_id}").status_code, 422, bad_id)
            self.assertEqual(
                self.client.patch(f"/api/locations/{bad_id}", json={"expected_version": "0" * 64, "name": "X"}).status_code,
                422,
                bad_id,
            )
        self.assertEqual(self.client.get("/api/locations/999").status_code, 404)
        self.assertEqual(
            self.client.patch("/api/locations/999", json={"expected_version": "0" * 64, "name": "X"}).status_code,
            404,
        )
        self.assertFalse(any(method != "GET" for method, *_ in self.fixture.requests))

    def test_deletion_is_explicitly_blocked_for_referenced_and_unreferenced_locations(self):
        unreferenced = self.create(name="Spare Shelf").json()
        before_locations = copy.deepcopy(self.fixture.locations)
        before_products = copy.deepcopy(self.fixture.products)
        before_stock = copy.deepcopy(self.fixture.stock)

        # Referenced location (id=1 used by Milk, Tea, Inactive product, and stock batch 201).
        ref_delete = self.client.delete("/api/locations/1")
        self.assertEqual(ref_delete.status_code, 405)

        # Unreferenced location is also blocked (no atomic Grocy v4.5.0 delete contract).
        unref_delete = self.client.delete(f"/api/locations/{unreferenced['id']}")
        self.assertEqual(unref_delete.status_code, 405)

        self.assertFalse(any(method == "DELETE" for method, *_ in self.fixture.requests))
        self.assertEqual(self.fixture.locations, before_locations)
        self.assertEqual(self.fixture.products, before_products)
        self.assertEqual(self.fixture.stock, before_stock)

    def test_grocy_unavailability_corrupt_data_and_missing_config(self):
        token = self.detail(1)["version"]
        for failure in (500, "timeout", "malformed"):
            self.fixture.failure = failure
            for response in (
                self.client.get("/api/locations"),
                self.client.get("/api/locations/1"),
                self.create(name="Cellar"),
                self.update({"name": "Renamed"}, location_id=1, version=token),
            ):
                self.assertEqual(response.status_code, 502, (failure, response.text))
                self.assertNotIn("SECRET", response.text)
                self.assertNotIn("test-secret-key", response.text)

        self.fixture.failure = None
        self.fixture.locations[0]["name"] = {"bad": "SECRET"}
        corrupt = self.client.get("/api/locations")
        self.assertEqual(corrupt.status_code, 502)
        self.assertNotIn("SECRET", corrupt.text)

        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(self.client.get("/api/locations").status_code, 503)
            self.assertEqual(self.create(name="Cellar").status_code, 503)

    def test_uncertain_writes_are_reported_and_never_retried(self):
        token = self.detail(1)["version"]

        # Timeout after upstream commits POST and PUT.
        def timeout_after_commit(request):
            response = self.fixture(request)
            if request.method in ("POST", "PUT"):
                raise httpx.ReadTimeout("SECRET after save", request=request)
            return response

        self.app.state.grocy_transport = httpx.MockTransport(timeout_after_commit)
        post_res = self.create(name="Hall Closet")
        self.assertEqual(post_res.status_code, 502)
        self.assertEqual(post_res.json()["detail"]["code"], "uncertain")
        self.assertNotIn("SECRET", post_res.text)
        self.assertEqual(sum(1 for m, *_ in self.fixture.requests if m == "POST"), 1)
        self.assertTrue(any(l["name"] == "Hall Closet" for l in self.fixture.locations))

        put_res = self.update({"name": "Updated Fridge"}, location_id=1, version=token)
        self.assertEqual(put_res.status_code, 502)
        self.assertEqual(put_res.json()["detail"]["code"], "uncertain")
        self.assertNotIn("SECRET", put_res.text)
        self.assertEqual(sum(1 for m, *_ in self.fixture.requests if m == "PUT"), 1)
        self.assertEqual(self.fixture.locations[0]["name"], "Updated Fridge")

        # Explicit refresh via GET /api/locations observes the committed state.
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        refreshed = self.client.get("/api/locations").json()
        self.assertIn("Hall Closet", {l["name"] for l in refreshed})
        self.assertEqual(next(l["name"] for l in refreshed if l["id"] == 1), "Updated Fridge")

        # Malformed POST creation receipt returns 502 uncertain without retrying.
        def bad_receipt(request):
            response = self.fixture(request)
            if request.method == "POST":
                return httpx.Response(200, json={"created_object_id": True})
            return response

        self.app.state.grocy_transport = httpx.MockTransport(bad_receipt)
        bad_post = self.create(name="Attic")
        self.assertEqual(bad_post.status_code, 502)
        self.assertEqual(bad_post.json()["detail"]["code"], "uncertain")
        self.assertEqual(sum(1 for m, *_ in self.fixture.requests if m == "POST"), 2)

        # Read-back mismatch (e.g., upstream stripped/altered field) returns 502 uncertain.
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        fresh_version = self.detail(2)["version"]

        def altered_readback(request):
            response = self.fixture(request)
            if request.method == "PUT":
                self.fixture.locations[1]["name"] = "Unexpected Upstream Name"
            return response

        self.app.state.grocy_transport = httpx.MockTransport(altered_readback)
        mismatch = self.update({"name": "Pantry Shelf"}, location_id=2, version=fresh_version)
        self.assertEqual(mismatch.status_code, 502)
        self.assertEqual(mismatch.json()["detail"]["code"], "uncertain")

    def test_product_and_inventory_compatibility_across_create_and_rename(self):
        # 1. Create a new storage location and assign a new product and stock entry to it.
        created = self.create(name="Garage Freezer", description="Deep freeze", is_freezer=True)
        self.assertEqual(created.status_code, 201, created.text)
        loc_id = created.json()["id"]

        options = self.client.get("/api/product-catalog/options").json()
        self.assertIn({"id": loc_id, "name": "Garage Freezer"}, options["locations"])

        product_res = self.client.post(
            "/api/product-catalog",
            json={"name": "Frozen Peas", "unit_id": 5, "location_id": loc_id},
        )
        self.assertEqual(product_res.status_code, 201, product_res.text)
        product = product_res.json()
        self.assertEqual((product["location_id"], product["location_name"]), (loc_id, "Garage Freezer"))

        inv_before = self.client.get(f"/api/inventory/products/{product['id']}").json()
        self.assertIn({"id": loc_id, "name": "Garage Freezer"}, inv_before["locations"])

        stock_add = self.client.post(
            f"/api/inventory/products/{product['id']}/add",
            json={
                "amount": 2,
                "unit_id": 5,
                "location_id": loc_id,
                "never_expires": True,
                "expected_version": inv_before["product"]["version"],
            },
        )
        self.assertEqual(stock_add.status_code, 201, stock_add.text)

        # 2. Rename referenced location (id=1 Fridge -> Kitchen Fridge) and verify ID & references stay intact.
        inv_milk_before = self.client.get("/api/inventory/products/10").json()
        renamed = self.update({"name": "Kitchen Fridge"}, location_id=1)
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(renamed.json()["id"], 1)

        milk_product = self.client.get("/api/product-catalog/10").json()
        self.assertEqual((milk_product["location_id"], milk_product["location_name"]), (1, "Kitchen Fridge"))

        inv_milk_after = self.client.get("/api/inventory/products/10").json()
        batch_201 = next(e for e in inv_milk_after["product"]["entries"] if e["id"] == 201)
        self.assertEqual((batch_201["location_id"], batch_201["location_name"]), (1, "Kitchen Fridge"))
        self.assertTrue(batch_201["selectable"])

        # Stale inventory snapshot taken before the rename is rejected safely.
        stale_consume = self.client.post(
            "/api/inventory/products/10/consume",
            json={
                "amount": 1,
                "unit_id": 5,
                "entry_id": 201,
                "expected_version": inv_milk_before["product"]["version"],
            },
        )
        self.assertEqual(stale_consume.status_code, 409)
        self.assertEqual(stale_consume.json()["detail"]["code"], "stale")

        # Refreshing inventory allows consuming from the renamed location seamlessly.
        fresh_consume = self.client.post(
            "/api/inventory/products/10/consume",
            json={
                "amount": 1,
                "unit_id": 5,
                "entry_id": 201,
                "expected_version": inv_milk_after["product"]["version"],
            },
        )
        self.assertEqual(fresh_consume.status_code, 200, fresh_consume.text)
