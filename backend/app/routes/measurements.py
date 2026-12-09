from typing import Annotated
from fastapi import APIRouter, Query, Request
from app.routes.groceries import Client, PositivePath
from app.measurements import (
    MeasurementCatalog,
    MeasurementCreate,
    MeasurementPreview,
    MeasurementService,
    MeasurementUnit,
    PRESETS,
    ProductMeasurements,
    StandardFactor,
)
from app.reviewed_measurement import ReviewedMeasurement

router = APIRouter(prefix="/api/measurements", tags=["Measurements"])
PositiveQuery = Annotated[int, Query(gt=0)]


@router.get("", response_model=MeasurementCatalog)
async def catalog(client: Client):
    return MeasurementCatalog(units=await MeasurementService(client).units(), presets=list(PRESETS.values()))


@router.post("", response_model=MeasurementUnit, status_code=201)
async def create(entry: MeasurementCreate, client: Client, request: Request):
    async with request.app.state.measurement_lock:
        return await MeasurementService(client).create(entry)


@router.get("/standard", response_model=StandardFactor)
async def standard(from_unit_id: PositiveQuery, to_unit_id: PositiveQuery, client: Client):
    return StandardFactor(factor=await MeasurementService(client).standard(from_unit_id, to_unit_id))


@router.get("/products/{product_id}", response_model=ProductMeasurements)
async def product_measurements(product_id: PositivePath, client: Client):
    service = MeasurementService(client)
    return await service.for_product(await service.raw_product(product_id))


@router.post("/products/{product_id}/preview", response_model=MeasurementPreview)
async def preview(product_id: PositivePath, entry: ReviewedMeasurement, client: Client):
    service = MeasurementService(client)
    available = await service.for_product(await service.raw_product(product_id))
    option = available.resolve(entry.unit_id, entry.fingerprint)
    return MeasurementPreview(
        stock_amount=format(option.to_stock(entry.amount), "f"),
        stock_unit_id=available.stock_unit_id,
        unit_id=option.unit_id,
        fingerprint=option.fingerprint,
    )
