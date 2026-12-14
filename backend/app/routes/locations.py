from fastapi import APIRouter, Request
from app.location_models import LocationCreate, LocationDetails, LocationUpdate
from app.locations import LocationService
from app.routes.groceries import Client, PositivePath

router = APIRouter(prefix="/api/locations", tags=["Locations"])


@router.get("", response_model=list[LocationDetails])
async def list_locations(client: Client):
    return await LocationService(client).list_locations()


@router.get("/{location_id}", response_model=LocationDetails)
async def detail(location_id: PositivePath, client: Client):
    return await LocationService(client).detail(location_id)


@router.post("", response_model=LocationDetails, status_code=201)
async def create(entry: LocationCreate, client: Client, request: Request):
    async with request.app.state.location_lock:
        return await LocationService(client).create(entry)


@router.patch("/{location_id}", response_model=LocationDetails)
async def update(location_id: PositivePath, changes: LocationUpdate, client: Client, request: Request):
    async with request.app.state.location_lock:
        return await LocationService(client).update(location_id, changes)
