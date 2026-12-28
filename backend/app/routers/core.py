"""Health, DB setup, auth, settings, profiles, answers, stats."""
import base64
import tempfile
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Body, Depends, Header, HTTPException
from sqlalchemy.orm import Session

from .. import config
from ..db import db_error, get_db, init_db, session_factory
from ..models import Answer, Application, Mailbox, Profile, User
from ..security import (SECRET_KEYS, current_user, get_settings, make_token,
                        put_settings, verify_password)
from ..services import catalog, docgen, llm, templates
from ..services.resume_utils import RESUME_TYPES, problems
from ..services.text import norm

router = APIRouter(prefix="/api")
MASK = "********"


@router.get("/health")
def health():
    cfg = config.load()
    db = dict(cfg["db"], password=MASK if cfg["db"]["password"] else "")
    return {"ok": True, "db_ok": db_error() is None, "db_error": db_error(), "db": db}


@router.post("/setup/db")
def setup_db(body: dict = Body(...), authorization: str = Header(default="")):
    """Change the DB connection. Open while the DB is unreachable (first-run setup);
    once connected it requires a logged-in user."""
    if db_error() is None:
        db = session_factory()()
        try:
            current_user(authorization, db)
        finally:
            db.close()
    cfg = config.load()
    for key in ("host", "port", "user", "database"):
        if body.get(key) not in (None, ""):
            cfg["db"][key] = body[key]
    if body.get("password") not in (None, MASK):
        cfg["db"]["password"] = body["password"]
    config.save(cfg)
    error = init_db()
    return {"db_ok": error is None, "db_error": error}


@router.post("/auth/login")
def login(body: dict = Body(...), db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == body.get("username", "")).first()
    if not user or not verify_password(body.get("password", ""), user.password_hash):
        raise HTTPException(401, "Wrong username or password")
    return {"token": make_token(user), "username": user.username}


@router.get("/me")
def me(user: User = Depends(current_user)):
    return {"id": user.id, "username": user.username}


# ---- settings -------------------------------------------------------------
@router.get("/settings")
def read_settings(user: User = Depends(current_user), db: Session = Depends(get_db)):
    s = get_settings(db, user.id)
    for key in SECRET_KEYS:
        s[key] = MASK if s[key] else ""
    return s


