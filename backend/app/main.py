from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .db import init_db
from .routers import applications, core

app = FastAPI(title="Bid Assistant API")
app.add_middleware(
    CORSMiddleware,
    # Only the extension and local tools may call the API from a browser.
    allow_origin_regex=r"^(chrome-extension://[a-z]+|http://(localhost|127\.0\.0\.1)(:\d+)?)$",
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(core.router)
app.include_router(applications.router)


@app.on_event("startup")
def startup():
    error = init_db()
    print(f"[bid-assistant] database: {'connected' if error is None else 'NOT connected - ' + error}")
