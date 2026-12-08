"""Phase 8A1 TRMNL projection tests. Synthetic data only; no network or real Grocy."""
import json
import unittest
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from fastapi.testclient import TestClient
from app.dashboard import build_dashboard
from app.grocy_client import GrocyUnavailable
from app.main import app
from app.models import Dashboard, Inventory, LowStockItem, Meal, MealDay, ShoppingItem, ShoppingList
import httpx
from app.grocy_client import GrocyClient
from app.trmnl_projection import (MAX_PAYLOAD_BYTES, NAME_MAX_CHARS, NOTE_PLACEHOLDER, TrmnlDinnerDay,
                                  TrmnlGroceries, TrmnlLowStock, project_trmnl,
                                  serialize_trmnl_projection, validate_trmnl_projection)
from mock_grocy import MockGrocy

TODAY = date(2026, 11, 15)
DENVER = ZoneInfo('America/Denver')
# 18:30 household time on TODAY.
NOW = datetime(2026, 11, 15, 18, 30, 5, 123456, tzinfo=DENVER)


def meal(name, identifier=1):
    return Meal(id=identifier, name=name, recipe_id=identifier)


def week(start=TODAY, plans=None, available=True):
    plans = plans or {}
    days = []
    for offset in range(7):
        names = plans.get(offset, [])
        days.append(MealDay(date=start + timedelta(days=offset), available=available,
                            planned=bool(names) if available else None,
                            meals=[meal(n, 100 + i) if isinstance(n, str) else n for i, n in enumerate(names)]))
    return days


def dashboard(plans=None, items=None, low=None, meals_available=True, today=TODAY,
              tz='America/Denver', shopping=None, inventory=None, notices=None):
    days = week(today, plans, meals_available)
    items = [] if items is None else items
    shopping = shopping or ShoppingList(
        available=True, id=2, name='Weekly shop', remaining_items=sum(not i.done for i in items),
        total_items=len(items), items=items)
    inventory = inventory or Inventory(available=True, low_stock=[
        LowStockItem(id=200 + i, name=n, amount_missing=1) for i, n in enumerate(low or [])])
    return Dashboard(today=today, timezone=tz, dinner_tonight=days[0], shopping_list=shopping,
                     upcoming_meals=days, inventory=inventory, notices=notices or [])


def grocery(identifier, name, done=False, note=None):
    return ShoppingItem(id=identifier, list_id=2, product_id=identifier, name=name, note=note, amount=1, done=done)


def dumped(projection):
    return json.loads(serialize_trmnl_projection(projection))


