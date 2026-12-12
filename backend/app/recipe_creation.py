"""Create new recipes through Grocy's generic object API. Tickets are single-use."""
import asyncio
import secrets
import time
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from html import unescape
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.dashboard import done_flag
from app.grocy_client import GrocyUnavailable
from app.recipe_library import InstructionText, indexed_records, nonblank, positive_id
from app.recipe_measurements import RecipeMeasurements, normal_quantity_settings
from app.reviewed_measurement import ReviewedMeasurement
from app.recipe_models import MAX_RECIPE_ID

Identifier = Annotated[int, Field(strict=True, gt=0, le=MAX_RECIPE_ID)]
Amount = Annotated[float, Field(strict=True, gt=0, le=10**9, allow_inf_nan=False)]


def literal_field(value):
    if unescape(value) != value:
        raise ValueError('Use literal text instead of HTML character references.')
    return value


class NewIngredient(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    product_id: Identifier
    unit_id: Identifier
    amount: Amount
    note: str = Field(default='', max_length=2000, pattern=r'^[^<>\x00]*$')
    measurement: ReviewedMeasurement | None = None

    @property
    def preferred_unit(self):
        return self.measurement.unit_id if self.measurement else self.unit_id

    _literal_note = field_validator('note')(literal_field)


class NewRecipe(BaseModel):
    """Only the name is required (Phase 9B). Servings default to one; ingredients are optional.

    Grocy's own recipe form creates the header first and adds positions afterwards, so a
    recipe with zero recipes_pos rows is an ordinary normal recipe upstream.
    """
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200, pattern=r'^[^<>\x00-\x1f]+$')
    base_servings: Amount = 1
    instructions: str = Field(default='', max_length=20000, pattern=r'^[^\x00]*$')
    ingredients: list[NewIngredient] = Field(default_factory=list, max_length=100)
    _literal_name = field_validator('name')(literal_field)

    @field_validator('instructions')
    @classmethod
    def normalize_lines(cls, value):
        return '\n'.join(line.strip() for line in value.splitlines())


class CreationStatus(BaseModel):
    ticket: str
    state: Literal['ready', 'partial', 'uncertain', 'complete', 'stale']
    recipe_id: int | None
    position_ids: list[int]
    total: int
    can_continue: bool
    message: str
    possible_recipe_ids: list[int] = Field(default_factory=list)
    possible_position_ids: list[int] = Field(default_factory=list)


@dataclass
class Creation:
    draft: NewRecipe
    ticket: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    recipe_id: int | None = None
    position_ids: list[int] = field(default_factory=list)
    # Set BEFORE sending each POST. Only an actual creation receipt clears it.
    unacknowledged: bool = False
    started: bool = False
    finished: bool = False
    stale: bool = False
    touched: float = field(default_factory=time.monotonic)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def status(self, state, message, can_continue=False):
        return CreationStatus(ticket=self.ticket, state=state, recipe_id=self.recipe_id,
                              position_ids=self.position_ids, total=len(self.draft.ingredients),
                              can_continue=can_continue, message=message)


def prepare(registry, draft):
    # Tokens only authorize this immutable draft on this process. Losing or
    # expiring one can never turn a repeated save into another Grocy POST.
    for key, operation in list(registry.items()):
        if not operation.lock.locked() and time.monotonic() - operation.touched > 86400:
            del registry[key]
    if len(registry) >= 512:
        raise HTTPException(503, 'Recipe saving is busy. Try again later.')
    operation = Creation(draft)
    registry[operation.ticket] = operation
    return operation.status('ready', 'Ready to save.', True)


def get_creation(registry, ticket):
    operation = registry.get(ticket)
    if operation and not operation.lock.locked() and time.monotonic() - operation.touched > 86400:
        del registry[ticket]
        operation = None
    if operation is None:
        raise HTTPException(410, 'Save history is unavailable. Compare your draft with Grocy before taking further action.')
    operation.touched = time.monotonic()
    return operation


