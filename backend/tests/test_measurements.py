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