class NormalDataTests(unittest.TestCase):
    def test_normal_dashboard(self):
        source = dashboard(
            plans={0: ['Chili'], 1: ['Tacos'], 3: ['Pasta bake']},
            items=[grocery(1, 'Milk'), grocery(2, 'Eggs'), grocery(3, 'Bread', done=True)],
            low=['Coffee', 'Rice', 'Olive oil'])
        self.assertEqual(dumped(project_trmnl(source, NOW)), {
            'schema_version': 1,
            'date': '2026-11-15',
            'updated_at': '2026-11-15T18:30:05-07:00',
            'tonight': {'date': '2026-11-15', 'status': 'planned', 'meals': ['Chili'], 'more': 0},
            'upcoming': [
                {'date': '2026-11-16', 'status': 'planned', 'meals': ['Tacos'], 'more': 0},
                {'date': '2026-11-17', 'status': 'not_planned', 'meals': [], 'more': 0},
                {'date': '2026-11-18', 'status': 'planned', 'meals': ['Pasta bake'], 'more': 0},
            ],
            'groceries': {'status': 'available', 'outstanding': 2, 'total': 3},
            'low_stock': {'status': 'available', 'count': 3, 'names': ['Coffee', 'Rice']},
        })

    def test_multiple_dinners_respect_limits_and_report_overflow(self):
        source = dashboard(plans={0: ['Soup', 'Salad', 'Bread', 'Pie', 'Tea'], 1: ['A', 'B'], 2: ['C', 'D', 'E']})
        result = project_trmnl(source, NOW)
        self.assertEqual((result.tonight.meals, result.tonight.more), (['Soup', 'Salad', 'Bread'], 2))
        self.assertEqual((result.upcoming[0].meals, result.upcoming[0].more), (['A', 'B'], 0))
        self.assertEqual((result.upcoming[1].meals, result.upcoming[1].more), (['C', 'D'], 1))
        # Same-named entries remain separate dinners, in Grocy order.
        repeated = project_trmnl(dashboard(plans={0: ['Soup', 'Soup']}), NOW)
        self.assertEqual(repeated.tonight.meals, ['Soup', 'Soup'])

    def test_empty_shopping_list_differs_from_all_done_and_unavailable(self):
        empty = project_trmnl(dashboard(items=[]), NOW).groceries
        self.assertEqual((empty.status, empty.outstanding, empty.total), ('empty', 0, 0))
        done = project_trmnl(dashboard(items=[grocery(1, 'Milk', done=True)]), NOW).groceries
        self.assertEqual((done.status, done.outstanding, done.total), ('available', 0, 1))
        missing = project_trmnl(dashboard(shopping=ShoppingList(id=2)), NOW).groceries
        self.assertEqual((missing.status, missing.outstanding, missing.total), ('unavailable', None, None))

    def test_no_dinner_planned_differs_from_unavailable(self):
        planned_nothing = project_trmnl(dashboard(plans={}), NOW)
        self.assertEqual(planned_nothing.tonight.status, 'not_planned')
        self.assertEqual([d.status for d in planned_nothing.upcoming], ['not_planned'] * 3)
        unavailable = project_trmnl(dashboard(meals_available=False), NOW)
        self.assertEqual(unavailable.tonight.status, 'unavailable')
        self.assertEqual([d.status for d in unavailable.upcoming], ['unavailable'] * 3)
        self.assertEqual((unavailable.tonight.meals, unavailable.tonight.more), ([], 0))

    def test_inconsistent_grocery_counts_are_unavailable(self):
        for remaining, total in [(-1, 2), (0, -1), (-1, -1), (-1, 0), (3, 2), (1, 0)]:
            with self.subTest(remaining=remaining, total=total):
                source = dashboard(shopping=ShoppingList(available=True, id=2, remaining_items=remaining, total_items=total))
                result = project_trmnl(source, NOW).groceries
                self.assertEqual((result.status, result.outstanding, result.total), ('unavailable', None, None))
        for remaining, total, status in [(0, 0, 'empty'), (0, 2, 'available'), (2, 2, 'available')]:
            with self.subTest(remaining=remaining, total=total):
                source = dashboard(shopping=ShoppingList(available=True, id=2, remaining_items=remaining, total_items=total))
                result = project_trmnl(source, NOW).groceries
                self.assertEqual((result.status, result.outstanding, result.total), (status, remaining, total))

    def test_empty_low_stock_differs_from_unavailable(self):
        empty = project_trmnl(dashboard(low=[]), NOW).low_stock
        self.assertEqual((empty.status, empty.count, empty.names), ('empty', 0, []))
        missing = project_trmnl(dashboard(inventory=Inventory()), NOW).low_stock
        self.assertEqual((missing.status, missing.count, missing.names), ('unavailable', None, []))


