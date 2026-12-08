from fastapi import APIRouter, Request
from app.routes.groceries import Client, PositivePath
from app.measurements import MeasurementCatalog, MeasurementCreate, MeasurementService, MeasurementUnit, PRESETS

router = APIRouter(prefix="/api/measurements", tags=["Measurements"])


@router.get("", response_model=MeasurementCatalog)
async def catalog(client: Client):
    return MeasurementCatalog(units=await MeasurementService(client).units(), presets=list(PRESETS.values()))


@router.post("", response_model=MeasurementUnit, status_code=201)
async def create(entry: MeasurementCreate, client: Client, request: Request):
    async with request.app.state.measurement_lock:
        return await MeasurementService(client).create(entry)
