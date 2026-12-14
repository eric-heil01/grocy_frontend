"""Grocy storage location management with duplicate checks, versioning, and read-back verification.

Location deletion is intentionally unavailable on Grocy v4.5.0: Grocy's
DELETE /api/objects/locations/{id} deletes rows unconditionally with no foreign
keys, delete triggers, or conditional preconditions, which can silently orphan
products, stock entries, transaction history, and userfields under concurrent
writes and hide affected records from Grocy's INNER JOIN views.
"""
from fastapi import HTTPException
from app.dashboard import done_flag, rows
from app.groceries import object_row
from app.grocy_client import GrocyUnavailable
from app.location_models import LocationDetails
from app.measurements import fail, identifier, name_key
from app.products import version


def location_record(row):
    row = object_row(row)
    name = row.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Invalid location name")
    raw_description = row.get("description")
    if raw_description is not None and not isinstance(raw_description, str):
        raise ValueError("Invalid location description")
    description = raw_description.strip() or None if raw_description is not None else None
    return LocationDetails(
        id=identifier(row["id"]),
        name=name,
        description=description,
        is_freezer=done_flag(row.get("is_freezer", 0)),
        active=done_flag(row.get("active", 1)),
        version=version(row),
    )


class LocationService:
    def __init__(self, client):
        self.client = client

    async def list_locations(self):
        locations = [location_record(row) for row in rows(await self.client.get("objects/locations"))]
        return sorted(locations, key=lambda loc: (loc.name.casefold(), loc.id))

    async def detail(self, location_id):
        row = object_row(await self.client.get(f"objects/locations/{location_id}"))
        record = location_record(row)
        if record.id != location_id:
            raise ValueError("Unexpected location identifier")
        return record

    async def _require_unique_name(self, name, *, excluding=None):
        key = name_key(name)
        if not key:
            fail("validation", "Use a storage location name containing letters or numbers.", 422)
        for existing in await self.list_locations():
            if existing.id == excluding:
                continue
            if name_key(existing.name) == key:
                raise HTTPException(
                    409,
                    {
                        "code": "duplicate",
                        "location_id": existing.id,
                        "message": "A storage location with this name already exists. Choose a different name.",
                    },
                )

    async def create(self, entry):
        await self._require_unique_name(entry.name)
        payload = {
            "name": entry.name,
            "is_freezer": 1 if entry.is_freezer else 0,
            "active": 1,
        }
        if entry.description is not None:
            payload["description"] = entry.description
        try:
            receipt = object_row(await self.client.post("objects/locations", payload))
            created_id = identifier(receipt["created_object_id"])
            saved = await self.detail(created_id)
            if (
                saved.id != created_id
                or saved.name != entry.name
                or saved.description != entry.description
                or saved.is_freezer != entry.is_freezer
                or not saved.active
            ):
                raise ValueError("Unconfirmed location creation")
            return saved
        except (GrocyUnavailable, ValueError, TypeError, KeyError):
            fail(
                "uncertain",
                "The storage location may have been saved. Refresh locations and check the list before trying again.",
                502,
            )

    async def update(self, location_id, changes):
        current = await self.detail(location_id)
        if current.version != changes.expected_version:
            fail(
                "stale",
                "This storage location changed since you opened it. Refresh locations and review the latest details before saving.",
            )
        fields = changes.model_fields_set - {"expected_version"}
        if "name" in fields:
            await self._require_unique_name(changes.name, excluding=location_id)
        payload = {}
        if "name" in fields:
            payload["name"] = changes.name
        if "description" in fields:
            payload["description"] = changes.description or ""
        if "is_freezer" in fields:
            payload["is_freezer"] = 1 if changes.is_freezer else 0

        expected_name = changes.name if "name" in fields else current.name
        expected_description = changes.description if "description" in fields else current.description
        expected_is_freezer = changes.is_freezer if "is_freezer" in fields else current.is_freezer
        expected_active = current.active

        try:
            await self.client.put(f"objects/locations/{location_id}", payload)
            saved = await self.detail(location_id)
            if (
                saved.id != location_id
                or saved.name != expected_name
                or saved.description != expected_description
                or saved.is_freezer != expected_is_freezer
                or saved.active != expected_active
            ):
                raise ValueError("Unconfirmed location update")
            return saved
        except (GrocyUnavailable, ValueError, TypeError, KeyError):
            fail(
                "uncertain",
                "The storage location change may have been saved. Refresh locations and check the details before trying again.",
                502,
            )
