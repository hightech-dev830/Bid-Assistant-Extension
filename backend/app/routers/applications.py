"""Jobs, applications, the generation pipeline, autofill matching."""
import base64
import hashlib
import re
import subprocess
import sys
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Application, ApplicationEvent, Job, User, now
from ..security import current_user, get_settings
from ..services import docgen, llm, pipeline
from ..services.job_links import sync_extension
from ..services.autofill import match_fields
from ..services.resume_utils import clean, extract_json, fill_placeholders, problems
from ..services.text import norm
from .core import own_profile

router = APIRouter(prefix="/api")
MIME = {"pdf": "application/pdf", "jpg": "image/jpeg",
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
MAX_SCREENSHOT = 40 * 1024 * 1024
STATUSES = ["started", "generating", "stopped", "generated", "filled", "applied", "interview", "offer", "rejected", "error"]


def app_out(a: Application, full: bool = False) -> dict:
    j = a.job
    out = {
        "id": a.id, "status": a.status, "paused": pipeline.is_paused(a.id), "stage": a.stage, "error": a.error, "mode": a.mode,
        "profile_id": a.profile_id, "profile_name": a.profile.name if a.profile else "",
        "resume_name": a.resume_name, "output_dir": a.output_dir, "resume_template": a.resume_template,
        "autofill_total": a.autofill_total, "autofill_filled": a.autofill_filled, "notes": a.notes,
        "created_at": a.created_at.isoformat(), "applied_at": a.applied_at.isoformat() if a.applied_at else None,
        "job": {"id": j.id, "url": j.url, "title": j.title, "company": j.company, "location": j.location,
                "salary": j.salary, "is_remote": j.is_remote, "source": j.source},
    }
    if full:
        out["job"]["description"] = j.description
        out.update(resume_json=a.resume_json, review_notes=a.review_notes or [], cover_letter=a.cover_letter,
                   files=sorted((a.files or {}).keys()))
    return out


def own_app(db: Session, user: User, app_id: int) -> Application:
    a = db.get(Application, app_id)
    if not a or a.user_id != user.id:
        raise HTTPException(404, "Application not found")
    return a


def _require_ready(db: Session, user: User, profile) -> None:
    missing = problems(profile)
    if missing:
        raise HTTPException(400, "This profile is not ready. " + " ".join(missing))
    if not get_settings(db, user.id)["save_dir"]:
        raise HTTPException(400, "Choose a save folder in Settings first.")


def _sync_job_links(db: Session, user: User) -> None:
    """Show the bid on the web dashboard's job links at once (a failure there must not break the extension)."""
    try:
        sync_extension(db, user.id)
    except Exception:
        db.rollback()


@router.post("/applications/start")
def start(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Record the job and open an application for it."""
    profile = own_profile(db, user, int(body.get("profile_id") or 0))
    _require_ready(db, user, profile)
    data = body.get("job") or {}
    url = (data.get("url") or "").strip()
    if not url or not (data.get("description") or "").strip():
        raise HTTPException(400, "Job link and description are required")
    previous = db.query(Application).join(Job).filter(
        Application.user_id == user.id, Application.profile_id == profile.id, Job.url == url,
        Application.status.notin_(["started", "stopped", "error"])).order_by(Application.id.desc()).first()
    job = db.query(Job).filter(Job.user_id == user.id, Job.url == url).first() or Job(user_id=user.id, url=url)
    for key in ("source", "title", "company", "location", "salary", "description"):
        setattr(job, key, str(data.get(key) or "")[:290] if key != "description" else str(data.get(key) or ""))
    job.is_remote = data.get("is_remote")
    db.add(job)
    db.flush()
    app = Application(user_id=user.id, profile_id=profile.id, job_id=job.id, mode=body.get("mode") or "auto")
    db.add(app)
    db.commit()
    _sync_job_links(db, user)
    return {"application": app_out(app),
            "duplicate": {"id": previous.id, "created_at": previous.created_at.isoformat(), "status": previous.status} if previous else None}


@router.get("/applications")
def list_applications(q: str = "", status: str = "", profile_id: int = 0, page: int = 1, page_size: int = 20,
                      user: User = Depends(current_user), db: Session = Depends(get_db)):
    query = db.query(Application).join(Job).filter(Application.user_id == user.id)
    if q:
        like = f"%{q}%"
        query = query.filter(or_(Job.title.ilike(like), Job.company.ilike(like), Job.url.ilike(like),
                                 Application.resume_name.ilike(like), Job.description.ilike(like)))
    if status:
        query = query.filter(Application.status == status)
    if profile_id:
        query = query.filter(Application.profile_id == profile_id)
    total = query.count()
    rows = query.order_by(Application.id.desc()).offset((page - 1) * page_size).limit(page_size).all()
    return {"total": total, "page": page, "page_size": page_size, "statuses": STATUSES,
            "items": [app_out(a) for a in rows]}


_APPLY_TAIL = re.compile(r"/(apply|application|applications|job-application|apply-now|applynow|submit)(/.*)?$|/(thanks|confirmation)$")


def job_key(url: str) -> str:
    """One key for every page of the same job posting: the job page, its application form (/apply, /application),
    a company site that embeds the Greenhouse form (?gh_jid=), and the embedded form itself (token=)."""
    parts = urlsplit((url or "").strip())
    host = parts.netloc.lower().removeprefix("www.")
    query = parse_qs(parts.query)
    for name in ("gh_jid", "token"):
        if name == "token" and "greenhouse" not in host:
            continue
        if query.get(name) and query[name][0].isdigit():
            return "greenhouse:" + query[name][0]
    path = _APPLY_TAIL.sub("", parts.path.rstrip("/").lower())
    m = re.search(r"greenhouse\.io$", host) and re.search(r"/jobs/(\d+)", path)
    if m:
        return "greenhouse:" + m.group(1)
    if host in ("jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com"):
        path = "/".join(path.split("/")[:3])  # /company/<posting id>
    return host + path


def _same_company(a: str, b: str) -> bool:
    na, nb = norm(a), norm(b)
    return bool(na and nb) and (na == nb or (min(len(na), len(nb)) >= 4 and (na in nb or nb in na)))


@router.post("/applications/find")
def find_application(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The application (with a generated resume) that belongs to the job on the page the person is on, for one profile.
    `hint` is the application this browser tab generated, used when the page agrees with it. Matching: the same job
    posting (see job_key), else the same company and a similar role title. Several bids run at once, so nothing
    is guessed: with no clear match the recent applications come back as `choices`."""
    profile_id = int(body.get("profile_id") or 0)
    url, company, title = body.get("url") or "", (body.get("company") or "").strip(), (body.get("title") or "").strip()
    rows = db.query(Application).join(Job).filter(
        Application.user_id == user.id, Application.profile_id == profile_id,
        Application.resume_name.isnot(None), Application.resume_name != "").order_by(Application.id.desc()).limit(300).all()
    hint = next((a for a in rows if a.id == int(body.get("hint") or 0)), None)
    found, how = None, ""
    if hint and (not company or _same_company(company, hint.job.company)):
        found, how = hint, "tab"
    if not found:
        key = job_key(url)
        found = next((a for a in rows if job_key(a.job.url) == key), None)
        how = "link" if found else ""
    if not found and company:
        same = [a for a in rows if _same_company(company, a.job.company)]
        titled = [a for a in same if title and SequenceMatcher(None, norm(title), norm(a.job.title)).ratio() >= 0.75]
        if titled:
            found, how = titled[0], "company and title"
        elif len(same) == 1 and not title:
            found, how = same[0], "company"
    return {"application": app_out(found) if found else None, "how": how,
            "choices": [] if found else [app_out(a) for a in rows[:15]]}


@router.get("/applications/{app_id}")
def get_application(app_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_app(db, user, app_id)
    out = app_out(a, full=True)
    events = db.query(ApplicationEvent).filter(ApplicationEvent.application_id == a.id).order_by(ApplicationEvent.id)
    out["events"] = [{"type": e.type, "detail": e.detail, "created_at": e.created_at.isoformat()} for e in events]
    return out


@router.put("/applications/{app_id}")
def update_application(app_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_app(db, user, app_id)
    if "notes" in body:
        a.notes = body["notes"]
    if body.get("status") in STATUSES and body["status"] != a.status:
        db.add(ApplicationEvent(application_id=a.id, type="status", detail={"from": a.status, "to": body["status"]}))
        a.status = body["status"]
        if a.status == "applied" and not a.applied_at:
            a.applied_at = now()
    db.commit()
    _sync_job_links(db, user)
    return app_out(a)


@router.delete("/applications/{app_id}")
def delete_application(app_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_app(db, user, app_id)
    db.query(ApplicationEvent).filter(ApplicationEvent.application_id == a.id).delete()
    db.delete(a)  # generated files on disk are kept
    db.commit()
    return {"ok": True}


@router.get("/applications/{app_id}/draft-request")
def draft_request(app_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """What to send to DeepSeek. The files stay attached when the message is edited for the next job,
    so `version` changes with them and tells the extension to start a new chat."""
    a = own_app(db, user, app_id)
    _require_ready(db, user, a.profile)
    files = llm.draft_files(a.profile)
    return {"files": files, "version": hashlib.sha1("".join(f.get("text") or f["b64"] for f in files).encode()).hexdigest(),
            "message": "JOB DESCRIPTION:\n" + pipeline.job_text(a.job) + "\n\nFollow deepseek-prompt.txt, using the attached initial resume. Reply with the JSON object only.",
            "max_edits": int(get_settings(db, user.id)["deepseek_max_edits"] or 6)}


@router.post("/applications/{app_id}/screenshot")
def save_screenshot(app_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The picture of the job page taken when generation starts, saved in the folder the resume files go to."""
    a = own_app(db, user, app_id)
    try:
        data = base64.b64decode(body.get("b64") or "", validate=True)
    except (ValueError, TypeError):
        raise HTTPException(400, "The picture is not valid base64.")
    if not data.startswith(b"\xff\xd8") or len(data) > MAX_SCREENSHOT:
        raise HTTPException(400, "The picture must be a JPEG under 40 MB.")
    folder = Path(a.output_dir) if a.output_dir else \
        docgen.pack_folder(get_settings(db, user.id)["save_dir"] or "", a.profile.name, pipeline.job_dict(a.job))
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / docgen.SCREENSHOT
    path.write_bytes(data)
    a.output_dir = str(folder)
    a.files = {**(a.files or {}), "jd_screenshot": str(path)}
    db.commit()
    return {"path": str(path)}


@router.post("/applications/{app_id}/draft")
def save_draft(app_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """DeepSeek's reply, as `json` from the page or `text` pasted by hand."""
    a = own_app(db, user, app_id)
    draft = body.get("json") or extract_json(body.get("text") or "")
    if not isinstance(draft, dict) or not clean(draft)["experience"]:
        raise HTTPException(400, "That is not a resume draft in JSON.")
    a.draft_json = draft
    db.commit()
    return {"ok": True}


@router.post("/applications/{app_id}/generate")
def generate(app_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_app(db, user, app_id)
    if a.status == "generating":
        raise HTTPException(409, "Generation already running")
    _require_ready(db, user, a.profile)
    if not a.draft_json and llm.drafts_in_browser(get_settings(db, user.id)):
        raise HTTPException(400, "Get the resume JSON from DeepSeek first.")
    a.status, a.stage, a.error = "generating", "queued", ""
    db.commit()
    pipeline.start_generation(a.id)
    return {"ok": True}


@router.post("/applications/{app_id}/control")
def control(app_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    own_app(db, user, app_id)
    if body.get("action") not in ("pause", "resume", "stop"):
        raise HTTPException(400, "Unknown action")
    return {"ok": pipeline.control(app_id, body["action"])}


@router.post("/applications/{app_id}/open-folder")
def open_folder(app_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Show the application's resume pack folder in the file manager of the computer the backend runs on,
    with the resume selected."""
    a = own_app(db, user, app_id)
    folder = Path(a.output_dir or "")
    if not a.output_dir or not folder.is_dir():
        raise HTTPException(404, "The resume pack folder was not found. It may have been moved or deleted.")
    files = a.files or {}
    pick = next((Path(files[k]) for k in ("resume_pdf", "resume_docx") if k in files and Path(files[k]).is_file()), None)
    try:
        if sys.platform == "win32":
            # One command string: explorer needs the quotes after "/select," (Windows paths cannot contain quotes).
            subprocess.Popen(f'explorer /select,"{pick}"' if pick else f'explorer "{folder}"')
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)])
    except OSError as e:
        raise HTTPException(500, f"The folder could not be opened: {e}")
    return {"path": str(folder)}


@router.get("/applications/{app_id}/files/{kind}")
def get_file(app_id: int, kind: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_app(db, user, app_id)
    path = Path((a.files or {}).get(kind, ""))
    if not path.is_file():
        raise HTTPException(404, f"No {kind} file for this application")
    return {"filename": path.name, "mime": MIME[path.suffix.lstrip(".")],
            "b64": base64.b64encode(path.read_bytes()).decode()}


@router.post("/applications/{app_id}/autofill-match")
def autofill_match(app_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_app(db, user, app_id)
    # Questions the saved answers do not settle go to the autofill model with this job's resume and description.
    settings, job = get_settings(db, user.id), pipeline.job_text(a.job)
    ai = lambda questions, candidate, saved: llm.answer_form(  # noqa: E731
        candidate, saved, a.resume_json or {}, job, questions, settings)
    result = match_fields(db, a.profile, body.get("fields") or [], (a.resume_json or {}).get("experience") or [],
                          ai=ai, cover_letter=fill_placeholders(a.cover_letter or "", a.profile.info, pipeline.job_dict(a.job)))
    available = set((a.files or {}).keys())
    result["values"] = {k: v for k, v in result["values"].items() if "file" not in v or v["file"] in available}
    return result


@router.post("/applications/{app_id}/autofill-result")
def autofill_result(app_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_app(db, user, app_id)
    # Multi-page forms report once per page; keep running totals.
    a.autofill_total += int(body.get("total") or 0)
    a.autofill_filled += int(body.get("filled") or 0)
    if a.status == "generated":
        a.status = "filled"
    db.add(ApplicationEvent(application_id=a.id, type="autofill", detail=body))
    db.commit()
    return app_out(a)
