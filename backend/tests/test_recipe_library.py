import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import create_app
from mock_grocy import MockGrocy


class RecipeLibraryTests(unittest.TestCase):
    def setUp(self):
        self.fixture = MockGrocy()
        app = create_app()
        app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.enterContext(patch.dict(os.environ, {'GROCY_URL': 'http://mock', 'GROCY_API_KEY': 'test'}, clear=True))
        self.client = self.enterContext(TestClient(app))

    def tearDown(self):
        self.assertTrue(all(method == 'GET' for method, _, _ in self.fixture.requests))

    def test_library_search_includes_all_matches_and_picker_keeps_limit(self):
        self.fixture.recipes += [dict(id=200+i, name=f'Soup {i:02}', type='normal') for i in range(42)]
        result = self.client.get('/api/recipe-library?q=sOuP').json()
        self.assertEqual([row['id'] for row in result], list(range(200, 242)))
        self.assertEqual(len(self.client.get('/api/recipes?q=soup').json()), 30)
        self.assertEqual(len(self.client.get('/api/recipe-library').json()), 44)
        for identifier in (22, 23, 24, 999):
            self.assertEqual(self.client.get(f'/api/recipe-library/{identifier}').status_code, 404)

    def test_preparation_stock_units_missing_references_and_direct_positions(self):
        self.fixture.recipe_positions.append(dict(id=303, recipe_id=20, product_id=999, amount='missing', qu_id=6))
        recipe = self.client.get('/api/recipe-library/20').json()
        self.assertEqual((recipe['name'], recipe['base_servings'], recipe['instructions']),
                         ('Pasta', 2, 'Warm the milk.\nToss with pasta.'))
        milk, unresolved = recipe['ingredients']
        self.assertEqual((milk['product_name'], milk['amount'], milk['unit_id'], milk['preferred_unit_id']),
                         ('Milk', 0.5, 5, 6))
        self.assertEqual((unresolved['product_id'], unresolved['product_name'], unresolved['unit_id'], unresolved['amount']),
                         (999, None, None, None))
        empty = self.client.get('/api/recipe-library/21').json()
        self.assertEqual((empty['ingredients'], empty['includes_recipes']), ([], False))
        self.fixture.nestings.append({'id': 40, 'recipe_id': 21, 'includes_recipe_id': 20, 'servings': 2})
        nested = self.client.get('/api/recipe-library/21').json()
        self.assertEqual((nested['ingredients'], nested['includes_recipes']), ([], True))
        self.assertFalse(self.client.get('/api/recipe-library/20').json()['includes_recipes'])

    def test_validation_and_sanitized_upstream_failures(self):
        for identifier in ('0', '-1', 'bad', '9007199254740992'):
            self.assertEqual(self.client.get(f'/api/recipe-library/{identifier}').status_code, 422)
        self.assertEqual(self.fixture.requests, [])
        for failure in (500, 'timeout', 'malformed'):
            self.fixture.failure = failure
            for path in ('/api/recipe-library', '/api/recipe-library/20'):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 502)
                self.assertNotIn('SECRET', response.text)
