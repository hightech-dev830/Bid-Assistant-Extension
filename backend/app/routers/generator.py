"""The dashboard's resume generator: a resume and cover letter from a job title and description typed in by hand,
for any profile, without opening an application. The same two AI steps and templates as the extension's
applications; the files go to <save dir>/<profile>/<date>_<company>_<title>, like an application's."""
import shutil
import subprocess
import sys
import threading
import traceback
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Body, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, Session, mapped_column

from ..db import get_db, session_factory
from ..models import Base, Profile, User, now
from ..security import current_user, get_settings
from ..services import docgen, llm, templates
from ..services.resume_utils import fill_placeholders, problems, squash
from .core import own_profile

router = APIRouter(prefix="/api/generator")

FILE_KINDS = ("resume_docx", "resume_pdf", "cover_docx", "cover_pdf")
MIME = {"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "pdf": "application/pdf"}


class GeneratedDoc(Base):
    """One resume and cover letter made on the dashboard's Generate page. profile_id is not a foreign key,
    so a profile can still be deleted; profile_name keeps who it was for."""
    __tablename__ = "generated_docs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    profile_id: Mapped[int] = mapped_column(Integer, index=True)
    profile_name: Mapped[str] = mapped_column(String(200), default="")
    title: Mapped[str] = mapped_column(String(300), default="")
    company: Mapped[str] = mapped_column(String(300), default="")
    description: Mapped[str] = mapped_column(Text, default="")
    template: Mapped[str] = mapped_column(String(60), default="")
    # generating -> done | error | stopped; stage: queued, drafting, writing, documents.
    status: Mapped[str] = mapped_column(String(20), default="generating")
    stage: Mapped[str] = mapped_column(String(20), default="queued")
    error: Mapped[str] = mapped_column(Text, default="")
    warnings: Mapped[list] = mapped_column(JSON, default=list)
    output_dir: Mapped[str] = mapped_column(Text, default="")
    files: Mapped[dict] = mapped_column(JSON, default=dict)
    resume_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    cover_letter: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


# ---- the run ------------------------------------------------------------------
class Stopped(Exception):
    pass


_stop: dict[int, threading.Event] = {}  # generations running in this backend process


def _job(d: GeneratedDoc) -> dict:
    return {"url": "", "title": d.title, "company": d.company, "location": "", "salary": "", "is_remote": None,
            "source": "Dashboard", "description": d.description}


def _job_text(d: GeneratedDoc) -> str:
    return f"{d.title}\nCompany: {d.company or 'not given'}\n\n{d.description}"


def _folder(save_dir: str, profile_name: str, job: dict) -> Path:
    """The pack folder; _2, _3 ... when the same job was already made today, so earlier files are kept."""
    base = docgen.pack_folder(save_dir, profile_name, {**job, "company": job["company"] or "No_company"})
    folder, n = base, 2
    while folder.exists():
        folder, n = base.with_name(f"{base.name}_{n}"), n + 1
    return folder


def _run(doc_id: int, stop: threading.Event) -> None:
    def checkpoint():
        if stop.is_set():
            raise Stopped()

    with session_factory()() as db:
        d = db.get(GeneratedDoc, doc_id)
        try:
            profile, settings = db.get(Profile, d.profile_id), dict(get_settings(db, d.user_id))
            if not profile:
                raise llm.LLMError("The profile was deleted.")
            if llm.drafts_in_browser(settings):
                # Step 1 is set to the DeepSeek web chat, which only the extension can drive: here the step 2
                # model writes the first draft too.
                settings["draft_provider"], settings["draft_model"] = settings.get("claude_provider") or "api", ""
            d.stage = "drafting"
            db.commit()
            draft = llm.draft(profile, _job_text(d), settings, checkpoint)
            d.stage = "writing"
            db.commit()
            resume, cover = llm.tailor(profile, _job_text(d), draft, settings, checkpoint)
            cover = fill_placeholders(cover, profile.info, _job(d))
            checkpoint()
            d.stage = "documents"
            db.commit()
            folder = _folder(settings.get("save_dir") or "", profile.name, _job(d))
            pack = docgen.build_pack(save_dir=settings.get("save_dir") or "", profile_name=profile.name, info=profile.info or {},
                                     job=_job(d), resume=resume, cover_letter=cover, template=d.template, folder=str(folder))
            notes = list(pack["warnings"])
            if d.company and any(squash(j.get("company")) == squash(d.company) for j in resume.get("experience") or []):
                notes.append(f"{d.company} is also an employer in this resume")
            d.resume_json, d.cover_letter, d.warnings = resume, cover, notes
            d.output_dir, d.files = pack["output_dir"], pack["files"]
            d.status, d.stage = "done", "done"
        except Stopped:
            db.rollback()
            d.status, d.error = "stopped", ""
        except Exception as exc:
            if not isinstance(exc, llm.LLMError):
                traceback.print_exc()
            db.rollback()
            d.status, d.error = "error", str(exc)[:1000]
        finally:
            d.finished_at = now()
            db.commit()
            _stop.pop(doc_id, None)


# ---- API ----------------------------------------------------------------------
def _own(db: Session, user: User, doc_id: int) -> GeneratedDoc:
    d = db.get(GeneratedDoc, doc_id)
    if not d or d.user_id != user.id:
        raise HTTPException(404, "Not found")
    if d.status == "generating" and doc_id not in _stop:
        d.status, d.error, d.finished_at = "error", "The backend restarted during generation.", now()
        db.commit()
    return d


def _files(d: GeneratedDoc) -> list[str]:
    return [k for k in FILE_KINDS if (d.files or {}).get(k) and Path(d.files[k]).is_file()]


def doc_out(d: GeneratedDoc, full: bool = False) -> dict:
    out = {"id": d.id, "profile_id": d.profile_id, "profile_name": d.profile_name, "title": d.title, "company": d.company,
           "template": d.template, "template_name": templates.get(d.template)["name"] if d.template else "",
           "status": d.status, "stage": d.stage, "error": d.error, "warnings": d.warnings or [],
           "files": _files(d), "output_dir": d.output_dir,
           "created_at": d.created_at.isoformat() if d.created_at else None,
           "finished_at": d.finished_at.isoformat() if d.finished_at else None}
    if full:
        out.update(description=d.description, cover_letter=d.cover_letter,
                   file_names={k: Path(d.files[k]).name for k in out["files"]})
    return out


@router.get("/docs")
def list_docs(profile_id: int = 0, limit: int = 50, user: User = Depends(current_user), db: Session = Depends(get_db)):
    q = db.query(GeneratedDoc).filter(GeneratedDoc.user_id == user.id)
    if profile_id:
        q = q.filter(GeneratedDoc.profile_id == profile_id)
    docs = q.order_by(GeneratedDoc.id.desc()).limit(max(1, min(limit, 200))).all()
    return {"docs": [doc_out(_own(db, user, d.id)) for d in docs]}


@router.get("/docs/{doc_id}")
def get_doc(doc_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return doc_out(_own(db, user, doc_id), full=True)


@router.post("/docs")
def create_doc(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Start making a resume and cover letter. body: {profile_id, title, description, company?, template?}.
    template: a template id, "random", or "" for the profile's own setting."""
    profile = own_profile(db, user, int(body.get("profile_id") or 0))
    title, description = str(body.get("title") or "").strip(), str(body.get("description") or "").strip()
    if not title or len(description) < 50:
        raise HTTPException(400, "Enter the job title and the job description (at least a few sentences).")
    missing = problems(profile)
    if missing:
        raise HTTPException(400, "This profile is not ready. " + " ".join(missing))
    if not get_settings(db, user.id)["save_dir"]:
        raise HTTPException(400, "Choose a save folder in the extension's Settings first.")
    choice = str(body.get("template") or "")
    if choice and choice != "random" and choice not in templates.TEMPLATES:
        raise HTTPException(400, "Unknown resume template.")
    previous = db.query(GeneratedDoc.template).filter(GeneratedDoc.profile_id == profile.id, GeneratedDoc.template != "") \
        .order_by(GeneratedDoc.id.desc()).limit(1).scalar()
    if choice == "random":
        template = templates.pick("random", None, previous)
    elif choice:
        template = choice
    else:
        template = templates.pick(profile.resume_template_mode, profile.resume_template, previous)
    d = GeneratedDoc(user_id=user.id, profile_id=profile.id, profile_name=profile.name, title=title[:300],
                     company=str(body.get("company") or "").strip()[:300], description=description, template=template)
    db.add(d)
    db.commit()
    _stop[d.id] = threading.Event()
    threading.Thread(target=_run, args=(d.id, _stop[d.id]), daemon=True).start()
    return doc_out(d, full=True)


@router.post("/docs/{doc_id}/stop")
def stop_doc(doc_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Stops after the AI reply in flight; nothing is saved."""
    _own(db, user, doc_id)
    event = _stop.get(doc_id)
    if event:
        event.set()
    return {"ok": bool(event)}


@router.delete("/docs/{doc_id}")
def delete_doc(doc_id: int, delete_files: bool = False, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Removes it from the list; with delete_files, also its folder (only a folder inside the save folder)."""
    d = _own(db, user, doc_id)
    if d.status == "generating":
        raise HTTPException(409, "Stop it first.")
    if delete_files and d.output_dir:
        folder, root = Path(d.output_dir).resolve(), Path(get_settings(db, user.id)["save_dir"] or "").resolve()
        if folder.is_dir() and root in folder.parents:
            shutil.rmtree(folder, ignore_errors=True)
    db.delete(d)
    db.commit()
    return {"ok": True}


@router.get("/docs/{doc_id}/files/{kind}")
def get_file(doc_id: int, kind: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    d = _own(db, user, doc_id)
    if kind not in _files(d):
        raise HTTPException(404, "That file was not made, or was moved or deleted.")
    path = Path(d.files[kind])
    return FileResponse(path, media_type=MIME[path.suffix.lstrip(".").lower()], filename=path.name)


@router.post("/docs/{doc_id}/open-folder")
def open_folder(doc_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Shows the folder in the file manager of the computer the backend runs on, with the resume selected."""
    d = _own(db, user, doc_id)
    folder = Path(d.output_dir or "")
    if not d.output_dir or not folder.is_dir():
        raise HTTPException(404, "The folder was not found. It may have been moved or deleted.")
    pick = next((Path(d.files[k]) for k in ("resume_docx", "resume_pdf") if k in _files(d)), None)
    try:
        if sys.platform == "win32":
            subprocess.Popen(f'explorer /select,"{pick}"' if pick else f'explorer "{folder}"')
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)])
    except OSError as e:
        raise HTTPException(500, f"The folder could not be opened: {e}")
    return {"path": str(folder)}
