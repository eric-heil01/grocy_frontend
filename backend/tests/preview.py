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
        'conversions': app.state.fixture.conversions,
        'requests': app.state.fixture.requests,
    }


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
