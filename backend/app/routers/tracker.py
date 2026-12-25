"""Web dashboard API for the applications made with the extension: a list with filters, details,
the job page screenshot (thumbnail and full), CSV export, and per-profile results.

Status changes and notes go through PUT /api/applications/{id} (routers/applications.py), which keeps
the status history and the job links' bid status in step."""
import csv
import io
from collections import Counter, OrderedDict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, Response
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..models import Application, ApplicationEvent, Profile, User, now
from ..security import current_user

router = APIRouter(prefix="/api/tracker")

# Application status -> group shown on the dashboard. "filled": the extension filled the form; it cannot
# see the form being sent, so a filled application counts as sent.
GROUP = {"started": "in_progress", "generating": "in_progress", "stopped": "in_progress", "generated": "in_progress",
         "error": "in_progress", "filled": "applied", "applied": "applied",
         "interview": "interview", "offer": "offer", "rejected": "rejected"}
GROUPS = ["in_progress", "applied", "interview", "offer", "rejected"]
SENT = {"applied", "interview", "offer", "rejected"}  # groups of applications that were sent
FOLLOW_UP_DAYS = 7  # an application sent this long ago with no answer is due a follow-up
SORTS = ("newest", "sent", "waiting", "company")
THUMB_WIDTH = 480


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _load(db: Session, user: User) -> list[tuple[Application, dict]]:
    """Every application of the user with the facts the list needs, newest first."""
    apps = db.query(Application).options(joinedload(Application.job), joinedload(Application.profile)) \
        .filter(Application.user_id == user.id).order_by(Application.id.desc()).all()
    first_fill, last_status = {}, {}
    if apps:
        for app_id, kind, created in db.query(ApplicationEvent.application_id, ApplicationEvent.type, ApplicationEvent.created_at) \
                .filter(ApplicationEvent.application_id.in_([a.id for a in apps]), ApplicationEvent.type.in_(("autofill", "status"))):
            created = _aware(created)
            if kind == "autofill":
                first_fill[app_id] = min(first_fill.get(app_id, created), created)
            else:
                last_status[app_id] = max(last_status.get(app_id, created), created)
    today = now()
    out = []
    for a in apps:
        group = GROUP.get(a.status, "in_progress")
        sent_at = _aware(a.applied_at) or first_fill.get(a.id) or (_aware(a.updated_at) if group in SENT else None)
        if group not in SENT:
            sent_at = None
        last = max(filter(None, (sent_at, last_status.get(a.id), _aware(a.created_at))))
        waiting = (today - last).days if group == "applied" else None
        shot = (a.files or {}).get("jd_screenshot")
        out.append((a, {
            "group": group, "sent_at": sent_at, "last_activity_at": last, "waiting_days": waiting,
            "follow_up": waiting is not None and waiting >= FOLLOW_UP_DAYS,
            "has_screenshot": bool(shot) and Path(shot).is_file(),
        }))
    return out


def _item(a: Application, f: dict) -> dict:
    j = a.job
    return {
        "id": a.id, "status": a.status, "group": f["group"], "stage": a.stage, "error": a.error, "mode": a.mode,
        "profile_id": a.profile_id, "profile_name": a.profile.name if a.profile else "",
        "job": {"id": j.id, "url": j.url, "title": j.title, "company": j.company, "location": j.location,
                "salary": j.salary, "is_remote": j.is_remote, "source": j.source},
        "resume_name": a.resume_name, "resume_template": a.resume_template, "notes": a.notes,
        "autofill_total": a.autofill_total, "autofill_filled": a.autofill_filled,
        "files": sorted(k for k, p in (a.files or {}).items() if p and Path(p).is_file()),
        "has_screenshot": f["has_screenshot"], "created_at": _iso(_aware(a.created_at)), "sent_at": _iso(f["sent_at"]),
        "last_activity_at": _iso(f["last_activity_at"]), "waiting_days": f["waiting_days"], "follow_up": f["follow_up"],
    }