@router.put("/settings")
def write_settings(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    values = {k: v for k, v in body.items() if not (k in SECRET_KEYS and v == MASK)}
    try:
        llm.proxy_url({**get_settings(db, user.id), **values})
    except llm.LLMError as exc:
        raise HTTPException(400, str(exc))
    put_settings(db, user.id, values)
    return read_settings(user, db)


@router.get("/models")
def models(provider: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        return llm.list_models(provider, get_settings(db, user.id))
    except llm.LLMError as exc:
        raise HTTPException(400, str(exc))


# ---- profiles -------------------------------------------------------------
PROFILE_FIELDS = ("name", "info", "deepseek_prompt", "claude_prompt", "resume_template", "resume_template_mode")


def profile_out(p: Profile) -> dict:
    return {"id": p.id, "name": p.name, "info": p.info or {}, "deepseek_prompt": p.deepseek_prompt or "", "claude_prompt": p.claude_prompt,
            "resume_template": templates.get(p.resume_template)["id"], "resume_template_mode": p.resume_template_mode or "manual",
            "resume_name": p.base_resume_filename if p.base_resume else "", "problems": problems(p)}


def own_profile(db: Session, user: User, profile_id: int) -> Profile:
    p = db.get(Profile, profile_id)
    if not p or p.user_id != user.id:
        raise HTTPException(404, "Profile not found")
    return p


@router.get("/profiles")
def list_profiles(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return [profile_out(p) for p in db.query(Profile).filter(Profile.user_id == user.id).order_by(Profile.id)]


@router.post("/profiles")
def create_profile(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = Profile(user_id=user.id, name=body.get("name") or "New profile", info={})
    db.add(p)
    db.commit()
    catalog.ensure(db, p)
    return profile_out(p)


@router.get("/profiles/{profile_id}/site-login")
def site_login(profile_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The account Auto apply creates or signs in to on job sites that need one (Workday): the profile's email and
    the password from Settings. For the extension only; the settings API never returns the password."""
    p = own_profile(db, user, profile_id)
    email = ((p.info or {}).get("email") or "").strip()
    password = get_settings(db, user.id).get("site_password") or ""
    if not email:
        raise HTTPException(400, f"{p.name} has no email. Add it on the Profiles page.")
    if not password:
        raise HTTPException(400, "Add the job-site account password in Settings > Auto apply.")
    return {"email": email, "password": password}


@router.post("/profiles/{profile_id}/base-resume")
def upload_resume(profile_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Save the initial resume. It is stored as uploaded and attached to the DeepSeek chat; it is not parsed."""
    p = own_profile(db, user, profile_id)
    filename = str(body.get("filename") or "resume.docx")[:250]
    try:
        data = base64.b64decode(body.get("b64") or "", validate=True)
    except ValueError:
        raise HTTPException(400, "The file could not be read.")
    ext = "." + filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in RESUME_TYPES or not data.startswith(RESUME_TYPES[ext]):
        raise HTTPException(400, "Upload the resume as a Word (.docx) or PDF file.")
    p.base_resume, p.base_resume_text, p.base_resume_filename = data, "", filename
    db.commit()
    return profile_out(p)


@router.put("/profiles/{profile_id}")
def update_profile(profile_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = own_profile(db, user, profile_id)
    if "resume_template" in body and body["resume_template"] not in templates.TEMPLATES:
        raise HTTPException(400, "Unknown resume template.")
    if "resume_template_mode" in body and body["resume_template_mode"] not in templates.MODES:
        raise HTTPException(400, "The template mode must be manual or random.")
    for key in PROFILE_FIELDS:
        if key in body:
            setattr(p, key, body[key])
    db.commit()
    return profile_out(p)


@router.delete("/profiles/{profile_id}")
def delete_profile(profile_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = own_profile(db, user, profile_id)
    if db.query(Application).filter(Application.profile_id == p.id).count():
        raise HTTPException(409, "This profile has applications and cannot be deleted.")
    db.query(Answer).filter(Answer.profile_id == p.id).delete()
    db.query(Mailbox).filter(Mailbox.profile_id == p.id).delete()
    db.delete(p)
    db.commit()
    return {"ok": True}


# ---- profile export / import ----------------------------------------------
EXPORT_FORMAT = "bid-assistant-profile"


@router.get("/profiles/{profile_id}/export")
def export_profile(profile_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Everything needed to recreate the profile: details, prompts, template, initial resume file and answer bank."""
    p = own_profile(db, user, profile_id)
    answers = db.query(Answer).filter(Answer.user_id == user.id, Answer.profile_id == p.id).order_by(Answer.id)
    return {
        "format": EXPORT_FORMAT, "version": 1, "exported_at": datetime.now(timezone.utc).isoformat(),
        "profile": {
            "name": p.name, "info": p.info or {}, "deepseek_prompt": p.deepseek_prompt or "", "claude_prompt": p.claude_prompt or "",
            "resume_template": templates.get(p.resume_template)["id"], "resume_template_mode": p.resume_template_mode or "manual",
            "resume": {"filename": p.base_resume_filename, "b64": base64.b64encode(p.base_resume).decode()} if p.base_resume else None,
        },
        "answers": [{"question": a.question, "answer": a.answer, "type": a.field_type, "options": a.options or [],
                     "category": a.category or ""} for a in answers],
    }


@router.post("/profiles/import")
def import_profile(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Create a new profile from an exported file. Existing profiles are never changed."""
    if body.get("format") != EXPORT_FORMAT or not isinstance(body.get("profile"), dict):
        raise HTTPException(400, "This is not a Bid Assistant profile file.")
    data = body["profile"]
    resume = data.get("resume") if isinstance(data.get("resume"), dict) else None
    blob, filename = None, ""
    if resume and resume.get("b64"):
        filename = str(resume.get("filename") or "resume.docx")[:250]
        try:
            blob = base64.b64decode(resume["b64"], validate=True)
        except ValueError:
            raise HTTPException(400, "The resume in this file is damaged.")
        ext = "." + filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
        if ext not in RESUME_TYPES or not blob.startswith(RESUME_TYPES[ext]):
            raise HTTPException(400, "The resume in this file is not a Word or PDF file.")
    taken = {n for (n,) in db.query(Profile.name).filter(Profile.user_id == user.id)}
    base_name = (str(data.get("name") or "").strip() or "Imported profile")[:110]
    name, n = base_name, 2
    while name in taken:
        name, n = f"{base_name} ({n})", n + 1
    info = data.get("info") if isinstance(data.get("info"), dict) else {}
    template = data.get("resume_template") if data.get("resume_template") in templates.TEMPLATES else templates.DEFAULT_ID
    mode = data.get("resume_template_mode") if data.get("resume_template_mode") in templates.MODES else "manual"
    p = Profile(user_id=user.id, name=name, info={str(k): str(v) for k, v in info.items() if v is not None},
                deepseek_prompt=str(data.get("deepseek_prompt") or ""), claude_prompt=str(data.get("claude_prompt") or ""),
                resume_template=template, resume_template_mode=mode, base_resume=blob, base_resume_filename=filename, base_resume_text="")
    db.add(p)
    db.commit()
    catalog.ensure(db, p)  # the standard questions; imported answers fill them in below
    rows = {a.question_norm: a for a in db.query(Answer).filter(Answer.user_id == user.id, Answer.profile_id == p.id)}
    for item in body.get("answers") or []:
        question = str((item or {}).get("question") or "").strip() if isinstance(item, dict) else ""
        if not question:
            continue
        row = rows.get(norm(question))
        if row is None:
            row = Answer(user_id=user.id, profile_id=p.id, question=question, question_norm=norm(question),
                         category=str(item.get("category") or "Your questions"), field_type=str(item.get("type") or ""), options=[])
            db.add(row)
            rows[row.question_norm] = row
        row.answer = str(item.get("answer") or "")
        if isinstance(item.get("options"), list) and item["options"]:
            row.options = [str(o) for o in item["options"]]
    db.commit()
    return profile_out(p)


# ---- resume templates -------------------------------------------------------
def _preview_resume(db: Session, profile: Profile) -> tuple[dict, dict]:
    """The profile's latest generated resume, or the sample; the profile's details where they are filled in."""
    last = db.query(Application).filter(Application.profile_id == profile.id, Application.resume_json.isnot(None)) \
        .order_by(Application.id.desc()).first()
    info = {**templates.SAMPLE_INFO, **{k: v for k, v in (profile.info or {}).items() if v}}
    return (last.resume_json if last else templates.SAMPLE_RESUME), info


@router.get("/templates")
def list_templates(profile_id: int = 0, user: User = Depends(current_user), db: Session = Depends(get_db)):
    resume, info = templates.SAMPLE_RESUME, templates.SAMPLE_INFO
    if profile_id:
        resume, info = _preview_resume(db, own_profile(db, user, profile_id))
    return {"templates": list(templates.TEMPLATES.values()), "default": templates.DEFAULT_ID, "resume": resume, "info": info}


@router.post("/templates/preview")
def preview_template(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The real resume file in this template: PDF when Word or LibreOffice can convert it, otherwise Word."""
    if body.get("template") not in templates.TEMPLATES:
        raise HTTPException(400, "Unknown resume template.")
    resume, info = _preview_resume(db, own_profile(db, user, int(body.get("profile_id") or 0)))
    with tempfile.TemporaryDirectory() as folder:
        docx_path = Path(folder) / f"Preview_{body['template']}.docx"
        docgen.build_resume_docx(resume, info, docx_path, body["template"])
        try:
            docgen.docx_to_pdf(docx_path, docx_path.with_suffix(".pdf"))
            path, mime = docx_path.with_suffix(".pdf"), "application/pdf"
        except Exception:
            path, mime = docx_path, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        return {"filename": path.name, "mime": mime, "b64": base64.b64encode(path.read_bytes()).decode()}


# ---- answers --------------------------------------------------------------
def answer_out(a: Answer) -> dict:
    return {"id": a.id, "profile_id": a.profile_id, "question": a.question, "answer": a.answer, "category": a.category or "Your questions",
            "type": catalog.ui_type(a.field_type, a.options or []), "options": a.options or [], "hits": a.hits}


def own_answer(db: Session, user: User, answer_id: int) -> Answer:
    a = db.get(Answer, answer_id)
    if not a or a.user_id != user.id:
        raise HTTPException(404, "Answer not found")
    return a


@router.get("/answers")
def list_answers(profile_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    own_profile(db, user, profile_id)
    rows = db.query(Answer).filter(Answer.user_id == user.id, (Answer.profile_id == profile_id) | (Answer.profile_id.is_(None)))
    return [answer_out(a) for a in rows.order_by(Answer.id)]


def _set_answer(a: Answer, body: dict) -> None:
    if "question" in body:
        a.question, a.question_norm = body["question"].strip(), norm(body["question"])
    if "answer" in body:
        a.answer = str(body["answer"] or "")
    if "type" in body:
        a.field_type = body["type"]
    if "options" in body:
        a.options = [str(o).strip() for o in body["options"] if str(o).strip()]


@router.post("/answers")
def create_answer(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not (body.get("question") or "").strip():
        raise HTTPException(400, "Enter the question.")
    a = Answer(user_id=user.id, profile_id=own_profile(db, user, int(body.get("profile_id") or 0)).id, category="Your questions", options=[])
    _set_answer(a, body)
    db.add(a)
    db.commit()
    return answer_out(a)


@router.put("/answers/{answer_id}")
def update_answer(answer_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = own_answer(db, user, answer_id)
    _set_answer(a, body)
    db.commit()
    return answer_out(a)


@router.delete("/answers/{answer_id}")
def delete_answer(answer_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.delete(own_answer(db, user, answer_id))
    db.commit()
    return {"ok": True}


# ---- stats ----------------------------------------------------------------
@router.get("/stats")
def stats(tz_offset_min: int = 0, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Bid counts. tz_offset_min is the browser's offset from UTC so days match the user's clock."""
    offset = timedelta(minutes=tz_offset_min)
    today = (datetime.now(timezone.utc) + offset).date()
    rows = db.query(Application.created_at, Application.status, Application.profile_id, Application.mode) \
        .filter(Application.user_id == user.id, Application.status.notin_(["started", "generating", "stopped", "error"])).all()
    names = {p.id: p.name for p in db.query(Profile).filter(Profile.user_id == user.id)}
    by_day, by_month, by_profile, by_status, by_mode = Counter(), Counter(), Counter(), Counter(), Counter()
    for created, status, profile_id, mode in rows:
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        day = (created + offset).date()
        by_day[day] += 1
        by_month[day.strftime("%Y-%m")] += 1
        by_profile[names.get(profile_id, "?")] += 1
        by_status[status] += 1
        by_mode[mode] += 1
    week_start = today - timedelta(days=today.weekday())
    daily = [{"label": (today - timedelta(days=i)).isoformat(), "count": by_day[today - timedelta(days=i)]}
             for i in range(29, -1, -1)]
    weekly = []
    for i in range(11, -1, -1):
        start = week_start - timedelta(weeks=i)
        weekly.append({"label": start.isoformat(), "count": sum(by_day[start + timedelta(days=d)] for d in range(7))})
    monthly, cursor = [], today.replace(day=1)
    for _ in range(12):
        key = cursor.strftime("%Y-%m")
        monthly.insert(0, {"label": key, "count": by_month[key]})
        cursor = (cursor - timedelta(days=1)).replace(day=1)
    return {"today": by_day[today], "week": weekly[-1]["count"], "month": monthly[-1]["count"], "total": len(rows),
            "daily": daily, "weekly": weekly, "monthly": monthly, "by_profile": dict(by_profile),
            "by_status": dict(by_status), "by_mode": dict(by_mode)}
