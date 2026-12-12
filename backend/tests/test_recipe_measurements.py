"""Phase 9E2 exercises Pantrybox routes against Grocy's canonical recipes_pos semantics."""
import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import create_app
from mock_grocy import MockGrocy


class RecipeMeasurementTests(unittest.TestCase):
    def setUp(self):
        self.grocy = MockGrocy()
        self.app = create_app()
        self.app.state.grocy_transport = httpx.MockTransport(self.grocy)
        self.enterContext(patch.dict(os.environ, {'GROCY_URL': 'http://mock', 'GROCY_API_KEY': 'test'}, clear=True))
        self.http = self.enterContext(TestClient(self.app))
        self.grocy.units[0]['name'] = 'ounce'
        self.grocy.units[1]['name'] = 'pound'
        # A direct relationship independent of the product's designated purchase unit.
        self.grocy.products[0]['qu_id_purchase'] = '5'
        self.grocy.conversions = [
            dict(id=401, product_id=10, from_qu_id=6, to_qu_id=5, factor=16),
            dict(id=402, product_id=10, from_qu_id=5, to_qu_id=6, factor=0.0625),
        ]
        options = self.http.get('/api/measurements/products/10').json()['options']
        self.evidence = dict(unit_id=6, amount='1', fingerprint=next(o['fingerprint'] for o in options if o['unit_id'] == 6))
        self.row = dict(product_id=10, unit_id=5, amount=16, measurement=self.evidence)
        self.stock_row = dict(product_id=10, unit_id=5, amount=4)
        self.create = '/api/recipe-creations'
        self.edit = '/api/recipe-edits/20'

    def writes(self):
        return [(m, path, body) for m, path, body in self.grocy.requests if m != 'GET']

    def prepare(self):
        response = self.http.post(self.create, json=dict(name='Bread', base_servings=2, ingredients=[self.row, self.stock_row]))
        self.assertEqual(response.status_code, 200, response.text)
        return self.create + '/' + response.json()['ticket']

    def test_save_reopen_scale_and_queue_canonical_shortage(self):
        ticket = self.prepare()
        self.assertEqual(self.writes(), [])
        saved = self.http.post(ticket + '/save').json()
        self.assertEqual(saved['state'], 'complete')
        path = '/api/recipe-library/' + str(saved['recipe_id'])
        preferred, stock = self.http.get(path).json()['ingredients']
        self.assertEqual((preferred['amount'], preferred['unit_id'], preferred['display_amount'], preferred['preferred_unit_id']),
                         (16, 5, '1', 6))
        self.assertEqual((stock['amount'], stock['preferred_unit_id']), (4, 5))
        self.assertEqual([(p['amount'], p['qu_id']) for p in self.grocy.recipe_positions[-2:]], [(16, 6), (4, 5)])
        self.grocy.stock[0]['amount'] = 29
        self.grocy.items[0].update(amount=8, qu_id=6)
        self.grocy.items.append(dict(self.grocy.items[0], id=409, done=1, amount=32))
        self.assertEqual(self.http.get(path + '/requirements').json()['ingredients'][0]['required'], '20')
        row, = self.http.get(path + '/requirements?servings=4').json()['ingredients']
        self.assertEqual((row['required'], row['stock'], row['shortage'], row['suggested_amount']), ('40', '30', '10', 10))
        self.assertEqual((row['shopping_amount'], row['shopping_entries']), ('8', 1))
        self.assertEqual(row['positions'][0]['scaled_display_amount'], '2')
        self.assertEqual([path for _, path, _ in self.writes()], ['objects/recipes', 'objects/recipes_pos', 'objects/recipes_pos'])

    def test_create_rejects_unreviewed_stale_and_inexact_amounts(self):
        for changes, status in [
            ({'measurement': {'unit_id': 6, 'amount': '1'}}, 422),
            ({'measurement': self.evidence | {'fingerprint': 'f' * 64}}, 409),
            ({'amount': 15}, 409),
            ({'measurement': self.evidence | {'amount': '0.000001'}, 'amount': 0.000016}, 422),
        ]:
            response = self.http.post(self.create, json=dict(name='Bread', ingredients=[self.row | changes]))
            self.assertEqual(response.status_code, status, response.text)
        ticket = self.prepare()
        self.grocy.conversions.clear()
        self.assertEqual(self.http.post(ticket + '/save').json()['state'], 'stale')
        self.assertEqual(self.writes(), [])

    def test_interrupted_creation_keeps_receipts_and_refuses_changed_definition(self):
        ticket = self.prepare()
        def interrupted(request):
            if request.method == 'GET' and request.url.path.endswith('/recipes_pos/104'):
                return httpx.Response(503)
            return self.grocy(request)
        self.app.state.grocy_transport = httpx.MockTransport(interrupted)
        partial = self.http.post(ticket + '/save').json()
        self.assertEqual((partial['state'], partial['position_ids']), ('partial', [104]))
        self.app.state.grocy_transport = httpx.MockTransport(self.grocy)
        self.grocy.conversions[0]['id'] = 408
        self.assertEqual(self.http.post(ticket + '/continue').json()['state'], 'stale')
        self.assertFalse(self.http.get(ticket).json()['can_continue'])
        self.assertEqual(len(self.writes()), 2)

    def edit_ticket(self, **extra):
        view = self.http.get(self.edit).json()
        response = self.http.post(self.edit + '/review', json=dict(version=view['version'], rows=[self.row | {'id': 301}], **extra))
        self.assertEqual(response.status_code, 200, response.text)
        return '/api/recipe-edits/reviews/' + response.json()['ticket']

    def test_edit_normalized_position_then_change_back_to_stock(self):
        ticket = self.edit_ticket()
        self.assertEqual(self.http.post(ticket + '/confirm').json()['state'], 'complete')
        self.assertEqual(self.writes(), [('PUT', 'objects/recipes_pos/301', {'amount': 16})])
        reopened = self.http.get(self.edit).json()
        self.assertEqual(reopened['ingredients'][0]['display_amount'], '1')
        review = self.http.post(self.edit + '/review', json=dict(version=reopened['version'], rows=[self.stock_row | {'id': 301}])).json()
        self.assertEqual(self.http.post('/api/recipe-edits/reviews/' + review['ticket'] + '/confirm').json()['state'], 'complete')
        self.assertEqual(self.writes()[-1][2], {'amount': 4, 'qu_id': 5})

    def test_interrupted_edit_revalidates_before_remaining_position(self):
        ticket = self.edit_ticket(name='Bread')
        def interrupted(request):
            response = self.grocy(request)
            if request.method == 'PUT' and request.url.path.endswith('/recipes/20'):
                raise httpx.ReadTimeout('lost receipt', request=request)
            return response
        self.app.state.grocy_transport = httpx.MockTransport(interrupted)
        self.assertEqual(self.http.post(ticket + '/confirm').json()['state'], 'uncertain')
        self.app.state.grocy_transport = httpx.MockTransport(self.grocy)
        self.grocy.conversions.clear()
        checked = self.http.get(ticket).json()
        self.assertEqual((checked['state'], checked['verified'], checked['can_confirm']), ('stale', 1, False))
        self.assertFalse(self.http.post(ticket + '/confirm').json()['can_confirm'])
        self.assertEqual(len(self.writes()), 1)

    def test_verified_relationship_does_not_override_special_modes(self):
        path = '/api/recipe-library/20/requirements'
        for fields in (dict(only_check_single_unit_in_stock=1), dict(round_up=1), dict(variable_amount='to taste'),
                       dict(not_check_stock_fulfillment=1)):
            with patch.dict(self.grocy.recipe_positions[0], fields):
                row, = self.http.get(path).json()['ingredients']
                self.assertEqual((row['state'], row['suggested_amount'], row['measurement_version']), ('manual', None, None))
        for info in ({'Version': '4.4.0'}, {}):
            with patch.dict(self.grocy.info, grocy_version=info):
                self.assertFalse(self.http.get(path).json()['complete'])
        self.grocy.conversions.append(dict(self.grocy.conversions[0], id=410))
        self.assertFalse(self.http.get(path).json()['complete'])
        self.assertEqual(self.writes(), [])

    def test_cooking_rechecks_measurement_before_selected_batch_write(self):
        path = '/api/recipe-library/20/requirements'
        row, = self.http.get(path).json()['ingredients']
        self.assertEqual(row['positions'][0]['scaled_display_amount'], '0.03125')
        inventory = '/api/inventory/products/10'
        product = self.http.get(inventory).json()['product']
        payload = dict(expected_version=product['version'], amount=0.5, entry_id=201, unit_id=5,
                       recipe_review=dict(recipe_id=20, servings='2', stock_amount='0.5', version=row['measurement_version']))
        with patch.dict(self.grocy.conversions[0], id=410):
            rejected = self.http.post(inventory + '/consume', json=payload)
            self.assertEqual(rejected.json()['detail']['code'], 'recipe_changed')
        self.assertEqual(self.writes(), [])
        self.assertEqual(self.http.post(inventory + '/consume', json=payload).status_code, 200)
        self.assertEqual(self.grocy.stock[0]['amount'], 1.5)
        self.assertEqual([p for _, p, _ in self.writes()], ['stock/products/10/consume'])

    def test_unsupported_version_keeps_name_only_and_stock_only_recipes(self):
        self.grocy.info['grocy_version'] = {'Version': '4.4.0'}
        for ingredients in ([], [self.stock_row]):
            draft = self.http.post(self.create, json=dict(name='Supper', ingredients=ingredients)).json()
            saved = self.http.post(f"{self.create}/{draft['ticket']}/save").json()
            self.assertEqual(saved['state'], 'complete')
            assessment = self.http.get(f"/api/recipe-library/{saved['recipe_id']}/requirements").json()
            self.assertEqual((assessment['ingredient_free'], assessment['complete']), (not ingredients, bool(ingredients)))
            self.assertEqual(assessment['base_servings'], '1')
        self.assertTrue(all(path.startswith('objects/recipes') for _, path, _ in self.writes()))

    def test_recurring_preferred_display_and_unsafe_scaled_stock(self):
        self.grocy.conversions[0]['factor'] = 6
        self.grocy.conversions[1]['factor'] = '0.166666666666667'
        path = '/api/recipe-library/20/requirements'
        row, = self.http.get(path).json()['ingredients']
        self.assertEqual((row['required'], row['positions'][0]['scaled_display_amount']), ('0.5', None))
        self.assertIsNotNone(row['measurement_version'])
        self.grocy.recipes[0]['base_servings'] = 3
        row, = self.http.get(path + '?servings=1').json()['ingredients']
        self.assertEqual((row['state'], row['suggested_amount'], row['measurement_version']), ('manual', None, None))
        self.assertEqual(self.writes(), [])

    def test_prepared_edit_rechecks_before_header_and_verifies_position_readback(self):
        ticket = self.edit_ticket(name='New name')
        with patch.dict(self.grocy.conversions[0], id=405):
            self.assertFalse(self.http.post(ticket + '/confirm').json()['can_confirm'])
        self.assertEqual(self.writes(), [])
        def wrong_amount(request):
            response = self.grocy(request)
            if request.method == 'PUT' and request.url.path.endswith('/recipes_pos/301'):
                self.grocy.recipe_positions[0]['amount'] = 256
            return response
        self.app.state.grocy_transport = httpx.MockTransport(wrong_amount)
        review = self.edit_ticket()
        self.assertEqual(self.http.post(review + '/confirm').json()['state'], 'uncertain')
        self.assertFalse(self.http.get(review).json()['can_confirm'])
        self.assertEqual(len(self.writes()), 1)

    def test_queue_rechecks_reviewed_shortage_and_preserves_existing_groceries(self):
        self.grocy.recipe_positions[0]['amount'] = 16
        row, = self.http.get('/api/recipe-library/20/requirements').json()['ingredients']
        self.assertEqual(row['shortage'], '13')
        existing = [item.copy() for item in self.grocy.items]
        payload = dict(product_id=10, expected_unit_id=5, amount=13, recipe_review=dict(
            recipe_id=20, servings=None, version=row['measurement_version'], stock_amount='13', shortage='13'))
        path = '/api/shopping-lists/3/items'
        with patch.dict(self.grocy.stock[0], amount=8):
            self.assertEqual(self.http.post(path, json=payload).status_code, 409)
        with patch.dict(self.grocy.conversions[0], id=408):
            self.assertEqual(self.http.post(path, json=payload).status_code, 409)
        self.assertEqual(self.writes(), [])
        self.assertTrue(self.http.post(path, json=payload).is_success)
        self.assertEqual(self.grocy.items[:-1], existing)
        self.assertEqual(self.writes(), [('POST', 'objects/shopping_list', dict(
            shopping_list_id=3, product_id=10, amount=13, note='', done=0, qu_id=5))])
