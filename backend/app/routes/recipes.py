from typing import Annotated
from fastapi import APIRouter, Path, Query
from app.meal_models import RecipeOption
from app.recipe_library import RecipeLibrary
from app.recipe_models import MAX_RECIPE_ID, RecipeDetail
from app.routes.groceries import Client

router = APIRouter(prefix='/api/recipe-library', tags=['Recipe library'])


@router.get('', response_model=list[RecipeOption])
async def library(client: Client, q: Annotated[str, Query(max_length=100)] = ''):
    recipes = await RecipeLibrary(client).recipes(q)
    return sorted(recipes, key=lambda recipe: (recipe.name.casefold(), recipe.id))


@router.get('/{recipe_id}', response_model=RecipeDetail)
async def detail(recipe_id: Annotated[int, Path(gt=0, le=MAX_RECIPE_ID)], client: Client):
    return await RecipeLibrary(client).detail(recipe_id)
