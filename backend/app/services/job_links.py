"""Jobs fetched by job-link-fetching/job_fetcher.py and their bid status.

The fetcher owns fetched_jobs, fetched_job_events and job_fetch_runs and creates them; they are
described here with their own MetaData so the backend's create_all never creates or alters them.
Every job has a source (greenhouse, lever, ashby, remoteok, ...) and its id on that source.
The backend owns job_link_bids (models.JobLinkBid), keyed by (user, source, job id)."""
import re
from datetime import datetime, timezone
from urllib.parse import urlsplit

from sqlalchemy import (JSON, Column, DateTime, Float, Integer, MetaData, String, Table, Text, delete, func,
                        inspect, or_, select, text, tuple_)
from sqlalchemy.orm import Session

from ..models import Application, Job, JobLinkBid, RemovedJobLink, now

_meta = MetaData()

jobs_table = Table(
    "fetched_jobs", _meta,
    Column("id", Integer, primary_key=True),
    Column("source", String), Column("board", String), Column("job_id", String),
    Column("company", String), Column("company_key", String), Column("title", String),
    Column("url", Text), Column("source_url", Text), Column("location", String), Column("department", String),
    Column("office", String), Column("work_mode", String), Column("job_type", String),
    Column("salary_min", Float), Column("salary_max", Float), Column("salary_currency", String),
    Column("salary_period", String), Column("salary_text", Text), Column("description", Text),
    Column("keywords", JSON), Column("status", String),
    Column("first_published", DateTime(timezone=True)), Column("source_updated_at", DateTime(timezone=True)),
    Column("first_seen_at", DateTime(timezone=True)), Column("last_seen_at", DateTime(timezone=True)),
    Column("status_changed_at", DateTime(timezone=True)), Column("closed_at", DateTime(timezone=True)),
)

events_table = Table(
    "fetched_job_events", _meta,
    Column("id", Integer, primary_key=True), Column("job_id", Integer), Column("event", String),
    Column("detail", JSON), Column("created_at", DateTime(timezone=True)),
)

RUN_COUNTS = ("per_company", "lists", "lists_failed", "companies", "jobs_listed", "jobs_matched", "jobs_kept",
              "new", "updated", "closed", "expired", "reopened", "replaced")
runs_table = Table(
    "job_fetch_runs", _meta,
    Column("id", Integer, primary_key=True),
    Column("started_at", DateTime(timezone=True)), Column("finished_at", DateTime(timezone=True)),
    *(Column(name, Integer) for name in RUN_COUNTS),
    Column("per_source", JSON), Column("errors", JSON),
)

BID_STATUSES = ["new", "bidding", "applied", "interview", "offer", "rejected", "skipped"]
# Extension application status -> bid status. Anything else (started, generated, filled, error, ...) is "bidding".
FROM_APPLICATION = {"applied": "applied", "interview": "interview", "offer": "offer", "rejected": "rejected"}

# The sources of job-link-fetching/sources.py, in its order. company_site: the company's own job site
# on that service; otherwise a job board with jobs of many companies.
SOURCES = {
    "greenhouse": {"label": "Greenhouse", "company_site": True},
    "lever": {"label": "Lever", "company_site": True},
    "ashby": {"label": "Ashby", "company_site": True},
    "workable": {"label": "Workable", "company_site": True},
    "recruitee": {"label": "Recruitee", "company_site": True},
    "smartrecruiters": {"label": "SmartRecruiters", "company_site": True},
    "remoteok": {"label": "Remote OK", "company_site": False},
    "remotive": {"label": "Remotive", "company_site": False},
    "himalayas": {"label": "Himalayas", "company_site": False},
    "jobicy": {"label": "Jobicy", "company_site": False},
    "arbeitnow": {"label": "Arbeitnow", "company_site": False},
    "weworkremotely": {"label": "We Work Remotely", "company_site": False},
    "workingnomads": {"label": "Working Nomads", "company_site": False},
}


def source_label(source: str | None) -> str:
    return SOURCES.get(source or "", {}).get("label") or (source or "")


