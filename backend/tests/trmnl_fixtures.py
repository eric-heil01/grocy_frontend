"""Synthetic TRMNL preview fixtures, produced by the real Phase 8A1 projector.

Every fixture is generated from a fictional Dashboard by app.trmnl_projection, so
the Liquid template is always previewed against the actual contract. Run from
`backend` to regenerate trmnl/fixtures/*.json and trmnl/.trmnlp.yml:

    .venv/Scripts/python tests/trmnl_fixtures.py

test_trmnl_fixtures.py fails when the committed files drift from this output.
No network, credentials or household data are involved.
"""
import asyncio
import json
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

BACKEND = Path(__file__).resolve().parents[1]
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.dashboard import build_dashboard  # noqa: E402
from app.grocy_client import GrocyUnavailable  # noqa: E402
from app.models import Dashboard, Inventory, LowStockItem, Meal, MealDay, ShoppingItem, ShoppingList  # noqa: E402
from app.trmnl_projection import project_trmnl, serialize_trmnl_projection  # noqa: E402

TRMNL_DIR = BACKEND.parent / "trmnl"
FIXTURE_DIR = TRMNL_DIR / "fixtures"
TRMNLP_CONFIG = TRMNL_DIR / ".trmnlp.yml"
TIMEZONE = "America/Denver"
TODAY = date(2026, 11, 15)  # a Sunday
NOW = datetime(2026, 11, 15, 18, 30, 5, tzinfo=ZoneInfo(TIMEZONE))


def recipe(name, identifier=1):
    return Meal(id=identifier, name=name, recipe_id=identifier, type="recipe")


def product(name, identifier=1):
    return Meal(id=identifier, name=name, type="product")


def note(text, identifier=1):
    return Meal(id=identifier, name=text, type="note")


def dashboard(plans=None, done=None, low=None, shopping=None, inventory=None, meals_available=True):
    plans = plans or {}
    days = [MealDay(date=TODAY + timedelta(days=i), available=meals_available,
                    planned=bool(plans.get(i)) if meals_available else None, meals=plans.get(i, []))
            for i in range(7)]
    items = [ShoppingItem(id=i + 1, name=f"Item {i + 1}", note="private note", done=flag)
             for i, flag in enumerate(done or [])]
    shopping = shopping or ShoppingList(available=True, id=2, name="Weekly shop", items=items,
                                        remaining_items=sum(not i.done for i in items), total_items=len(items))
    inventory = inventory or Inventory(available=True, low_stock=[
        LowStockItem(id=100 + i, name=name, amount_missing=1) for i, name in enumerate(low or [])])
    return Dashboard(today=TODAY, timezone=TIMEZONE, dinner_tonight=days[0], shopping_list=shopping,
                     upcoming_meals=days, inventory=inventory, notices=[])


def unavailable_dashboard():
    class DownGrocy:
        async def get(self, path, params=None):
            raise GrocyUnavailable()
    return asyncio.run(build_dashboard(DownGrocy(), TODAY, TIMEZONE))


def scenarios():
    # Every scenario renders with notes hidden (the default) except `dinner_notes_shown`,
    # which previews the Phase 9C opt-in with fictional note text.
    return {
        "normal": dashboard(
            plans={0: [recipe("Turkey chili"), recipe("Cornbread")], 1: [recipe("Sheet-pan gnocchi")],
                   3: [recipe("Mushroom risotto"), recipe("Garden salad")]},
            done=[False, False, False, True, True, True, True],
            low=["Coffee beans", "Basmati rice", "Olive oil"]),
        "empty": dashboard(plans={}, done=[], low=[]),
        "multiple_dinners": dashboard(
            plans={0: [recipe("Roast chicken"), product("Dinner rolls"), note("Ask Sam about the gate code"),
                       recipe("Green beans"), recipe("Apple crumble")],
                   1: [recipe("Pho"), recipe("Spring rolls"), recipe("Mango sticky rice")],
                   2: [note("Out with friends")],
                   3: [recipe("Tacos"), recipe("Elote")]},
            done=[True, True, True, True],
            low=["Eggs"]),
        "unavailable": unavailable_dashboard(),
        "partial": dashboard(
            plans={0: [recipe("Lentil soup")], 2: [recipe("Pizza night")]},
            shopping=ShoppingList(id=2), inventory=Inventory()),
        "long_names": dashboard(
            plans={0: [recipe("Slow-roasted Moroccan lamb shoulder with apricot couscous"),
                       recipe('<b>Mac & "Cheese"</b> <script>'),
                       recipe("WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW")],
                   1: [recipe("Käsespätzle mit Röstzwiebeln und Bergkäse aus dem Allgäu"),
                       recipe("Crème brûlée with salted caramel and shortbread")],
                   2: [recipe("MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM"), recipe("Second very long dinner name here")],
                   3: [recipe("Thai green curry with jasmine rice & crispy shallots")]},
            done=[False] * 128 + [True] * 117,
            low=["Extra-virgin cold-pressed olive oil from Crete", "Organic unsweetened oat milk barista edition",
                 "Sriracha"] + [f"Product {i}" for i in range(54)]),
        "dinner_notes_shown": dashboard(
            plans={0: [note("Dinner at Amilias"), recipe("Garden salad")],
                   1: [note('<b>Pizza</b> & "movie" <script>')],
                   2: [note("Leftovers from the weekend, then early night"), note("Takeout")],
                   3: [recipe("Tacos")]},
            done=[False, True],
            low=["Eggs"]),
    }


OPT_IN_SCENARIOS = {"dinner_notes_shown"}


def fixture_text(dashboard_value, include_dinner_notes=False):
    payload = json.loads(serialize_trmnl_projection(project_trmnl(dashboard_value, NOW, include_dinner_notes=include_dinner_notes)))
    return json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def trmnlp_config_text(normal_payload):
    variables = json.dumps(json.loads(normal_payload), ensure_ascii=False, sort_keys=True)
    return (
        "# Local trmnlp preview configuration. Not uploaded to TRMNL; contains no credentials.\n"
        "# GENERATED by backend/tests/trmnl_fixtures.py - edit that file, not this one.\n"
        "---\n"
        "watch:\n"
        "  - .trmnlp.yml\n"
        "  - src\n"
        "\n"
        "custom_fields: {}\n"
        "\n"
        f"time_zone: {TIMEZONE}\n"
        "\n"
        "# Accepted lint findings (each is about publishing a public recipe or mashups):\n"
        "#   webhook_url_shown     - private plugin; TRMNL shows its own webhook URL, none is stored here.\n"
        "#   author_contact_method - private plugin, not a published recipe; no author contact is added.\n"
        "#   layouts_have_content  - Phase 8A2 ships the full view only; mashup views are a later decision.\n"
        "ignored_lint_rules:\n"
        "  - webhook_url_shown\n"
        "  - author_contact_method\n"
        "  - layouts_have_content\n"
        "\n"
        "# Merge variables for `trmnlp serve`: the synthetic `normal` fixture (JSON is valid YAML).\n"
        "# Other scenarios are rendered by tests/plugin_spec.rb with `trmnlp test`.\n"
        f"variables: {variables}\n"
    )


def expected_files():
    files = {FIXTURE_DIR / f"{name}.json": fixture_text(value, name in OPT_IN_SCENARIOS) for name, value in scenarios().items()}
    files[TRMNLP_CONFIG] = trmnlp_config_text(files[FIXTURE_DIR / "normal.json"])
    return files


def write_all():
    FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
    for path, text in expected_files().items():
        path.write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {path.relative_to(BACKEND.parent)}")


if __name__ == "__main__":
    write_all()
