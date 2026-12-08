"""Phase 8B opt-in TRMNL outbound webhook publisher tests.

All tests use mocked Grocy responses and mocked outbound HTTP transports.
Zero real network requests, zero real TRMNL calls, zero production data.
"""
import io
import json
import os
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

import httpx

from app.dashboard import build_dashboard
from app.grocy_client import GrocyClient
from app.trmnl_projection import NOTE_PLACEHOLDER, display_text, project_trmnl, serialize_trmnl_projection
from app.trmnl_publisher import (
    EXIT_CONFIG_OR_DISABLED,
    EXIT_DELIVERY_ERROR,
    EXIT_OK,
    EXIT_SNAPSHOT_ERROR,
    EXIT_UNAVAILABLE,
    PublisherConfigError,
    ReadOnlyGrocyClient,
    main,
    parse_include_dinner_notes,
    run_publisher,
    validate_webhook_url,
)
from mock_grocy import MockGrocy

FAKE_GROCY_KEY = "SUPER-SECRET-GROCY-KEY-98765"
FAKE_WEBHOOK_TOKEN = "SECRET-TRMNL-UUID-1234567890"
FAKE_WEBHOOK_URL = f"https://trmnl.com/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}"
FAKE_LEGACY_WEBHOOK_URL = f"https://usetrmnl.com/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}"
SECRET_DINNER_NOTE = "SECRET gate code 4242 pick up keys"
SECRET_GROCERY_NOTE = "SECRET shop note 9999"
# What the projector exports for SECRET_DINNER_NOTE when notes are opted in (same 32-char limit as names).
SHOWN_DINNER_NOTE = display_text(SECRET_DINNER_NOTE)
DENVER = ZoneInfo("America/Denver")
FIXED_NOW = datetime(2026, 11, 15, 18, 30, 5, 654321, tzinfo=DENVER)


def base_env(**overrides):
    env = {
        "GROCY_URL": "http://mock-grocy.internal",
        "GROCY_API_KEY": FAKE_GROCY_KEY,
        "HOUSEHOLD_TIMEZONE": "America/Denver",
        "GROCY_SHOPPING_LIST_ID": "",
        "GROCY_DINNER_SECTION_ID": "",
        "TRMNL_PUBLISH_ENABLED": "true",
        "TRMNL_WEBHOOK_URL": FAKE_WEBHOOK_URL,
        "TRMNL_TIMEOUT_SECONDS": "10",
    }
    env.update(overrides)
    return env


def make_mock_grocy():
    grocy = MockGrocy()
    grocy.meals = [
        {"id": 1, "day": "2026-11-15", "section_id": 1, "type": "recipe", "recipe_id": 20, "recipe_servings": 2},
        {"id": 2, "day": "2026-11-15", "section_id": 1, "type": "note", "note": SECRET_DINNER_NOTE},
        {"id": 3, "day": "2026-11-16", "section_id": 1, "type": "product", "product_id": 11},
    ]
    grocy.items = [
        {"id": 100, "shopping_list_id": 1, "product_id": 10, "amount": 2, "note": SECRET_GROCERY_NOTE, "done": 0},
        {"id": 101, "shopping_list_id": 1, "product_id": 11, "amount": 1, "note": None, "done": 1},
    ]
    return grocy


