"""Local-only preview: real routes/error handling, exclusively in-memory Grocy data.
Test controls exist only on this app and are excluded from the production image.
"""
import atexit
import os
from contextlib import asynccontextmanager
from pathlib import Path
import tempfile
from unittest.mock import patch
import httpx
from fastapi import HTTPException
from pydantic import BaseModel
from app.main import create_app
from mock_grocy import MockGrocy

_preview_dir = tempfile.TemporaryDirectory(prefix='pantrybox-preview-')
atexit.register(_preview_dir.cleanup)


def _clear_preview_db(db_path: Path):
    for suffix in ('', '-wal', '-shm', '-journal'):
        candidate = Path(f'{db_path}{suffix}')
        if candidate.exists():
            candidate.unlink()


@asynccontextmanager
async def local_configuration(application):
    # Only this disposable server's lifetime uses the test configuration.
    with patch.dict(os.environ, {
        'GROCY_URL': 'http://mock', 'GROCY_API_KEY': 'disposable-test-key',
        'HOUSEHOLD_TIMEZONE': 'UTC', 'GROCY_SHOPPING_LIST_ID': '', 'GROCY_DINNER_SECTION_ID': '',
    }):
        yield


app = create_app()
app.router.lifespan_context = local_configuration
app.state.db_path = Path(_preview_dir.name) / 'pantrybox.db'
app.state.fixture = MockGrocy()
app.state.failure = None
app.state.fail_next_read = False
app.state.grocy_down = False


def handle(request):
    if app.state.grocy_down:
        return httpx.Response(503, text='SECRET test grocy unavailable')
    write = request.method in ('POST', 'PUT', 'DELETE')
    if write and app.state.failure == 'write':
        app.state.failure = None
        return httpx.Response(500, text='SECRET test upstream error')
    if not write and app.state.fail_next_read:
        app.state.fail_next_read = False
        return httpx.Response(500, text='SECRET test reload error')
    response = app.state.fixture(request)
    if write and app.state.failure == 'reload':
        app.state.failure = None
        app.state.fail_next_read = True
    return response


app.state.grocy_transport = httpx.MockTransport(handle)


@app.post('/_test/reset')
def reset():
    _clear_preview_db(app.state.db_path)
    app.state.fixture = MockGrocy()
    app.state.recipe_creations.clear()
    app.state.recipe_edits.clear()
    app.state.failure = None
    app.state.fail_next_read = False
    app.state.grocy_down = False
    return {'ok': True}


@app.get('/_test/state')
def state():
    return {
        'items': app.state.fixture.items,
        'meals': app.state.fixture.meals,
        'products': app.state.fixture.products,
        'stock': app.state.fixture.stock,
        'units': app.state.fixture.units,
        'locations': app.state.fixture.locations,
        'conversions': app.state.fixture.conversions,
        'requests': app.state.fixture.requests,
    }


class PreviewLocationScenario(BaseModel):
    scenario: str


@app.post('/_test/locations/scenario')
def location_scenario(body: PreviewLocationScenario):
    fixture = app.state.fixture
    if body.scenario == 'inactive-location':
        fixture.locations.append({
            'id': '9',
            'name': 'Old Cellar',
            'description': 'Retired storage room',
            'is_freezer': '0',
            'active': '0',
        })
        # Assign Tea (id=11) to the inactive location to verify inactive assignments are preserved clearly.
        tea = next(p for p in fixture.products if str(p['id']) == '11')
        tea['location_id'] = '9'
        return {'ok': True}
    if body.scenario == 'external-edit-fridge':
        fridge = next(l for l in fixture.locations if str(l['id']) == '1')
        fridge['description'] = 'Edited directly in Grocy'
        fridge['is_freezer'] = '1'
        return {'ok': True}
    if body.scenario == 'duplicate-slug-and-unavailable':
        fixture.locations.extend([
            {'id': '30', 'name': 'Garage-Freezer', 'description': 'Left unit', 'is_freezer': '1', 'active': '1'},
            {'id': '31', 'name': 'Garage Freezer', 'description': 'Right unit', 'is_freezer': '1', 'active': '1'},
        ])
        fixture.products.extend([
            {'id': '301', 'name': 'Frozen Berries', 'qu_id_stock': '5', 'qu_id_purchase': '5', 'qu_id_consume': '5',
             'qu_id_price': '5', 'active': '1', 'location_id': '30', 'min_stock_amount': '0',
             'default_best_before_days': '0', 'enable_tare_weight_handling': 0, 'no_own_stock': 0,
             'due_type': 1, 'not_check_stock_fulfillment_for_recipes': 0},
            {'id': '302', 'name': 'Ice Packs', 'qu_id_stock': '5', 'qu_id_purchase': '5', 'qu_id_consume': '5',
             'qu_id_price': '5', 'active': '1', 'location_id': '31', 'min_stock_amount': '0',
             'default_best_before_days': '0', 'enable_tare_weight_handling': 0, 'no_own_stock': 0,
             'due_type': 1, 'not_check_stock_fulfillment_for_recipes': 0},
            {'id': '303', 'name': 'Mystery Jar', 'qu_id_stock': '5', 'qu_id_purchase': '5', 'qu_id_consume': '5',
             'qu_id_price': '5', 'active': '1', 'location_id': '1', 'min_stock_amount': '0',
             'default_best_before_days': '0', 'enable_tare_weight_handling': 0, 'no_own_stock': 0,
             'due_type': 1, 'not_check_stock_fulfillment_for_recipes': 0},
        ])
        fixture.stock.extend([
            {'id': 401, 'product_id': 301, 'amount': 2, 'location_id': 30, 'best_before_date': '2030-06-01',
             'purchased_date': '2026-01-01', 'stock_id': 'batch-30', 'open': 0, 'note': ''},
            {'id': 402, 'product_id': 302, 'amount': 4, 'location_id': 31, 'best_before_date': '2030-06-01',
             'purchased_date': '2026-01-01', 'stock_id': 'batch-31', 'open': 0, 'note': ''},
            {'id': 403, 'product_id': 303, 'amount': 1, 'location_id': None, 'best_before_date': '2030-06-01',
             'purchased_date': '2026-01-01', 'stock_id': 'batch-missing-loc', 'open': 0, 'note': ''},
        ])
        return {'ok': True}
    raise HTTPException(422, 'Unknown location test scenario')


@app.post('/_test/failure/{mode}')
def failure(mode: str):
    if mode == 'grocy-down':
        app.state.grocy_down = True
        return {'ok': True}
    if mode == 'grocy-up':
        app.state.grocy_down = False
        return {'ok': True}
    if mode not in ('write', 'reload'):
        raise HTTPException(422, 'Unknown test scenario')
    app.state.failure = mode
    return {'ok': True}
