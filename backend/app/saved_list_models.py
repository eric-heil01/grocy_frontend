"""Pydantic contracts and name normalization for shared household saved lists."""
from typing import Annotated, Literal
import unicodedata
from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_SAFE_INT = 9_007_199_254_740_991  # JavaScript Number.MAX_SAFE_INTEGER (2**53 - 1), fits SQLite INTEGER.
MAX_DASHBOARD_LISTS = 25

ListName = Annotated[str, Field(min_length=1, max_length=100)]
ProductId = Annotated[int, Field(gt=0, le=MAX_SAFE_INT, strict=True)]
Revision = Annotated[int, Field(gt=0, le=MAX_SAFE_INT, strict=True)]
ProductStatus = Literal["active", "inactive", "missing", "unavailable"]
StockStatus = Literal["in_stock", "running_low", "out_of_stock", "unavailable", "inactive", "missing"]


def normalize_list_name(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def validate_list_name(value: str) -> str:
    if not value.isprintable() or any(unicodedata.category(ch).startswith("C") for ch in value):
        raise ValueError("Use a plain saved-list name without control characters.")
    if not normalize_list_name(value):
        raise ValueError("Enter a saved-list name.")
    return value


class SavedListCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: ListName

    @field_validator("name")
    @classmethod
    def check_name(cls, value: str) -> str:
        return validate_list_name(value)


class SavedListRename(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: ListName
    expected_revision: Revision

    @field_validator("name")
    @classmethod
    def check_name(cls, value: str) -> str:
        return validate_list_name(value)


class SavedListProductAdd(BaseModel):
    model_config = ConfigDict(extra="forbid")
    grocy_product_id: ProductId


class SavedListReorder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product_ids: list[ProductId]
    expected_revision: Revision

    @field_validator("product_ids")
    @classmethod
    def unique_products(cls, value: list[int]) -> list[int]:
        if len(set(value)) != len(value):
            raise ValueError("Duplicate product IDs are not allowed.")
        return value


class SavedListSummary(BaseModel):
    id: str
    name: str
    revision: int
    product_ids: list[int]
    item_count: int
    created_at: str
    updated_at: str


class SavedListProduct(BaseModel):
    grocy_product_id: int
    display_position: int
    added_at: str
    status: ProductStatus
    name: str | None = None
    unit_id: int | None = None
    unit_name: str | None = None
    location_id: int | None = None
    location_name: str | None = None
    active: bool | None = None
    current_stock: float | None = None
    min_stock_amount: float | None = None
    stock_status: StockStatus | None = None
    needs_attention: bool | None = None
    is_aggregated_stock: bool | None = None


class SavedListDetail(SavedListSummary):
    grocy_available: bool
    stock_available: bool | None = None
    items: list[SavedListProduct]


class SavedListDashboardEntry(SavedListDetail):
    attention_count: int
    unavailable_count: int


class SavedListDashboardResponse(BaseModel):
    grocy_available: bool
    stock_available: bool
    lists: list[SavedListDashboardEntry]
    missing_list_ids: list[str]


class SavedListDeleteResult(BaseModel):
    ok: bool = True
    id: str