class RecordingTransport:
    def __init__(self, handler):
        self._handler = handler
        self.requests: list[httpx.Request] = []

    def as_httpx_transport(self) -> httpx.MockTransport:
        def wrapped(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return self._handler(request)

        return httpx.MockTransport(wrapped)


def assert_no_secrets_or_household_data(test_case: unittest.TestCase, text: str) -> None:
    forbidden = [
        FAKE_GROCY_KEY,
        FAKE_WEBHOOK_TOKEN,
        "trmnl.com",
        "usetrmnl.com",
        "mock-grocy",
        SECRET_DINNER_NOTE,
        SECRET_GROCERY_NOTE,
        "4242",
        "9999",
        "Pasta",
        "Turkey chili",
        "Coffee beans",
        "Milk",
        "Tea",
        "UPSTREAM-BODY-SECRET",
    ]
    for fragment in forbidden:
        test_case.assertNotIn(fragment, text, f"Forbidden fragment leaked into output: {fragment!r}")


class NoTransmissionSafetyTests(unittest.IsolatedAsyncioTestCase):
    async def test_disabled_by_default_performs_no_transmission(self):
        for raw_enabled in [None, "", "false", "FALSE", "  false  "]:
            with self.subTest(enabled=raw_enabled):
                grocy_calls = RecordingTransport(lambda r: httpx.Response(200, json=[]))
                webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
                env = base_env()
                if raw_enabled is None:
                    env.pop("TRMNL_PUBLISH_ENABLED")
                else:
                    env["TRMNL_PUBLISH_ENABLED"] = raw_enabled

                report = await run_publisher(
                    env=env,
                    clock=lambda: FIXED_NOW,
                    grocy_transport=grocy_calls.as_httpx_transport(),
                    webhook_transport=webhook_calls.as_httpx_transport(),
                )
                self.assertEqual(report.outcome, "disabled")
                self.assertEqual(report.exit_code, EXIT_CONFIG_OR_DISABLED)
                self.assertFalse(report.publish_enabled)
                self.assertFalse(report.would_publish)
                self.assertEqual(grocy_calls.requests, [])
                self.assertEqual(webhook_calls.requests, [])
                assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_invalid_enable_flag_fails_closed_with_no_transmission(self):
        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
        report = await run_publisher(
            env=base_env(TRMNL_PUBLISH_ENABLED="yes-please"),
            clock=lambda: FIXED_NOW,
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(report.outcome, "config_error")
        self.assertFalse(report.config_valid)
        self.assertEqual(report.exit_code, EXIT_CONFIG_OR_DISABLED)
        self.assertEqual(webhook_calls.requests, [])
        assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_missing_or_invalid_webhook_url_performs_no_transmission(self):
        bad_urls = [
            "",
            "   ",
            "http://trmnl.com/api/custom_plugins/abc-123",
            "https://evil.example.com/api/custom_plugins/abc-123",
            "https://127.0.0.1/api/custom_plugins/abc-123",
            "https://localhost/api/custom_plugins/abc-123",
            "https://trmnl.com/not-custom-plugins/abc-123",
            "https://trmnl.com/api/custom_plugins/",
            "https://trmnl.com/api/custom_plugins/a/b",
            "https://trmnl.com/api/custom_plugins/abc?foo=bar",
            "https://trmnl.com/api/custom_plugins/abc#frag",
            "https://user:pass@trmnl.com/api/custom_plugins/abc",
            "https://trmnl.com:8443/api/custom_plugins/abc",
            "https://trmnl.com/api/custom_plugins/abc\n",
            f"https://[invalid/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://trmnl.com]/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://[::1/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://[trmnl.com]/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://trmnl.com:99999/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://trmnl.com:notaport/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
        ]
        for bad_url in bad_urls:
            with self.subTest(url=bad_url):
                grocy_calls = RecordingTransport(make_mock_grocy())
                webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
                report = await run_publisher(
                    env=base_env(TRMNL_WEBHOOK_URL=bad_url),
                    clock=lambda: FIXED_NOW,
                    grocy_transport=grocy_calls.as_httpx_transport(),
                    webhook_transport=webhook_calls.as_httpx_transport(),
                )
                self.assertEqual(report.outcome, "config_error")
                self.assertFalse(report.config_valid)
                self.assertEqual(report.exit_code, EXIT_CONFIG_OR_DISABLED)
                self.assertEqual(grocy_calls.requests, [])
                self.assertEqual(webhook_calls.requests, [])
                assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_dry_run_never_transmits_even_when_enabled(self):
        grocy_calls = RecordingTransport(make_mock_grocy())
        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
        report = await run_publisher(
            env=base_env(TRMNL_PUBLISH_ENABLED="true", TRMNL_WEBHOOK_URL=FAKE_WEBHOOK_URL),
            dry_run=True,
            clock=lambda: FIXED_NOW,
            grocy_transport=grocy_calls.as_httpx_transport(),
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(report.outcome, "dry_run")
        self.assertEqual(report.exit_code, EXIT_OK)
        self.assertTrue(report.config_valid)
        self.assertTrue(report.publish_enabled)
        self.assertTrue(report.webhook_configured)
        self.assertTrue(report.would_publish)
        self.assertEqual(report.schema_version, 1)
        self.assertGreater(report.payload_bytes, 0)
        self.assertGreater(report.wrapper_bytes, report.payload_bytes)
        self.assertEqual(webhook_calls.requests, [])
        self.assertTrue(all(r.method == "GET" for r in grocy_calls.requests))
        assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_synthetic_dry_run_requires_no_grocy_and_never_transmits(self):
        grocy_calls = RecordingTransport(make_mock_grocy())
        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
        report = await run_publisher(
            env={"HOUSEHOLD_TIMEZONE": "America/Denver", "TRMNL_PUBLISH_ENABLED": "false"},
            dry_run=True,
            synthetic="normal",
            clock=lambda: FIXED_NOW,
            grocy_transport=grocy_calls.as_httpx_transport(),
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(report.outcome, "dry_run")
        self.assertEqual(report.exit_code, EXIT_OK)
        self.assertTrue(report.config_valid)
        self.assertFalse(report.publish_enabled)
        self.assertFalse(report.webhook_configured)
        self.assertFalse(report.would_publish)
        self.assertEqual(report.snapshot_source, "synthetic:normal")
        self.assertEqual(report.schema_version, 1)
        self.assertEqual(grocy_calls.requests, [])
        self.assertEqual(webhook_calls.requests, [])
        assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_synthetic_without_dry_run_is_refused(self):
        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
        report = await run_publisher(
            env=base_env(),
            dry_run=False,
            synthetic="normal",
            clock=lambda: FIXED_NOW,
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(report.outcome, "config_error")
        self.assertEqual(report.exit_code, EXIT_CONFIG_OR_DISABLED)
        self.assertEqual(webhook_calls.requests, [])


class PayloadAndPrivacyTests(unittest.IsolatedAsyncioTestCase):
    async def test_valid_publish_reuses_phase_8a1_projection_and_hides_private_notes(self):
        grocy = make_mock_grocy()
        grocy_calls = RecordingTransport(grocy)
        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={"message": "ok"}))

        report = await run_publisher(
            env=base_env(TRMNL_WEBHOOK_URL=FAKE_LEGACY_WEBHOOK_URL),
            clock=lambda: FIXED_NOW,
            grocy_transport=grocy_calls.as_httpx_transport(),
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(report.outcome, "published")
        self.assertEqual(report.exit_code, EXIT_OK)
        self.assertEqual(report.http_status, 200)
        self.assertEqual(len(webhook_calls.requests), 1)
        # Strictly read-only Grocy requests only.
        self.assertTrue(len(grocy_calls.requests) > 0)
        self.assertTrue(all(r.method == "GET" for r in grocy_calls.requests))

        sent = webhook_calls.requests[0]
        self.assertEqual(sent.method, "POST")
        self.assertEqual(str(sent.url), FAKE_LEGACY_WEBHOOK_URL)
        self.assertIn("application/json", sent.headers["content-type"])

        body = json.loads(sent.content.decode("utf-8"))
        # Default replace mode: ONLY merge_variables at top level (no merge_strategy).
        self.assertEqual(set(body.keys()), {"merge_variables"})

        # Must match the Phase 8A1 projector output verbatim.
        async with httpx.AsyncClient(
            base_url="http://mock-grocy.internal/api/",
            transport=httpx.MockTransport(grocy),
        ) as http:
            expected_dashboard = await build_dashboard(
                GrocyClient(http), FIXED_NOW.date(), "America/Denver"
            )
        expected_projection = json.loads(
            serialize_trmnl_projection(project_trmnl(expected_dashboard, FIXED_NOW)).decode("utf-8")
        )
        self.assertEqual(body["merge_variables"], expected_projection)
        self.assertEqual(body["merge_variables"]["updated_at"], "2026-11-15T18:30:05-07:00")
        self.assertEqual(body["merge_variables"]["tonight"]["meals"], ["Pasta", NOTE_PLACEHOLDER])
        # Private notes and credentials must never appear in the webhook payload or safe logs.
        raw_sent = sent.content.decode("utf-8")
        for forbidden in [SECRET_DINNER_NOTE, SECRET_GROCERY_NOTE, FAKE_GROCY_KEY, "4242", "9999"]:
            self.assertNotIn(forbidden, raw_sent)
        assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_payload_size_limit_is_enforced_without_transmission(self):
        grocy_calls = RecordingTransport(make_mock_grocy())
        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
        with patch("app.trmnl_projection.MAX_PAYLOAD_BYTES", 32):
            report = await run_publisher(
                env=base_env(),
                clock=lambda: FIXED_NOW,
                grocy_transport=grocy_calls.as_httpx_transport(),
                webhook_transport=webhook_calls.as_httpx_transport(),
            )
        self.assertEqual(report.outcome, "snapshot_error")
        self.assertEqual(report.exit_code, EXIT_SNAPSHOT_ERROR)
        self.assertEqual(webhook_calls.requests, [])
        assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_readonly_grocy_client_blocks_mutations(self):
        async with httpx.AsyncClient(
            base_url="http://mock/api/",
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={})),
        ) as http:
            ro = ReadOnlyGrocyClient(GrocyClient(http))
            with self.assertRaises(RuntimeError):
                await ro.post("objects/shopping_list", {})
            with self.assertRaises(RuntimeError):
                await ro.put("objects/shopping_list/1", {})
            with self.assertRaises(RuntimeError):
                await ro.delete("objects/shopping_list/1")
            with self.assertRaises(RuntimeError):
                await ro.request("POST", "objects/shopping_list")


class ConfigAndAvailabilityTests(unittest.IsolatedAsyncioTestCase):
    async def test_missing_or_invalid_grocy_credentials_and_config_fail_safely(self):
        bad_configs = [
            {"GROCY_URL": ""},
            {"GROCY_URL": "ftp://grocy.local"},
            {"GROCY_API_KEY": ""},
            {"GROCY_API_KEY": "bad\nkey"},
            {"GROCY_SHOPPING_LIST_ID": "not-an-int"},
            {"GROCY_SHOPPING_LIST_ID": "0"},
            {"GROCY_DINNER_SECTION_ID": "not-an-int"},
            {"TRMNL_TIMEOUT_SECONDS": "0"},
            {"TRMNL_TIMEOUT_SECONDS": "999"},
            {"TRMNL_TIMEOUT_SECONDS": "nan"},
        ]
        for overrides in bad_configs:
            with self.subTest(overrides=overrides):
                webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
                report = await run_publisher(
                    env=base_env(**overrides),
                    clock=lambda: FIXED_NOW,
                    webhook_transport=webhook_calls.as_httpx_transport(),
                )
                self.assertEqual(report.outcome, "config_error")
                self.assertEqual(report.exit_code, EXIT_CONFIG_OR_DISABLED)
                self.assertEqual(webhook_calls.requests, [])
                assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_invalid_timezone_and_naive_timestamp_fail_safely(self):
        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
        for bad_tz in ["Not/AZone", "", "   "]:
            with self.subTest(tz=bad_tz):
                report = await run_publisher(
                    env=base_env(HOUSEHOLD_TIMEZONE=bad_tz),
                    clock=lambda: FIXED_NOW,
                    webhook_transport=webhook_calls.as_httpx_transport(),
                )
                self.assertEqual(report.outcome, "config_error")
                self.assertEqual(report.exit_code, EXIT_CONFIG_OR_DISABLED)
                self.assertEqual(webhook_calls.requests, [])

        naive_report = await run_publisher(
            env=base_env(),
            clock=lambda: datetime(2026, 11, 15, 18, 30, 5),
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(naive_report.outcome, "snapshot_error")
        self.assertEqual(naive_report.exit_code, EXIT_SNAPSHOT_ERROR)
        self.assertEqual(webhook_calls.requests, [])

    async def test_completely_unavailable_dashboard_is_not_published(self):
        def down_grocy(request):
            return httpx.Response(503, text="UPSTREAM-BODY-SECRET")

        webhook_calls = RecordingTransport(lambda r: httpx.Response(200, json={}))
        report = await run_publisher(
            env=base_env(),
            clock=lambda: FIXED_NOW,
            grocy_transport=httpx.MockTransport(down_grocy),
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(report.outcome, "skipped_unavailable")
        self.assertEqual(report.exit_code, EXIT_UNAVAILABLE)
        self.assertTrue(report.all_sections_unavailable)
        self.assertFalse(report.would_publish)
        self.assertEqual(webhook_calls.requests, [])
        assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_partial_availability_is_published_accurately(self):
        grocy = make_mock_grocy()

        def partial_grocy(request):
            if request.url.path.endswith("objects/shopping_list"):
                return httpx.Response(500, text="UPSTREAM-BODY-SECRET")
            return grocy(request)

        webhook_calls = RecordingTransport(lambda r: httpx.Response(204))
        report = await run_publisher(
            env=base_env(),
            clock=lambda: FIXED_NOW,
            grocy_transport=httpx.MockTransport(partial_grocy),
            webhook_transport=webhook_calls.as_httpx_transport(),
        )
        self.assertEqual(report.outcome, "published")
        self.assertEqual(report.exit_code, EXIT_OK)
        self.assertEqual(report.http_status, 204)
        self.assertFalse(report.all_sections_unavailable)
        self.assertEqual(len(webhook_calls.requests), 1)
        mv = json.loads(webhook_calls.requests[0].content.decode("utf-8"))["merge_variables"]
        self.assertEqual(mv["groceries"], {"status": "unavailable", "outstanding": None, "total": None})
        self.assertEqual(mv["tonight"]["status"], "planned")
        self.assertEqual(mv["tonight"]["meals"], ["Pasta", NOTE_PLACEHOLDER])
        self.assertEqual(mv["low_stock"], {"status": "empty", "count": 0, "names": []})
        assert_no_secrets_or_household_data(self, report.to_safe_json())


class DinnerNotePrivacyTests(unittest.IsolatedAsyncioTestCase):
    """Phase 9C: TRMNL_INCLUDE_DINNER_NOTES is server-side, off by default and fails closed."""

    async def publish(self, **overrides):
        grocy_calls = RecordingTransport(make_mock_grocy())
        webhook_calls = RecordingTransport(lambda r: httpx.Response(204))
        report = await run_publisher(env=base_env(**overrides), clock=lambda: FIXED_NOW,
                                     grocy_transport=grocy_calls.as_httpx_transport(),
                                     webhook_transport=webhook_calls.as_httpx_transport())
        return report, grocy_calls, webhook_calls

    async def test_missing_blank_and_false_keep_notes_hidden(self):
        for raw in (None, "", "   ", "false", "FALSE", " False "):
            with self.subTest(raw=raw):
                overrides = {} if raw is None else {"TRMNL_INCLUDE_DINNER_NOTES": raw}
                env = base_env(**overrides)
                if raw is None:
                    env.pop("TRMNL_INCLUDE_DINNER_NOTES", None)
                webhook_calls = RecordingTransport(lambda r: httpx.Response(204))
                report = await run_publisher(env=env, clock=lambda: FIXED_NOW,
                                             grocy_transport=httpx.MockTransport(make_mock_grocy()),
                                             webhook_transport=webhook_calls.as_httpx_transport())
                self.assertEqual(report.outcome, "published")
                self.assertFalse(report.dinner_notes_included)
                self.assertFalse(json.loads(report.to_safe_json())["dinner_notes_included"])
                sent = webhook_calls.requests[0].content.decode("utf-8")
                self.assertNotIn("SECRET gate code", sent)
                self.assertIn(NOTE_PLACEHOLDER, sent)
                assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_malformed_values_fail_closed_without_reading_grocy_or_transmitting(self):
        for raw in ("yes", "1", "on", "True!", "enabled", "tru e", "0"):
            with self.subTest(raw=raw):
                report, grocy_calls, webhook_calls = await self.publish(TRMNL_INCLUDE_DINNER_NOTES=raw)
                self.assertEqual(report.outcome, "config_error")
                self.assertEqual(report.exit_code, EXIT_CONFIG_OR_DISABLED)
                self.assertFalse(report.config_valid)
                self.assertFalse(report.dinner_notes_included)
                self.assertEqual(grocy_calls.requests, [])
                self.assertEqual(webhook_calls.requests, [])
                self.assertIn("TRMNL_INCLUDE_DINNER_NOTES", report.reason)
                assert_no_secrets_or_household_data(self, report.to_safe_json())
                with self.assertRaises(PublisherConfigError):
                    parse_include_dinner_notes(raw)

    async def test_explicit_opt_in_sends_sanitized_note_text_and_nothing_else_private(self):
        for raw in ("true", "TRUE", " true "):
            with self.subTest(raw=raw):
                report, grocy_calls, webhook_calls = await self.publish(TRMNL_INCLUDE_DINNER_NOTES=raw)
                self.assertEqual(report.outcome, "published")
                self.assertTrue(report.dinner_notes_included)
                self.assertTrue(all(r.method == "GET" for r in grocy_calls.requests))
                body = json.loads(webhook_calls.requests[0].content.decode("utf-8"))["merge_variables"]
                self.assertEqual(body["tonight"]["meals"], ["Pasta", SHOWN_DINNER_NOTE])
                self.assertTrue(SHOWN_DINNER_NOTE.startswith("SECRET gate code 4242"))
                sent = webhook_calls.requests[0].content.decode("utf-8")
                # Grocery notes, credentials and recipe instructions stay out regardless.
                for forbidden in (SECRET_GROCERY_NOTE, "9999", FAKE_GROCY_KEY, "Warm the milk", "recipe_id", "mock-grocy"):
                    self.assertNotIn(forbidden, sent)
                # The sanitized log line still never carries note text.
                assert_no_secrets_or_household_data(self, report.to_safe_json())
                self.assertTrue(json.loads(report.to_safe_json())["dinner_notes_included"])

    async def test_opt_in_notes_keep_text_limits_and_payload_budget(self):
        grocy = make_mock_grocy()
        grocy.meals[1]["note"] = "  Dinner\twith\n<script>family</script> " + "very " * 40 + "late\x00"
        webhook_calls = RecordingTransport(lambda r: httpx.Response(204))
        report = await run_publisher(env=base_env(TRMNL_INCLUDE_DINNER_NOTES="true"), clock=lambda: FIXED_NOW,
                                     grocy_transport=httpx.MockTransport(grocy), webhook_transport=webhook_calls.as_httpx_transport())
        self.assertEqual(report.outcome, "published")
        body = json.loads(webhook_calls.requests[0].content.decode("utf-8"))["merge_variables"]
        label = body["tonight"]["meals"][1]
        self.assertLessEqual(len(label), 32)
        self.assertTrue(label.startswith("Dinner with <script>family"))
        self.assertNotIn("\x00", label)
        self.assertLessEqual(report.payload_bytes, 2048)

    async def test_dry_run_reports_the_setting_without_transmitting(self):
        for raw, expected in (("true", True), ("false", False)):
            with self.subTest(raw=raw):
                grocy_calls = RecordingTransport(make_mock_grocy())
                webhook_calls = RecordingTransport(lambda r: httpx.Response(204))
                report = await run_publisher(env=base_env(TRMNL_INCLUDE_DINNER_NOTES=raw), dry_run=True, clock=lambda: FIXED_NOW,
                                             grocy_transport=grocy_calls.as_httpx_transport(), webhook_transport=webhook_calls.as_httpx_transport())
                self.assertEqual(report.outcome, "dry_run")
                self.assertEqual(report.dinner_notes_included, expected)
                self.assertEqual(webhook_calls.requests, [])
                synthetic = await run_publisher(env={"HOUSEHOLD_TIMEZONE": "America/Denver", "TRMNL_INCLUDE_DINNER_NOTES": raw},
                                                dry_run=True, synthetic="normal", clock=lambda: FIXED_NOW,
                                                webhook_transport=webhook_calls.as_httpx_transport())
                self.assertEqual((synthetic.outcome, synthetic.dinner_notes_included), ("dry_run", expected))
                self.assertEqual(webhook_calls.requests, [])
        bad = await run_publisher(env={"HOUSEHOLD_TIMEZONE": "America/Denver", "TRMNL_INCLUDE_DINNER_NOTES": "maybe"},
                                  dry_run=True, synthetic="normal", clock=lambda: FIXED_NOW)
        self.assertEqual((bad.outcome, bad.exit_code), ("config_error", EXIT_CONFIG_OR_DISABLED))

    async def test_disabling_again_stops_future_transmissions_of_note_text(self):
        first, _, first_calls = await self.publish(TRMNL_INCLUDE_DINNER_NOTES="true")
        self.assertIn(SHOWN_DINNER_NOTE, first_calls.requests[0].content.decode("utf-8"))
        second, _, second_calls = await self.publish(TRMNL_INCLUDE_DINNER_NOTES="false")
        self.assertEqual((first.outcome, second.outcome), ("published", "published"))
        self.assertNotIn("SECRET gate code", second_calls.requests[0].content.decode("utf-8"))
        self.assertIn(NOTE_PLACEHOLDER, second_calls.requests[0].content.decode("utf-8"))

    def test_env_examples_document_the_option_disabled(self):
        from pathlib import Path
        repo_root = Path(__file__).resolve().parents[2]
        for name in (".env.example", ".env.docker.example"):
            text = (repo_root / name).read_text(encoding="utf-8")
            self.assertIn("TRMNL_INCLUDE_DINNER_NOTES=false", text, name)
            self.assertNotIn("TRMNL_INCLUDE_DINNER_NOTES=true", text, name)


class HttpErrorHandlingTests(unittest.IsolatedAsyncioTestCase):
    async def test_http_429_4xx_5xx_3xx_and_bad_200_responses_are_handled_without_retries(self):
        cases = [
            (
                "rate_limit_with_retry_after",
                httpx.Response(429, headers={"Retry-After": "120"}, text="UPSTREAM-BODY-SECRET"),
                "rate_limited",
                429,
            ),
            (
                "rate_limit_without_retry_after",
                httpx.Response(429, text="UPSTREAM-BODY-SECRET"),
                "rate_limited",
                429,
            ),
            (
                "http_401",
                httpx.Response(401, text="UPSTREAM-BODY-SECRET"),
                "http_error",
                401,
            ),
            (
                "http_422",
                httpx.Response(422, json={"error": "UPSTREAM-BODY-SECRET"}),
                "http_error",
                422,
            ),
            (
                "http_500",
                httpx.Response(500, text="UPSTREAM-BODY-SECRET"),
                "http_error",
                500,
            ),
            (
                "http_503",
                httpx.Response(503, text="UPSTREAM-BODY-SECRET"),
                "http_error",
                503,
            ),
            (
                "http_302_redirect_not_followed",
                httpx.Response(302, headers={"Location": "https://evil.example.com/steal"}),
                "unexpected_response",
                302,
            ),
            (
                "unexpected_html_200",
                httpx.Response(200, headers={"Content-Type": "text/html"}, text="<html>UPSTREAM-BODY-SECRET</html>"),
                "unexpected_response",
                200,
            ),
            (
                "malformed_json_200",
                httpx.Response(200, headers={"Content-Type": "application/json"}, text="{UPSTREAM-BODY-SECRET"),
                "unexpected_response",
                200,
            ),
            (
                "json_error_payload_200",
                httpx.Response(200, json={"error": "UPSTREAM-BODY-SECRET"}),
                "unexpected_response",
                200,
            ),
        ]
        for label, response, expected_outcome, expected_status in cases:
            with self.subTest(case=label):
                webhook_calls = RecordingTransport(lambda r, resp=response: resp)
                report = await run_publisher(
                    env=base_env(),
                    clock=lambda: FIXED_NOW,
                    grocy_transport=httpx.MockTransport(make_mock_grocy()),
                    webhook_transport=webhook_calls.as_httpx_transport(),
                )
                self.assertEqual(report.outcome, expected_outcome)
                self.assertEqual(report.http_status, expected_status)
                self.assertEqual(report.exit_code, EXIT_DELIVERY_ERROR)
                # Strictly one attempt: no uncontrolled retries.
                self.assertEqual(len(webhook_calls.requests), 1)
                assert_no_secrets_or_household_data(self, report.to_safe_json())

    async def test_timeout_and_network_error_fail_cleanly_without_retries_or_url_leaks(self):
        def raise_timeout(request):
            raise httpx.ReadTimeout(f"timeout reaching {FAKE_WEBHOOK_URL}", request=request)

        def raise_connect(request):
            raise httpx.ConnectError(f"failed reaching {FAKE_WEBHOOK_URL}", request=request)

        for label, handler, expected_outcome in [
            ("timeout", raise_timeout, "timeout"),
            ("connect_error", raise_connect, "network_error"),
        ]:
            with self.subTest(case=label):
                webhook_calls = RecordingTransport(handler)
                report = await run_publisher(
                    env=base_env(),
                    clock=lambda: FIXED_NOW,
                    grocy_transport=httpx.MockTransport(make_mock_grocy()),
                    webhook_transport=webhook_calls.as_httpx_transport(),
                )
                self.assertEqual(report.outcome, expected_outcome)
                self.assertIsNone(report.http_status)
                self.assertEqual(report.exit_code, EXIT_DELIVERY_ERROR)
                self.assertEqual(len(webhook_calls.requests), 1)
                assert_no_secrets_or_household_data(self, report.to_safe_json())


class CliEntryPointTests(unittest.TestCase):
    def test_cli_synthetic_dry_run_exits_zero_with_sanitized_json(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.dict(os.environ, {"HOUSEHOLD_TIMEZONE": "America/Denver", "TRMNL_PUBLISH_ENABLED": "false"}, clear=True):
            with redirect_stdout(stdout), redirect_stderr(stderr):
                code = main(["--dry-run", "--synthetic", "normal"])
        self.assertEqual(code, EXIT_OK)
        self.assertEqual(stderr.getvalue(), "")
        payload = json.loads(stdout.getvalue())
        self.assertEqual(payload["outcome"], "dry_run")
        self.assertEqual(payload["schema_version"], 1)
        self.assertFalse(payload["publish_enabled"])
        self.assertFalse(payload["would_publish"])
        assert_no_secrets_or_household_data(self, stdout.getvalue())

    def test_cli_default_disabled_exits_nonzero_with_sanitized_stderr(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.dict(os.environ, {"TRMNL_WEBHOOK_URL": FAKE_WEBHOOK_URL}, clear=True):
            with redirect_stdout(stdout), redirect_stderr(stderr):
                code = main([])
        self.assertEqual(code, EXIT_CONFIG_OR_DISABLED)
        self.assertEqual(stdout.getvalue(), "")
        payload = json.loads(stderr.getvalue())
        self.assertEqual(payload["outcome"], "disabled")
        assert_no_secrets_or_household_data(self, stderr.getvalue())

    def test_malformed_urlsplit_webhook_returns_sanitized_config_error(self):
        malformed_urls = [
            f"https://[invalid/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://trmnl.com]/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://trmnl.com:99999/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
            f"https://trmnl.com:abc/api/custom_plugins/{FAKE_WEBHOOK_TOKEN}",
        ]
        for bad_url in malformed_urls:
            with self.subTest(url=bad_url):
                with self.assertRaises(PublisherConfigError):
                    validate_webhook_url(bad_url)
                stdout, stderr = io.StringIO(), io.StringIO()
                env = base_env(TRMNL_WEBHOOK_URL=bad_url)
                with patch.dict(os.environ, env, clear=True):
                    with redirect_stdout(stdout), redirect_stderr(stderr):
                        code = main(["--dry-run", "--synthetic", "normal"])
                self.assertEqual(code, EXIT_CONFIG_OR_DISABLED)
                self.assertEqual(stdout.getvalue(), "")
                payload = json.loads(stderr.getvalue())
                self.assertEqual(payload["outcome"], "config_error")
                self.assertFalse(payload["config_valid"])
                self.assertFalse(payload["would_publish"])
                assert_no_secrets_or_household_data(self, stderr.getvalue())


class SystemdTemplateTests(unittest.TestCase):
    def test_systemd_service_and_wrapper_resolve_compose_paths_safely(self):
        from pathlib import Path

        repo_root = Path(__file__).resolve().parents[2]
        systemd_dir = repo_root / "deploy" / "systemd"
        service = (systemd_dir / "pantrybox-trmnl-publish.service").read_text(encoding="utf-8")
        env_example = (systemd_dir / "pantrybox-trmnl-publish.env.example").read_text(encoding="utf-8")
        wrapper_path = systemd_dir / "run-trmnl-publisher.sh"
        wrapper_bytes = wrapper_path.read_bytes()
        wrapper = wrapper_bytes.decode("utf-8")

        self.assertIn("Type=oneshot", service)
        self.assertIn("Restart=no", service)
        self.assertIn("TimeoutStartSec=90", service)
        self.assertIn("PANTRYBOX_REPO_DIR=/opt/pantrybox/grocy_frontend", service)
        self.assertIn("PANTRYBOX_COMPOSE_FILES=compose.yaml", service)
        self.assertIn("run-trmnl-publisher.sh", service)
        # Must not pass relative `-f compose.yaml` directly from systemd ExecStart.
        self.assertNotIn("-f compose.yaml", service)
        self.assertIn("compose.yaml", env_example)
        self.assertIn("compose.grocy-network.yaml", env_example)
        # Wrapper must use LF endings for Linux /bin/sh compatibility and validate paths.
        self.assertNotIn(b"\r\n", wrapper_bytes)
        self.assertIn("--verify-config", wrapper)
        self.assertIn("--project-directory", wrapper)
        self.assertIn('cd "$REPO_DIR"', wrapper)


if __name__ == "__main__":
    unittest.main()
