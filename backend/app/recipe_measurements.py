"""Verified preferred units for normal Grocy 4.5.0 recipe positions."""
from fastapi import HTTPException

from app.measurements import MeasurementService, decimal_number, wire_decimal
from app.grocy_client import GrocyUnavailable


def normal_quantity_settings(row, *, require_flags=True):
    default = None if require_flags else 0
    return (row.get('only_check_single_unit_in_stock') in (0, '0')
            and all(row.get(key, default) in (0, '0') for key in ('round_up', 'not_check_stock_fulfillment'))
            and not row.get('variable_amount') and row.get('price_factor', 1) in (1, '1', '1.0'))


class RecipeMeasurements:
    """Read a product's direct relationships once within one recipe snapshot."""

    def __init__(self, client, products):
        self.service = MeasurementService(client)
        self.products = products
        self.parents = {str(p.get('parent_product_id')) for p in products.values()}
        self.catalogs = {}

    async def option(self, pid, uid):
        product = self.products.get(pid)
        if (not product or not uid or str(uid) == str(product.get('qu_id_stock'))
                or str(pid) in self.parents):
            return None
        if pid not in self.catalogs:
            try:
                self.catalogs[pid] = await self.service.for_product(product)
            except (GrocyUnavailable, HTTPException, TypeError, KeyError, ValueError):
                self.catalogs[pid] = None
        catalog = self.catalogs[pid]
        return next((o for o in catalog.options if o.unit_id == uid), None) if catalog else None

    async def verify(self, row):
        if row.measurement is None:
            return
        product = self.products.get(row.product_id, {})
        option = await self.option(row.product_id, row.preferred_unit)
        if option is None or str(product.get('qu_id_stock')) != str(row.unit_id):
            raise HTTPException(409, {'code': 'stale', 'message': 'The recipe measurement is unavailable. Review the ingredient again.'})
        row.measurement.verify_amount(option, row.amount)
        option.from_stock(row.amount)  # The preferred quantity must survive reopening the recipe.

    async def position(self, row, projection):
        if (row.get('only_check_single_unit_in_stock') not in (0, '0') or projection.variable_amount
                or projection.unit_id is None):
            return None
        option = await self.option(projection.product_id, projection.preferred_unit_id)
        if option:
            try:
                canonical = wire_decimal(decimal_number(row['amount']), option.decimal_places)
            except (HTTPException, KeyError, ValueError):
                return None
            projection.conversion_fingerprint = option.fingerprint
            try:
                projection.display_amount = format(option.from_stock(canonical), 'f')
            except HTTPException:
                pass  # Normal positions still have an exact canonical amount.
        return option
