"""Evidence accompanying a reviewed inventory or shopping quantity."""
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
        option = current.resolve(self.unit_id, self.fingerprint)
        if option.to_stock(self.amount) != Decimal(str(stock_amount)):
            raise HTTPException(409, {"code": "stale", "message": "The reviewed inventory quantity changed. Review the amount again."})
