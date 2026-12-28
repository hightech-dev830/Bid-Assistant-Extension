"""Web dashboard API for managing every profile and every profile's form questions in one place.

Single changes use the endpoints the extension uses too (routers/core.py): PUT /api/profiles/{id},
POST /api/profiles/{id}/base-resume, PUT /api/answers/{id}. These add the views across profiles: profiles
with their numbers, and questions as one row each with every profile's answer."""
from collections import Counter

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Answer, Application, Profile, User
from ..security import current_user
from ..services import catalog
from ..services.text import norm
from .core import own_profile, profile_out

router = APIRouter(prefix="/api/admin")

CATEGORY_ORDER = ["Found on forms", "Work eligibility", "Availability", "Compensation", "Experience", "General",
                  "Written answers", "Your questions", "Voluntary survey"]
TYPES = ("text", "textarea", "boolean", "select", "multiselect", "number", "date")
SENT = {"filled", "applied", "interview", "offer", "rejected"}


def _profiles(db: Session, user: User) -> list[Profile]:
    return db.query(Profile).filter(Profile.user_id == user.id).order_by(Profile.id).all()


@router.get("/profiles")
def profiles(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Every profile with its numbers: applications, sent, questions, unanswered questions."""
    apps = Counter()
    sent = Counter()
    last = {}
    for pid, status, created in db.query(Application.profile_id, Application.status, Application.created_at) \
            .filter(Application.user_id == user.id):
        apps[pid] += 1
        sent[pid] += status in SENT
        if pid not in last or created > last[pid]:
            last[pid] = created
    questions, unanswered = Counter(), Counter()
    for pid, answer in db.query(Answer.profile_id, Answer.answer).filter(Answer.user_id == user.id):
        questions[pid] += 1
        unanswered[pid] += not answer
    out = []
    for p in _profiles(db, user):
        item = profile_out(p)
        item["stats"] = {"applications": apps[p.id], "sent": sent[p.id], "questions": questions[p.id],
                         "unanswered": unanswered[p.id], "last_application_at": last[p.id].isoformat() if p.id in last else None}
        out.append(item)
    return out


def _rows(db: Session, user: User, key: str, profile_ids=None) -> list[Answer]:
    q = db.query(Answer).filter(Answer.user_id == user.id, Answer.question_norm == key)
    if profile_ids is not None:
        q = q.filter(Answer.profile_id.in_(profile_ids))
    return q.all()


def _profile_ids(db: Session, user: User, value) -> list[int]:
    """The given profiles of the user, or all of them when value is empty."""
    mine = [p.id for p in _profiles(db, user)]
    if not value:
        return mine
    ids = [int(v) for v in value]
    if set(ids) - set(mine):
        raise HTTPException(400, "Unknown profile")
    return ids


@router.get("/questions")
def questions(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """One row per question (by its normalized wording), with each profile's answer. Answers that apply
    to every profile (no profile) are in "shared"."""
    rows = db.query(Answer).filter(Answer.user_id == user.id).order_by(Answer.id).all()
    by_key: dict[str, dict] = {}
    for a in rows:
        key = a.question_norm or norm(a.question)
        q = by_key.get(key)
        if q is None:
            q = by_key[key] = {"key": key, "question": a.question, "category": a.category or "Your questions",
                               "type": catalog.ui_type(a.field_type, a.options or []), "options": a.options or [],
                               "answers": {}, "shared": None}
        if not q["options"] and a.options:
            q["options"], q["type"] = a.options, catalog.ui_type(a.field_type, a.options)
        cell = {"id": a.id, "answer": a.answer or "", "hits": a.hits or 0}
        if a.profile_id is None:
            q["shared"] = cell
        else:
            q["answers"][str(a.profile_id)] = cell
    order = {c: i for i, c in enumerate(CATEGORY_ORDER)}
    items = sorted(by_key.values(), key=lambda q: (order.get(q["category"], len(order)), q["question"].lower()))
    return {"profiles": [{"id": p.id, "name": p.name} for p in _profiles(db, user)], "categories": CATEGORY_ORDER,
            "types": list(TYPES), "questions": items}


def _clean_options(value) -> list[str]:
    return [str(o).strip() for o in (value or []) if str(o).strip()]


@router.post("/questions")
def add_question(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {question, type, options, category?, profile_ids? (default: every profile), answers?: {profile id: answer}}.
    Profiles that already have the question keep it (their answer is set when one is given)."""
    question = str(body.get("question") or "").strip()
    if not question:
        raise HTTPException(400, "Enter the question.")
    kind = body.get("type") if body.get("type") in TYPES else "text"
    options = _clean_options(body.get("options")) if kind in ("select", "multiselect") else []
    answers = {str(k): str(v or "") for k, v in (body.get("answers") or {}).items()}
    key = norm(question)
    have = {a.profile_id: a for a in _rows(db, user, key)}
    added = 0
    for pid in _profile_ids(db, user, body.get("profile_ids")):
        a = have.get(pid)
        if a is None:
            a = Answer(user_id=user.id, profile_id=pid, question=question, question_norm=key, field_type=kind, options=options,
                       category=str(body.get("category") or "Your questions"), answer="")
            db.add(a)
            added += 1
        if str(pid) in answers:
            a.answer = answers[str(pid)]
    db.commit()
    return {"added": added, "key": key}


@router.put("/questions")
def edit_question(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {key, question?, type?, options?, category?}: changes the question for every profile that has it."""
    rows = _rows(db, user, str(body.get("key") or ""))
    if not rows:
        raise HTTPException(404, "Question not found")
    if "type" in body and body["type"] not in TYPES:
        raise HTTPException(400, "Unknown answer type")
    question = str(body.get("question") or "").strip()
    for a in rows:
        if question:
            a.question, a.question_norm = question, norm(question)
        if "type" in body:
            a.field_type = body["type"]
        if "options" in body:
            a.options = _clean_options(body["options"])
        if body.get("category"):
            a.category = str(body["category"])
    db.commit()
    return {"updated": len(rows), "key": rows[0].question_norm}


@router.post("/questions/delete")
def delete_question(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {key, profile_ids? (default: every profile, and the shared answer)}."""
    ids = body.get("profile_ids")
    rows = _rows(db, user, str(body.get("key") or ""), _profile_ids(db, user, ids) if ids else None)
    for a in rows:
        db.delete(a)
    db.commit()
    return {"deleted": len(rows)}


@router.post("/questions/copy")
def copy_answer(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {key, from_profile_id, to_profile_ids? (default: every other profile), overwrite? (default false)}.
    Gives other profiles the same answer; the question is added to profiles that lack it."""
    key = str(body.get("key") or "")
    source = own_profile(db, user, int(body.get("from_profile_id") or 0))
    rows = {a.profile_id: a for a in _rows(db, user, key)}
    origin = rows.get(source.id)
    if origin is None or not origin.answer:
        raise HTTPException(400, "That profile has no answer to copy.")
    targets = [p for p in _profile_ids(db, user, body.get("to_profile_ids")) if p != source.id]
    changed = 0
    for pid in targets:
        a = rows.get(pid)
        if a is None:
            a = Answer(user_id=user.id, profile_id=pid, question=origin.question, question_norm=origin.question_norm,
                       field_type=origin.field_type, options=origin.options or [], category=origin.category, answer="")
            db.add(a)
        if a.answer and not body.get("overwrite"):
            continue
        a.answer = origin.answer
        changed += 1
    db.commit()
    return {"copied": changed}


@router.post("/answers/{profile_id}")
def set_answer(profile_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {key, answer}: the profile's answer to a question, added to the profile when it lacks the question."""
    own_profile(db, user, profile_id)
    rows = {a.profile_id: a for a in _rows(db, user, str(body.get("key") or ""))}
    if not rows:
        raise HTTPException(404, "Question not found")
    a = rows.get(profile_id)
    if a is None:
        model = next(iter(rows.values()))
        a = Answer(user_id=user.id, profile_id=profile_id, question=model.question, question_norm=model.question_norm,
                   field_type=model.field_type, options=model.options or [], category=model.category)
        db.add(a)
    a.answer = str(body.get("answer") or "")
    db.commit()
    return {"id": a.id, "answer": a.answer, "hits": a.hits or 0}
