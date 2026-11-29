from fastapi import FastAPI
from app.routes.dashboard import router
from app.routes.groceries import router as grocery_router
from app.routes.meals import router as meal_router
from app.routes.products import router as product_router
from app.routes.inventory import router as inventory_router
from app.routes.recipes import router as recipe_library_router, creation_router


def create_app():
    application = FastAPI(title="Grocy Frontend API", version="0.3.0")

    @application.get("/health")
    @application.get("/api/health")
    def health():
        return {"status": "healthy"}

    application.state.inventory_locks = {}
    application.state.recipe_creations = {}
    application.include_router(router)
    application.include_router(grocery_router)
    application.include_router(meal_router)
    application.include_router(product_router)
    application.include_router(inventory_router)
    application.include_router(recipe_library_router)
    application.include_router(creation_router)
    return application


app = create_app()