class UnavailableDataTests(unittest.IsolatedAsyncioTestCase):
    async def test_all_upstream_unavailable(self):
        class DownClient:
            async def get(self, path, params=None):
                raise GrocyUnavailable()
        source = await build_dashboard(DownClient(), TODAY, 'America/Denver')
        result = dumped(project_trmnl(source, NOW))
        self.assertEqual(result['tonight']['status'], 'unavailable')
        self.assertEqual([d['status'] for d in result['upcoming']], ['unavailable'] * 3)
        self.assertEqual(result['groceries'], {'status': 'unavailable', 'outstanding': None, 'total': None})
        self.assertEqual(result['low_stock'], {'status': 'unavailable', 'count': None, 'names': []})

    async def test_partial_upstream_failures_keep_other_sections(self):
        responses = {
            'stock/volatile': {'missing_products': [{'id': 4, 'name': 'Milk', 'amount_missing': 2}]},
            'objects/meal_plan_sections': [{'id': 2, 'name': 'Dinner'}],
            'objects/meal_plan': [{'id': 1, 'day': '2026-11-15', 'section_id': 2, 'type': 'recipe', 'recipe_id': 8},
                                  {'id': 2, 'day': '2026-11-16', 'section_id': 2, 'type': 'note', 'note': 'Leftovers'}],
            'objects/recipes': [{'id': 8, 'name': 'Soup'}],
            'objects/shopping_lists': [{'id': 2, 'name': 'Weekly shop'}],
            'objects/shopping_list': [{'id': 9, 'shopping_list_id': 2, 'product_id': 4, 'done': 0}],
            'objects/products': [{'id': 4, 'name': 'Milk'}],
        }

        def client(failing):
            class PartialClient:
                async def get(self, path, params=None):
                    if path in failing:
                        raise GrocyUnavailable()
                    return responses[path]
            return PartialClient()

        groceries_down = project_trmnl(await build_dashboard(client({'objects/shopping_list'}), TODAY, 'America/Denver'), NOW)
        self.assertEqual(groceries_down.groceries.status, 'unavailable')
        self.assertEqual(groceries_down.tonight.meals, ['Soup'])
        # The note entry keeps the day planned but its text is withheld.
        self.assertEqual(groceries_down.upcoming[0].meals, [NOTE_PLACEHOLDER])
        self.assertNotIn(b'Leftovers', serialize_trmnl_projection(groceries_down))
        self.assertEqual(groceries_down.low_stock.names, ['Milk'])

        meals_down = project_trmnl(await build_dashboard(client({'objects/meal_plan'}), TODAY, 'America/Denver'), NOW)
        self.assertEqual(meals_down.tonight.status, 'unavailable')
        self.assertEqual((meals_down.groceries.outstanding, meals_down.groceries.total), (1, 1))
        self.assertEqual(meals_down.low_stock.status, 'available')

        stock_down = project_trmnl(await build_dashboard(client({'stock/volatile'}), TODAY, 'America/Denver'), NOW)
        self.assertEqual(stock_down.low_stock.status, 'unavailable')
        self.assertEqual(stock_down.tonight.status, 'planned')

    def test_inconsistent_or_uncovered_days_fail_closed(self):
        source = dashboard(plans={0: ['Soup']})
        bad = source.model_copy(update={'upcoming_meals': [
            source.upcoming_meals[0],
            MealDay(date=TODAY + timedelta(days=1), available=True, planned=True, meals=[]),
            MealDay(date=TODAY + timedelta(days=2), available=True, planned=None, meals=[]),
        ]})
        result = project_trmnl(bad, NOW)
        # Day 3 is absent from the dashboard window entirely.
        self.assertEqual([d.status for d in result.upcoming], ['unavailable'] * 3)
        self.assertEqual(result.tonight.status, 'planned')


SECRET_NOTE = 'SECRET gate code 4242 <b>&</b>'


