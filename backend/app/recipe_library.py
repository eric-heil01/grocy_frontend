"""Read normal Grocy recipes without invoking stock/fulfillment operations."""
import asyncio
import math
from html.parser import HTMLParser

from fastapi import HTTPException

from app.grocy_client import GrocyUnavailable
from app.meal_models import RecipeOption
from app.recipe_measurements import RecipeMeasurements
from app.recipe_models import MAX_RECIPE_ID, RecipeDetail, RecipeIngredient


def nonblank(value):
    if isinstance(value, str):
        return value.strip() or None
    return None


def positive_id(value):
    # Grocy returns SQLite identifiers as numbers or decimal strings.
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 19:
        value = int(value)
    return value if type(value) is int and 0 < value <= MAX_RECIPE_ID else None


def nonnegative_amount(value):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    try:
        amount = float(value)
    except (ValueError, OverflowError):
        return None
    return amount if math.isfinite(amount) and amount >= 0 else None


class InstructionText(HTMLParser):
    """Keep visible text and step boundaries from Grocy's rich-text description."""
    breaks = {'br', 'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'}

    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = []

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'template'):
            self.hidden.append(tag)
        elif not self.hidden and (tag == 'br' or (tag in self.breaks and self.parts and self.parts[-1] != '\n')):
            self.parts.append('\n')

    def handle_startendtag(self, tag, attrs):
        if tag == 'br':
            self.handle_starttag(tag, attrs)
        else:
            super().handle_startendtag(tag, attrs)

    def handle_endtag(self, tag):
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
        elif tag in self.breaks and tag != 'br' and self.parts and self.parts[-1] != '\n':
            self.parts.append('\n')

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)

    @classmethod
    def from_description(cls, value):
        if not nonblank(value):
            return None
        parser = cls()
        try:
            parser.feed(value)
            parser.close()
        except (AssertionError, ValueError):
            # Some Python versions reject malformed HTML declarations.
            return None
        lines = (line.strip() for line in ''.join(parser.parts).splitlines())
        return '\n'.join(lines).strip() or None


def is_normal_recipe(record):
    return record.get('type') == 'normal'


def recipe_summary(record):
    identifier = positive_id(record.get('id'))
    name = nonblank(record.get('name'))
    if not identifier or not name:
        return None
    servings = nonnegative_amount(record.get('base_servings'))
    if servings is None or not 0 < servings <= 1_000_000_000:
        servings = None
    return RecipeOption(id=identifier, name=name, base_servings=servings)


def indexed_records(records):
    return {identifier: row for row in records if (identifier := positive_id(row.get('id'))) is not None}


def ingredient(row, products, units):
    product_id = positive_id(row.get('product_id'))
    product = products.get(product_id, {})
    stock_unit = positive_id(product.get('qu_id_stock'))
    preferred_unit = positive_id(row.get('qu_id'))
    mode = row.get('only_check_single_unit_in_stock')
    # In normal mode the raw amount is in stock units, even with a different
    # preferred display unit. In single-unit mode Grocy stores the entered unit.
    unit = None
    if mode in (0, '0') or stock_unit == preferred_unit:
        unit = stock_unit
    elif mode in (1, '1'):
        unit = preferred_unit
    amount = nonnegative_amount(row.get('amount'))
    quantity_unit = units.get(unit, {})
    unit_name = nonblank(quantity_unit.get('name'))
    if unit_name and amount is not None and amount != 1:
        unit_name = nonblank(quantity_unit.get('name_plural')) or unit_name
    preferred_name = nonblank(units.get(preferred_unit, {}).get('name'))
    return RecipeIngredient(
        id=positive_id(row.get('id')), product_id=product_id, product_name=nonblank(product.get('name')),
        amount=amount, unit_id=unit if unit_name else None, unit_name=unit_name,
        preferred_unit_id=preferred_unit if preferred_name else None, preferred_unit_name=preferred_name,
        variable_amount=nonblank(row.get('variable_amount')), note=nonblank(row.get('note')),
    )


class RecipeLibrary:
    def __init__(self, client):
        self.client = client

    async def records(self, entity, params=None):
        try:
            data = await self.client.get(f'objects/{entity}', params=params)
        except GrocyUnavailable:
            # A missing collection is a compatibility/availability issue.
            raise HTTPException(502, 'Could not load recipe information from Grocy.') from None
        if not isinstance(data, list):
            raise ValueError('Expected a collection')
        records = [row for row in data if isinstance(row, dict)]
        if data and not records:
            raise ValueError('Expected object records')
        return records

    async def recipes(self, query=''):
        needle = query.strip().casefold()
        recipes = []
        for row in await self.records('recipes', [('query[]', 'type=normal')]):
            if is_normal_recipe(row):
                recipe = recipe_summary(row)
                if recipe and needle in recipe.name.casefold():
                    recipes.append(recipe)
        return recipes

    async def detail(self, recipe_id):
        record = await self.client.get(f'objects/recipes/{recipe_id}')
        if not isinstance(record, dict) or positive_id(record.get('id')) != recipe_id:
            raise ValueError('Unexpected recipe record')
        if not is_normal_recipe(record):
            raise HTTPException(404, 'This recipe is unavailable.')
        recipe = recipe_summary(record)
        if recipe is None:
            raise ValueError('Invalid recipe')
        query = [('query[]', f'recipe_id={recipe_id}')]
        positions, nestings = await asyncio.gather(self.records('recipes_pos', query), self.records('recipes_nestings', query))
        positions = [row for row in positions if positive_id(row.get('recipe_id')) == recipe_id]
        includes = any(positive_id(row.get('recipe_id')) == recipe_id for row in nestings)
        ingredients = []
        if positions:
            products, units = await asyncio.gather(self.records('products'), self.records('quantity_units'))
            product_index, unit_index = indexed_records(products), indexed_records(units)
            measurements = RecipeMeasurements(self.client, product_index)
            for row in positions:
                item = ingredient(row, product_index, unit_index)
                await measurements.position(row, item)
                ingredients.append(item)
        return RecipeDetail(**recipe.model_dump(), instructions=InstructionText.from_description(record.get('description')),
                            ingredients=ingredients, includes_recipes=includes)
