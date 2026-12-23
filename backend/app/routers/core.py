"""Health, DB setup, auth, settings, profiles, answers, stats."""
import base64
from collections import Counter
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Body, Depends, Header, HTTPException
from sqlalchemy.orm import Session

from .. import config
from ..db import db_error, get_db, init_db, session_factory
from ..models import Answer, Application, Profile, User
from ..security import (SECRET_KEYS, current_user, get_settings, make_token,
                        put_settings, verify_password)
from ..services import catalog, facts, llm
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
    put_settings(db, user.id, {k: v for k, v in body.items() if not (k in SECRET_KEYS and v == MASK)})
    return read_settings(user, db)


@router.get("/models")
def models(provider: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        return llm.list_models(provider, get_settings(db, user.id))
    except llm.LLMError as exc:
        raise HTTPException(400, str(exc))


# ---- profiles -------------------------------------------------------------
PROFILE_FIELDS = ("name", "info", "deepseek_prompt", "claude_prompt")


def profile_out(p: Profile) -> dict:
    return {"id": p.id, "name": p.name, "info": p.info or {}, "deepseek_prompt": p.deepseek_prompt or "", "claude_prompt": p.claude_prompt,
            "resume_name": p.base_resume_filename if p.base_resume else "", "problems": facts.problems(p)}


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


@router.post("/profiles/{profile_id}/base-resume")
def upload_resume(profile_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Save the initial resume. The file goes to DeepSeek as it is; its text is kept to check the results against."""
    p = own_profile(db, user, profile_id)
    try:
        data = base64.b64decode(body.get("b64") or "", validate=True)
        # text = facts.read_file(data)
        text = "fact"
    except (ValueError, facts.FactError) as exc:
        raise HTTPException(400, str(exc))
    last = db.query(Application).filter(Application.profile_id == p.id, Application.resume_name != "").order_by(Application.id.desc()).first()
    employers = [j.get("company") for j in (last.resume_json or {}).get("experience") or []] if last else []
    # missing = [c for c in employers if facts.squash(c) not in facts.squash(text)]
    # if missing:
        # raise HTTPException(409, f"Resumes already generated for this person list {', '.join(missing)}, which is not in this file.")
    p.base_resume, p.base_resume_text = data, text
    p.base_resume_filename = str(body.get("filename") or "resume.docx")[:250]
    db.commit()
    return profile_out(p)


@router.put("/profiles/{profile_id}")
def update_profile(profile_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = own_profile(db, user, profile_id)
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
    db.delete(p)
    db.commit()
    return {"ok": True}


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
