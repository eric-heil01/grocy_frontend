"""FastAPI routes for Pantrybox shared household saved lists."""
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import Field

from app.saved_list_models import (
    MAX_DASHBOARD_LISTS,
    MAX_SAFE_INT,
    SavedListCreate,
    SavedListDashboardResponse,
    SavedListDeleteResult,
    SavedListDetail,
    SavedListProductAdd,
    SavedListRename,
    SavedListReorder,
    SavedListSummary,
)
from app.saved_list_portability import (
    MAX_CONFIRM_BYTES,
    MAX_EXPORT_LISTS,
    MAX_IMPORT_BYTES,
    MAX_IMPORT_TOTAL_ITEMS,
    SavedListExportDocument,
    SavedListImportPreview,
    SavedListImportResult,
)
from app.saved_lists import SavedListService, fail


async def _read_bounded_body(request: Request, max_bytes: int, label: str) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            fail(
                "payload_too_large",
                f"{label} exceeds the {max_bytes // 1024} KiB limit.",
                413,
            )
        chunks.append(chunk)
    return b"".join(chunks)


def no_store(response: Response):
    response.headers["Cache-Control"] = "no-store"


def get_service(request: Request) -> SavedListService:
    return SavedListService(
        write_lock=request.app.state.saved_list_lock,
        db_override=getattr(request.app.state, "db_path", None),
        grocy_transport=getattr(request.app.state, "grocy_transport", None),
    )


router = APIRouter(
    prefix="/api/saved-lists",
    tags=["Saved Lists"],
    dependencies=[Depends(no_store)],
)
Service = Annotated[SavedListService, Depends(get_service)]
ListIdPath = Annotated[UUID, Path()]
ProductIdPath = Annotated[int, Path(gt=0, le=MAX_SAFE_INT)]
ExpectedRevisionQuery = Annotated[int, Query(gt=0, le=MAX_SAFE_INT)]


@router.get("", response_model=list[SavedListSummary])
async def list_saved_lists(service: Service):
    return await service.list_all()


@router.post("", response_model=SavedListSummary, status_code=201)
async def create_saved_list(entry: SavedListCreate, service: Service):
    return await service.create(entry.name)


@router.get("/dashboard", response_model=SavedListDashboardResponse)
async def get_saved_lists_dashboard(
    list_ids: Annotated[list[UUID], Query(min_length=1, max_length=MAX_DASHBOARD_LISTS)],
    service: Service,
):
    return await service.dashboard([str(uid) for uid in list_ids])


@router.get("/export", response_model=SavedListExportDocument)
async def export_saved_lists(
    service: Service,
    list_ids: Annotated[list[UUID] | None, Query(min_length=1, max_length=MAX_EXPORT_LISTS)] = None,
):
    selected = [str(uid) for uid in list_ids] if list_ids is not None else None
    doc, filename = await service.export_lists(selected)
    return JSONResponse(
        content=doc.model_dump(mode="json"),
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )


@router.post("/import/preview", response_model=SavedListImportPreview)
async def preview_saved_list_import(
    request: Request,
    service: Service,
    verify_product_ids: Annotated[
        list[Annotated[int, Field(gt=0, le=MAX_SAFE_INT)]] | None,
        Query(max_length=MAX_IMPORT_TOTAL_ITEMS),
    ] = None,
):
    raw_bytes = await _read_bounded_body(request, MAX_IMPORT_BYTES, "Import file")
    return await service.preview_import(raw_bytes, verify_product_ids=verify_product_ids)


@router.post("/import/confirm", response_model=SavedListImportResult, status_code=201)
async def confirm_saved_list_import(
    request: Request,
    service: Service,
):
    raw_bytes = await _read_bounded_body(request, MAX_CONFIRM_BYTES, "Import confirmation")
    return await service.confirm_import_bytes(raw_bytes)


@router.get("/{list_id}", response_model=SavedListDetail)
async def get_saved_list(
    list_id: ListIdPath,
    service: Service,
    include_stock: Annotated[bool, Query()] = False,
):
    return await service.detail(str(list_id), include_stock=include_stock)


@router.patch("/{list_id}", response_model=SavedListSummary)
async def rename_saved_list(list_id: ListIdPath, changes: SavedListRename, service: Service):
    return await service.rename(str(list_id), changes.name, changes.expected_revision)


@router.delete("/{list_id}", response_model=SavedListDeleteResult)
async def delete_saved_list(
    list_id: ListIdPath,
    expected_revision: ExpectedRevisionQuery,
    service: Service,
):
    return await service.delete(str(list_id), expected_revision)


@router.post("/{list_id}/products", response_model=SavedListSummary, status_code=201)
async def add_saved_list_product(list_id: ListIdPath, entry: SavedListProductAdd, service: Service):
    return await service.add_product(str(list_id), entry.grocy_product_id)


@router.delete("/{list_id}/products/{product_id}", response_model=SavedListSummary)
async def remove_saved_list_product(list_id: ListIdPath, product_id: ProductIdPath, service: Service):
    return await service.remove_product(str(list_id), product_id)


@router.put("/{list_id}/order", response_model=SavedListSummary)
async def reorder_saved_list(list_id: ListIdPath, entry: SavedListReorder, service: Service):
    return await service.reorder(str(list_id), entry.product_ids, entry.expected_revision)
