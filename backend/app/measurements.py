"""Grocy quantity units and direct, product-scoped conversions.

One from_qu_id equals factor to_qu_id. A preset identifies a standard only
when explicitly chosen during creation and recorded in Grocy's description.
"""
import asyncio
import hashlib
import json
import unicodedata
from decimal import Decimal, InvalidOperation, localcontext
from fractions import Fraction
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.dashboard import done_flag, rows
from app.grocery_models import Identifier
from app.grocy_client import GrocyUnavailable


def fail(code, message, status=409):
    raise HTTPException(status, {"code": code, "message": message})


class MeasurementUnit(BaseModel):
    id: Identifier
    name: str
    name_plural: str
    active: bool


class Preset(BaseModel):
    key: str
    name: str
    name_plural: str
    group: str


# Positive factors in each dimension are expressed in eaches, grams or mL.
# US customary fluid measures use the exact international inch.
_STANDARDS = {
    "Count": [("Each", "Each", "1"), ("Dozen", "Dozens", "12")],
    "Packaging": [(n, p, None) for n, p in (
        ("Bag", "Bags"), ("Box", "Boxes"), ("Bottle", "Bottles"),
        ("Can", "Cans"), ("Package", "Packages"), ("Carton", "Cartons"))],
    "Weight": [("Gram", "Grams", "1"), ("Kilogram", "Kilograms", "1000"),
               ("Ounce", "Ounces", "28.349523125"), ("Pound", "Pounds", "453.59237")],
    "Volume": [("Milliliter", "Milliliters", "1"), ("Liter", "Liters", "1000"),
               ("US fluid ounce", "US fluid ounces", "29.5735295625"),
               ("US cup", "US cups", "236.5882365"), ("US pint", "US pints", "473.176473"),
               ("US quart", "US quarts", "946.352946"), ("US gallon", "US gallons", "3785.411784")],
    "Cooking": [("US teaspoon", "US teaspoons", "4.92892159375"),
                ("US tablespoon", "US tablespoons", "14.78676478125")],
}
PRESETS = {}
STANDARD_SIZES = {}
for group, definitions in _STANDARDS.items():
    for singular, plural, size in definitions:
        key = singular.lower().replace(" ", "-")
        PRESETS[key] = Preset(key=key, name=singular, name_plural=plural, group=group)
        if size:
            STANDARD_SIZES[key] = ("Volume" if group == "Cooking" else group, Fraction(size))


class MeasurementCatalog(BaseModel):
    units: list[MeasurementUnit]
    presets: list[Preset]


class MeasurementCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: Annotated[str, Field(min_length=1, max_length=100)]
    name_plural: Annotated[str, Field(min_length=1, max_length=100)]
    preset: str | None = None

    @field_validator("name", "name_plural")
    @classmethod
    def plain_text(cls, value):
        if not value.isprintable():
            raise ValueError("Use a plain measurement name.")
        return value

    @field_validator("preset")
    @classmethod
    def known_preset(cls, value):
        if value is not None and value not in PRESETS:
            raise ValueError("Choose a listed preset.")
        return value


def identifier(value):
    if isinstance(value, bool) or not str(value).isascii() or not str(value).isdigit() or int(value) < 1:
        raise ValueError("Invalid Grocy identifier")
    return int(value)


def unit_record(row):
    return MeasurementUnit(id=identifier(row["id"]), name=row["name"],
                           name_plural=row.get("name_plural") or row["name"],
                           active=done_flag(row.get("active", 1)))


def name_key(value):
    return "".join(c for c in unicodedata.normalize("NFKC", value).casefold() if c.isalnum())


def marker(key):
    return f"Pantrybox measurement standard v1 [{key}]"


def standard_ratio(source, target):
    standards = {marker(key): value for key, value in STANDARD_SIZES.items()}
    a, b = (standards.get(unit.get("description")) for unit in (source, target))
    return a[1] / b[1] if a and b and a[0] == b[0] else None


