"""Read direct ingredient requirements in stock units, independent of desired_servings."""
import asyncio
from collections import defaultdict
from decimal import Decimal, InvalidOperation, localcontext
from fractions import Fraction
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel

from app.recipe_editing import catalog, fingerprint, flags, index, snapshot
from app.recipe_library import ingredient, nonblank, positive_id
from app.measurements import wire_decimal
from app.recipe_measurements import RecipeMeasurements
from app.recipe_models import RecipeIngredient


class SourcePosition(RecipeIngredient):
    scaled_stock_amount: str | None = None
    scaled_display_amount: str | None = None
    stored_amount: str | None
    ingredient_group: str | None


class Requirement(BaseModel):
    product_id: int | None
    product_name: str
    unit_id: int | None
    unit_name: str | None
    positions: list[SourcePosition]
    state: Literal['enough', 'missing', 'manual'] = 'manual'
    reason: str | None = None
    required: str | None = None
    stock: str | None = None
    shortage: str | None = None
    suggested_amount: float | None = None
    shopping_amount: str | None = None
    measurement_version: str | None = None
    decimal_places: int | None = None
    shopping_entries: int = 0


class IncludedRecipe(BaseModel):
    recipe_id: int | None
    name: str
    servings: str | None


class Assessment(BaseModel):
    recipe_id: int
    recipe_name: str
    base_servings: str | None
    requested_servings: str | None
    # True only when every direct ingredient could be compared with stock. Never true for
    # an ingredient-free recipe: having nothing to check is not the same as having enough.
    complete: bool
    # Genuinely has no direct ingredient positions and no included recipes (Phase 9B).
    # Unreadable, unsupported or unavailable ingredient data is reported per row instead.
    ingredient_free: bool = False
    ingredients: list[Requirement]
    included_recipes: list[IncludedRecipe]


def quantity(value):
    """Bound incoming magnitudes before constructing exact rational numbers."""
    if not isinstance(value, (str, int, float, Decimal)) or isinstance(value, bool) or len(str(value)) > 64:
        return None
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return None
    if not number.is_finite() or number < 0 or abs(number.as_tuple().exponent) > 40 or number.adjusted() > 40:
        return None
    return Fraction(number)


def display(value):
    if value is None:
        return None
    # Preserve recurring quantities as fractions. Quantity suggestions must fit
    # the existing numeric grocery input without changing this value.
    with localcontext() as ctx:
        ctx.prec = len(str(abs(value.numerator))) + value.denominator.bit_length() + 2
        decimal = Decimal(value.numerator) / Decimal(value.denominator)
        return format(decimal, 'f') if Fraction(decimal) == value else str(value)


def by_product(records, *, shopping=False):
    grouped = defaultdict(list)
    for row in index(records).values():
        pid = positive_id(row.get('product_id'))
        if shopping and row.get('product_id') in (None, ''):
            continue
        if not pid:
            raise ValueError('Unidentified product in quantity records')
        if shopping and row.get('done') in (1, '1'):
            continue
        grouped[pid].append(row)
    return grouped


def total(rows):
    amounts = [quantity(row.get('amount')) for row in rows]
    return None if None in amounts else sum(amounts, Fraction(0))


def manual_reason(rows, product, products, units, parent_ids, options):
    if not product or not nonblank(product.get('name')):
        return 'The product is unavailable.'
    if (positive_id(product.get('id')) in parent_ids or product.get('parent_product_id') not in (None, '', 0, '0')
            or product.get('not_check_stock_fulfillment_for_recipes') not in (0, '0')):
        return 'This product uses linked stock or special stock-check settings.'
    for row in rows:
        if row.get('variable_amount'):
            return 'This ingredient has a variable amount.'
        preferred = positive_id(row.get('qu_id'))
        verified = row['id'] in options
        if not preferred or (preferred != positive_id(product.get('qu_id_stock')) and not verified):
            return 'Its recipe measurement differs from the stock unit or is missing.'
        if (any(row.get(key) not in (0, '0') for key in ('only_check_single_unit_in_stock', 'round_up', 'not_check_stock_fulfillment'))
                or not flags(row, products, units, verified)[0]):
            return 'This ingredient uses special quantity or stock settings.'
        if quantity(row.get('amount')) is None:
            return 'The stored ingredient amount could not be read.'
    return None