class NotePrivacyTests(unittest.IsolatedAsyncioTestCase):
    def assert_no_secret(self, projection):
        payload = serialize_trmnl_projection(projection)
        for fragment in [b'SECRET', b'4242', b'gate code', b'Other private']:
            self.assertNotIn(fragment, payload)

    def test_mixed_recipe_product_and_note_dinners(self):
        note = Meal(id=3, name=SECRET_NOTE, type='note')
        source = dashboard(plans={
            0: [Meal(id=1, name='Soup', recipe_id=8, type='recipe'), Meal(id=2, name='Frozen pizza', type='product'), note],
            1: [note, Meal(id=4, name='Other private note', type='note'), Meal(id=5, name='Curry', recipe_id=9)],
            2: [note],
        })
        result = project_trmnl(source, NOW)
        self.assertEqual((result.tonight.status, result.tonight.meals, result.tonight.more),
                         ('planned', ['Soup', 'Frozen pizza', NOTE_PLACEHOLDER], 0))
        self.assertEqual((result.upcoming[0].meals, result.upcoming[0].more), ([NOTE_PLACEHOLDER] * 2, 1))
        # A note-only dinner is still planned, not "not_planned" or "unavailable".
        self.assertEqual((result.upcoming[1].status, result.upcoming[1].meals), ('planned', [NOTE_PLACEHOLDER]))
        self.assert_no_secret(result)

    def test_unrecognized_meal_types_are_hidden(self):
        source = dashboard(plans={0: [Meal(id=1, name=SECRET_NOTE, type='mystery')]})
        result = project_trmnl(source, NOW)
        self.assertEqual(result.tonight.meals, [NOTE_PLACEHOLDER])
        self.assert_no_secret(result)

    async def test_notes_hidden_through_mock_grocy_with_partial_availability(self):
        grocy = MockGrocy()
        grocy.meals = [
            {'id': 1, 'day': '2026-11-15', 'section_id': 1, 'type': 'recipe', 'recipe_id': 20, 'recipe_servings': 2},
            {'id': 2, 'day': '2026-11-15', 'section_id': 1, 'type': 'product', 'product_id': 11},
            {'id': 3, 'day': '2026-11-15', 'section_id': 1, 'type': 'note', 'note': SECRET_NOTE},
            {'id': 4, 'day': '2026-11-16', 'section_id': 1, 'type': 'note', 'note': 'Other private note'},
            {'id': 5, 'day': '2026-11-17', 'section_id': 1, 'type': 'recipe', 'recipe_id': 999},
        ]
        for failing in [set(), {'objects/shopping_list'}, {'stock/volatile'}, {'objects/shopping_list', 'stock/volatile'}]:
            with self.subTest(failing=sorted(failing)):
                def handler(request, failing=failing):
                    if request.url.path.removeprefix('/api/') in failing:
                        return httpx.Response(500, json={'error_message': 'SECRET upstream'})
                    return grocy(request)
                async with httpx.AsyncClient(base_url='http://mock/api/', transport=httpx.MockTransport(handler)) as http:
                    source = await build_dashboard(GrocyClient(http), TODAY, 'America/Denver')
                # The interactive dashboard contract still carries the note text unchanged.
                self.assertEqual(source.dinner_tonight.meals[2].name, SECRET_NOTE)
                result = project_trmnl(source, NOW)
                self.assertEqual(result.tonight.meals, ['Pasta', 'Tea', NOTE_PLACEHOLDER])
                self.assertEqual([d.meals for d in result.upcoming], [[NOTE_PLACEHOLDER], ['Recipe name unavailable'], []])
                self.assertEqual(result.groceries.status == 'unavailable', 'objects/shopping_list' in failing)
                self.assertEqual(result.low_stock.status == 'unavailable', 'stock/volatile' in failing)
                self.assert_no_secret(result)


