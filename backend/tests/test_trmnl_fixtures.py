"""The TRMNL preview fixtures must be exactly what the Phase 8A1 projector produces."""
import json
import unittest
from app.trmnl_projection import MAX_PAYLOAD_BYTES
from trmnl_fixtures import FIXTURE_DIR, expected_files

SCENARIOS = {'normal', 'empty', 'multiple_dinners', 'unavailable', 'partial', 'long_names', 'dinner_notes_shown'}


class TrmnlFixtureTests(unittest.TestCase):
    def test_committed_files_match_projector_output(self):
        for path, text in expected_files().items():
            with self.subTest(path=path.name):
                self.assertTrue(path.exists(), f'{path} is missing; run tests/trmnl_fixtures.py')
                self.assertEqual(path.read_text(encoding='utf-8'), text,
                                 f'{path.name} drifted; run tests/trmnl_fixtures.py')

    def test_every_scenario_exists_and_fits_the_budget(self):
        self.assertEqual({p.stem for p in FIXTURE_DIR.glob('*.json')}, SCENARIOS)
        for path in FIXTURE_DIR.glob('*.json'):
            compact = json.dumps(json.loads(path.read_text(encoding='utf-8')), ensure_ascii=False,
                                 separators=(',', ':'), sort_keys=True).encode('utf-8')
            self.assertLessEqual(len(compact), MAX_PAYLOAD_BYTES, path.name)

    def test_fixtures_contain_no_private_note_text(self):
        for path in FIXTURE_DIR.parent.glob('**/*'):
            if path.is_file() and path.suffix in {'.json', '.yml'}:
                text = path.read_text(encoding='utf-8')
                for secret in ['gate code', 'Out with friends', 'private note', 'Weekly shop']:
                    self.assertNotIn(secret, text, path.name)

    def test_only_the_opt_in_scenario_shows_note_text(self):
        shown = json.loads((FIXTURE_DIR / 'dinner_notes_shown.json').read_text(encoding='utf-8'))
        self.assertEqual(shown['tonight']['meals'], ['Dinner at Amilias', 'Garden salad'])
        self.assertEqual(shown['upcoming'][0]['meals'], ['<b>Pizza</b> & "movie" <script>'])
        self.assertNotIn('Dinner note (hidden)', json.dumps(shown))
        for path in FIXTURE_DIR.glob('*.json'):
            if path.stem != 'dinner_notes_shown':
                self.assertNotIn('Amilias', path.read_text(encoding='utf-8'), path.name)


if __name__ == '__main__':
    unittest.main()
