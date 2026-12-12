"""Measurement evidence for recipe positions and individually reviewed stock or grocery writes."""
from decimal import Decimal
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field


class ReviewedMeasurement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    unit_id: Annotated[int, Field(gt=0, strict=True)]
    amount: Annotated[str, Field(min_length=1, max_length=80)]
    fingerprint: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]

    async def verify(self, client, product, stock_unit_id, stock_amount, *, purchase):
        # The measurement catalog itself uses the grocery identifier model.
        from app.measurements import MeasurementService

        current = await MeasurementService(client).for_product(product)
        if current.stock_unit_id != stock_unit_id or (purchase and current.purchase_unit_id != self.unit_id):
            raise HTTPException(409, {"code": "stale", "message": "The product measurement changed. Review the amount again."})
        option = current.resolve(self.unit_id)
        self.verify_amount(option, stock_amount)

    def verify_amount(self, option, stock_amount):
        if option.fingerprint != self.fingerprint:
            raise HTTPException(409, {"code": "stale", "message": "The measurement relationship changed. Review the quantity again."})
        if option.to_stock(self.amount) != Decimal(str(stock_amount)):
            raise HTTPException(409, {"code": "stale", "message": "The reviewed inventory quantity changed. Review the amount again."})


class RecipeAssessmentReview(BaseModel):
    """Bind a single shopping or inventory change to the converted requirement reviewed."""
    model_config = ConfigDict(extra='forbid')
    recipe_id: Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]
    servings: Annotated[str, Field(max_length=80, pattern=r'^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$')] | None
    version: Annotated[str, Field(pattern=r'^[0-9a-f]{64}$')]
    stock_amount: Annotated[str, Field(min_length=1, max_length=80)]

    async def verify(self, client, product_id, unit_id, amount, *, shortage=None):
        from app.measurements import decimal_number, wire_decimal
        from app.recipe_requirements import assess

        assessment = await assess(client, self.recipe_id, self.servings)
        row = next((r for r in assessment.ingredients if r.product_id == product_id), None)
        if (not row or row.state == 'manual' or row.measurement_version != self.version
                or row.unit_id != unit_id or row.decimal_places is None
                or (shortage is not None and (row.state != 'missing' or row.shortage != shortage))):
            raise HTTPException(409, {'code': 'recipe_changed', 'message': 'Refresh the recipe assessment and review the quantity again.'})
        try:
            entered = wire_decimal(decimal_number(self.stock_amount), row.decimal_places)
        except ValueError:
            raise HTTPException(422, {'code': 'validation', 'message': 'Review the exact stock quantity.'}) from None
        if entered != Decimal(str(amount)):
            raise HTTPException(422, {'code': 'validation', 'message': 'Review the exact stock quantity.'})


class RecipeShortageReview(RecipeAssessmentReview):
    shortage: Annotated[str, Field(min_length=1, max_length=80)]
