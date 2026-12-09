import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from app.main import create_app
from mock_grocy import MockGrocy


class MeasurementTests(unittest.TestCase):
    def setUp(self):
        self.fixture = MockGrocy()
        self.app = create_app()
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.client = TestClient(self.app)
        env = patch.dict(os.environ, {"GROCY_URL": "http://mock", "GROCY_API_KEY": "test"}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def create(self, **changes):
        data = {"name": "Carton", "name_plural": "Cartons", "preset": "carton"} | changes
        return self.client.post("/api/measurements", json=data)

    def test_catalog_reads_without_initializing_household(self):
        catalog = self.client.get("/api/measurements").json()
        self.assertEqual([u["id"] for u in catalog["units"]], [5, 6])
        self.assertIn("US tablespoon", {p["name"] for p in catalog["presets"]})
        self.assertTrue(all(method == "GET" for method, *_ in self.fixture.requests))

    def test_create_read_back_and_duplicate(self):
        result = self.create()
        self.assertEqual(result.status_code, 201, result.text)
        duplicate = self.create(name="ＣＡＲ-TON", name_plural="cartons")
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(duplicate.json()["detail"]["unit_id"], result.json()["id"])
        self.assertEqual([p for m, p, _ in self.fixture.requests if m != "GET"], ["objects/quantity_units"])
        self.assertEqual(self.create(name="Scoop", name_plural="Scoops", preset=None).status_code, 201)

    def test_invalid_names_and_preset(self):
        for changes in ({"name": " "}, {"name_plural": "a\x00b"}, {"name": "."}, {"preset": "unknown"}):
            self.assertEqual(self.create(**changes).status_code, 422, changes)
        self.assertFalse(any(m != "GET" for m, *_ in self.fixture.requests))

    def test_uncertain_id_after_upstream_commits_is_never_retried(self):
        def handle(request):
            response = self.fixture(request)
            return httpx.Response(200, json={"created_object_id": True}) if request.method == "POST" else response
        self.app.state.grocy_transport = httpx.MockTransport(handle)
        result = self.create()
        self.assertEqual(result.status_code, 502)
        self.assertEqual(result.json()["detail"]["code"], "uncertain")
        self.assertEqual(sum(m == "POST" for m, *_ in self.fixture.requests), 1)
        self.assertEqual(self.client.get("/api/measurements").json()["units"][-1]["name"], "Carton")

    def test_missing_configuration(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(self.create().status_code, 503)


class PurchaseAndConversionTests(unittest.TestCase):
    def setUp(self):
        self.fixture = MockGrocy()
        self.app = create_app()
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.client = TestClient(self.app)
        env = patch.dict(os.environ, {"GROCY_URL": "http://mock", "GROCY_API_KEY": "test"}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def create_unit(self, name, name_plural, preset=None):
        response = self.client.post("/api/measurements", json={"name": name, "name_plural": name_plural, "preset": preset})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def create_product(self, name, unit_id, location_id=2):
        response = self.client.post(
            "/api/product-catalog",
            json={"name": name, "unit_id": unit_id, "location_id": location_id},
        )
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_standard_factor_exact_non_exact_and_version_guard(self):
        ounce = self.create_unit("Ounce", "Ounces", "ounce")
        pound = self.create_unit("Pound", "Pounds", "pound")
        gram = self.create_unit("Gram", "Grams", "gram")
        kg = self.create_unit("Kilogram", "Kilograms", "kilogram")

        res = self.client.get("/api/measurements/standard", params={"from_unit_id": pound["id"], "to_unit_id": ounce["id"]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"factor": "16"})

        res = self.client.get("/api/measurements/standard", params={"from_unit_id": kg["id"], "to_unit_id": gram["id"]})
        self.assertEqual(res.json(), {"factor": "1000"})

        # Non-terminating decimal direction (1 g -> lb) returns null instead of rounding.
        res = self.client.get("/api/measurements/standard", params={"from_unit_id": gram["id"], "to_unit_id": pound["id"]})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"factor": None})

        # Unclassified existing units return null.
        res = self.client.get("/api/measurements/standard", params={"from_unit_id": 6, "to_unit_id": 5})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"factor": None})

        # Unsupported Grocy version is rejected.
        self.fixture.info = {"grocy_version": {"Version": "4.4.0"}}
        res = self.client.get("/api/measurements/standard", params={"from_unit_id": pound["id"], "to_unit_id": ounce["id"]})
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["detail"]["code"], "unsupported")

    def test_purchase_measurement_review_commit_and_two_step_recovery(self):
        tea = self.client.get("/api/product-catalog/11").json()
        params = {
            "expected_version": tea["version"],
            "stock_unit_id": 5,
            "purchase_unit_id": 6,
            "factor": "6",
        }
        # Read-only review performs zero Grocy writes.
        review = self.client.get("/api/product-catalog/11/purchase-measurement", params=params)
        self.assertEqual(review.status_code, 200, review.text)
        self.assertEqual(review.json()["state"], "needs_conversion")
        self.assertFalse(any(m != "GET" for m, *_ in self.fixture.requests))

        # Simulate step 2 (PUT objects/products/11) failing after step 1 (POST conversion) succeeded.
        def fail_product_put(request):
            if request.method == "PUT" and request.url.path.endswith("/objects/products/11"):
                return httpx.Response(500, text="SECRET upstream error")
            return self.fixture(request)

        self.app.state.grocy_transport = httpx.MockTransport(fail_product_put)
        failed = self.client.post("/api/product-catalog/11/purchase-measurement", json=params)
        self.assertEqual(failed.status_code, 502)
        self.assertEqual(failed.json()["detail"]["code"], "uncertain")
        self.assertNotIn("SECRET", failed.text)
        # Conversion was created once; product was not updated yet.
        self.assertEqual(len(self.fixture.conversions), 2)

        # Restore transport and check saved status via read-only GET.
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        check = self.client.get("/api/product-catalog/11/purchase-measurement", params=params)
        self.assertEqual(check.status_code, 200, check.text)
        self.assertEqual(check.json()["state"], "conversion_exists")

        # Confirming again skips conversion creation and updates qu_id_purchase only.
        before_conv_posts = sum(1 for m, p, _ in self.fixture.requests if m == "POST" and p == "objects/quantity_unit_conversions")
        committed = self.client.post("/api/product-catalog/11/purchase-measurement", json=params)
        self.assertEqual(committed.status_code, 200, committed.text)
        self.assertEqual(committed.json()["state"], "complete")
        self.assertEqual(committed.json()["product"]["purchase_unit_id"], 6)
        self.assertEqual(committed.json()["product"]["purchase_unit_name"], "pack")
        after_conv_posts = sum(1 for m, p, _ in self.fixture.requests if m == "POST" and p == "objects/quantity_unit_conversions")
        self.assertEqual(before_conv_posts, after_conv_posts)

        # Re-checking after completion still recognizes complete state even with the original expected_version.
        recheck = self.client.get("/api/product-catalog/11/purchase-measurement", params=params)
        self.assertEqual(recheck.status_code, 200)
        self.assertEqual(recheck.json()["state"], "complete")

    def test_purchase_measurement_rejects_linked_standard_conflict_and_implicit_one(self):
        ounce = self.create_unit("Ounce", "Ounces", "ounce")
        pound = self.create_unit("Pound", "Pounds", "pound")
        flour = self.create_product("Flour", ounce["id"])

        # Conflicting ratio for standard units is rejected as stale.
        bad_std = self.client.get(
            f"/api/product-catalog/{flour['id']}/purchase-measurement",
            params={
                "expected_version": flour["version"],
                "stock_unit_id": ounce["id"],
                "purchase_unit_id": pound["id"],
                "factor": "10",
            },
        )
        self.assertEqual(bad_std.status_code, 409)
        self.assertEqual(bad_std.json()["detail"]["code"], "stale")

        # Non-standard 1:1 conversion is rejected as unsupported.
        tea = self.client.get("/api/product-catalog/11").json()
        one_to_one = self.client.get(
            "/api/product-catalog/11/purchase-measurement",
            params={
                "expected_version": tea["version"],
                "stock_unit_id": 5,
                "purchase_unit_id": 6,
                "factor": "1",
            },
        )
        self.assertEqual(one_to_one.status_code, 409)
        self.assertEqual(one_to_one.json()["detail"]["code"], "unsupported")

        # Product with barcode is blocked as unsupported_purchase.
        self.fixture.barcodes.append({"id": 1, "product_id": 11, "barcode": "12345"})
        blocked = self.client.get(
            "/api/product-catalog/11/purchase-measurement",
            params={
                "expected_version": tea["version"],
                "stock_unit_id": 5,
                "purchase_unit_id": 6,
                "factor": "6",
            },
        )
        self.assertEqual(blocked.status_code, 409)
        self.assertEqual(blocked.json()["detail"]["code"], "unsupported_purchase")

        # Automatic shopping blocks writes before mutation.
        self.fixture.barcodes.clear()
        self.fixture.settings["shopping_list_auto_add_below_min_stock_amount"] = "1"
        auto = self.client.post(
            "/api/product-catalog/11/purchase-measurement",
            json={
                "expected_version": tea["version"],
                "stock_unit_id": 5,
                "purchase_unit_id": 6,
                "factor": "6",
            },
        )
        self.assertEqual(auto.status_code, 409)
        self.assertEqual(auto.json()["detail"]["code"], "automatic_shopping")

    def test_product_measurements_preview_precision_and_fingerprint_staleness(self):
        tea = self.client.get("/api/product-catalog/11").json()
        res = self.client.post(
            "/api/product-catalog/11/purchase-measurement",
            json={"expected_version": tea["version"], "stock_unit_id": 5, "purchase_unit_id": 6, "factor": "6"},
        )
        self.assertEqual(res.status_code, 200, res.text)

        catalog = self.client.get("/api/measurements/products/11")
        self.assertEqual(catalog.status_code, 200, catalog.text)
        body = catalog.json()
        self.assertEqual((body["product_id"], body["stock_unit_id"], body["purchase_unit_id"]), (11, 5, 6))
        pack = next(opt for opt in body["options"] if opt["unit_id"] == 6)
        self.assertEqual((pack["factor_numerator"], pack["factor_denominator"]), ("6", "1"))

        # Exact preview calculation.
        preview = self.client.post(
            "/api/measurements/products/11/preview",
            json={"unit_id": 6, "amount": "2.5", "fingerprint": pack["fingerprint"]},
        )
        self.assertEqual(preview.status_code, 200, preview.text)
        self.assertEqual(preview.json()["stock_amount"], "15")

        # Precision rejection when result has more decimal places than stock_decimal_places_amounts.
        self.fixture.settings["stock_decimal_places_amounts"] = "2"
        catalog2 = self.client.get("/api/measurements/products/11").json()
        pack2 = next(opt for opt in catalog2["options"] if opt["unit_id"] == 6)
        self.assertNotEqual(pack2["fingerprint"], pack["fingerprint"])
        too_precise = self.client.post(
            "/api/measurements/products/11/preview",
            json={"unit_id": 6, "amount": "0.001", "fingerprint": pack2["fingerprint"]},
        )
        self.assertEqual(too_precise.status_code, 422)

        # Stale fingerprint is rejected with 409.
        stale = self.client.post(
            "/api/measurements/products/11/preview",
            json={"unit_id": 6, "amount": "2", "fingerprint": pack["fingerprint"]},
        )
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["detail"]["code"], "stale")

        # Indirect resolved path is excluded; unsupported Grocy version retains stock unit only.
        self.fixture.resolved_conversions = [
            {"product_id": 11, "from_qu_id": 6, "to_qu_id": 5, "factor": 6, "path": "/6/9/5/"},
            {"product_id": 11, "from_qu_id": 5, "to_qu_id": 6, "factor": 1 / 6, "path": "/5/9/6/"},
        ]
        indirect = self.client.get("/api/measurements/products/11").json()
        self.assertEqual([opt["unit_id"] for opt in indirect["options"]], [5])

    def test_inventory_and_groceries_use_canonical_stock_with_verified_measurements(self):
        tea = self.client.get("/api/product-catalog/11").json()
        self.assertEqual(
            self.client.post(
                "/api/product-catalog/11/purchase-measurement",
                json={"expected_version": tea["version"], "stock_unit_id": 5, "purchase_unit_id": 6, "factor": "6"},
            ).status_code,
            200,
        )
        pack = next(opt for opt in self.client.get("/api/measurements/products/11").json()["options"] if opt["unit_id"] == 6)

        # Inventory add with verified purchase measurement writes canonical stock amount (12 bottles).
        stock_detail = self.client.get("/api/inventory/products/11").json()["product"]
        added = self.client.post(
            "/api/inventory/products/11/add",
            json={
                "amount": 12,
                "unit_id": 5,
                "location_id": 2,
                "never_expires": True,
                "note": "Two packs",
                "expected_version": stock_detail["version"],
                "measurement": {"unit_id": 6, "amount": "2", "fingerprint": pack["fingerprint"]},
            },
        )
        self.assertEqual(added.status_code, 201, added.text)
        tea_batch = next(row for row in self.fixture.stock if row["product_id"] == 11)
        self.assertEqual(tea_batch["amount"], 12)

        # Tampered canonical amount is rejected before write.
        stock_detail = self.client.get("/api/inventory/products/11").json()["product"]
        tampered = self.client.post(
            "/api/inventory/products/11/add",
            json={
                "amount": 10,
                "unit_id": 5,
                "location_id": 2,
                "never_expires": True,
                "note": "Mismatch",
                "expected_version": stock_detail["version"],
                "measurement": {"unit_id": 6, "amount": "2", "fingerprint": pack["fingerprint"]},
            },
        )
        self.assertEqual(tampered.status_code, 409)

        # Inventory consume with verified alternate measurement writes canonical stock amount (6 bottles).
        entry_id = stock_detail["entries"][0]["id"]
        consumed = self.client.post(
            "/api/inventory/products/11/consume",
            json={
                "amount": 6,
                "unit_id": 5,
                "entry_id": entry_id,
                "expected_version": stock_detail["version"],
                "measurement": {"unit_id": 6, "amount": "1", "fingerprint": pack["fingerprint"]},
            },
        )
        self.assertEqual(consumed.status_code, 200, consumed.text)
        self.assertEqual(next(row for row in self.fixture.stock if row["product_id"] == 11)["amount"], 6)

        # Groceries add with verified purchase measurement writes canonical stock amount + preferred qu_id.
        grocery_add = self.client.post(
            "/api/shopping-lists/2/items",
            json={
                "product_id": 11,
                "expected_unit_id": 5,
                "amount": 12,
                "note": "Green tea",
                "measurement": {"unit_id": 6, "amount": "2", "fingerprint": pack["fingerprint"]},
            },
        )
        self.assertEqual(grocery_add.status_code, 201, grocery_add.text)
        entries = self.client.get("/api/shopping-lists/2/items").json()["items"]
        tea_item = next(item for item in entries if item["product_id"] == 11)
        self.assertEqual(
            (tea_item["amount"], tea_item["unit_name"], tea_item["display_amount"], tea_item["display_unit_name"]),
            (12.0, "bottle", "2", "pack"),
        )
        # Non-exact stock amount (2 bottles / 6 bottles per pack) falls back to stock units without rounding.
        self.fixture.items[-1]["amount"] = 2
        entries_unrounded = self.client.get("/api/shopping-lists/2/items").json()["items"]
        tea_fallback = next(item for item in entries_unrounded if item["product_id"] == 11)
        self.assertEqual((tea_fallback["amount"], tea_fallback["display_amount"]), (2.0, None))
