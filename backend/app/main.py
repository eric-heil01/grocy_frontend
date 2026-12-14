import asyncio
from fastapi import FastAPI, Request
from app.routes.recipe_edits import router as edit_router
from app.routes.dashboard import router
from app.routes.groceries import router as grocery_router
from app.routes.meals import router as meal_router
from app.routes.products import router as product_router
from app.routes.inventory import router as inventory_router
from app.routes.recipes import router as recipe_library_router, creation_router
from app.routes.measurements import router as measurement_router
from app.routes.locations import router as location_router
from app.routes.saved_lists import router as saved_list_router


def create_app():
    application = FastAPI(title="Grocy Frontend API", version="0.3.0")

    @application.middleware("http")
    async def saved_lists_no_store(request: Request, call_next):
        response = await call_next(request)
        if request.url.path == "/api/saved-lists" or request.url.path.startswith("/api/saved-lists/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @application.get("/health")
    @application.get("/api/health")
    def health():
        return {"status": "healthy"}

    application.state.inventory_locks = {}
    application.state.recipe_creations = {}
    application.state.recipe_edits = {}
    application.state.recipe_edit_lock = asyncio.Lock()
    application.state.measurement_lock = asyncio.Lock()
    application.state.location_lock = asyncio.Lock()
    application.state.saved_list_lock = asyncio.Lock()
    application.include_router(measurement_router)
    application.include_router(location_router)
    application.include_router(saved_list_router)
    application.include_router(edit_router)
    application.include_router(router)
    application.include_router(grocery_router)
    application.include_router(meal_router)
    application.include_router(product_router)
    application.include_router(inventory_router)
    application.include_router(recipe_library_router)
    application.include_router(creation_router)
    return application


app = create_app()
