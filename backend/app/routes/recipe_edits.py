from typing import Annotated
from fastapi import APIRouter, HTTPException, Path, Request, Response
from app.recipe_creation import get_creation
from app.recipe_editing import EditInput, EditStatus, EditView, progress, review, view
from app.recipe_models import MAX_RECIPE_ID
from app.routes.groceries import Client

router = APIRouter(prefix='/api/recipe-edits', tags=['Recipe editing'])
RecipeId = Annotated[int, Path(gt=0, le=MAX_RECIPE_ID)]


@router.get('/{recipe_id}', response_model=EditView)
async def editor(recipe_id: RecipeId, client: Client):
    return await view(client, recipe_id)


@router.post('/{recipe_id}/review', response_model=EditStatus)
async def preview(recipe_id: RecipeId, entry: EditInput, request: Request, client: Client):
    return await review(client, recipe_id, entry, request.app.state.recipe_edits)


@router.get('/reviews/{ticket}', response_model=EditStatus)
async def check(ticket: str, request: Request, client: Client):
    return await progress(client, get_creation(request.app.state.recipe_edits, ticket), False)


@router.post('/reviews/{ticket}/confirm', response_model=EditStatus)
async def apply(ticket: str, request: Request, client: Client):
    async with request.app.state.recipe_edit_lock:
        registry = request.app.state.recipe_edits
        op = get_creation(registry, ticket)
        for other in registry.values():
            if other is not op and other.rid == op.rid and (other.pending or 0 < other.count < len(other.steps)):
                raise HTTPException(423, 'Another save needs to be checked in the editor that started it.')
        return await progress(client, op, True)


@router.post('/reviews/{ticket}/close', status_code=204)
async def close_review(ticket: str, request: Request):
    # Explicitly abandon remaining steps after the household checks Grocy.
    # Invalidate the ticket before permitting another save for this recipe.
    async with request.app.state.recipe_edit_lock:
        registry = request.app.state.recipe_edits
        op = registry.get(ticket)
        if op is not None:
            async with op.lock:
                registry.pop(ticket, None)
    return Response(status_code=204)