# The job's id on its source, read from a job link, for the sources whose ids are in their links.
# Other links (Recruitee, company career pages) are matched with the saved jobs' links.
_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
_ID_IN_URL = [
    ("greenhouse", re.compile(r"[?&]gh_jid=(\d+)")),
    ("greenhouse", re.compile(r"greenhouse\.io/.*[?&]token=(\d+)")),
    ("greenhouse", re.compile(r"greenhouse\.io/[\w-]+/jobs/(\d+)")),
    ("lever", re.compile(rf"lever\.co/[^/?#]+/({_UUID})")),
    ("ashby", re.compile(rf"ashbyhq\.com/[^/?#]+/({_UUID})")),
    ("ashby", re.compile(rf"[?&]ashby_jid=({_UUID})")),
    ("workable", re.compile(r"workable\.com/(?:[^/?#]+/)?j/([0-9A-Fa-f]{10})\b")),
    ("smartrecruiters", re.compile(r"smartrecruiters\.com/[^/?#]+/(\d{6,})")),
    ("remoteok", re.compile(r"remoteok\.com/remote-jobs/(?:[^/?#]*-)?(\d+)/?(?:[?#]|$)", re.I)),
    ("jobicy", re.compile(r"jobicy\.com/jobs/(\d+)")),
    ("workingnomads", re.compile(r"workingnomads\.com/job/go/(\d+)")),
]
_tables_seen = False


def fetcher_tables_exist(db: Session) -> bool:
    """False until the fetcher has run once and created its tables."""
    global _tables_seen
    if not _tables_seen:
        _tables_seen = inspect(db.get_bind()).has_table("fetched_jobs")
    return _tables_seen


def job_ref_of(url: str) -> tuple[str, str] | None:
    """(source, job id) when the link shows them."""
    for source, pattern in _ID_IN_URL:
        if m := pattern.search(url or ""):
            job_id = m.group(1)
            return source, job_id.upper() if source == "workable" else job_id.lower() if source in ("lever", "ashby") else job_id
    return None


def _plain_url(url: str) -> str:
    """The link without its query, fragment, trailing slash and "www.", lower case: how links are compared."""
    parts = urlsplit((url or "").strip())
    host = parts.netloc.lower().removeprefix("www.")
    return f"{host}{parts.path.rstrip('/')}".lower() if host else ""


def _sql_plain(column):
    """_plain_url in SQL (Postgres)."""
    no_query = func.split_part(func.split_part(column, "?", 1), "#", 1)
    no_scheme = func.regexp_replace(func.lower(no_query), r"^[a-z]+://(www\.)?", "")
    return func.rtrim(no_scheme, "/")


def _refs_by_url(db: Session, urls: list[str]) -> dict[str, tuple[str, str, str]]:
    """plain link -> (source, job id, board) of the saved job with that link."""
    plain = sorted({p for p in map(_plain_url, urls) if p})
    if not plain or not fetcher_tables_exist(db):
        return {}
    J = jobs_table.c
    out = {}
    for start in range(0, len(plain), 500):
        chunk = plain[start:start + 500]
        for column in (J.url, J.source_url):
            key = _sql_plain(column)
            for k, source, job_id, board in db.execute(select(key, J.source, J.job_id, J.board).where(key.in_(chunk))):
                out.setdefault(k, (source, job_id, board))
    return out


def _aware(value: datetime | None) -> datetime:
    if value is None:
        return datetime.min.replace(tzinfo=timezone.utc)
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def sync_extension(db: Session, user_id: int) -> None:
    """Give fetched jobs the status of the extension's applications to them (matched by the job id
    in the application's link, or else by the link itself). The newer change wins: a status set on
    the web dashboard after the application's last change is kept."""
    rows = db.query(Application.id, Application.status, Application.updated_at, Job.url) \
        .join(Job, Application.job_id == Job.id) \
        .filter(Application.user_id == user_id) \
        .order_by(Application.updated_at, Application.id).all()
    if not rows:
        return
    by_url = _refs_by_url(db, [url for *_, url in rows if not job_ref_of(url)])
    latest = {}
    for app_id, status, updated, url in rows:
        ref = job_ref_of(url) or (by_url.get(_plain_url(url)) or (None, None, None))[:2]
        if ref[0]:
            latest[ref] = (app_id, status, _aware(updated))  # ascending order: the newest wins
    if not latest:
        return
    bids = {(b.source, b.job_id): b for b in db.query(JobLinkBid).filter(
        JobLinkBid.user_id == user_id, tuple_(JobLinkBid.source, JobLinkBid.job_id).in_(list(latest)))}
    boards = {}
    if fetcher_tables_exist(db):
        J = jobs_table.c
        boards = {(s, j): b for s, j, b in db.execute(select(J.source, J.job_id, J.board).where(tuple_(J.source, J.job_id).in_(list(latest))))}
    changed = False
    for (source, job_id), (app_id, status, updated) in latest.items():
        target = FROM_APPLICATION.get(status, "bidding")
        bid = bids.get((source, job_id))
        if bid is None:
            db.add(JobLinkBid(user_id=user_id, source=source, job_id=job_id, board=boards.get((source, job_id), ""),
                              status=target, status_source="extension", application_id=app_id, status_changed_at=updated))
            changed = True
            continue
        if bid.application_id != app_id:
            bid.application_id, changed = app_id, True
        if not bid.board and boards.get((source, job_id)):
            bid.board, changed = boards[(source, job_id)], True
        if bid.status != target and updated > _aware(bid.status_changed_at):
            bid.status, bid.status_source, bid.status_changed_at, changed = target, "extension", updated, True
    if changed:
        db.commit()