class NoteOptInTests(unittest.TestCase):
    """Phase 9C: note text is exported only on an explicit True, with the same sanitization as names."""

    def plans(self):
        return {0: [Meal(id=1, name='Soup', recipe_id=8, type='recipe'), Meal(id=2, name=SECRET_NOTE, type='note', note=SECRET_NOTE)],
                1: [Meal(id=3, name='  Dinner at\tAmilias\x00 ', type='note', note='  Dinner at\tAmilias\x00 ')],
                2: [Meal(id=4, name='x' * 100, type='note', note='x' * 100), Meal(id=5, name='Untitled meal plan entry', type='note', note=None)],
                3: [Meal(id=6, name=SECRET_NOTE, type='mystery')]}

    def test_default_and_falsy_values_keep_the_placeholder(self):
        for hidden in (project_trmnl(dashboard(plans=self.plans()), NOW),
                       project_trmnl(dashboard(plans=self.plans()), NOW, include_dinner_notes=False),
                       project_trmnl(dashboard(plans=self.plans()), NOW, include_dinner_notes=None),
                       project_trmnl(dashboard(plans=self.plans()), NOW, include_dinner_notes='true'),
                       project_trmnl(dashboard(plans=self.plans()), NOW, include_dinner_notes=1)):
            self.assertEqual(hidden.tonight.meals, ['Soup', NOTE_PLACEHOLDER])
            self.assertEqual([d.meals for d in hidden.upcoming], [[NOTE_PLACEHOLDER], [NOTE_PLACEHOLDER] * 2, [NOTE_PLACEHOLDER]])
            self.assertNotIn(b'SECRET', serialize_trmnl_projection(hidden))

    def test_explicit_opt_in_exports_sanitized_note_text_only_for_notes(self):
        shown = project_trmnl(dashboard(plans=self.plans()), NOW, include_dinner_notes=True)
        self.assertEqual(shown.tonight.meals, ['Soup', 'SECRET gate code 4242 <b>&</b>'])
        self.assertEqual(shown.upcoming[0].meals, ['Dinner at Amilias'])
        self.assertEqual(shown.upcoming[1].meals, ['x' * (NAME_MAX_CHARS - 1) + '…', 'Untitled meal plan entry'])
        # Unrecognized types stay hidden even when notes are allowed.
        self.assertEqual(shown.upcoming[2].meals, [NOTE_PLACEHOLDER])
        payload = serialize_trmnl_projection(shown)
        validate_trmnl_projection(shown)
        self.assertLessEqual(len(payload), MAX_PAYLOAD_BYTES)
        # Still plain text in the payload: the Liquid view escapes it when rendering.
        self.assertIn(b'<b>&</b>', payload)
        self.assertNotIn(b'&lt;', payload)
        self.assertEqual(set(json.loads(payload)), {'schema_version', 'date', 'updated_at', 'tonight', 'upcoming', 'groceries', 'low_stock'})

    def test_opt_in_payload_stays_within_budget_with_the_longest_notes(self):
        widest = '\U0001F355' * 600
        source = dashboard(plans={i: [Meal(id=j, name=widest, type='note', note=widest) for j in range(50)] for i in range(7)},
                           items=[grocery(i, widest) for i in range(1, 200)], low=[widest] * 300)
        payload = serialize_trmnl_projection(project_trmnl(source, NOW, include_dinner_notes=True))
        self.assertLessEqual(len(payload), MAX_PAYLOAD_BYTES)


class TextTests(unittest.TestCase):
    def test_long_names_are_truncated_deterministically(self):
        long_name = 'Slow-cooked ' + 'very ' * 40 + 'tasty stew'
        result = project_trmnl(dashboard(plans={0: [long_name]}, low=['x' * 500]), NOW)
        name = result.tonight.meals[0]
        self.assertEqual(len(name), NAME_MAX_CHARS)
        self.assertEqual(name, 'Slow-cooked very very very very…')
        self.assertEqual(result.low_stock.names[0], 'x' * (NAME_MAX_CHARS - 1) + '…')
        exact = 'y' * NAME_MAX_CHARS
        self.assertEqual(project_trmnl(dashboard(plans={0: [exact]}), NOW).tonight.meals, [exact])

    def test_whitespace_and_control_characters_are_normalized(self):
        note = '  Leftovers\n\tfrom   Sunday\x00\x07 ‮evil‬ '
        result = project_trmnl(dashboard(plans={0: [note, '   ', '\n']}), NOW)
        self.assertEqual(result.tonight.meals, ['Leftovers from Sunday evil', 'Untitled', 'Untitled'])

    def test_unicode_and_html_sensitive_text_is_preserved_as_plain_text(self):
        names = ['<b>Tacos</b> & "Salsa"', "Crème brûlée 🍮", 'Café au lait', '{{ liquid }} </script>',
                 '👨‍👩‍👧 Family pizza night ' + '🍕' * 12]
        result = project_trmnl(dashboard(plans={0: names[:3], 1: names[3:]}), NOW)
        self.assertEqual(result.tonight.meals, ['<b>Tacos</b> & "Salsa"', 'Crème brûlée 🍮', 'Café au lait'])
        self.assertEqual(result.upcoming[0].meals[0], '{{ liquid }} </script>')
        payload = serialize_trmnl_projection(result)
        decoded = json.loads(payload.decode('utf-8'))
        self.assertEqual(decoded['tonight']['meals'][0], '<b>Tacos</b> & "Salsa"')
        self.assertNotIn(b'&amp;', payload)
        self.assertNotIn(b'&lt;', payload)
        family = decoded['upcoming'][0]['meals'][1]
        self.assertLessEqual(len(family), NAME_MAX_CHARS)
        self.assertTrue(family.endswith('…'))

    def test_lone_surrogates_are_dropped_so_payload_is_valid_utf8(self):
        result = project_trmnl(dashboard(plans={0: ['Bad\ud800 name']}), NOW)
        self.assertEqual(result.tonight.meals, ['Bad name'])
        serialize_trmnl_projection(result).decode('utf-8')

    def test_trailing_zero_width_joiner_is_not_left_before_ellipsis(self):
        name = 'a' * (NAME_MAX_CHARS - 2) + '‍' + 'b' * 10
        self.assertEqual(project_trmnl(dashboard(plans={0: [name]}), NOW).tonight.meals[0],
                         'a' * (NAME_MAX_CHARS - 2) + '…')


