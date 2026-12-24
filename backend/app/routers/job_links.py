"""Web dashboard API: fetched job links, their bid status, fetch runs."""
from collections import Counter
from datetime import timedelta

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy import String, and_, cast, func, literal_column, or_, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Application, JobLinkBid, User, now
from ..security import current_user
from ..services.job_links import (BID_STATUSES, RUN_COUNTS, SOURCES, events_table, fetcher_tables_exist,
                                  jobs_table, remove_jobs, runs_table, set_bid, source_label, sync_extension)

router = APIRouter(prefix="/api/job-links")
J = jobs_table.c
B = JobLinkBid.__table__.c
WORK_MODES = ["remote", "hybrid", "onsite", "unspecified"]
JOB_TYPES = ["full_time", "part_time", "contract", "internship", "temporary"]
# open | closed: left the company's job site | expired: dropped out of a job board's feed
JOB_STATUSES = ["open", "closed", "expired"]
SORTS = {
    "newest": [J.first_seen_at.desc(), J.id.desc()],
    "published": [J.first_published.desc().nulls_last(), J.id.desc()],
    "company": [J.company.asc(), J.title.asc()],
    "title": [J.title.asc(), J.company.asc()],
    "salary": [J.salary_max.desc().nulls_last(), J.id.desc()],
    "bid_updated": [B.status_changed_at.desc().nulls_last(), J.id.desc()],
}
LIST_COLUMNS = [J.id, J.source, J.board, J.job_id, J.company, J.company_key, J.title, J.url, J.source_url, J.location,
                J.department, J.work_mode, J.job_type, J.salary_min, J.salary_max, J.salary_currency, J.salary_period,
                J.keywords, J.status, J.first_published, J.first_seen_at, J.last_seen_at, J.closed_at,
                B.status.label("bid_status"), B.status_source.label("bid_source"), B.notes.label("bid_notes"),
                B.application_id.label("bid_application_id"), B.status_changed_at.label("bid_changed_at")]


def _iso(value):
    return value.isoformat() if value else None


def _csv(value: str) -> list[str]:
    return [v.strip() for v in (value or "").split(",") if v.strip()]


def _from(user_id: int):
    return jobs_table.outerjoin(JobLinkBid.__table__, and_(B.source == J.source, B.job_id == J.job_id, B.user_id == user_id))


def _job_out(r) -> dict:
    return {
        "id": r.id, "source": r.source, "source_label": source_label(r.source), "board": r.board, "job_id": r.job_id,
        "company": r.company or r.board, "company_key": r.company_key, "title": r.title,
        "url": r.url or r.source_url, "source_url": r.source_url, "location": r.location,
        "department": r.department, "work_mode": r.work_mode, "job_type": r.job_type,
        "salary": {"min": r.salary_min, "max": r.salary_max, "currency": r.salary_currency, "period": r.salary_period}
        if r.salary_max is not None else None,
        "keywords": r.keywords or [], "status": r.status, "first_published": _iso(r.first_published),
        "first_seen_at": _iso(r.first_seen_at), "last_seen_at": _iso(r.last_seen_at), "closed_at": _iso(r.closed_at),
        "bid": {"status": r.bid_status or "new", "source": r.bid_source, "notes": r.bid_notes or "",
                "application_id": r.bid_application_id, "changed_at": _iso(r.bid_changed_at)},
    }


def _empty_list(page: int, page_size: int) -> dict:
    return {"total": 0, "page": page, "page_size": page_size, "items": [], "fetcher_ready": False}