def set_bid(db: Session, user_id: int, source: str, job_id: str, board: str,
            status: str | None = None, notes: str | None = None) -> JobLinkBid:
    bid = db.query(JobLinkBid).filter(JobLinkBid.user_id == user_id, JobLinkBid.source == source,
                                      JobLinkBid.job_id == job_id).first()
    if bid is None:
        bid = JobLinkBid(user_id=user_id, source=source, job_id=job_id, board=board, status="new", notes="")
        db.add(bid)
    if status is not None and status != bid.status:
        bid.status, bid.status_source, bid.status_changed_at = status, "manual", now()
    if notes is not None:
        bid.notes = notes
    return bid


def remove_jobs(db: Session, user_id: int, ids: list[int]) -> int:
    """Delete fetched jobs (with their history and bid status) and remember them in job_link_removed,
    which the fetcher reads, so they are not saved again. Returns how many were removed."""
    if not ids or not fetcher_tables_exist(db):
        return 0
    J = jobs_table.c
    rows = db.execute(select(J.id, J.source, J.job_id, J.board, J.company, J.title, J.url, J.source_url)
                      .where(J.id.in_(ids))).all()
    if not rows:
        return 0
    refs = [(r.source, r.job_id) for r in rows]
    known = set(db.execute(select(RemovedJobLink.source, RemovedJobLink.job_id)
                           .where(tuple_(RemovedJobLink.source, RemovedJobLink.job_id).in_(refs))).all())
    for r in rows:
        if (r.source, r.job_id) not in known:
            known.add((r.source, r.job_id))
            db.add(RemovedJobLink(source=r.source, job_id=r.job_id, board=r.board or "", company=r.company or "",
                                  title=r.title or "", url=r.url or r.source_url or "", removed_by=user_id))
    db.execute(delete(JobLinkBid).where(tuple_(JobLinkBid.source, JobLinkBid.job_id).in_(refs)))
    row_ids = [r.id for r in rows]
    db.execute(delete(events_table).where(events_table.c.job_id.in_(row_ids)))
    db.execute(delete(jobs_table).where(J.id.in_(row_ids)))
    db.commit()
    return len(rows)


def migrate_bids(engine) -> None:
    """The first job_link_bids was keyed by the Greenhouse job id (gh_id). Key it by (source, job_id):
    run after the backend has added the new columns."""
    if engine.dialect.name != "postgresql":
        return
    columns = {c["name"] for c in inspect(engine).get_columns("job_link_bids")}
    if "gh_id" not in columns:
        return
    with engine.begin() as conn:
        conn.execute(text("UPDATE job_link_bids SET source = 'greenhouse', job_id = gh_id::text WHERE job_id IS NULL"))
        conn.execute(text("ALTER TABLE job_link_bids DROP CONSTRAINT IF EXISTS job_link_bids_user_id_gh_id_key"))
        conn.execute(text("ALTER TABLE job_link_bids DROP COLUMN gh_id"))
        conn.execute(text("ALTER TABLE job_link_bids ALTER COLUMN source SET NOT NULL"))
        conn.execute(text("ALTER TABLE job_link_bids ALTER COLUMN job_id SET NOT NULL"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_job_link_bids_source ON job_link_bids (source)"))
        conn.execute(text("ALTER TABLE job_link_bids ADD CONSTRAINT uq_job_link_bids_user_source_job UNIQUE (user_id, source, job_id)"))
