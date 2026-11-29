from typing import Annotated
from fastapi import APIRouter, Path, Query, Request
from app.recipe_creation import CreationStatus, NewRecipe, check_products, get_creation, inspect_creation, prepare, save_creation
from app.meal_models import RecipeOption
from app.recipe_library import RecipeLibrary
from app.recipe_models import MAX_RECIPE_ID, RecipeDetail
from app.recipe_requirements import Assessment, assess
from app.routes.groceries import Client

router = APIRouter(prefix='/api/recipe-library', tags=['Recipe library'])
creation_router = APIRouter(prefix='/api/recipe-creations', tags=['New recipes'])


@creation_router.post('', response_model=CreationStatus)
async def prepare_recipe(entry: NewRecipe, request: Request, client: Client):
    await check_products(client, entry)
    return prepare(request.app.state.recipe_creations, entry)


@creation_router.get('/{ticket}', response_model=CreationStatus)
async def check_recipe(ticket: str, request: Request, client: Client):
    operation = get_creation(request.app.state.recipe_creations, ticket)
    async with operation.lock:
        return await inspect_creation(client, operation, look_for_receipt=True)


@creation_router.post('/{ticket}/save', response_model=CreationStatus)
async def save_recipe(ticket: str, request: Request, client: Client):
    return await save_creation(client, get_creation(request.app.state.recipe_creations, ticket), resume=False)


@creation_router.post('/{ticket}/continue', response_model=CreationStatus)
async def continue_recipe(ticket: str, request: Request, client: Client):
    return await save_creation(client, get_creation(request.app.state.recipe_creations, ticket), resume=True)


@router.get('', response_model=list[RecipeOption])
async def library(client: Client, q: Annotated[str, Query(max_length=100)] = ''):
    recipes = await RecipeLibrary(client).recipes(q)
    return sorted(recipes, key=lambda recipe: (recipe.name.casefold(), recipe.id))


@router.get('/{recipe_id}', response_model=RecipeDetail)
async def detail(recipe_id: Annotated[int, Path(gt=0, le=MAX_RECIPE_ID)], client: Client):
    return await RecipeLibrary(client).detail(recipe_id)


@router.get('/{recipe_id}/requirements', response_model=Assessment)
async def requirements(recipe_id: Annotated[int, Path(gt=0, le=MAX_RECIPE_ID)], client: Client,
                       servings: Annotated[str | None, Query(max_length=40, pattern=r'^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$')] = None):
    return await assess(client, recipe_id, servings)