@router.get("")
def list_job_links(q: str = "", bid_status: str = "", status: str = "", work_mode: str = "", job_type: str = "",
                   source: str = "", company: str = "", keyword: str = "", salary: bool = False, days: int = 0,
                   sort: str = "newest", page: int = 1, page_size: int = 25,
                   user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Comma-separated values are OR-ed within a filter; filters are AND-ed. company is a company_key
    (the same company on every source)."""
    page, page_size = max(1, page), min(max(1, page_size), 200)
    if not fetcher_tables_exist(db):
        return _empty_list(page, page_size)
    sync_extension(db, user.id)
    query = select(*LIST_COLUMNS).select_from(_from(user.id))
    if q.strip():
        like = f"%{q.strip()}%"
        query = query.where(or_(J.title.ilike(like), J.company.ilike(like), J.board.ilike(like),
                                J.location.ilike(like), J.department.ilike(like), B.notes.ilike(like)))
    if statuses := [s for s in _csv(bid_status) if s in BID_STATUSES]:
        cond = B.status.in_(statuses)
        query = query.where(or_(cond, B.status.is_(None)) if "new" in statuses else cond)
    if job_statuses := [s for s in _csv(status) if s in JOB_STATUSES]:
        query = query.where(J.status.in_(job_statuses))
    if modes := _csv(work_mode):
        query = query.where(J.work_mode.in_(modes))
    if types := _csv(job_type):
        query = query.where(J.job_type.in_(types))
    if sources := _csv(source):
        query = query.where(J.source.in_(sources))
    if companies := _csv(company):
        query = query.where(J.company_key.in_(companies))
    if words := _csv(keyword):
        query = query.where(or_(*(cast(J.keywords, String).ilike(f'%"{w}"%') for w in words)))
    if salary:
        query = query.where(J.salary_max.is_not(None))
    if days > 0:
        query = query.where(J.first_seen_at >= now() - timedelta(days=days))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.execute(query.order_by(*SORTS.get(sort, SORTS["newest"])).offset((page - 1) * page_size).limit(page_size)).all()
    return {"total": total, "page": page, "page_size": page_size, "items": [_job_out(r) for r in rows], "fetcher_ready": True}


def _sources_out(db: Session, where=()) -> list[dict]:
    """Every known source with its job count, then any other source found in the table."""
    counts = dict(db.execute(select(J.source, func.count()).where(*where).group_by(J.source)).all())
    names = list(SOURCES) + sorted(set(counts) - set(SOURCES))
    return [{"source": s, "label": source_label(s), "company_site": SOURCES.get(s, {}).get("company_site", False),
             "count": counts.get(s, 0)} for s in names]


@router.get("/meta")
def meta(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Values for the filters: sources, companies, keywords, statuses."""
    out = {"bid_statuses": BID_STATUSES, "work_modes": WORK_MODES, "job_types": JOB_TYPES, "job_statuses": JOB_STATUSES,
           "sources": [], "companies": [], "keywords": []}
    if not fetcher_tables_exist(db):
        return out
    out["sources"] = _sources_out(db)
    companies = db.execute(select(J.company_key, func.max(J.company), func.count(), func.string_agg(func.distinct(J.source), literal_column("','")))
                           .group_by(J.company_key).order_by(func.lower(func.max(J.company)))).all()
    out["companies"] = [{"key": k, "company": c or k, "count": n, "sources": sorted((s or "").split(","))} for k, c, n, s in companies if k]
    words = Counter()
    for (kws,) in db.execute(select(J.keywords)):
        words.update(kws or [])
    out["keywords"] = [{"keyword": w, "count": n} for w, n in words.most_common()]
    return out


@router.get("/stats")
def stats(tz_offset_min: int = 0, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not fetcher_tables_exist(db):
        return {"fetcher_ready": False}
    sync_extension(db, user.id)
    joined = _from(user.id)
    jobs = dict(db.execute(select(J.status, func.count()).group_by(J.status)).all())
    open_jobs = J.status == "open"
    day_ago, week_ago = now() - timedelta(days=1), now() - timedelta(days=7)
    count = lambda *where: db.scalar(select(func.count()).select_from(joined).where(*where))  # noqa: E731
    bid_status = func.coalesce(B.status, literal_column("'new'"))
    bids = dict(db.execute(select(bid_status, func.count()).select_from(joined).group_by(bid_status)).all())
    modes = dict(db.execute(select(J.work_mode, func.count()).where(open_jobs).group_by(J.work_mode)).all())
    # New jobs per day, on the browser's clock.
    offset = timedelta(minutes=tz_offset_min)
    today = (now() + offset).date()
    per_day = Counter((seen + offset).date() for (seen,) in db.execute(select(J.first_seen_at).where(J.first_seen_at >= now() - timedelta(days=15))))
    daily = [{"date": (today - timedelta(days=i)).isoformat(), "count": per_day[today - timedelta(days=i)]} for i in range(13, -1, -1)]
    runs = db.execute(select(runs_table).order_by(runs_table.c.id.desc()).limit(5)).mappings().all()
    return {
        "fetcher_ready": True,
        "jobs": {"total": sum(jobs.values()), "open": jobs.get("open", 0), "closed": jobs.get("closed", 0),
                 "expired": jobs.get("expired", 0),
                 "companies": db.scalar(select(func.count(func.distinct(J.company_key))).where(open_jobs)),
                 "new_24h": count(J.first_seen_at >= day_ago), "new_7d": count(J.first_seen_at >= week_ago),
                 "with_salary": count(open_jobs, J.salary_max.is_not(None)),
                 "open_not_bid": count(open_jobs, or_(B.status.is_(None), B.status == "new"))},
        "bids": {s: bids.get(s, 0) for s in BID_STATUSES},
        "work_modes": {m: modes.get(m, 0) for m in WORK_MODES},
        "sources": [s for s in _sources_out(db, (open_jobs,)) if s["count"]],
        "daily": daily,
        "runs": [_run_out(r) for r in runs],
    }


def _run_out(r) -> dict:
    out = {k: r[k] or 0 for k in RUN_COUNTS}
    out.update(id=r["id"], started_at=_iso(r["started_at"]), finished_at=_iso(r["finished_at"]),
               per_source=r["per_source"] or {}, errors=r["errors"] or {})
    return out


@router.get("/runs")
def runs(page: int = 1, page_size: int = 20, user: User = Depends(current_user), db: Session = Depends(get_db)):
    page, page_size = max(1, page), min(max(1, page_size), 100)
    if not fetcher_tables_exist(db):
        return _empty_list(page, page_size)
    total = db.scalar(select(func.count()).select_from(runs_table))
    rows = db.execute(select(runs_table).order_by(runs_table.c.id.desc()).offset((page - 1) * page_size).limit(page_size)).mappings().all()
    return {"total": total, "page": page, "page_size": page_size, "items": [_run_out(r) for r in rows], "fetcher_ready": True}


def _job_row(db: Session, user_id: int, job_id: int):
    if not fetcher_tables_exist(db):
        raise HTTPException(404, "Job not found")
    row = db.execute(select(*LIST_COLUMNS, J.description, J.salary_text, J.office)
                     .select_from(_from(user_id)).where(J.id == job_id)).first()
    if not row:
        raise HTTPException(404, "Job not found")
    return row


@router.get("/{job_id}")
def get_job_link(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    r = _job_row(db, user.id, job_id)
    out = _job_out(r)
    out.update(description=r.description or "", salary_text=r.salary_text or "", office=r.office or "")
    events = db.execute(select(events_table).where(events_table.c.job_id == job_id).order_by(events_table.c.id.desc())).mappings().all()
    out["events"] = [{"event": e["event"], "detail": e["detail"] or {}, "created_at": _iso(e["created_at"])} for e in events]
    out["application"] = None
    if r.bid_application_id and (a := db.get(Application, r.bid_application_id)) and a.user_id == user.id:
        out["application"] = {"id": a.id, "status": a.status, "profile_name": a.profile.name if a.profile else "",
                              "resume_name": a.resume_name, "created_at": _iso(a.created_at), "applied_at": _iso(a.applied_at)}
    return out


def _check_status(status) -> str | None:
    if status is not None and status not in BID_STATUSES:
        raise HTTPException(400, f"Unknown bid status: {status}")
    return status


@router.put("/{job_id}/bid")
def update_bid(job_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {"status": one of BID_STATUSES, "notes": "..."}; either may be left out."""
    r = _job_row(db, user.id, job_id)
    notes = body.get("notes")
    set_bid(db, user.id, r.source, r.job_id, r.board, _check_status(body.get("status")), None if notes is None else str(notes))
    db.commit()
    return _job_out(_job_row(db, user.id, job_id))


@router.post("/bulk-bid")
def bulk_bid(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {"ids": [job ids], "status": "..."}."""
    status = _check_status(body.get("status"))
    ids = [int(i) for i in body.get("ids") or []][:1000]
    if not status or not ids or not fetcher_tables_exist(db):
        raise HTTPException(400, "Choose jobs and a status")
    rows = db.execute(select(J.source, J.job_id, J.board).where(J.id.in_(ids))).all()
    for source, job_ref, board in rows:
        set_bid(db, user.id, source, job_ref, board, status)
    db.commit()
    return {"updated": len(rows)}


@router.delete("/{job_id}")
def remove_job_link(job_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Removes the job from the dashboard for good: the fetcher will not save it again."""
    if not remove_jobs(db, user.id, [job_id]):
        raise HTTPException(404, "Job not found")
    return {"removed": 1}


@router.post("/bulk-remove")
def bulk_remove(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Body: {"ids": [job ids]}."""
    ids = [int(i) for i in body.get("ids") or []][:1000]
    if not ids:
        raise HTTPException(400, "Choose jobs to remove")
    return {"removed": remove_jobs(db, user.id, ids)}