class PayloadTests(unittest.TestCase):
    def test_worst_case_payload_stays_within_budget(self):
        widest = '\U0001F355' * 500  # four UTF-8 bytes per code point
        source = dashboard(plans={i: [widest] * 50 for i in range(7)},
                           items=[grocery(i, widest) for i in range(1, 200)],
                           low=[widest] * 300)
        source = source.model_copy(update={'shopping_list': source.shopping_list.model_copy(
            update={'remaining_items': 9_999_999, 'total_items': 9_999_999})})
        payload = serialize_trmnl_projection(project_trmnl(source, NOW))
        self.assertLessEqual(len(payload), MAX_PAYLOAD_BYTES)
        typical = serialize_trmnl_projection(project_trmnl(dashboard(
            plans={0: ['Chili', 'Cornbread'], 1: ['Tacos']}, items=[grocery(1, 'Milk')], low=['Rice']), NOW))
        self.assertLess(len(typical), 1024)

    def test_only_allowlisted_fields_are_present(self):
        secret_items = [grocery(918273, 'Milk', note='SECRET-NOTE gate code 4242')]
        source = dashboard(plans={0: ['Soup']}, items=secret_items, low=['Rice'],
                           notices=['Diagnostic: http://grocy.local/api key=SECRET'])
        payload = serialize_trmnl_projection(project_trmnl(source, NOW))
        data = json.loads(payload)
        self.assertEqual(set(data), {'schema_version', 'date', 'updated_at', 'tonight', 'upcoming', 'groceries', 'low_stock'})
        for day in [data['tonight'], *data['upcoming']]:
            self.assertEqual(set(day), {'date', 'status', 'meals', 'more'})
        self.assertEqual(set(data['groceries']), {'status', 'outstanding', 'total'})
        self.assertEqual(set(data['low_stock']), {'status', 'count', 'names'})
        for forbidden in [b'SECRET', b'4242', b'918273', b'http', b'Weekly shop', b'Diagnostic',
                          b'America/Denver', b'recipe_id', b'"id"', b'amount', b'note']:
            self.assertNotIn(forbidden, payload)

    def test_oversized_payload_is_refused(self):
        projection = project_trmnl(dashboard(), NOW)
        huge = projection.model_copy(update={'updated_at': 'x' * MAX_PAYLOAD_BYTES})
        with self.assertRaises(ValueError):
            serialize_trmnl_projection(huge)

    def test_valid_projection_over_budget_is_refused(self):
        from unittest.mock import patch
        projection = project_trmnl(dashboard(plans={0: ['Chili']}), NOW)
        with patch('app.trmnl_projection.MAX_PAYLOAD_BYTES', 32):
            with self.assertRaises(ValueError):
                serialize_trmnl_projection(projection)

    def test_malformed_schema_v1_fields_fail_validation(self):
        base = project_trmnl(dashboard(plans={0: ['Chili']}, items=[grocery(1, 'Milk')], low=['Rice']), NOW)
        validate_trmnl_projection(base)
        bad_cases = [
            ('missing_timestamp', base.model_copy(update={'updated_at': ''})),
            ('invalid_timestamp', base.model_copy(update={'updated_at': 'not-a-timestamp'})),
            ('date_only_timestamp', base.model_copy(update={'updated_at': '2026-11-15'})),
            ('naive_timestamp', base.model_copy(update={'updated_at': '2026-11-15T18:30:05'})),
            ('mismatched_timestamp_date', base.model_copy(update={'updated_at': '2026-11-16T18:30:05-07:00'})),
            ('available_groceries_null_counts', base.model_copy(update={
                'groceries': TrmnlGroceries(status='available', outstanding=None, total=None)})),
            ('available_groceries_zero_total', base.model_copy(update={
                'groceries': TrmnlGroceries(status='available', outstanding=0, total=0)})),
            ('available_groceries_outstanding_gt_total', base.model_copy(update={
                'groceries': TrmnlGroceries(status='available', outstanding=4, total=2)})),
            ('empty_groceries_nonzero', base.model_copy(update={
                'groceries': TrmnlGroceries(status='empty', outstanding=0, total=2)})),
            ('unavailable_groceries_with_counts', base.model_copy(update={
                'groceries': TrmnlGroceries(status='unavailable', outstanding=0, total=0)})),
            ('available_low_stock_null_count', base.model_copy(update={
                'low_stock': TrmnlLowStock(status='available', count=None, names=['Rice'])})),
            ('available_low_stock_no_names', base.model_copy(update={
                'low_stock': TrmnlLowStock(status='available', count=2, names=[])})),
            ('empty_low_stock_nonzero', base.model_copy(update={
                'low_stock': TrmnlLowStock(status='empty', count=1, names=[])})),
            ('unavailable_low_stock_with_count', base.model_copy(update={
                'low_stock': TrmnlLowStock(status='unavailable', count=0, names=[])})),
            ('planned_tonight_empty_meals', base.model_copy(update={
                'tonight': TrmnlDinnerDay(date=TODAY, status='planned', meals=[], more=0)})),
            ('not_planned_tonight_with_meals', base.model_copy(update={
                'tonight': TrmnlDinnerDay(date=TODAY, status='not_planned', meals=['Chili'], more=0)})),
            ('short_upcoming_list', base.model_copy(update={'upcoming': base.upcoming[:2]})),
        ]
        for label, bad in bad_cases:
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    serialize_trmnl_projection(bad)