async def assess(client, recipe_id, servings):
    data = await snapshot(client, recipe_id)
    header = data['header']
    name = nonblank(header.get('name'))
    if not name:
        raise ValueError('Missing recipe name')
    base = quantity(header.get('base_servings'))
    requested = base if servings is None else quantity(servings)
    if servings is not None and (not requested or requested > 10**9):
        raise HTTPException(422, 'Enter a positive serving count.')

    (products, units), batches, shopping, config = await asyncio.gather(
        catalog(client), client.get('objects/stock'), client.get('objects/shopping_list'), client.get('system/config'))
    stock = by_product(batches)
    pending = by_product(shopping, shopping=True)
    stock_flags = [config[k] for k in ('FEATURE_FLAG_STOCK', 'GROCY_FEATURE_FLAG_STOCK') if k in config]
    stock_enabled = bool(stock_flags) and all(flag in (1, '1') for flag in stock_flags)
    parent_ids = {positive_id(p.get('parent_product_id')) for p in products.values()}
    groups = defaultdict(list)
    for row in data['positions'].values():
        # Unidentified positions cannot be combined with one another.
        pid = positive_id(row.get('product_id'))
        groups[(pid, None if pid else row['id'])].append(row)

    included = []
    if data['nesting']:
        recipes = index(await client.get('objects/recipes', params=[('query[]', 'type=normal')]))
        for link in data['nesting'].values():
            child = positive_id(link.get('includes_recipe_id'))
            included.append(IncludedRecipe(recipe_id=child, name=nonblank(recipes.get(child, {}).get('name')) or 'Unavailable recipe',
                                           servings=str(link['servings']) if link.get('servings') is not None else None))

    measurements = RecipeMeasurements(client, products)
    results = []
    for (pid, _), rows in groups.items():
        product = products.get(pid, {})
        unit = positive_id(product.get('qu_id_stock'))
        sources, options = [], {}
        for row in rows:
            source = SourcePosition(**ingredient(row, products, units).model_dump(),
                                    stored_amount=str(row['amount']) if row.get('amount') is not None else None,
                                    ingredient_group=nonblank(row.get('ingredient_group')))
            option = await measurements.position(row, source)
            if option:
                options[row['id']] = option
                if requested and base:
                    scaled = quantity(row['amount']) * requested / base
                    try:
                        source.scaled_display_amount = format(wire_decimal(scaled / option.ratio), 'f')
                    except HTTPException:
                        pass  # Display the exact stock quantity when the preferred decimal recurs.
            sources.append(source)
        result = Requirement(product_id=pid, product_name=nonblank(product.get('name')) or f'Unavailable product ({pid or "unknown"})',
                             unit_id=unit, unit_name=nonblank(units.get(unit, {}).get('name')), positions=sources)
        results.append(result)
        entries = pending[pid]
        result.shopping_entries = len(entries)
        for entry in entries:
            preferred = positive_id(entry.get('qu_id'))
            if (entry.get('done') not in (0, '0') or not preferred or
                    (preferred != unit and not await measurements.option(pid, preferred))):
                break
        else:
            # Grocy shopping_list.amount is also already normalized.
            result.shopping_amount = display(total(entries))
        result.reason = manual_reason(rows, product, products, units, parent_ids, options)
        available = total(stock[pid])
        if not result.reason:
            if not base or not requested:
                result.reason = 'Base servings are missing or invalid.'
            elif included:
                result.reason = 'An included recipe may need the same stock. Check the combined amounts in Grocy.'
            elif not stock_enabled or available is None:
                result.reason = 'Current stock could not be verified.'
        if result.reason:
            continue
        required = total(rows) * requested / base
        missing = max(Fraction(0), required - available)
        result.required, result.stock, result.shortage = map(display, (required, available, missing))
        if options:
            result.decimal_places = min(option.decimal_places for option in options.values())
            try:
                wire_decimal(required, result.decimal_places)
            except HTTPException:
                result.reason = 'The scaled requirement exceeds the supported inventory precision.'
                result.required = result.shortage = None
                continue
            for row, source in zip(rows, sources):
                source.scaled_stock_amount = display(quantity(row['amount']) * requested / base)
            result.measurement_version = fingerprint([recipe_id, pid, unit, result.required,
                sorted((source.id, source.stored_amount, source.preferred_unit_id, source.conversion_fingerprint)
                       for source in sources)])
        result.state = 'missing' if missing else 'enough'
        if Fraction(1, 10**9) <= missing <= 10**9 and Fraction(str(float(missing))) == missing:
            try:
                if options:
                    wire_decimal(missing, result.decimal_places)
                result.suggested_amount = float(missing)
            except HTTPException:
                pass  # Preserve the exact shortage for individual review.

    ingredient_free = not data['positions'] and not data['nesting']
    return Assessment(recipe_id=recipe_id, recipe_name=name, base_servings=display(base), requested_servings=display(requested),
                      complete=bool(base and requested) and not included and not ingredient_free and all(r.state != 'manual' for r in results),
                      ingredient_free=ingredient_free, ingredients=results, included_recipes=included)
