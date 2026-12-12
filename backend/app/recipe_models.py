"""Read projections for a normal recipe and its direct ingredient positions."""
from pydantic import BaseModel
from app.meal_models import RecipeOption

MAX_RECIPE_ID = 2**53 - 1  # Largest exact integer in the browser's JSON number representation.


class RecipeIngredient(BaseModel):
    id: int | None
    product_id: int | None
    product_name: str | None
    amount: float | None
    unit_id: int | None
    unit_name: str | None
    preferred_unit_id: int | None
    preferred_unit_name: str | None
    display_amount: str | None = None
    conversion_fingerprint: str | None = None
    variable_amount: str | None
    note: str | None


class RecipeDetail(RecipeOption):
    instructions: str | None
    ingredients: list[RecipeIngredient]
    # True when Grocy links other recipes into this one. Such a recipe is not
    # ingredient-free even when it has no direct positions of its own (Phase 9B).
    includes_recipes: bool = False