class TimeTests(unittest.TestCase):
    def test_naive_timestamp_and_bad_timezone_are_rejected(self):
        with self.assertRaises(ValueError):
            project_trmnl(dashboard(), datetime(2026, 11, 15, 18, 0))
        for bad_tz in ['Not/AZone', '', '   ']:
            with self.subTest(tz=bad_tz):
                with self.assertRaises(ValueError):
                    project_trmnl(dashboard(tz=bad_tz), NOW)

    def test_household_midnight_boundary(self):
        source = dashboard(plans={0: ['Soup'], 1: ['Tacos'], 4: ['Curry']})
        before = project_trmnl(source, datetime(2026, 11, 16, 6, 59, 59, tzinfo=timezone.utc))
        after = project_trmnl(source, datetime(2026, 11, 16, 7, 0, 0, tzinfo=timezone.utc))
        self.assertEqual((before.date, before.updated_at), (TODAY, '2026-11-15T23:59:59-07:00'))
        self.assertEqual(before.tonight.meals, ['Soup'])
        self.assertEqual((after.date, after.updated_at), (date(2026, 11, 16), '2026-11-16T00:00:00-07:00'))
        # Rolled past the dashboard's own "today": dinners follow the calendar date, not the list index.
        self.assertEqual(after.tonight.meals, ['Tacos'])
        self.assertEqual([d.date for d in after.upcoming], [date(2026, 11, 17), date(2026, 11, 18), date(2026, 11, 19)])
        self.assertEqual(after.upcoming[2].meals, ['Curry'])

    def test_dates_beyond_dashboard_window_are_unavailable(self):
        result = project_trmnl(dashboard(), datetime(2026, 11, 20, 12, tzinfo=DENVER))
        self.assertEqual([d.status for d in result.upcoming], ['not_planned', 'unavailable', 'unavailable'])
        stale = project_trmnl(dashboard(), datetime(2026, 11, 30, 12, tzinfo=DENVER))
        self.assertEqual(stale.tonight.status, 'unavailable')

    def test_household_timezone_not_utc_date(self):
        source = dashboard(tz='Pacific/Auckland', today=date(2026, 11, 16))
        result = project_trmnl(source, datetime(2026, 11, 15, 20, tzinfo=timezone.utc))
        self.assertEqual((result.date, result.updated_at), (date(2026, 11, 16), '2026-11-16T09:00:00+13:00'))
        utc = project_trmnl(dashboard(tz='UTC'), datetime(2026, 11, 15, 23, 59, tzinfo=timezone.utc))
        self.assertEqual(utc.updated_at, '2026-11-15T23:59:00+00:00')

    def test_daylight_saving_fall_back(self):
        source = dashboard(today=date(2026, 11, 1))
        first = project_trmnl(source, datetime(2026, 11, 1, 7, 30, tzinfo=timezone.utc))
        second = project_trmnl(source, datetime(2026, 11, 1, 8, 30, tzinfo=timezone.utc))
        self.assertEqual(first.updated_at, '2026-11-01T01:30:00-06:00')
        self.assertEqual(second.updated_at, '2026-11-01T01:30:00-07:00')
        self.assertEqual((first.date, second.date), (date(2026, 11, 1), date(2026, 11, 1)))
        late = project_trmnl(source, datetime(2026, 11, 2, 6, 59, tzinfo=timezone.utc))
        self.assertEqual((late.date, late.updated_at), (date(2026, 11, 1), '2026-11-01T23:59:00-07:00'))

    def test_daylight_saving_spring_forward(self):
        source = dashboard(today=date(2026, 3, 8))
        before = project_trmnl(source, datetime(2026, 3, 8, 8, 59, tzinfo=timezone.utc))
        after = project_trmnl(source, datetime(2026, 3, 8, 9, 0, tzinfo=timezone.utc))
        self.assertEqual(before.updated_at, '2026-03-08T01:59:00-07:00')
        self.assertEqual(after.updated_at, '2026-03-08T03:00:00-06:00')
        midnight = project_trmnl(source, datetime(2026, 3, 9, 6, 0, tzinfo=timezone.utc))
        self.assertEqual((midnight.date, midnight.updated_at), (date(2026, 3, 9), '2026-03-09T00:00:00-06:00'))