def description(text):
    # v4.5.0 purifies HTML, then replaces &amp;, &gt; and &lt; in that order.
    # Numeric references survive that last pass as text in Grocy's HTML view.
    encoded = text.translate({ord('&'): '&amp;#38;', ord('<'): '&amp;#60;', ord('>'): '&amp;#62;'})
    return '<p>' + encoded.replace('\n', '<br>') + '</p>' if text else ''


async def check_products(client, draft):
    def catalog(records):
        if not isinstance(records, list) or not all(isinstance(r, dict) for r in records):
            raise ValueError('Unsupported Grocy catalog')
        return indexed_records(records)
    products = catalog(await client.get('objects/products'))
    units = catalog(await client.get('objects/quantity_units'))
    measurements = RecipeMeasurements(client, products)
    for index, row in enumerate(draft.ingredients, 1):
        product = products.get(row.product_id)
        if product is None or not done_flag(product['active']):
            raise HTTPException(422, f'Ingredient {index}: select an available, active product.')
        if (positive_id(product.get('qu_id_stock')) != row.unit_id
                or not nonblank(units.get(row.unit_id, {}).get('name'))):
            raise HTTPException(422, f'Ingredient {index}: select the product again to confirm its stock unit.')
        if done_flag(product['no_own_stock']) or done_flag(product['enable_tare_weight_handling']):
            raise HTTPException(422, f'Ingredient {index}: this product requires special quantity handling in Grocy.')
        await measurements.verify(row)


def position_matches(record, row, recipe_id):
    return (positive_id(record.get('recipe_id')) == recipe_id
            and positive_id(record.get('product_id')) == row.product_id
            and positive_id(record.get('qu_id')) == row.preferred_unit
            and Decimal(str(record['amount'])) == Decimal(str(row.amount))
            and record.get('only_check_single_unit_in_stock') in (0, '0')
            and not record.get('variable_amount')
            and (not row.measurement or normal_quantity_settings(record))
            and (record.get('note') or '') == row.note)


async def verify(client, op):
    """Validate the header and entire acknowledged set, including duplicate rows."""
    recipe = await client.get(f'objects/recipes/{op.recipe_id}')
    if not (isinstance(recipe, dict) and positive_id(recipe.get('id')) == op.recipe_id
            and recipe.get('type') == 'normal' and recipe.get('name') == op.draft.name
            and float(recipe['base_servings']) == op.draft.base_servings
            and (InstructionText.from_description(recipe.get('description')) or '') == op.draft.instructions):
        return False
    records = await client.get('objects/recipes_pos', params=[('query[]', f'recipe_id={op.recipe_id}')])
    if not isinstance(records, list) or len(records) != len(op.position_ids):
        return False
    positions = indexed_records(records)
    return (set(positions) == set(op.position_ids) and len(positions) == len(op.position_ids)
            and all(position_matches(positions[key], row, op.recipe_id)
                    for key, row in zip(op.position_ids, op.draft.ingredients)))


READ_ERRORS = (GrocyUnavailable, InvalidOperation, ValueError, TypeError, KeyError, AttributeError, OverflowError)


def stale_measurement(op):
    op.stale = True
    message = ('The measurement changed before saving. Review the ingredient again.' if op.recipe_id is None else
               'The measurement changed after part of the recipe was saved. Compare the saved positions and finish in the recipe editor.')
    return op.status('stale', message)


