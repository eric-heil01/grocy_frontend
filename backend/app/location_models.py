"""Validated public storage-location contracts; unrelated Grocy properties are never writable."""
from typing import Annotated
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator
from app.grocery_models import Identifier

LocationName = Annotated[str, Field(min_length=1, max_length=100)]
LocationDescription = Annotated[str, Field(max_length=500)]
LocationVersion = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class LocationDetails(BaseModel):
    id: Identifier
    name: str
    description: str | None
    is_freezer: bool
    active: bool
    version: str


class LocationFields(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("name", check_fields=False)
    @classmethod
    def plain_name(cls, value):
        if value is None:
            return value
        if not value.isprintable():
            raise ValueError("Use a plain storage location name.")
        return value

    @field_validator("description", check_fields=False)
    @classmethod
    def plain_description(cls, value):
        if value is None:
            return None
        value = value.replace("\r\n", "\n")
        if any((ord(c) < 32 and c != "\n") or ord(c) == 127 for c in value):
            raise ValueError("Use a plain storage location description.")
        return value or None


class LocationCreate(LocationFields):
    name: LocationName
    description: LocationDescription | None = None
    is_freezer: StrictBool = False


class LocationUpdate(LocationFields):
    expected_version: LocationVersion
    name: LocationName | None = None
    description: LocationDescription | None = None
    is_freezer: StrictBool | None = None

    @model_validator(mode="after")
    def changes_required(self):
        changes = self.model_fields_set - {"expected_version"}
        if not changes:
            raise ValueError("Supply at least one storage location change.")
        for field in changes - {"description"}:
            if getattr(self, field) is None:
                raise ValueError(f"Supply a non-null value for {field}.")
        return self
