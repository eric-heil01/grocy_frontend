"""Meal rules. All persistence remains in Grocy via the generic object API."""
from datetime import timedelta
from fastapi import HTTPException
from app.calendar_config import dinner_configuration, dinner_section
from app.dashboard import meals, rows
from app.meal_models import MealWeek, RecipeOption
from app.recipe_library import is_normal_recipe, positive_id


class MealService:
    def __init__(self, client):
        self.client = client

    async def section(self):
        try:
            return dinner_section(await self.client.get('objects/meal_plan_sections'), dinner_configuration())
        except ValueError:
            raise HTTPException(503, 'Dinner section is unavailable. Check dinner configuration.') from None

    async def recipes(self, query=''):
        # Keep the planner's strict validation and upstream ordering.
        result = []
        for record in rows(await self.client.get('objects/recipes')):
            if not is_normal_recipe(record):
                continue
            option = RecipeOption(id=int(record['id']), name=record['name'], base_servings=record.get('base_servings'))
            if query.casefold() in option.name.casefold():
                result.append(option)
        return result

    async def require_recipe(self, recipe_id):
        if not any(r.id == recipe_id for r in await self.recipes()):
            raise HTTPException(422, 'Select an existing normal recipe.')

    async def week(self, start, today, timezone):
        section = await self.section()
        plan = await self.client.get('objects/meal_plan', params=[('query[]', f'day>={start}'),
                                     ('query[]', f'day<={start + timedelta(days=6)}')])
        recipes = await self.client.get('objects/recipes')
        products = await self.client.get('objects/products')
        return MealWeek(today=today, timezone=timezone, start=start,
                        days=meals(plan, recipes, products, [{'id': section}], start, section))

    async def entry(self, entry_id):
        section = await self.section()
        entry = await self.client.get(f'objects/meal_plan/{entry_id}')
        if not isinstance(entry, dict) or int(entry['id']) != entry_id:
            raise ValueError('Invalid meal entry')
        if int(entry['section_id']) != section:
            raise HTTPException(404, 'This entry does not belong to dinner.')
        return entry

    async def add(self, entry):
        section = await self.section()
        if entry.type == 'recipe':
            await self.require_recipe(entry.recipe_id)
        # Grocy's native planner posts exactly day, type, section_id and the type's own
        # fields (v4.5.0 public/viewjs/mealplan.js). A note never touches recipes or stock.
        await self.client.post('objects/meal_plan', dict(entry.grocy_fields(), type=entry.type, section_id=section))

    async def update(self, entry_id, changes):
        entry = await self.entry(entry_id)
        if entry['type'] == 'recipe':
            if changes.note_changes:
                raise HTTPException(422, 'This dinner uses a recipe. Edit its date, recipe or servings instead of note text.')
            recipe_id = changes.recipe_id if changes.recipe_id is not None else positive_id(entry.get('recipe_id'))
            await self.require_recipe(recipe_id)
        elif entry['type'] == 'note':
            if changes.recipe_changes:
                raise HTTPException(422, 'This dinner is a note. Edit its text or date instead of recipe fields.')
        else:
            raise HTTPException(422, 'Only recipe and note entries can be edited here.')
        await self.client.put(f'objects/meal_plan/{entry_id}', changes.model_dump(mode='json', exclude_unset=True))

    async def remove(self, entry_id):
        await self.entry(entry_id)
        await self.client.delete(f'objects/meal_plan/{entry_id}')
