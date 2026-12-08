import copy
import os
import unittest
from unittest.mock import patch
import httpx
from fastapi.testclient import TestClient
from app.main import create_app
from mock_grocy import MockGrocy


class EditTests(unittest.TestCase):
    def setUp(self):
        self.fixture = MockGrocy()
        self.app = create_app()
        self.app.state.grocy_transport = httpx.MockTransport(self.fixture)
        self.enterContext(patch.dict(os.environ, {'GROCY_URL': 'http://mock', 'GROCY_API_KEY':'test'}, clear=True))
        self.http = self.enterContext(TestClient(self.app))
        self.path = '/api/recipe-edits/20'
        self.row = dict(product_id=11, unit_id=5, amount=2, note='Steep')

    def preview(self, **fields):
        return self.http.post(self.path+'/review', json={'version':self.http.get(self.path).json()['version'], **fields})

    def ticket(self, **fields):
        response = self.preview(**fields)
        self.assertEqual(response.status_code, 200, response.text)
        return '/api/recipe-edits/reviews/' + response.json()['ticket']

    def writes(self):
        return [(method, path, data) for method, path, data in self.fixture.requests if method != 'GET']

    def test_metadata_keeps_rich_text_nestings_and_unknown_fields(self):
        self.fixture.recipes[0].update(picture_file_name='keep.jpg', userfields={'family':'yes'})
        self.fixture.nestings.append(dict(id=6, recipe_id=20, includes_recipe_id=21, servings=2))
        before = copy.deepcopy(self.fixture.recipes[0])
        self.assertTrue(self.http.get(self.path).json()['includes_recipes'])
        self.assertEqual(self.preview(instructions='Replacement').status_code, 422)
        url = self.ticket(name='Spring pasta', base_servings=3)
        self.assertEqual(self.writes(), [])
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'complete')
        self.assertEqual(self.fixture.recipes[0], before | dict(name='Spring pasta', base_servings=3))
        self.assertEqual(self.writes(), [('PUT','objects/recipes/20',{'name':'Spring pasta','base_servings':3})])

    def test_position_identity_add_update_remove_and_exact_changes(self):
        self.fixture.recipe_positions[0]['qu_id'] = '5'
        self.fixture.recipe_positions.append(dict(self.fixture.recipe_positions[0], id=303))
        url = self.ticket(rows=[dict(self.row,id=301),self.row], removed=[303])
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'complete')
        self.assertEqual(self.writes()[0], ('PUT','objects/recipes_pos/301',dict(product_id=11,amount=2,note='Steep')))
        self.assertEqual([p for _,p,_ in self.writes()], ['objects/recipes_pos/301','objects/recipes_pos','objects/recipes_pos/303'])
        self.assertEqual(self.http.post(url+'/confirm').json()['verified'], 3)
        self.assertEqual(len(self.writes()), 3)

    def test_advanced_mode_allows_note_and_blocks_unit_changes_and_removal(self):
        for fields in (dict(rows=[dict(self.row,id=301)]), dict(removed=[301]), dict(removed=[302]),
                       dict(rows=[dict(self.row,unit_id=6)])):
            self.assertEqual(self.preview(**fields).status_code, 422)
        self.assertEqual(self.writes(), [])
        url = self.ticket(notes={301:'New note'})
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'complete')
        self.assertEqual(self.writes(), [('PUT','objects/recipes_pos/301',{'note':'New note'})])

    def test_internal_and_stale_after_review(self):
        for rid in (22,23,24):
            self.assertEqual(self.http.get(f'/api/recipe-edits/{rid}').status_code, 404)
            self.assertEqual(self.http.post(f'/api/recipe-edits/{rid}/review',json={'version':'0'*64,'name':'Other'}).status_code,404)
        url = self.ticket(name='Change')
        self.fixture.recipe_positions[0]['note'] = 'External edit'
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'stale')
        self.assertEqual(self.http.post(self.path+'/review', json={'version':'0'*64,'name':'Change'}).status_code,409)
        self.assertEqual(self.writes(), [])

    def test_interrupted_known_update_verified_then_remaining_step_confirmed(self):
        url = self.ticket(name='Updated', rows=[self.row])
        def lost(req):
            response = self.fixture(req)
            if req.method == 'PUT':
                raise httpx.ReadTimeout('SECRET',request=req)
            return response
        self.app.state.grocy_transport = httpx.MockTransport(lost)
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'uncertain')
        checked = self.http.get(url).json()
        self.assertEqual((checked['verified'], checked['can_confirm']), (1,True))
        self.assertEqual(len(self.writes()), 1)
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'complete')
        self.assertEqual(len(self.writes()), 2)

    def test_unacknowledged_insert_and_changed_ownership_block_replay(self):
        url = self.ticket(rows=[self.row])
        def lost(req):
            response = self.fixture(req)
            if req.method == 'POST':
                raise httpx.ReadTimeout('SECRET',request=req)
            return response
        self.app.state.grocy_transport = httpx.MockTransport(lost)
        for _ in range(2):
            self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'uncertain')
            self.assertFalse(self.http.get(url).json()['can_confirm'])
        self.assertEqual(len(self.writes()), 1)
        competing = self.ticket(name='Changed')
        self.assertEqual(self.http.post(competing+'/confirm').status_code, 423)
        self.assertEqual(self.http.post(url+'/close').status_code, 204)
        self.assertEqual(self.http.post(url+'/confirm').status_code, 410)
        self.fixture.recipes[0]['type'] = 'mealplan-shadow'
        self.assertFalse(self.http.post(competing+'/confirm').json()['can_confirm'])
        self.assertEqual(len(self.writes()), 1)

    def test_plain_instructions_round_trip(self):
        self.path = '/api/recipe-edits/21'
        url = self.ticket(instructions='Fold <gently>.\nServe.')
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'complete')
        after = self.http.get(self.path).json()
        self.assertTrue(after['editable_instructions'])
        self.assertEqual(after['instructions'], 'Fold <gently>.\nServe.')

    # Phase 9B: ingredient-free recipes gain and lose ingredients through the same reviewed edits.
    def test_add_ingredients_to_an_empty_recipe_later(self):
        self.path = '/api/recipe-edits/21'
        before = self.http.get(self.path).json()
        self.assertEqual((before['ingredients'], before['includes_recipes']), ([], False))
        url = self.ticket(rows=[self.row, dict(product_id=10, unit_id=5, amount=0.5)])
        self.assertEqual(self.writes(), [])
        result = self.http.post(url + '/confirm').json()
        self.assertEqual((result['state'], result['verified']), ('complete', 2))
        self.assertEqual([(m, p) for m, p, _ in self.writes()], [('POST', 'objects/recipes_pos'), ('POST', 'objects/recipes_pos')])
        self.assertEqual(self.writes()[0][2], dict(product_id=11, qu_id=5, amount=2, note='Steep', recipe_id=21, only_check_single_unit_in_stock=0))
        detail = self.http.get('/api/recipe-library/21').json()
        self.assertEqual([row['product_name'] for row in detail['ingredients']], ['Tea', 'Milk'])
        self.assertEqual(self.fixture.recipes[1]['name'], 'Curry')

    def test_remove_final_ingredient_keeps_recipe_and_dinners(self):
        self.fixture.recipe_positions[0]['qu_id'] = '5'
        self.fixture.meals.append({'id': 1, 'day': '2026-12-31', 'section_id': 1, 'type': 'recipe', 'recipe_id': 20, 'recipe_servings': 2})
        header = dict(self.fixture.recipes[0])
        url = self.ticket(removed=[301])
        self.assertEqual(self.http.post(url + '/confirm').json()['state'], 'complete')
        self.assertEqual(self.writes(), [('DELETE', 'objects/recipes_pos/301', None)])
        self.assertEqual(self.fixture.recipes[0], header)
        self.assertEqual([m['id'] for m in self.fixture.meals], [1])
        self.assertEqual([r['id'] for r in self.fixture.recipe_positions], ['302'])
        after = self.http.get(self.path).json()
        self.assertEqual((after['name'], after['ingredients'], after['includes_recipes']), ('Pasta', [], False))
        detail = self.http.get('/api/recipe-library/20').json()
        self.assertEqual((detail['ingredients'], detail['instructions']), ([], 'Warm the milk.\nToss with pasta.'))
        requirements = self.http.get('/api/recipe-library/20/requirements').json()
        self.assertEqual((requirements['ingredient_free'], requirements['complete'], requirements['ingredients']), (True, False, []))
        # Another ingredient can be added again afterwards, and the recipe stays plannable.
        url = self.ticket(rows=[self.row])
        self.assertEqual(self.http.post(url + '/confirm').json()['state'], 'complete')
        self.assertEqual(len(self.http.get('/api/recipe-library/20').json()['ingredients']), 1)
        self.assertIn(20, [r['id'] for r in self.http.get('/api/recipes?q=pasta').json()])

    def test_change_quantity_preserves_original_note_verbatim(self):
        self.fixture.recipe_positions[0].update(qu_id='5', note='  <i>Keep this</i> &amp; more  ')
        row = self.fixture.recipe_positions[0]
        url = self.ticket(rows=[dict(id=301, product_id=int(row['product_id']), unit_id=5, amount=9)])
        self.assertEqual(self.http.post(url+'/confirm').json()['state'], 'complete')
        self.assertEqual(self.writes(), [('PUT', 'objects/recipes_pos/301', {'amount': 9})])
        self.assertEqual(row['note'], '  <i>Keep this</i> &amp; more  ')