class DeterminismTests(unittest.TestCase):
    def test_output_is_byte_identical_for_equal_inputs(self):
        def build():
            return dashboard(plans={0: ['Soup', 'Bread'], 2: ['Curry']}, items=[grocery(1, 'Milk')], low=['Rice', 'Tea'])
        first = serialize_trmnl_projection(project_trmnl(build(), NOW))
        second = serialize_trmnl_projection(project_trmnl(build(), NOW))
        same_instant = serialize_trmnl_projection(project_trmnl(build(), NOW.astimezone(timezone.utc)))
        self.assertEqual(first, second)
        self.assertEqual(first, same_instant)
        self.assertEqual(first, json.dumps(json.loads(first), ensure_ascii=False, separators=(',', ':'),
                                           sort_keys=True).encode('utf-8'))

    def test_projection_does_not_mutate_dashboard(self):
        source = dashboard(plans={0: ['Soup'] * 5}, low=['Rice'] * 5)
        before = source.model_dump_json()
        project_trmnl(source, NOW)
        self.assertEqual(source.model_dump_json(), before)


class NoPublicEndpointTests(unittest.TestCase):
    def test_no_trmnl_route_is_registered(self):
        with TestClient(app) as client:
            paths = client.get('/openapi.json').json()['paths']
        self.assertFalse([p for p in paths if 'trmnl' in p.lower()])


if __name__ == '__main__':
    unittest.main()