def _filtered(rows, q: str, profile_id: int, group: str, days: int, follow_up: bool, screenshot: bool):
    """Filters other than group, then group: the counts per group come from the first step."""
    words = q.lower().split()
    since = now() - timedelta(days=days) if days > 0 else None
    out = []
    for a, f in rows:
        if profile_id and a.profile_id != profile_id:
            continue
        if since and _aware(a.created_at) < since:
            continue
        if follow_up and not f["follow_up"]:
            continue
        if screenshot and not f["has_screenshot"]:
            continue
        if words:
            text = " ".join((a.job.title or "", a.job.company or "", a.job.location or "", a.job.url or "",
                             a.notes or "", a.resume_name or "")).lower()
            if not all(w in text for w in words):
                continue
        out.append((a, f))
    counts = Counter(f["group"] for _, f in out)
    groups = [g for g in group.split(",") if g in GROUPS]
    if groups:
        out = [(a, f) for a, f in out if f["group"] in groups]
    return out, counts


def _sorted(rows, sort: str):
    old = datetime.min.replace(tzinfo=timezone.utc)
    if sort == "sent":
        return sorted(rows, key=lambda r: (r[1]["sent_at"] or old, r[0].id), reverse=True)
    if sort == "waiting":
        return sorted(rows, key=lambda r: (r[1]["waiting_days"] is None, -(r[1]["waiting_days"] or 0), -r[0].id))
    if sort == "company":
        return sorted(rows, key=lambda r: ((r[0].job.company or "").lower(), (r[0].job.title or "").lower()))
    return rows  # newest first, as loaded


@router.get("/applications")
def list_applications(q: str = "", profile_id: int = 0, group: str = "", days: int = 0, follow_up: bool = False,
                      screenshot: bool = False, sort: str = "newest", page: int = 1, page_size: int = 25,
                      user: User = Depends(current_user), db: Session = Depends(get_db)):
    """group: comma-separated GROUPS. counts: per group, with the other filters applied."""
    page, page_size = max(1, page), min(max(1, page_size), 200)
    rows, counts = _filtered(_load(db, user), q, profile_id, group, days, follow_up, screenshot)
    rows = _sorted(rows, sort if sort in SORTS else "newest")
    start = (page - 1) * page_size
    return {"total": len(rows), "page": page, "page_size": page_size, "follow_up_days": FOLLOW_UP_DAYS,
            "counts": {g: counts.get(g, 0) for g in GROUPS},
            "items": [_item(a, f) for a, f in rows[start:start + page_size]]}


def _one(db: Session, user: User, app_id: int) -> tuple[Application, dict]:
    for a, f in _load(db, user):
        if a.id == app_id:
            return a, f
    raise HTTPException(404, "Application not found")


