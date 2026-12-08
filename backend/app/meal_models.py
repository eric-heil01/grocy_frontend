"""Public contracts. Calendar dates never accept timestamps."""
from datetime import date
from html import unescape
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from app.grocery_models import Identifier, Quantity
from app.models import MealDay

# A quick dinner note is one line of plain household text (Phase 9A). Grocy stores it in
# meal_plan.note after HTML purification, so markup and character references are rejected
# up front to keep the stored text identical to what the household typed.
DinnerNote = Annotated[str, Field(min_length=1, max_length=500, pattern=r'^[^<>\x00-\x1f\x7f]+$')]
MealType = Literal['recipe', 'note']


class RecipeOption(BaseModel):
    id: Identifier
    name: str
    base_servings: Quantity | None = None


class MealWeek(BaseModel):
    today: date
    timezone: str
    start: date
    days: list[MealDay]


class MealFields(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)

    @field_validator('day', check_fields=False, mode='before')
    @classmethod
    def calendar_date(cls, value):
        if not isinstance(value, str) or len(value) != 10 or date.fromisoformat(value).isoformat() != value:
            raise ValueError('Use an ISO calendar date')
        return value

    @field_validator('recipe_servings', check_fields=False, mode='before')
    @classmethod
    def numeric_servings(cls, value):
        if isinstance(value, bool):
            raise ValueError('Servings must be numeric')
        return value

    @field_validator('note', check_fields=False)
    @classmethod
    def literal_note(cls, value):
        if value is not None and unescape(value) != value:
            raise ValueError('Use literal text instead of HTML character references.')
        return value


class MealCreate(MealFields):
    """A recipe dinner (the original contract) or a free-text dinner note."""
    type: MealType = 'recipe'
    day: date
    recipe_id: Identifier | None = None
    recipe_servings: Quantity | None = None
    note: DinnerNote | None = None

    @model_validator(mode='after')
    def fields_match_type(self):
        if self.type == 'recipe':
            if self.recipe_id is None:
                raise ValueError('Choose a recipe for a recipe dinner')
            if self.note is not None:
                raise ValueError('A recipe dinner does not take note text')
            if self.recipe_servings is None:
                self.recipe_servings = 1
        else:
            if self.note is None:
                raise ValueError('Enter the dinner note text')
            if self.recipe_id is not None or self.recipe_servings is not None:
                raise ValueError('A dinner note does not take a recipe or servings')
        return self

    def grocy_fields(self):
        """Only the Grocy meal_plan columns that belong to this entry type."""
        if self.type == 'recipe':
            return {'day': self.day.isoformat(), 'recipe_id': self.recipe_id, 'recipe_servings': self.recipe_servings}
        return {'day': self.day.isoformat(), 'note': self.note}


class MealUpdate(MealFields):
    """Changes for one existing entry. The entry type itself is never changed here."""
    day: date | None = None
    recipe_id: Identifier | None = None
    recipe_servings: Quantity | None = None
    note: DinnerNote | None = None

    @model_validator(mode='after')
    def supplied_changes(self):
        if not self.model_fields_set or any(getattr(self, k) is None for k in self.model_fields_set):
            raise ValueError('Supply at least one non-null change')
        if self.note is not None and (self.recipe_id is not None or self.recipe_servings is not None):
            raise ValueError('Change either the note text or the recipe fields, not both')
        return self

    @property
    def recipe_changes(self):
        return {'recipe_id', 'recipe_servings'} & self.model_fields_set

    @property
    def note_changes(self):
        return {'note'} & self.model_fields_set
