import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import create_app
from mock_grocy import MockGrocy


class RequirementsTests(unittest.TestCase):
    def setUp(self):
        self.fixture = MockGrocy()
        app = create_app()
        app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.enterContext(patch.dict(os.environ, {'GROCY_URL': 'http://mock', 'GROCY_API_KEY': 'test'}, clear=True))
        self.http = self.enterContext(TestClient(app))
        self.url = '/api/recipe-library/20/requirements'
        self.row = self.fixture.recipe_positions[0]
        self.row.update(qu_id=5, amount='1.25')

    def assessment(self, servings=None):
        response = self.http.get(self.url, params={} if servings is None else {'servings': servings})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(all(method == 'GET' for method, _, _ in self.fixture.requests))
        return response.json()

    def test_scale_and_group_before_subtracting_batches(self):
        self.fixture.recipe_positions.append(dict(self.row, id=303, amount='0.75'))
        result = self.assessment(4)
        self.assertTrue(result['complete'])
        milk, = result['ingredients']
        self.assertEqual((milk['required'], milk['stock'], milk['shortage'], milk['suggested_amount']), ('4', '3', '1', 1))
        self.assertEqual(len(milk['positions']), 2)
        self.assertEqual(self.assessment()['ingredients'][0]['state'], 'enough')
        self.fixture.stock.clear()
        self.assertEqual(self.assessment()['ingredients'][0]['shortage'], '2')

    def test_precision_and_pending_shopping_are_independent(self):
        self.row.update(amount='0.3')
        self.fixture.stock[0]['amount'] = '0.1'
        self.fixture.stock[1]['amount'] = '0.1'
        self.fixture.items[0].update(amount=7, qu_id=5)
        self.fixture.items.append(dict(self.fixture.items[0], id=400, done=1, amount=99))
        milk = self.assessment()['ingredients'][0]
        self.assertEqual((milk['shopping_amount'], milk['shopping_entries'], milk['shortage']), ('7', 1, '0.1'))
        self.fixture.recipes[0]['base_servings'] = 3
        self.row.update(amount=1)
        milk = self.assessment(1)['ingredients'][0]
        self.assertEqual((milk['required'], milk['shortage'], milk['suggested_amount']), ('1/3', '2/15', None))

    def test_unsupported_duplicate_taints_only_its_product(self):
        self.fixture.recipe_positions.append(dict(self.row, id=303, variable_amount='to taste', note='Keep this'))
        self.fixture.recipe_positions.append(dict(self.row, id=304, product_id=11))
        result = self.assessment()
        self.assertFalse(result['complete'])
        milk, tea = result['ingredients']
        self.assertEqual((milk['state'], milk['shortage'], milk['suggested_amount']), ('manual', None, None))
        self.assertEqual(milk['positions'][1]['note'], 'Keep this')
        self.assertEqual(tea['state'], 'missing')

    def test_alternate_units_special_modes_and_missing_products(self):
        original = self.row.copy()
        for patch_fields in ({'qu_id': 6}, {'only_check_single_unit_in_stock': 1}, {'not_check_stock_fulfillment': 1},
                             {'round_up': 1}, {'product_id': 999}, {'amount': -1}, {'amount': 'NaN'}):
            with self.subTest(fields=patch_fields):
                self.row.update(original | patch_fields)
                result = self.assessment()
                self.assertFalse(result['complete'])
                self.assertIsNone(result['ingredients'][0]['required'])
                self.assertTrue(result['ingredients'][0]['reason'])

    def test_nesting_preserves_link_and_blocks_overlapping_stock(self):
        self.fixture.nestings.append({'id': 40, 'recipe_id': 20, 'includes_recipe_id': 21, 'servings': 2})
        result = self.assessment()
        self.assertEqual(result['included_recipes'], [{'recipe_id': 21, 'name': 'Curry', 'servings': '2'}])
        self.assertFalse(result['complete'])
        self.assertIsNone(result['ingredients'][0]['shortage'])

    def test_invalid_stock_and_products_never_become_a_shortage(self):
        self.fixture.stock[0]['amount'] = 'unknown'
        self.assertEqual(self.assessment()['ingredients'][0]['state'], 'manual')
        self.fixture.stock[0]['amount'] = 0
        self.fixture.products[1]['parent_product_id'] = 10
        self.assertEqual(self.assessment()['ingredients'][0]['state'], 'manual')
        self.fixture.stock.append(self.fixture.stock[0].copy())
        self.assertEqual(self.http.get(self.url).status_code, 502)

    def test_only_normal_recipes_and_valid_serving_counts(self):
        for identifier in (22, 23, 24, 404):
            self.assertEqual(self.http.get(f'/api/recipe-library/{identifier}/requirements').status_code, 404)
        for servings in ('0', '-1', 'NaN', 'inf', '1000000001', ''):
            self.assertEqual(self.http.get(self.url, params={'servings': servings}).status_code, 422)
        self.fixture.recipes[0]['base_servings'] = 0
        self.assertFalse(self.assessment(2)['complete'])
        self.assertTrue(all(method == 'GET' for method, _, _ in self.fixture.requests))

    def test_ingredient_free_recipe_is_never_reported_as_fulfilled(self):
        result = self.http.get('/api/recipe-library/21/requirements').json()
        self.assertEqual((result['ingredient_free'], result['complete'], result['ingredients'], result['included_recipes']),
                         (True, False, [], []))
        self.assertEqual((result['base_servings'], result['requested_servings']), ('4', '4'))
        self.assertTrue(all(method == 'GET' for method, _, _ in self.fixture.requests))
        scaled = self.http.get('/api/recipe-library/21/requirements', params={'servings': '7'}).json()
        self.assertEqual((scaled['ingredient_free'], scaled['requested_servings']), (True, '7'))
        # A recipe assembled only from included recipes is not ingredient-free.
        self.fixture.nestings.append({'id': 41, 'recipe_id': 21, 'includes_recipe_id': 20, 'servings': 1})
        nested = self.http.get('/api/recipe-library/21/requirements').json()
        self.assertEqual((nested['ingredient_free'], nested['complete'], nested['included_recipes'][0]['name']), (False, False, 'Pasta'))
        # Unreadable or unavailable ingredient data stays a per-row manual review, not an empty recipe.
        self.row.update(product_id=999)
        broken = self.assessment()
        self.assertEqual((broken['ingredient_free'], broken['complete'], broken['ingredients'][0]['state']), (False, False, 'manual'))
        self.assertFalse(self.assessment()['ingredient_free'])

    def test_changed_unit_blocks_reviewed_grocery_post(self):
        self.fixture.products[0]['qu_id_stock'] = 6
        response = self.http.post('/api/shopping-lists/2/items', json={'product_id': 10, 'amount': 2, 'expected_unit_id': 5})
        self.assertEqual(response.status_code, 409)
        self.assertTrue(all(method == 'GET' for method, _, _ in self.fixture.requests))