@router.get("/applications/{app_id}")
def get_application(app_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, f = _one(db, user, app_id)
    out = _item(a, f)
    events = db.query(ApplicationEvent).filter(ApplicationEvent.application_id == a.id).order_by(ApplicationEvent.id.desc()).all()
    out.update(
        description=a.job.description or "", cover_letter=a.cover_letter or "", output_dir=a.output_dir or "",
        file_names={k: Path(p).name for k, p in (a.files or {}).items() if k in out["files"]},
        events=[{"type": e.type, "detail": e.detail or {}, "created_at": _iso(_aware(e.created_at))} for e in events],
    )
    return out


# Thumbnails: the top of the screenshot (what the job page showed first), small. Kept for the session.
_thumbs: "OrderedDict[tuple[str, float], bytes]" = OrderedDict()


def _thumbnail(path: Path) -> bytes | None:
    try:
        from PIL import Image
    except ImportError:  # pillow not installed: the full picture is sent instead
        return None
    key = (str(path), path.stat().st_mtime)
    if key in _thumbs:
        _thumbs.move_to_end(key)
        return _thumbs[key]
    with Image.open(path) as img:
        img.draft("RGB", (THUMB_WIDTH * 2, img.height * THUMB_WIDTH * 2 // max(img.width, 1)))  # decode JPEG at a smaller scale
        img = img.convert("RGB")
        top = img.crop((0, 0, img.width, min(img.height, img.width * 10 // 16)))
        top.thumbnail((THUMB_WIDTH, THUMB_WIDTH))
        buf = io.BytesIO()
        top.save(buf, "JPEG", quality=78, optimize=True)
    _thumbs[key] = buf.getvalue()
    while len(_thumbs) > 600:
        _thumbs.popitem(last=False)
    return _thumbs[key]


@router.get("/applications/{app_id}/screenshot")
def screenshot(app_id: int, size: str = "full", user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The job page as it was when the resume was made. size: thumb (top of the page, small) or full."""
    a = db.get(Application, app_id)
    if not a or a.user_id != user.id:
        raise HTTPException(404, "Application not found")
    path = Path((a.files or {}).get("jd_screenshot") or "")
    if not path.is_file():
        raise HTTPException(404, "No screenshot for this application")
    headers = {"Cache-Control": "private, max-age=86400"}
    if size == "thumb" and (data := _thumbnail(path)) is not None:
        return Response(data, media_type="image/jpeg", headers=headers)
    return FileResponse(path, media_type="image/jpeg", headers=headers)


@router.get("/export.csv")
def export_csv(q: str = "", profile_id: int = 0, group: str = "", days: int = 0, follow_up: bool = False,
               screenshot: bool = False, sort: str = "newest", user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The list as a spreadsheet, with the same filters."""
    rows, _ = _filtered(_load(db, user), q, profile_id, group, days, follow_up, screenshot)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["id", "profile", "company", "title", "location", "salary", "status", "created", "sent", "waiting days",
                "follow up", "job link", "resume", "notes"])
    for a, f in _sorted(rows, sort if sort in SORTS else "newest"):
        w.writerow([a.id, a.profile.name if a.profile else "", a.job.company, a.job.title, a.job.location, a.job.salary,
                    a.status, _iso(_aware(a.created_at)), _iso(f["sent_at"]), "" if f["waiting_days"] is None else f["waiting_days"],
                    "yes" if f["follow_up"] else "", a.job.url, a.resume_name, a.notes])
    return Response("\ufeff" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="applications-{now().date().isoformat()}.csv"'})


@router.get("/stats")
def stats(tz_offset_min: int = 0, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Per profile: applications sent and the answers to them; sent per day (browser clock); follow-ups due."""
    rows = _load(db, user)
    offset = timedelta(minutes=tz_offset_min)
    today = (now() + offset).date()
    week_ago, month_ago = now() - timedelta(days=7), now() - timedelta(days=30)
    names = dict(db.query(Profile.id, Profile.name).filter(Profile.user_id == user.id).all())
    per = {pid: Counter() for pid in names}
    companies = {pid: set() for pid in names}
    daily = {pid: Counter() for pid in names}
    for a, f in rows:
        c = per.setdefault(a.profile_id, Counter())
        c[f["group"]] += 1
        if f["group"] in SENT:
            c["sent"] += 1
            companies.setdefault(a.profile_id, set()).add((a.job.company or "").strip().lower())
            c["sent_7d"] += f["sent_at"] >= week_ago
            c["sent_30d"] += f["sent_at"] >= month_ago
            daily.setdefault(a.profile_id, Counter())[(f["sent_at"] + offset).date()] += 1
        c["follow_up"] += f["follow_up"]
    days = [today - timedelta(days=i) for i in range(13, -1, -1)]
    profiles = []
    for pid, c in per.items():
        answered = c["interview"] + c["offer"]
        profiles.append({
            "id": pid, "name": names.get(pid, f"Profile {pid}"), "total": sum(c[g] for g in GROUPS),
            **{g: c[g] for g in GROUPS}, "sent": c["sent"], "sent_7d": c["sent_7d"], "sent_30d": c["sent_30d"],
            "companies": len(companies.get(pid, set()) - {""}), "follow_up": c["follow_up"],
            # Interviews and offers per application sent.
            "response_rate": round(answered / c["sent"], 3) if c["sent"] else None,
            "daily": [daily.get(pid, Counter())[d] for d in days],
        })
    profiles.sort(key=lambda p: (-p["sent"], p["name"].lower()))
    totals = Counter()
    for p in profiles:
        totals.update({k: p[k] for k in (*GROUPS, "total", "sent", "sent_7d", "sent_30d", "follow_up")})
    return {
        "follow_up_days": FOLLOW_UP_DAYS, "profiles": profiles, "totals": dict(totals),
        "sent_today": sum(p["daily"][-1] for p in profiles),
        "daily": [{"date": d.isoformat(), "count": sum(p["daily"][i] for p in profiles)} for i, d in enumerate(days)],
    }