def decimal_number(value):
    if isinstance(value, bool) or len(str(value)) > 64:
        raise ValueError("Invalid quantity")
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        raise ValueError("Invalid quantity") from None
    if not number.is_finite() or not 0 < number <= 10**9 or abs(number.as_tuple().exponent) > 30:
        raise ValueError("Invalid quantity")
    return number


def wire_decimal(value, places=15):
    """Return an exact bounded decimal or reject. SQLite REAL has ~15 significant digits."""
    rational = Fraction(value)
    with localcontext() as context:
        context.prec = 60
        result = Decimal(rational.numerator) / Decimal(rational.denominator)
        compact = result.normalize()
    if (result <= 0 or result > 10**9 or Fraction(result) != rational
            or compact.as_tuple().exponent < -places or len(compact.as_tuple().digits) > 15
            or Decimal(str(float(result))) != result):
        fail("validation", "This quantity cannot be recorded exactly at the supported precision.", 422)
    return compact


class MeasurementOption(BaseModel):
    unit_id: int
    name: str
    fingerprint: str
    factor_numerator: str
    factor_denominator: str
    decimal_places: int

    @property
    def ratio(self):
        return Fraction(int(self.factor_numerator), int(self.factor_denominator))

    def _amount(self, value):
        try:
            return Fraction(decimal_number(value))
        except ValueError:
            fail("validation", "Enter a positive, finite quantity.", 422)

    def to_stock(self, value):
        return wire_decimal(self._amount(value) * self.ratio, self.decimal_places)

    def from_stock(self, value):
        return wire_decimal(self._amount(value) / self.ratio)


class ProductMeasurements(BaseModel):
    product_id: int
    stock_unit_id: int
    purchase_unit_id: int | None
    options: list[MeasurementOption]

    def resolve(self, unit_id, fingerprint=None):
        option = next((o for o in self.options if o.unit_id == unit_id), None)
        if option is None or (fingerprint is not None and option.fingerprint != fingerprint):
            fail("stale", "The measurement relationship changed or is unavailable. Review the quantity again.")
        return option


class MeasurementPreview(BaseModel):
    stock_amount: str
    stock_unit_id: int
    unit_id: int
    fingerprint: str


class StandardFactor(BaseModel):
    factor: str | None


def matches_real(stored, rational):
    # Grocy's SQLite-generated reciprocal may be serialized with 15 significant digits.
    # Compare transport forms of the exact reciprocal, never round a transaction to fit.
    expected = float(rational)
    return stored in (Decimal(str(expected)), Decimal(format(expected, ".15g")), Decimal(format(expected, ".16g")),
                      Decimal(format(expected, ".17g")))


def direct_ratio(direct, reverse, standard):
    forward, backward = (decimal_number(row["factor"]) for row in (direct, reverse))
    possible = [Fraction(forward), 1 / Fraction(backward)]
    # A native reciprocal like 0.0833333333333333 is evidence for 1/12.
    possible.sort(key=lambda f: len(str(f.numerator)) + len(str(f.denominator)))
    for candidate in ([standard] if standard is not None else possible):
        if matches_real(forward, candidate) and matches_real(backward, 1 / candidate):
            return candidate
    raise ValueError("Conflicting direct and reverse factors")


def option_for(product, source, stock, ratio, places, evidence):
    identity = [product["id"], product.get("qu_id_stock"), product.get("qu_id_purchase"),
                [source.get(k) for k in ("id", "name", "name_plural", "description", "active")],
                [stock.get(k) for k in ("id", "name", "name_plural", "description", "active")],
                places, str(ratio), evidence]
    fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True, default=str).encode()).hexdigest()
    return MeasurementOption(unit_id=identifier(source["id"]), name=source["name"], fingerprint=fingerprint,
                             factor_numerator=str(ratio.numerator), factor_denominator=str(ratio.denominator),
                             decimal_places=places)


