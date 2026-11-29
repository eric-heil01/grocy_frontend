"""Reviewed changes to individual Grocy objects. A ticket never replays an attempted step."""
import asyncio
from copy import deepcopy
from dataclasses import dataclass, field
import hashlib
import json
import re
import secrets
import time
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.recipe_creation import Amount, Identifier, NewIngredient, READ_ERRORS, description, literal_field
from app.recipe_library import InstructionText, ingredient, positive_id, recipe_summary
from app.recipe_models import RecipeDetail, RecipeIngredient


class RowChange(NewIngredient):
    id: Identifier | None = None


class EditInput(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    version: str = Field(pattern=r'^[a-f0-9]{64}$')
    name: str | None = Field(None, min_length=1, max_length=200, pattern=r'^[^<>\x00-\x1f]+$')
    base_servings: Amount | None = None
    instructions: str | None = Field(None, max_length=20000, pattern=r'^[^\x00]*$')
    rows: list[RowChange] = Field(default_factory=list, max_length=100)
    removed: list[Identifier] = Field(default_factory=list, max_length=100)
    notes: dict[int, str] = Field(default_factory=dict, max_length=100)

    @field_validator('instructions')
    @classmethod
    def normalize_lines(cls, value):
        return '\n'.join(line.strip() for line in value.splitlines()) if value is not None else None

    @field_validator('name')
    @classmethod
    def safe_name(cls, v):
        return literal_field(v) if v is not None else v

    @field_validator('notes')
    @classmethod
    def safe_notes(cls, values):
        for v in values.values():
            if len(v) > 2000 or re.search(r'[<>\x00]', v):
                raise ValueError('Unsupported note')
            literal_field(v)
        return values


class EditableIngredient(RecipeIngredient):
    editable_quantity: bool
    removable: bool


class EditView(RecipeDetail):
    version: str
    editable_instructions: bool
    includes_recipes: bool
    ingredients: list[EditableIngredient]


class EditStatus(BaseModel):
    ticket: str
    state: Literal['review', 'complete', 'partial', 'uncertain', 'stale']
    changes: list[str]
    verified: int
    can_confirm: bool
    message: str


def reject(message, status=422):
    raise HTTPException(status, message)


def index(records, parent=None):
    if not isinstance(records, list):
        raise ValueError('Invalid collection')
    result = {}
    for row in records:
        rid = positive_id(row.get('id')) if isinstance(row, dict) else None
        if not rid or rid in result or (parent and positive_id(row.get('recipe_id')) != parent):
            raise ValueError('Ambiguous record identity')
        result[rid] = row
    return result


async def snapshot(client, rid):
    header = await client.get(f'objects/recipes/{rid}')
    if not isinstance(header, dict) or positive_id(header.get('id')) != rid:
        raise ValueError('Unexpected record')
    if header.get('type') != 'normal':
        reject('Only household recipes can be edited.', 404)
    query = [('query[]', f'recipe_id={rid}')]
    positions = index(await client.get('objects/recipes_pos', params=query), rid)
    nesting = index(await client.get('objects/recipes_nestings', params=query), rid)
    return {'header': header, 'positions': positions, 'nesting': nesting}


def fingerprint(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def plain(raw):
    if raw is None:
        return True
    if not isinstance(raw, str):
        return False
    text = InstructionText.from_description(raw) or ''
    # Only literal text or the exact small paragraph/line-break format we author.
    return raw == text or raw.replace('<br />', '<br>').replace('<br/>', '<br>') == description(text).replace('&amp;', '&')


async def catalog(client):
    return index(await client.get('objects/products')), index(await client.get('objects/quantity_units'))


def supported(product, units, unit):
    return (product.get('active') in (1, '1') and product.get('no_own_stock') in (0, '0')
            and product.get('enable_tare_weight_handling') in (0, '0')
            and unit == positive_id(product.get('qu_id_stock')) and bool(units.get(unit, {}).get('name')))


def flags(row, products, units):
    product = products.get(positive_id(row.get('product_id')), {})
    basic = (supported(product, units, positive_id(row.get('qu_id')))
             and row.get('only_check_single_unit_in_stock') in (0, '0')
             and all(row.get(k, 0) in (0, '0') for k in ('round_up', 'not_check_stock_fulfillment'))
             and not row.get('variable_amount') and row.get('price_factor', 1) in (1, '1', '1.0'))
    known = {'id', 'product_id', 'recipe_id', 'amount', 'qu_id', 'note', 'only_check_single_unit_in_stock',
             'round_up', 'not_check_stock_fulfillment', 'variable_amount', 'price_factor', 'row_created_timestamp',
             'ingredient_group', 'userfields'}
    basic = basic and not (row.keys() - known)
    removable = basic and not (row.get('ingredient_group') or row.get('userfields'))
    return basic, removable


async def view(client, rid):
    data = await snapshot(client, rid)
    products, units = await catalog(client)
    header = data['header']
    rows = []
    for row in data['positions'].values():
        basic, removable = flags(row, products, units)
        rows.append(EditableIngredient(**ingredient(row, products, units).model_dump(),
                                       editable_quantity=basic, removable=removable))
    summary = recipe_summary(header)
    if summary is None:
        raise ValueError('Unsupported recipe header')
    return EditView(**summary.model_dump(), instructions=InstructionText.from_description(header.get('description')),
                    ingredients=rows, editable_instructions=plain(header.get('description')),
                    includes_recipes=bool(data['nesting']), version=fingerprint(data))


@dataclass
class Step:
    method: str
    entity: str
    id: int | None
    fields: dict
    label: str


@dataclass
class Edit:
    rid: int
    before: dict
    steps: list[Step]
    ticket: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    count: int = 0
    pending: bool = False
    touched: float = field(default_factory=time.monotonic)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def status(self, state, message, confirm=False):
        return EditStatus(ticket=self.ticket, state=state, changes=[s.label for s in self.steps],
                          verified=self.count, can_confirm=confirm, message=message)


async def review(client, rid, entry, registry):
    data = await snapshot(client, rid)
    if entry.version != fingerprint(data):
        reject('This recipe changed. Review its current contents before editing again.', 409)
    products, units = await catalog(client)
    header, positions = data['header'], data['positions']
    summary = recipe_summary(header)
    if summary is None:
        reject('This recipe has an unreadable name. Check it in Grocy.', 409)
    steps, fields, labels = [], {}, []
    if entry.name is not None and entry.name != header['name']:
        fields['name'] = entry.name
        labels.append(f'Name: {entry.name}')
    if entry.base_servings is not None and entry.base_servings != summary.base_servings:
        fields['base_servings'] = entry.base_servings
        labels.append(f'Servings: {entry.base_servings:g}')
    if entry.instructions is not None:
        if not plain(header.get('description')):
            reject('This preparation has formatting. Change it in Grocy.')
        fields['description'] = description(entry.instructions)
        labels.append(f'Preparation: {entry.instructions or "(clear)"}')
    if fields:
        steps.append(Step('PUT', 'recipes', rid, fields, ' · '.join(labels)))
    targeted = entry.removed + list(entry.notes) + [r.id for r in entry.rows if r.id is not None]
    if len(set(targeted)) != len(targeted) or any(key not in positions for key in targeted):
        reject('An ingredient is missing, repeated or belongs to another recipe.')
    for item in entry.rows:
        old = positions.get(item.id, {})
        product = products.get(item.product_id, {})
        if not supported(product, units, item.unit_id) or (old and not flags(old, products, units)[0]):
            reject('This ingredient requires a current, supported stock unit. Review it in Grocy.')
        values = dict(product_id=item.product_id, qu_id=item.unit_id, amount=item.amount)
        if not old or 'note' in item.model_fields_set:
            values['note'] = item.note
        if old:
            values = {k: v for k, v in values.items() if not equal(k, old.get(k), v)}
        else:
            values.update(recipe_id=rid, only_check_single_unit_in_stock=0)
        if values:
            action = 'Add'
            if old:
                previous = products[positive_id(old['product_id'])]['name']
                action = f'Change {previous} (ingredient #{item.id}) to'
            label = f'{action} {product["name"]}: {item.amount:g} {units[item.unit_id]["name"]}'
            steps.append(Step('PUT' if old else 'POST', 'recipes_pos', item.id, values,
                              label + (f' · Note: {item.note or "(clear)"}' if 'note' in values else '')))
    for key, note in entry.notes.items():
        if note != (positions[key].get('note') or ''):
            steps.append(Step('PUT', 'recipes_pos', key, {'note': note}, f'Ingredient #{key} note: {note or "(clear)"}'))
    for key in entry.removed:
        row = positions[key]
        if not flags(row, products, units)[1]:
            reject('This ingredient has extra settings. Remove it in Grocy.')
        steps.append(Step('DELETE', 'recipes_pos', key, {}, f'Remove {products[positive_id(row["product_id"])]["name"]} (ingredient #{key})'))
    if not steps:
        reject('There are no changes to save.')
    op = Edit(rid, data, steps)
    for key, old in list(registry.items()):
        if not old.lock.locked() and time.monotonic() - old.touched > 86400:
            del registry[key]
    if len(registry) >= 256:
        reject('Too many open reviews. Try again later.', 503)
    registry[op.ticket] = op
    return op.status('review', 'Review these changes before saving.', True)


def equal(key, actual, value):
    if key in ('product_id', 'recipe_id', 'qu_id', 'base_servings', 'only_check_single_unit_in_stock', 'amount'):
        try:
            return float(actual) == value and not isinstance(actual, bool)
        except (ValueError, TypeError, OverflowError):
            return False
    if key == 'description':
        return plain(actual) and (actual or '').replace('<br />', '<br>').replace('<br/>', '<br>') == value.replace('&amp;', '&')
    return (actual or '') == value


def verified(op, current, step):
    if step.id is None:
        return False
    expected = deepcopy(op.before)
    table = expected['positions']
    if step.method == 'DELETE':
        del table[step.id]
    else:
        header = step.entity == 'recipes'
        actual = current['header'] if header else current['positions'].get(step.id)
        if not actual or any(not equal(k, actual.get(k), v) for k, v in step.fields.items()):
            return False
        if step.method == 'POST':
            if step.id in table:
                return False
            table[step.id] = actual
        else:
            target = expected['header'] if header else table[step.id]
            target.update({k:actual[k] for k in step.fields})
    return current == expected


async def progress(client, op, confirm):
    async with op.lock:
        if op.count == len(op.steps):
            return op.status('complete', 'All changes verified.')
        while True:
            try:
                now = await snapshot(client, op.rid)
                if op.pending:
                    if not verified(op, now, op.steps[op.count]):
                        return op.status('uncertain', 'The last change could not be identified with certainty. Compare the recipe in Grocy before making further changes.')
                    op.before, op.pending = now, False
                    op.count += 1
                elif now != op.before:
                    return op.status('partial' if op.count else 'stale', 'This recipe changed in Grocy. Compare it with your draft. Further writes are paused.')
                if op.count == len(op.steps):
                    return op.status('complete', 'All changes verified.')
                if not confirm:
                    return op.status('partial' if op.count else 'review', 'Review the remaining changes before continuing.', True)
                step = op.steps[op.count]
                if step.entity == 'recipes_pos' and (step.method != 'PUT' or step.fields.keys() != {'note'}):
                    products, units = await catalog(client)
                    old = now['positions'].get(step.id, {})
                    basic, removable = flags(old, products, units)
                    target = old | step.fields
                    if (step.method == 'DELETE' and not removable or step.method == 'PUT' and not basic
                            or not supported(products.get(positive_id(target.get('product_id')), {}), units, positive_id(target.get('qu_id')))):
                        return op.status('partial' if op.count else 'stale', 'An ingredient or its unit changed. Review it in Grocy.')
                op.pending = True
                path = f'objects/{step.entity}'
                if step.method == 'POST':
                    result = await client.post(path, step.fields)
                    step.id = positive_id(result.get('created_object_id'))
                elif step.method == 'DELETE':
                    await client.delete(f'{path}/{step.id}')
                else:
                    await client.put(f'{path}/{step.id}', step.fields)
            except (HTTPException, *READ_ERRORS):
                return op.status('uncertain' if op.pending else 'partial', 'Saving is paused. Check saved steps to read the current recipe.')
