from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse

from .db import init_db
from .routers import admin, applications, captcha, core, generator, interviews, job_links, mailboxes, tracker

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
app.include_router(job_links.router)
app.include_router(tracker.router)
app.include_router(interviews.router)
app.include_router(admin.router)
app.include_router(generator.router)
app.include_router(mailboxes.router)
app.include_router(captcha.router)

# The web dashboard (dashboard/), once built with `npm run build`, is served at /dashboard/.
DASHBOARD = Path(__file__).resolve().parents[2] / "dashboard" / "dist"


@app.get("/", include_in_schema=False)
def root():
    return RedirectResponse("/dashboard/")


@app.get("/dashboard/{path:path}", include_in_schema=False)
def dashboard(path: str = ""):
    if not (DASHBOARD / "index.html").exists():
        raise HTTPException(404, "The web dashboard is not built: run `npm run build` in the dashboard folder.")
    file = (DASHBOARD / path).resolve()
    if path and file.is_file() and file.is_relative_to(DASHBOARD.resolve()):
        return FileResponse(file)
    return FileResponse(DASHBOARD / "index.html")  # client-side routes


@app.on_event("startup")
def startup():
    error = init_db()
    print(f"[bid-assistant] database: {'connected' if error is None else 'NOT connected - ' + error}")
    mailboxes.start_checker()