def direct_option(product, source, stock, raw, effective, places):
    pid, uid, sid = (identifier(item["id"]) for item in (product, source, stock))
    applicable = [r for r in raw if (r["product_id"] is None or identifier(r["product_id"]) == pid)
                  and {identifier(r["from_qu_id"]), identifier(r["to_qu_id"])} == {uid, sid}]
    resolved = [r for r in effective if identifier(r["product_id"]) == pid
                and {identifier(r["from_qu_id"]), identifier(r["to_qu_id"])} == {uid, sid}]
    if not applicable and not resolved:
        return None
    standard = standard_ratio(source, stock)
    ratios = set()
    for scoped in (True, False):
        pair = [r for r in applicable if (r["product_id"] is not None) == scoped]
        if not pair:
            continue
        if not scoped and not standard:
            raise ValueError("Unclassified global relationship")
        by_from = {identifier(r["from_qu_id"]): r for r in pair}
        if len(pair) != 2 or by_from.keys() != {uid, sid}:
            raise ValueError("Ambiguous or incomplete relationship")
        ratio = direct_ratio(by_from[uid], by_from[sid], standard)
        if ratio == 1 and standard != 1:
            raise ValueError("Possibly implicit 1:1 conversion")
        ratios.add(ratio)
    if len(ratios) != 1 or len(resolved) != 2:
        raise ValueError("Unsupported effective conversion")
    ratio = ratios.pop()
    if {identifier(r["from_qu_id"]) for r in resolved} != {uid, sid}:
        raise ValueError("Missing effective direction")
    for r in resolved:
        first, last = identifier(r["from_qu_id"]), identifier(r["to_qu_id"])
        if r.get("path") != f"/{first}/{last}/" or not matches_real(decimal_number(r["factor"]), ratio if first == uid else 1 / ratio):
            raise ValueError("Effective conversion is indirect or inconsistent")
    # Resolved IDs can be regenerated cache IDs; raw definition IDs identify edits.
    evidence = sorted((str(r["product_id"]), identifier(r["id"]), identifier(r["from_qu_id"]), str(r["factor"])) for r in applicable)
    return option_for(product, source, stock, ratio, places, evidence)


