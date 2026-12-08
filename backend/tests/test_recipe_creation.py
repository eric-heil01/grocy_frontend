import concurrent.futures
import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from app.main import create_app
from mock_grocy import MockGrocy


class RecipeCreationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = MockGrocy()
        self.app = create_app()
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.enterContext(patch.dict(os.environ, {'GROCY_URL': 'http://mock', 'GROCY_API_KEY': 'test'}, clear=True))
        self.client = self.enterContext(TestClient(self.app))
        self.payload = dict(name='Milk soup', base_servings=2.5, instructions='Stir <gently> & taste.\n\nServe.',
                            ingredients=[dict(product_id=10, unit_id=5, amount=0.25, note='Sauce'),
                                         dict(product_id=10, unit_id=5, amount=0.25, note='Sauce')])
        self.path = '/api/recipe-creations'

    def start(self):
        response = self.client.post(self.path, json=self.payload)
        self.assertEqual(response.status_code, 200, response.text)
        return self.path + '/' + response.json()['ticket']

    def writes(self):
        return [(path, data) for method, path, data in self.fixture.requests if method != 'GET']

    def test_exact_payload_duplicate_rows_plain_text_and_concurrent_saves(self):
        path = self.start()
        self.assertEqual(self.writes(), [])
        with concurrent.futures.ThreadPoolExecutor(2) as executor:
            futures = [executor.submit(self.client.post, path + '/save') for _ in range(2)]
            results = [f.result().json() for f in futures]
        self.assertEqual(results[0], results[1])
        self.assertEqual(results[0]['state'], 'complete')
        self.assertEqual(results[0]['position_ids'], [104, 105])
        writes = self.writes()
        self.assertEqual([p for p, _ in writes], ['objects/recipes', 'objects/recipes_pos', 'objects/recipes_pos'])
        self.assertEqual(writes[0][1]['type'], 'normal')
        self.assertEqual(writes[1][1], dict(recipe_id=103, product_id=10, qu_id=5, amount=0.25,
                                           only_check_single_unit_in_stock=0, note='Sauce'))
        self.assertEqual(writes[1], writes[2])
        self.assertNotIn('<gently>', self.fixture.recipes[-1]['description'])
        self.assertEqual(self.client.get('/api/recipe-library/103').json()['instructions'], self.payload['instructions'])
        self.assertEqual(self.client.get(path).json()['state'], 'complete')
        self.assertEqual(self.writes(), writes)

    def test_draft_validation_and_authoritative_references_before_writes(self):
        for fields in ({'name': '  '}, {'base_servings': 0}, {'base_servings': True}, {'type': 'mealplan-day'},
                       {'ingredients': None}, {'ingredients': [{}]}, {'name': 'x<b>y'}, {'name': 'x&lt;b&gt;'}):
            self.assertEqual(self.client.post(self.path, json=self.payload | fields).status_code, 422)
        for fields in ({'amount': -1}, {'amount': 'nan'}, {'product_id': True}, {'product_id': 999},
                       {'product_id': 12}, {'unit_id': 6}, {'product_name': 'Milk'}, {'unit_id': 99}):
            data = self.payload | {'ingredients': [self.payload['ingredients'][0] | fields]}
            self.assertEqual(self.client.post(self.path, json=data).status_code, 422, fields)
        path = self.start()
        for flag in ('enable_tare_weight_handling', 'no_own_stock'):
            with patch.dict(self.fixture.products[0], {flag: 1}):
                self.assertEqual(self.client.post(path + '/save').status_code, 422)
        self.fixture.products[0]['qu_id_stock'] = 6
        self.assertEqual(self.client.post(path + '/save').status_code, 422)
        self.assertEqual(self.writes(), [])

    def test_acknowledged_position_failed_readback_and_explicit_continuation(self):
        path = self.start()
        def fail_read(req):
            if req.url.path.endswith('recipes_pos/104'):
                return httpx.Response(503, text='SECRET')
            return self.fixture(req)
        self.app.state.grocy_transport = httpx.MockTransport(fail_read)
        partial = self.client.post(path + '/save').json()
        self.assertEqual((partial['state'], partial['recipe_id'], partial['position_ids']), ('partial', 103, [104]))
        self.assertFalse(partial['can_continue'])
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.assertTrue(self.client.get(path).json()['can_continue'])
        self.assertEqual(self.client.post(path + '/save').json()['state'], 'partial')
        self.assertEqual(len(self.writes()), 2)
        self.assertEqual(self.client.post(path + '/continue').json()['state'], 'complete')
        self.assertEqual(len(self.writes()), 3)

    def test_upstream_lost_acknowledgement_cannot_replay_header_or_position(self):
        for entity in ('recipes', 'recipes_pos'):
            with self.subTest(entity=entity):
                path = self.start()
                def lost(req):
                    result = self.fixture(req)
                    if req.method == 'POST' and req.url.path.endswith('/' + entity):
                        raise httpx.ReadTimeout('SECRET after save', request=req)
                    return result
                self.app.state.grocy_transport = httpx.MockTransport(lost)
                result = self.client.post(path + '/save').json()
                self.assertEqual(result['state'], 'uncertain')
                self.assertEqual(result['recipe_id'] is None, entity == 'recipes')
                writes = self.writes()
                checked = self.client.get(path).json()
                matches = checked['possible_recipe_ids' if entity == 'recipes' else 'possible_position_ids']
                self.assertTrue(matches)
                self.assertFalse(checked['can_continue'])
                self.assertNotIn('SECRET', str(checked))
                self.assertEqual(self.client.post(path + '/continue').json()['state'], 'uncertain')
                self.assertEqual(self.writes(), writes)
                self.app.state.grocy_transport = httpx.MockTransport(self.fixture)

    def test_changed_or_extra_rows_block_continuation_and_lost_ticket_fails_closed(self):
        path = self.start()
        result = self.client.post(path + '/save').json()
        self.assertEqual(result['state'], 'complete')
        self.fixture.recipe_positions.append(dict(self.fixture.recipe_positions[-1], id=2011))
        self.assertFalse(self.client.get(path).json()['can_continue'])
        self.fixture.recipe_positions.pop()
        self.fixture.recipe_positions[-1]['note'] = 'Edited in Grocy'
        self.assertEqual(self.client.get(path).json()['state'], 'partial')
        self.app.state.recipe_creations.clear()
        self.assertEqual(self.client.post(path + '/continue').status_code, 410)
        self.assertEqual(len(self.writes()), 3)

    # Phase 9B: ingredient-free recipes.
    def test_name_only_recipe_is_a_complete_normal_recipe_with_default_servings(self):
        response = self.client.post(self.path, json={'name': 'Taco Bell'})
        self.assertEqual(response.status_code, 200, response.text)
        ready = response.json()
        self.assertEqual((ready['state'], ready['total'], ready['can_continue']), ('ready', 0, True))
        self.assertEqual(self.writes(), [])
        path = self.path + '/' + ready['ticket']
        result = self.client.post(path + '/save').json()
        self.assertEqual((result['state'], result['recipe_id'], result['position_ids'], result['total']), ('complete', 103, [], 0))
        self.assertIn('No ingredients', result['message'])
        self.assertEqual(self.writes(), [('objects/recipes', {'type': 'normal', 'name': 'Taco Bell', 'base_servings': 1,
                                                              'desired_servings': 1, 'description': ''})])
        # Saving again or continuing never repeats the header write; checking stays complete.
        self.assertEqual(self.client.post(path + '/save').json()['state'], 'complete')
        self.assertEqual(self.client.post(path + '/continue').json()['state'], 'complete')
        self.assertEqual(self.client.get(path).json()['state'], 'complete')
        self.assertEqual(len(self.writes()), 1)
        detail = self.client.get('/api/recipe-library/103').json()
        self.assertEqual((detail['name'], detail['base_servings'], detail['instructions'], detail['ingredients'], detail['includes_recipes']),
                         ('Taco Bell', 1, None, [], False))
        self.assertIn({'id': 103, 'name': 'Taco Bell', 'base_servings': 1}, self.client.get('/api/recipe-library?q=taco').json())
        # The planner can schedule it like any other normal recipe.
        self.assertIn(103, [r['id'] for r in self.client.get('/api/recipes?q=taco').json()])
        # No stock, shopping or product writes happened at any point.
        self.assertFalse([w for w in self.writes() if not w[0].startswith('objects/recipes')])

    def test_instructions_without_ingredients_round_trip(self):
        response = self.client.post(self.path, json={'name': 'Pizza night', 'instructions': 'Order by 6.\n\nPick up at 7.'})
        self.assertEqual(response.status_code, 200, response.text)
        path = self.path + '/' + response.json()['ticket']
        self.assertEqual(self.client.post(path + '/save').json()['state'], 'complete')
        detail = self.client.get('/api/recipe-library/103').json()
        self.assertEqual((detail['instructions'], detail['ingredients']), ('Order by 6.\n\nPick up at 7.', []))
        self.assertEqual([p for p, _ in self.writes()], ['objects/recipes'])
        # Explicit servings still override the default for an ingredient-free recipe.
        response = self.client.post(self.path, json={'name': 'Chocolate chip cookies', 'base_servings': 24, 'ingredients': []})
        self.assertEqual(self.client.post(self.path + '/' + response.json()['ticket'] + '/save').json()['state'], 'complete')
        self.assertEqual(self.client.get('/api/recipe-library/104').json()['base_servings'], 24)

    def test_interrupted_ingredient_free_creation_is_recoverable_without_replay(self):
        response = self.client.post(self.path, json={'name': 'Leftovers'})
        path = self.path + '/' + response.json()['ticket']
        def lost(req):
            result = self.fixture(req)
            if req.method == 'POST':
                raise httpx.ReadTimeout('SECRET after save', request=req)
            return result
        self.app.state.grocy_transport = httpx.MockTransport(lost)
        result = self.client.post(path + '/save').json()
        self.assertEqual((result['state'], result['recipe_id'], result['can_continue']), ('uncertain', None, False))
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        checked = self.client.get(path).json()
        self.assertEqual(checked['state'], 'uncertain')
        self.assertEqual(checked['possible_recipe_ids'], [103])
        self.assertEqual(checked['possible_position_ids'], [])
        self.assertNotIn('SECRET', str(checked))
        self.assertEqual(self.client.post(path + '/continue').json()['state'], 'uncertain')
        self.assertEqual(len(self.writes()), 1)
        # A failed header read-back leaves a partial state that a later check can complete.
        response = self.client.post(self.path, json={'name': 'Soup night'})
        path = self.path + '/' + response.json()['ticket']
        def fail_read(req):
            if req.method == 'GET' and req.url.path.endswith('recipes/104'):
                return httpx.Response(503, text='SECRET')
            return self.fixture(req)
        self.app.state.grocy_transport = httpx.MockTransport(fail_read)
        partial = self.client.post(path + '/save').json()
        self.assertEqual((partial['state'], partial['recipe_id'], partial['can_continue']), ('partial', 104, False))
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.assertEqual(self.client.get(path).json()['state'], 'complete')
        self.assertEqual(len(self.writes()), 2)

    def test_missing_receipt_and_nonmatching_readback_keep_draft_recoverable(self):
        path = self.start()
        def wrong(req):
            result = self.fixture(req)
            if req.method == 'GET' and req.url.path.endswith('recipes/103'):
                return httpx.Response(200, json=dict(result.json(), type='mealplan-shadow'))
            return result
        self.app.state.grocy_transport = httpx.MockTransport(wrong)
        self.assertEqual(self.client.post(path + '/save').json()['state'], 'partial')
        self.assertFalse(self.client.get(path).json()['can_continue'])
        self.assertEqual(len(self.writes()), 1)
        def missing(req):
            result = self.fixture(req)
            if req.method == 'POST':
                return httpx.Response(200, json={})
            return result
        self.app.state.grocy_transport = httpx.MockTransport(missing)
        self.assertEqual(self.client.post(path + '/continue').json()['state'], 'uncertain')
        self.assertEqual(len(self.writes()), 2)