async def inspect_creation(client, op, *, look_for_receipt=False):
    if op.stale:
        return stale_measurement(op)
    if op.unacknowledged:
        result = op.status('uncertain', 'Grocy may have saved the last item without returning its ID. Check saved steps and compare the records in Grocy. Sending the item again could create a duplicate.')
        if look_for_receipt:
            # Matching content is evidence for the household to compare. Neither
            # recipe names nor identical positions identify a particular POST.
            try:
                if op.recipe_id is None:
                    records = await client.get('objects/recipes', params=[('query[]', 'type=normal')])
                    result.possible_recipe_ids = [rid for rid, record in indexed_records(records).items()
                                                  if record.get('type') == 'normal' and record.get('name') == op.draft.name]
                elif len(op.position_ids) < len(op.draft.ingredients):
                    records = await client.get('objects/recipes_pos', params=[('query[]', f'recipe_id={op.recipe_id}')])
                    row = op.draft.ingredients[len(op.position_ids)]
                    result.possible_position_ids = [rid for rid, record in indexed_records(records).items()
                                                    if rid not in op.position_ids and position_matches(record, row, op.recipe_id)]
                result.message = 'Grocy was checked. Compare matching records with your draft and finish any missing steps in Grocy. A missing match does not establish that the original request failed.'
            except READ_ERRORS:
                result.message = 'The last write is uncertain and the comparison read failed. Check saved steps again.'
        return result
    if op.recipe_id is None:
        return op.status('ready', 'Grocy has not received a recipe write for this draft.', True)
    try:
        matches = await verify(client, op)
    except READ_ERRORS:
        return op.status('partial', 'Grocy returned creation IDs. Check again to verify the saved records.')
    if not matches:
        return op.status('partial', 'The recipe in Grocy differs from the saved steps. Compare it with your draft before finishing it in Grocy.')
    if len(op.position_ids) == len(op.draft.ingredients):
        op.finished = True
        return op.status('complete', 'Recipe and all ingredients verified.' if op.draft.ingredients else 'Recipe verified. No ingredients were added.')
    if look_for_receipt and any(row.measurement for row in op.draft.ingredients):
        try:
            await check_products(client, op.draft)
        except HTTPException:
            return stale_measurement(op)
        except READ_ERRORS:
            return op.status('partial', 'The saved IDs are verified. Check the measurements again before continuing.')
    return op.status('partial', 'Saved steps verified. Continue to add only the remaining ingredients.', True)


async def create_object(client, op, entity, payload):
    op.unacknowledged = True
    response = await client.post(f'objects/{entity}', payload)
    identifier = positive_id(response.get('created_object_id')) if isinstance(response, dict) else None
    if identifier is None:
        raise ValueError('Missing creation ID')
    op.unacknowledged = False
    return identifier


async def save_creation(client, op, resume):
    async with op.lock:
        current = await inspect_creation(client, op)
        if not current.can_continue or op.finished or (op.started and not resume):
            return current
        try:
            await check_products(client, op.draft)
        except HTTPException:
            if not any(row.measurement for row in op.draft.ingredients):
                raise
            return stale_measurement(op)
        op.started = True
        try:
            if op.recipe_id is None:
                op.recipe_id = await create_object(client, op, 'recipes', {
                    'type': 'normal', 'name': op.draft.name, 'base_servings': op.draft.base_servings,
                    'desired_servings': op.draft.base_servings, 'description': description(op.draft.instructions),
                })
                if not await verify(client, op):
                    return op.status('partial', 'The new recipe header could not be verified. Check its current contents.')
            # On continuation inspect_creation has already verified the whole prefix.
            # Read each new row by ID, then compare the complete collection at the end.
            while len(op.position_ids) < len(op.draft.ingredients):
                row = op.draft.ingredients[len(op.position_ids)]
                if row.measurement:
                    await check_products(client, op.draft.model_copy(update={'ingredients': [row]}))
                identifier = await create_object(client, op, 'recipes_pos', {
                    'recipe_id': op.recipe_id, 'product_id': row.product_id, 'amount': row.amount,
                    'qu_id': row.preferred_unit, 'note': row.note, 'only_check_single_unit_in_stock': 0,
                })
                op.position_ids.append(identifier)
                record = await client.get(f'objects/recipes_pos/{identifier}')
                if positive_id(record.get('id')) != identifier or not position_matches(record, row, op.recipe_id):
                    return op.status('partial', 'The saved ingredient could not be verified. Check its current contents.')
        except HTTPException:
            return stale_measurement(op)
        except READ_ERRORS:
            if op.unacknowledged:
                return await inspect_creation(client, op)
            return op.status('partial', 'Grocy returned creation IDs. Check the saved steps before continuing.')
        return await inspect_creation(client, op)