class MeasurementService:
    def __init__(self, client):
        self.client = client

    async def units(self):
        return [unit_record(row) for row in rows(await self.client.get("objects/quantity_units"))]

    async def require_supported_version(self):
        info = await self.client.get("system/info")
        if not isinstance(info, dict) or (info.get("grocy_version") or {}).get("Version") != "4.5.0":
            fail("unsupported", "Alternative measurements require the reviewed Grocy version 4.5.0.")

    async def raw_product(self, product_id):
        product = await self.client.get(f"objects/products/{product_id}")
        if not isinstance(product, dict) or identifier(product["id"]) != product_id:
            raise ValueError("Unexpected product")
        return product

    async def standard(self, source_id, target_id):
        await self.require_supported_version()
        units = {identifier(r["id"]): r for r in rows(await self.client.get("objects/quantity_units"))}
        if not all(i in units and unit_record(units[i]).active for i in (source_id, target_id)):
            fail("validation", "Select an available measurement.", 422)
        ratio = standard_ratio(units[source_id], units[target_id])
        if ratio is not None:
            try:
                return format(wire_decimal(ratio), "f")
            except HTTPException:
                pass  # Native factor would require rounding in this direction.
        return None

    async def relationships(self, product):
        pid = identifier(product["id"])
        await self.require_supported_version()
        definitions, effective, settings = await asyncio.gather(
            self.client.get("objects/quantity_unit_conversions"),
            self.client.get("objects/quantity_unit_conversions_resolved", params={"query[]": f"product_id={pid}"}),
            self.client.get("user/settings"))
        places = str(settings.get("stock_decimal_places_amounts", ""))
        if not places.isascii() or not places.isdigit() or not 0 <= int(places) <= 15:
            fail("unsupported", "Grocy's stock quantity precision could not be verified.")
        return rows(definitions), rows(effective), int(places)

    async def for_product(self, product):
        pid, sid = identifier(product["id"]), identifier(product["qu_id_stock"])
        units = {identifier(r["id"]): r for r in rows(await self.client.get("objects/quantity_units"))}
        purchase = product.get("qu_id_purchase")
        result = ProductMeasurements(product_id=pid, stock_unit_id=sid,
                                     purchase_unit_id=identifier(purchase) if purchase is not None else None, options=[])
        stock = units.get(sid)
        if not stock or not unit_record(stock).active:
            return result
        result.options.append(option_for(product, stock, stock, Fraction(1), 15, []))
        if (product.get("active") not in (1, "1") or product.get("enable_tare_weight_handling") not in (0, "0")
                or product.get("no_own_stock") not in (0, "0") or product.get("parent_product_id") not in (None, "", 0, "0")):
            return result
        try:
            raw, effective, places = await self.relationships(product)
        except (GrocyUnavailable, HTTPException, KeyError, TypeError, ValueError):
            return result  # An unsupported installation retains stock-unit workflows.
        for uid, source in units.items():
            if uid != sid and unit_record(source).active:
                try:
                    option = direct_option(product, source, stock, raw, effective, places)
                except (ValueError, TypeError, KeyError):
                    continue
                if option:
                    result.options.append(option)
        return result

    async def purchase_factor(self, product, purchase_unit_id, entered_factor):
        sid = identifier(product["qu_id_stock"])
        units = {identifier(r["id"]): r for r in rows(await self.client.get("objects/quantity_units"))}
        if sid == purchase_unit_id or not all(i in units and unit_record(units[i]).active for i in (sid, purchase_unit_id)):
            fail("validation", "Choose two different available measurements.", 422)
        raw, effective, places = await self.relationships(product)
        source, stock = units[purchase_unit_id], units[sid]
        try:
            factor = wire_decimal(decimal_number(entered_factor))
            existing = direct_option(product, source, stock, raw, effective, places)
        except (ValueError, KeyError, TypeError):
            fail("unsupported", "The factor or the existing Grocy relationship cannot be verified.")
        standard = standard_ratio(source, stock)
        if (standard is not None and Fraction(factor) != standard) or (existing and Fraction(factor) != existing.ratio):
            fail("stale", "The entered quantity differs from the verified conversion.")
        if factor == 1 and standard != 1:
            fail("unsupported", "Grocy cannot distinguish this relationship from an automatic 1:1 conversion.")
        return factor, existing is None

    async def create(self, entry):
        names = {name_key(entry.name), name_key(entry.name_plural)}
        if "" in names:
            fail("validation", "Use a name containing letters or numbers.", 422)
        for unit in await self.units():
            if names.intersection({name_key(unit.name), name_key(unit.name_plural)}):
                raise HTTPException(409, {"code": "duplicate", "unit_id": unit.id,
                                          "message": "This measurement already exists. Review the existing unit."})
        payload = {"name": entry.name, "name_plural": entry.name_plural, "active": 1}
        if entry.preset:
            payload["description"] = marker(entry.preset)
        try:
            receipt = await self.client.post("objects/quantity_units", payload)
            created = identifier(receipt["created_object_id"])
            row = await self.client.get(f"objects/quantity_units/{created}")
            unit = unit_record(row)
            if (unit.id != created or not unit.active or unit.name != entry.name or unit.name_plural != entry.name_plural
                    or (entry.preset and row.get("description") != payload["description"])):
                raise ValueError("Unconfirmed measurement")
            return unit
        except (GrocyUnavailable, ValueError, TypeError, KeyError):
            fail("uncertain", "The measurement may have been saved. Refresh measurements and check the list.", 502)
