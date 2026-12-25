"""Job link fetcher.

Reads jobs from company job sites (Greenhouse, Lever, Ashby, Workable, Recruitee,
SmartRecruiters; companies in companies/<site>.txt) and job boards (Remote OK, Remotive,
Himalayas, Jobicy, Arbeitnow, We Work Remotely, Working Nomads), keeps the jobs whose title
has a word from keywords.txt and whose location is in the US (parsing.is_us_location; one that names no
place, like "Remote", counts), and saves the newest 5 per company (remote, hybrid and onsite)
into the Bid Assistant database. A company found on several sources counts once, and a job
posted on two sources is saved once (the company's own site wins). The `source` column says
where each job link came from.

A job that leaves a company site is marked closed; one that drops out of a job board's feed
is marked expired (the feed only shows recent jobs, so it may still be open); one that comes
back is marked reopened; changes to an open job are recorded.

It runs in a loop. The wait between runs and the jobs kept per company are on the dashboard's
Settings page, read again before every run.

    python job_fetcher.py                            run in a loop
    python job_fetcher.py --once                     one run, then exit
    python job_fetcher.py --sources lever remoteok   only these sources
    python job_fetcher.py --boards stripe palantir   only these companies (on the company job sites)
    python job_fetcher.py --interval 30              ignore the setting, wait 30 minutes
    python job_fetcher.py --per-company 10           keep 10 per company instead of the setting
    python job_fetcher.py --all                      keep every title, ignore keywords.txt
    python job_fetcher.py --any-country              keep jobs in every country (default: US jobs only)

Tables: fetched_jobs, fetched_job_events (new / updated / closed / expired / reopened),
job_fetch_runs (one row per run with counts per source).
"""
import argparse
import json
import logging
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
from urllib.parse import urlsplit

from sqlalchemy import (JSON, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint,
                        create_engine, delete, func, inspect, select, text)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from parsing import Keywords, TRACKED, build_row, company_key, is_us_location, parse_time, read_keywords, title_key
from sources import FEED, SOURCES, BoardGone, Http, read_companies

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "backend"))
from app import config  # noqa: E402  the backend's DB connection settings

DEFAULT_MINUTES = 60
DEFAULT_PER_COMPANY = 5
MIN_MINUTES = 5
WORKERS = 12
CACHE = HERE / "cache"

log = logging.getLogger("jobs")


def now() -> datetime:
    return datetime.now(timezone.utc)


# ---- tables -----------------------------------------------------------------
class Base(DeclarativeBase):
    pass


class FetchedJob(Base):
    __tablename__ = "fetched_jobs"
    __table_args__ = (UniqueConstraint("source", "board", "job_id", name="uq_fetched_jobs_source_board_job"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    source: Mapped[str] = mapped_column(String(40), index=True)        # where the job link came from: greenhouse, lever, remoteok, ...
    board: Mapped[str] = mapped_column(String(120), index=True)        # the company's token on that site, or "feed" for a job board
    job_id: Mapped[str] = mapped_column(String(200))                   # the job's id on that source
    company: Mapped[str] = mapped_column(String(300), default="")
    company_key: Mapped[str] = mapped_column(String(200), default="", index=True)  # the company across sources ("Stripe, Inc." = "stripe")
    title: Mapped[str] = mapped_column(String(500), default="")
    url: Mapped[str] = mapped_column(Text, default="")                # the job page to open / apply on
    source_url: Mapped[str] = mapped_column(Text, default="")         # the posting on the source
    location: Mapped[str] = mapped_column(String(500), default="")
    department: Mapped[str] = mapped_column(String(500), default="")
    office: Mapped[str] = mapped_column(String(500), default="")
    work_mode: Mapped[str] = mapped_column(String(20), default="unspecified", index=True)  # remote | hybrid | onsite | unspecified
    work_mode_source: Mapped[str] = mapped_column(String(20), default="")                 # source | field | location | title | description | default
    job_type: Mapped[str] = mapped_column(String(20), default="full_time", index=True)    # full_time | part_time | contract | internship | temporary
    job_type_source: Mapped[str] = mapped_column(String(20), default="")                  # source | field | title | description | default
    salary_min: Mapped[float | None] = mapped_column(Float, nullable=True)
    salary_max: Mapped[float | None] = mapped_column(Float, nullable=True)
    salary_currency: Mapped[str] = mapped_column(String(10), default="")
    salary_period: Mapped[str] = mapped_column(String(10), default="")  # year | month | hour
    salary_text: Mapped[str] = mapped_column(Text, default="")
    description: Mapped[str] = mapped_column(Text, default="")          # plain text
    description_html: Mapped[str] = mapped_column(Text, default="")
    custom_fields: Mapped[dict] = mapped_column(JSON, default=dict)     # extra fields from the source (company fields, tags)
    keywords: Mapped[list] = mapped_column(JSON, default=list)          # keywords.txt entries found in the title
    status: Mapped[str] = mapped_column(String(20), default="open", index=True)  # open | closed | expired
    content_hash: Mapped[str] = mapped_column(String(64), default="")
    first_published: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    source_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    status_changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class FetchedJobEvent(Base):
    __tablename__ = "fetched_job_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("fetched_jobs.id", ondelete="CASCADE"), index=True)
    event: Mapped[str] = mapped_column(String(20), index=True)  # new | updated | closed | expired | reopened
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)


class JobFetchRun(Base):
    __tablename__ = "job_fetch_runs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    per_company: Mapped[int] = mapped_column(Integer, default=DEFAULT_PER_COMPANY)
    lists: Mapped[int] = mapped_column(Integer, default=0)          # job lists read: one per company, one per job board
    lists_failed: Mapped[int] = mapped_column(Integer, default=0)
    companies: Mapped[int] = mapped_column(Integer, default=0)      # companies with at least one kept job
    jobs_listed: Mapped[int] = mapped_column(Integer, default=0)
    jobs_matched: Mapped[int] = mapped_column(Integer, default=0)
    jobs_kept: Mapped[int] = mapped_column(Integer, default=0)
    new: Mapped[int] = mapped_column(Integer, default=0)
    updated: Mapped[int] = mapped_column(Integer, default=0)
    closed: Mapped[int] = mapped_column(Integer, default=0)
    expired: Mapped[int] = mapped_column(Integer, default=0)
    reopened: Mapped[int] = mapped_column(Integer, default=0)
    replaced: Mapped[int] = mapped_column(Integer, default=0)
    per_source: Mapped[dict] = mapped_column(JSON, default=dict)    # source -> its counts
    errors: Mapped[dict] = mapped_column(JSON, default=dict)        # "source/board" -> error


def migrate_greenhouse_tables(engine) -> None:
    """The first version saved Greenhouse jobs only, in greenhouse_jobs. Rename it, keeping its rows."""
    names = set(inspect(engine).get_table_names())
    if "greenhouse_jobs" not in names or "fetched_jobs" in names:
        return
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE greenhouse_jobs RENAME TO fetched_jobs"))
        conn.execute(text("ALTER TABLE fetched_jobs RENAME COLUMN gh_id TO job_id"))
        conn.execute(text("ALTER TABLE fetched_jobs ALTER COLUMN job_id TYPE VARCHAR(200) USING job_id::text"))
        conn.execute(text("ALTER TABLE fetched_jobs RENAME COLUMN greenhouse_url TO source_url"))
        conn.execute(text("ALTER TABLE fetched_jobs RENAME COLUMN gh_updated_at TO source_updated_at"))
        conn.execute(text("ALTER TABLE fetched_jobs ADD COLUMN source VARCHAR(40)"))
        conn.execute(text("ALTER TABLE fetched_jobs ADD COLUMN company_key VARCHAR(200)"))
        conn.execute(text("UPDATE fetched_jobs SET source = 'greenhouse'"))
        for uc in inspect(conn).get_unique_constraints("fetched_jobs"):
            conn.execute(text(f'ALTER TABLE fetched_jobs DROP CONSTRAINT "{uc["name"]}"'))
        conn.execute(text("ALTER TABLE fetched_jobs ADD CONSTRAINT uq_fetched_jobs_source_board_job UNIQUE (source, board, job_id)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_fetched_jobs_source ON fetched_jobs (source)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_fetched_jobs_company_key ON fetched_jobs (company_key)"))
        for row_id, company in conn.execute(text("SELECT id, company FROM fetched_jobs")).all():
            conn.execute(text("UPDATE fetched_jobs SET company_key = :k WHERE id = :i"), {"k": company_key(company or ""), "i": row_id})
        if "greenhouse_job_events" in names:
            conn.execute(text("ALTER TABLE greenhouse_job_events RENAME TO fetched_job_events"))
    log.info("Renamed greenhouse_jobs to fetched_jobs (its jobs kept, source = greenhouse). greenhouse_fetch_runs is no longer used.")


def drop_compat_views(engine) -> None:
    """An earlier version showed fetched_jobs to the backend as the views greenhouse_jobs and
    greenhouse_job_events. The backend reads fetched_jobs now."""
    if engine.dialect.name != "postgresql":
        return
    views = set(inspect(engine).get_view_names())
    with engine.begin() as conn:
        for name in ("greenhouse_job_events", "greenhouse_jobs"):
            if name in views:
                conn.execute(text(f"DROP VIEW {name}"))
                log.info("Dropped the view %s (the backend reads fetched_jobs now)", name)


def read_bid_jobs(engine) -> set[tuple[str, str]]:
    """(source, job_id) of the jobs someone has bid on (status other than "new" on the web dashboard,
    or applied to with the extension). They are kept, outside the per-company limit, until they close."""
    try:
        with engine.connect() as conn:
            rows = conn.execute(text("SELECT DISTINCT source, job_id FROM job_link_bids WHERE status <> 'new'")).all()
    except Exception:  # the backend has not created or upgraded job_link_bids yet
        return set()
    return {(s, j) for s, j in rows}


def read_removed(engine) -> set[tuple[str, str]]:
    """(source, job_id) of the jobs removed on the web dashboard: never saved again."""
    try:
        with engine.connect() as conn:
            rows = conn.execute(text("SELECT source, job_id FROM job_link_removed")).all()
    except Exception:  # the backend has not created job_link_removed yet
        return set()
    return {(s, j) for s, j in rows}


def create_tables(engine) -> None:
    """create_all never alters a table that exists, so new columns are added here."""
    migrate_greenhouse_tables(engine)
    Base.metadata.create_all(engine)
    existing = inspect(engine)
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            have = {c["name"] for c in existing.get_columns(table.name)}
            for column in table.columns:
                if column.name not in have:
                    kind = column.type.compile(engine.dialect)
                    conn.execute(text(f'ALTER TABLE "{table.name}" ADD COLUMN "{column.name}" {kind}'))
                    log.info("Added column %s.%s", table.name, column.name)
    drop_compat_views(engine)


# ---- settings ---------------------------------------------------------------
def _settings(engine, *keys: str) -> list[tuple[int, str, object]]:
    marks = ", ".join(f":k{i}" for i in range(len(keys)))
    try:
        with engine.connect() as conn:
            rows = conn.execute(text(f"SELECT user_id, key, value FROM settings WHERE key IN ({marks})"), {f"k{i}": k for i, k in enumerate(keys)})
            return [tuple(r) for r in rows]
    except Exception as exc:
        log.warning("Could not read settings (%s); using defaults", exc)
        return []


def read_number(engine, keys: tuple[str, ...], default: float) -> float:
    """A number from the Settings page (the smallest if several users set it). The first key
    is the current name, the others older names."""
    rows = _settings(engine, *keys)
    for key in keys:
        numbers = []
        for _, k, v in rows:
            if k == key:
                try:
                    numbers.append(float(v))
                except (TypeError, ValueError):
                    pass
        if numbers:
            return min(numbers)
    return default


PROXY_MODES = ("all", "blocked", "off")


def proxy_url(value: str) -> str | None:
    """host:port -> http://host:port; None when empty."""
    value = (value or "").strip()
    if not value or value.lower() == "off":
        return None
    return value if "://" in value else "http://" + value


def read_proxy(engine) -> tuple[str | None, str]:
    """(proxy URL, mode) from Settings -> Job fetching. Mode: all | blocked (see sources.Http)."""
    rows = _settings(engine, "job_fetch_proxy_url", "job_fetch_proxy_mode")
    by_user = defaultdict(dict)
    for user_id, key, value in rows:
        by_user[user_id][key] = value
    for s in by_user.values():
        mode = s.get("job_fetch_proxy_mode") if s.get("job_fetch_proxy_mode") in PROXY_MODES else "all"
        url = proxy_url(s.get("job_fetch_proxy_url") or "")
        if url and mode != "off":
            return url, mode
    return None, "off"


# ---- fetching ---------------------------------------------------------------
def build_plan(only_sources: list[str] | None, only_boards: list[str] | None) -> list[tuple[str, str, str]]:
    """(source, board, company name) for every list to read."""
    plan = []
    for source in SOURCES.values():
        if only_sources and source.name not in only_sources:
            continue
        if source.company_site:
            for token, name in read_companies(HERE / "companies" / f"{source.name}.txt"):
                if not only_boards or token.lower() in only_boards:
                    plan.append((source.name, token, name))
        elif not only_boards:
            plan.append((source.name, FEED, source.label))
    return plan


def _cache_path(source: str) -> Path:
    return CACHE / f"{source}.json"


def fetch_list(http: Http, source_name: str, board: str, name: str) -> dict:
    """One company's jobs or one job board's feed. Job boards are cached: a board that asks for
    few calls is read from the cache in between, and a board that fails falls back to it."""
    source = SOURCES[source_name]
    if source.company_site:
        return {"jobs": source.fetch(http, board, name), "cached": None}
    path = _cache_path(source_name)
    cached = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    age = (now() - datetime.fromisoformat(cached["fetched_at"])) if cached else None
    if cached and source.min_hours and age < timedelta(hours=source.min_hours):
        return {"jobs": cached["jobs"], "cached": f"from cache, {age.total_seconds() / 3600:.1f}h old (this board is read every {source.min_hours:g}h)"}
    try:
        jobs = source.fetch(http, board, name)
    except Exception as exc:
        if cached and age < timedelta(days=3):
            log.warning("[%s] %s; using the feed from %.1fh ago", source_name, exc, age.total_seconds() / 3600)
            return {"jobs": cached["jobs"], "cached": "from cache after an error", "error": str(exc)}
        raise
    CACHE.mkdir(exist_ok=True)
    path.write_text(json.dumps({"fetched_at": now().isoformat(), "jobs": jobs}), encoding="utf-8")
    return {"jobs": jobs, "cached": None}


# Errors of a network outage (no DNS, no route, the proxy down), not of the site: worth trying again later.
NETWORK_ERRORS = ("getaddrinfo", "ConnectError", "ConnectTimeout", "ProxyError", "RemoteProtocolError", "ReadError",
                  "timed out", "Network is unreachable")
RETRY_WAITS = (60, 180)  # seconds to wait before each new try of the lists that failed that way


def fetch_all(http: Http, plan: list[tuple[str, str, str]]) -> tuple[dict, dict]:
    """Every list, then the lists that failed for network reasons again after a pause (a short outage of
    this PC's internet or of the proxy would otherwise fail the whole run)."""
    results, errors = _fetch_pass(http, plan)
    for wait in RETRY_WAITS:
        again = [(s, b, n) for s, b, n in plan if any(e in errors.get((s, b), "") for e in NETWORK_ERRORS)]
        if not again:
            break
        log.warning("%d job lists could not connect (this PC's internet or the proxy was down): trying them again in %ds",
                    len(again), wait)
        time.sleep(wait)
        http.reset_routes()
        retried, still = _fetch_pass(http, again, quiet=True)
        for key in retried:
            errors.pop(key, None)
        results.update(retried)
        errors.update(still)
        log.info("    retry: %d of %d job lists read%s", len(retried), len(again), f", {len(still)} still failing" if still else "")
    return results, errors


def _fetch_pass(http: Http, plan: list[tuple[str, str, str]], quiet: bool = False) -> tuple[dict, dict]:
    """results[(source, board)] = {"jobs": [...]} for every list read; errors[(source, board)] = text."""
    results, errors, gone = {}, {}, set()
    remaining = Counter(s for s, _, _ in plan)
    per_source = defaultdict(Counter)
    with ThreadPoolExecutor(WORKERS) as pool:
        futures = {pool.submit(fetch_list, http, s, b, n): (s, b) for s, b, n in plan}
        for done, future in enumerate(as_completed(futures), 1):
            source, board = futures[future]
            try:
                result = future.result()
                results[(source, board)] = result
                per_source[source]["listed"] += len(result["jobs"])
                if result.get("cached"):
                    log.info("[%s] %d jobs %s", source, len(result["jobs"]), result["cached"])
            except BoardGone as exc:
                results[(source, board)] = {"jobs": [], "gone": True}
                errors[(source, board)] = str(exc)
                gone.add((source, board))
            except Exception as exc:
                errors[(source, board)] = str(exc)[:300]
            remaining[source] -= 1
            if remaining[source] == 0 and not quiet:
                _log_source_read(source, plan, results, errors, per_source[source])
            if done % 200 == 0 and done < len(plan) and not quiet:
                log.info("    ... %d/%d job lists read", done, len(plan))
    return results, errors


def _log_source_read(source: str, plan, results, errors, counts) -> None:
    mine = [(s, b) for s, b, _ in plan if s == source]
    failed = [(b, errors[(s, b)]) for s, b in mine if (s, b) in errors]
    if SOURCES[source].company_site:
        log.info("[%s] %d companies read: %s jobs listed%s", source, len(mine) - len(failed), f"{counts['listed']:,}",
                 f" | {len(failed)} failed" if failed else "")
    elif not failed:
        log.info("[%s] feed read: %s jobs listed", source, f"{counts['listed']:,}")
    for board, error in failed[:10]:
        log.warning("[%s] %s FAILED: %s", source, board if board != FEED else "feed", error)
    if len(failed) > 10:
        log.warning("[%s] ... and %d more failed", source, len(failed) - 10)


def _stamp(job: dict) -> float:
    stamp = parse_time(job.get("published") or job.get("updated"))
    return stamp.timestamp() if stamp else 0.0


def pick(results: dict, existing: dict, keywords: Keywords, limit: int, stats: dict, bid_jobs: set,
         us_only: bool = True, removed: set = frozenset()) -> list[dict]:
    """The newest `limit` US jobs per company whose title has a keyword, across all sources.
    The same job on two sources (same company, same title) is kept once: the company's own site
    wins over a job board, then the newer posting. Open jobs of lists that could not be read
    keep their place. Jobs with a bid are kept as well, outside the limit."""
    locked = Counter(row.company_key for row in existing.values() if (row.source, row.board) not in results and row.status == "open")
    by_company = defaultdict(list)
    for (source, board), result in results.items():
        for job in result["jobs"]:
            hits = keywords.match(job["title"]) if keywords.active else []
            job["keywords"] = hits
            if (source, job["job_id"]) in removed:
                stats[source]["removed"] += 1
                continue
            if (source, job["job_id"]) in bid_jobs:
                job["bid"] = True
            elif us_only and not is_us_location(job.get("location") or ""):
                stats[source]["not_us"] += 1
                continue
            elif keywords.active and not hits:
                continue
            else:
                stats[source]["matched"] += 1
            by_company[company_key(job["company"] or board)].append(job)
    picked = []
    for ckey, jobs in by_company.items():
        room = limit - locked[ckey]
        best = {}
        for job in jobs:
            if job.get("bid"):
                continue
            key = title_key(job["title"])
            other = best.get(key)
            if other is None or (SOURCES[job["source"]].priority, -_stamp(job)) < (SOURCES[other["source"]].priority, -_stamp(other)):
                best[key] = job
        stats["_"]["duplicates"] += len(jobs) - len(best)
        if room > 0:
            picked += sorted(best.values(), key=_stamp, reverse=True)[:room]
        picked += [job for job in jobs if job.get("bid")]
        stats["_"]["bid_jobs"] += sum(1 for job in jobs if job.get("bid"))
    stats["_"]["companies_matched"] = len(by_company)
    return picked


def complete_details(http: Http, picked: list[dict], existing: dict, stats: dict) -> None:
    """Download the description of picked jobs whose list had none (Greenhouse, SmartRecruiters),
    unless the saved copy is up to date."""
    todo = []
    for job in picked:
        if job["complete"]:
            continue
        row = existing.get((job["source"], job["board"], job["job_id"]))
        if row is not None and row.source_updated_at and row.source_updated_at == parse_time(job["updated"]):
            job["unchanged"] = True
        else:
            todo.append(job)
    if not todo:
        return
    with ThreadPoolExecutor(WORKERS) as pool:
        futures = {pool.submit(SOURCES[j["source"]].detail, http, j): j for j in todo}
        for future in as_completed(futures):
            job = futures[future]
            try:
                full = future.result()
            except Exception as exc:
                log.warning("    %s/%s: job %s not downloaded: %s", job["source"], job["board"], job["job_id"], exc)
                job["failed"] = True
                continue
            if full is None:
                job["gone"] = True  # closed between the list and the download
            else:
                job.update(full)
                stats[job["source"]]["downloaded"] += 1


# ---- saving -----------------------------------------------------------------
def save(db, results: dict, picked: list[dict], existing: dict, keywords: Keywords, stats: dict, seen_at: datetime,
         bid_jobs: set) -> None:
    kept = set()
    for job in picked:
        key = (job["source"], job["board"], job["job_id"])
        row, s = existing.get(key), stats[job["source"]]
        if job.get("gone"):
            continue
        if job.get("failed"):
            if row is not None:
                kept.add(key)  # keep the saved copy until the download works
            continue
        kept.add(key)
        if job.get("unchanged"):
            data = {"keywords": job["keywords"]}
        else:
            data = {**build_row(job), "keywords": job["keywords"]}
        s["kept"] += 1
        if row is None:
            row = FetchedJob(first_seen_at=seen_at, last_seen_at=seen_at, status_changed_at=seen_at, status="open", **data)
            db.add(row)
            db.flush()
            db.add(FetchedJobEvent(job_id=row.id, event="new", created_at=seen_at,
                                   detail={"source": row.source, "title": row.title, "work_mode": row.work_mode, "job_type": row.job_type}))
            s["new"] += 1
            continue
        if row.status != "open":
            db.add(FetchedJobEvent(job_id=row.id, event="reopened", created_at=seen_at,
                                   detail={"was": row.status, "since": row.closed_at.isoformat() if row.closed_at else None}))
            row.status, row.closed_at, row.status_changed_at = "open", None, seen_at
            s["reopened"] += 1
        if "content_hash" in data and row.content_hash != data["content_hash"]:
            changed = {f: [getattr(row, f), data[f]] for f in TRACKED if getattr(row, f) != data[f]}
            detail = {"changed": changed, "description_changed": row.description_html != data["description_html"]}
            if changed or detail["description_changed"]:
                db.add(FetchedJobEvent(job_id=row.id, event="updated", created_at=seen_at, detail=detail))
                s["updated"] += 1
        for name, value in data.items():
            setattr(row, name, value)
        row.last_seen_at = seen_at

    gone = {(j["source"], j["board"], j["job_id"]) for j in picked if j.get("gone")}
    listed = {(s, b, j["job_id"]) for (s, b), r in results.items() for j in r["jobs"]} - gone
    drop = []
    for key, row in existing.items():
        if key in kept or (row.source, row.board) not in results:
            continue  # kept, or its list could not be read this run
        if (key in listed or (keywords.active and not keywords.match(row.title))) and (row.source, row.job_id) not in bid_jobs:
            drop.append(row.id)  # still posted but a newer or better copy took its place, or its title lost its keyword
            stats[row.source]["replaced"] += 1
        elif row.status == "open" and key not in listed:
            source = SOURCES.get(row.source)
            status = "expired" if source and source.expires else "closed"
            reason = ("dropped out of the job board's feed (may still be open)" if status == "expired"
                      else "board removed" if results[(row.source, row.board)].get("gone") else "no longer on the company's job site")
            row.status, row.closed_at, row.status_changed_at = status, seen_at, seen_at
            db.add(FetchedJobEvent(job_id=row.id, event=status, created_at=seen_at, detail={"reason": reason, "last_seen_at": row.last_seen_at.isoformat()}))
            stats[row.source][status] += 1
    for start in range(0, len(drop), 1000):
        chunk = drop[start:start + 1000]
        db.execute(delete(FetchedJobEvent).where(FetchedJobEvent.job_id.in_(chunk)))
        db.execute(delete(FetchedJob).where(FetchedJob.id.in_(chunk)))
    db.commit()


def drop_unlisted(Session, plan, bid_jobs: set) -> None:
    """Delete the saved jobs of companies and sources no longer in the lists (not those with a bid)."""
    planned = {(s, b) for s, b, _ in plan}
    with Session() as db:
        rows = db.execute(select(FetchedJob.id, FetchedJob.source, FetchedJob.board, FetchedJob.job_id)).all()
        rows = [(i, s, b) for i, s, b, j in rows if (s, j) not in bid_jobs]
        ids = [i for i, s, b in rows if (s, b) not in planned]
        if not ids:
            return
        names = sorted({f"{s}/{b}" for i, s, b in rows if (s, b) not in planned})
        for start in range(0, len(ids), 1000):
            chunk = ids[start:start + 1000]
            db.execute(delete(FetchedJobEvent).where(FetchedJobEvent.job_id.in_(chunk)))
            db.execute(delete(FetchedJob).where(FetchedJob.id.in_(chunk)))
        db.commit()
    log.info("Deleted %d saved jobs of %d lists no longer in companies/ or sources.py: %s", len(ids), len(names),
             ", ".join(names[:20]) + (" ..." if len(names) > 20 else ""))


# ---- one run ----------------------------------------------------------------
COUNTS = ("listed", "matched", "kept", "downloaded", "new", "updated", "closed", "expired", "reopened", "replaced")


def run_once(Session, http: Http, plan, keywords: Keywords, limit: int, bid_jobs: set, us_only: bool = True) -> None:
    started = now()
    with Session() as db:
        run = JobFetchRun(started_at=started, per_company=limit)
        db.add(run)
        db.commit()
        run_id = run.id
    companies = sum(1 for s, _, _ in plan if SOURCES[s].company_site)
    boards = sorted({s for s, _, _ in plan if not SOURCES[s].company_site})
    log.info("=== Run #%d started: %d companies on %d company job sites + %d job boards, newest %d jobs per company, %s ===",
             run_id, companies, len({s for s, _, _ in plan if SOURCES[s].company_site}), len(boards), limit,
             f"titles with any of {len(keywords.words)} keywords" if keywords.active else "no keyword filter")

    results, errors = fetch_all(http, plan)
    stats = defaultdict(Counter)
    for (source, _), result in results.items():
        stats[source]["listed"] += len(result["jobs"])
    with Session() as db:
        existing = {(r.source, r.board, r.job_id): r for r in db.scalars(select(FetchedJob))}
        removed = read_removed(db.get_bind())
        picked = pick(results, existing, keywords, limit, stats, bid_jobs, us_only, removed)
        if removed:
            log.info("Skipped %d jobs removed on the web dashboard", sum(s["removed"] for s in stats.values()))
        if us_only:
            log.info("Skipped %s jobs outside the US (their location names another country or a town outside the US)",
                     f"{sum(s['not_us'] for s in stats.values()):,}")
        log.info("Picked %s jobs from %s companies (newest %d each; %d repeats of a title at the same company skipped: other cities or other sources)",
                 f"{len(picked):,}", f"{len({company_key(j['company'] or j['board']) for j in picked}):,}", limit, stats["_"]["duplicates"])
        if stats["_"]["bid_jobs"]:
            log.info("    + %d jobs with a bid kept outside the limit (of %d bid jobs)", stats["_"]["bid_jobs"], len(bid_jobs))
        complete_details(http, picked, existing, stats)
        save(db, results, picked, existing, keywords, stats, now(), bid_jobs)

    totals = Counter()
    for source in SOURCES:
        if source in stats:
            totals.update({k: stats[source][k] for k in COUNTS})
    log.info("    %-16s %8s %8s %6s %6s %6s %8s %7s %8s %9s", "source", "listed", "matched", "kept", "new", "updated", "closed", "expired", "reopened", "replaced")
    for source in SOURCES:
        if source in stats:
            s = stats[source]
            log.info("    %-16s %8s %8s %6d %6d %6d %8d %7d %8d %9d", source, f"{s['listed']:,}", f"{s['matched']:,}", s["kept"], s["new"],
                     s["updated"], s["closed"], s["expired"], s["reopened"], s["replaced"])
    with Session() as db:
        run = db.get(JobFetchRun, run_id)
        run.finished_at = now()
        run.lists, run.lists_failed = len(plan), len(errors)
        run.jobs_listed, run.jobs_matched, run.jobs_kept = totals["listed"], totals["matched"], totals["kept"]
        run.new, run.updated, run.closed, run.expired, run.reopened, run.replaced = (totals[k] for k in ("new", "updated", "closed", "expired", "reopened", "replaced"))
        run.per_source = {k: dict(v) for k, v in stats.items() if k != "_"}
        run.errors = {f"{s}/{b}": e for (s, b), e in errors.items()}
        open_jobs = select(FetchedJob).where(FetchedJob.status == "open").subquery()
        run.companies = db.scalar(select(func.count(func.distinct(open_jobs.c.company_key))))
        db.commit()
        by_source = dict(db.execute(select(open_jobs.c.source, func.count()).group_by(open_jobs.c.source)).all())
        modes = dict(db.execute(select(open_jobs.c.work_mode, func.count()).group_by(open_jobs.c.work_mode)).all())
        types = dict(db.execute(select(open_jobs.c.job_type, func.count()).group_by(open_jobs.c.job_type)).all())
        paid = db.scalar(select(func.count()).select_from(open_jobs).where(open_jobs.c.salary_max.is_not(None)))
        per_company = select(func.count().label("n")).where(FetchedJob.status == "open").group_by(FetchedJob.company_key).subquery()
        top = db.scalar(select(func.max(per_company.c.n)))
        companies_now = run.companies
    total_open = sum(modes.values())
    log.info("=== Run #%d done in %.1fs: %s jobs listed, %s match keywords, %s kept | new %d | updated %d | closed %d | expired %d | reopened %d | replaced %d | %d lists failed ===",
             run_id, (now() - started).total_seconds(), f"{totals['listed']:,}", f"{totals['matched']:,}", f"{totals['kept']:,}",
             totals["new"], totals["updated"], totals["closed"], totals["expired"], totals["reopened"], totals["replaced"], len(errors))
    log.info("    open jobs in DB: %s from %s companies (at most %s per company) | by source: %s", f"{total_open:,}", f"{companies_now:,}", top or 0,
             " | ".join(f"{k} {v:,}" for k, v in sorted(by_source.items(), key=lambda kv: -kv[1])))
    log.info("    work mode: %s", " | ".join(f"{k} {modes.get(k, 0):,}" for k in ("remote", "hybrid", "onsite", "unspecified")))
    log.info("    job type: %s", " | ".join(f"{k} {types.get(k, 0):,}" for k in ("full_time", "part_time", "contract", "internship", "temporary")))
    log.info("    with salary: %s (%d%%)", f"{paid:,}", round(100 * paid / total_open) if total_open else 0)
    if keywords.active:
        hits = Counter(w for j in picked for w in j.get("keywords", []))
        log.info("    keyword hits in kept jobs: %s", " | ".join(f"{w} {n:,}" for w, n in hits.most_common()) or "none")
        if unused := [w for w in keywords.words if not hits[w]]:
            log.info("    keywords with no kept job: %s", ", ".join(unused))


# ---- setup and loop ---------------------------------------------------------
def setup_logging() -> None:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    (HERE / "logs").mkdir(exist_ok=True)
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(message)s", "%Y-%m-%d %H:%M:%S")
    console = logging.StreamHandler(sys.stdout)
    file = RotatingFileHandler(HERE / "logs" / "job_fetcher.log", maxBytes=5_000_000, backupCount=5, encoding="utf-8")
    for handler in (console, file):
        handler.setFormatter(fmt)
        log.addHandler(handler)
    log.setLevel(logging.INFO)


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch job links into the Bid Assistant database.")
    ap.add_argument("--once", action="store_true", help="run once and exit")
    ap.add_argument("--interval", type=float, help="minutes between runs; overrides the Settings page")
    ap.add_argument("--per-company", type=int, help="newest matching jobs kept per company; overrides the Settings page")
    ap.add_argument("--sources", nargs="+", choices=sorted(SOURCES), help="only these sources")
    ap.add_argument("--boards", nargs="+", help="only these companies (tokens in companies/*.txt)")
    ap.add_argument("--keywords", type=Path, default=HERE / "keywords.txt", help="file with one title keyword per line")
    ap.add_argument("--all", action="store_true", help="keep every title, ignore the keywords")
    ap.add_argument("--any-country", action="store_true", help="keep jobs in every country, not only US jobs")
    ap.add_argument("--proxy", help="proxy for this run instead of the Settings one (host:port or URL; 'off' for none)")
    ap.add_argument("--proxy-mode", choices=PROXY_MODES[:2], default="all", help="with --proxy: all job sites, or only those that block this network")
    args = ap.parse_args()
    setup_logging()

    engine = create_engine(config.db_url(config.load()), pool_pre_ping=True)
    create_tables(engine)
    Session = sessionmaker(engine, expire_on_commit=False)
    only_boards = [b.lower() for b in args.boards] if args.boards else None
    log.info("Job fetcher ready: database %s", engine.url.render_as_string(hide_password=True))

    try:
        while True:
            started = time.monotonic()
            try:
                # The lists, keywords and settings are read again before every run, so edits apply without a restart.
                plan = build_plan(args.sources, only_boards)
                keywords = Keywords([]) if args.all else read_keywords(args.keywords)
                limit = max(1, int(args.per_company or read_number(engine, ("job_fetch_per_company", "greenhouse_max_per_company"), DEFAULT_PER_COMPANY)))
                if not plan:
                    log.error("Nothing to fetch: add companies to companies/*.txt or check --sources/--boards.")
                else:
                    bid_jobs = read_bid_jobs(engine)
                    if not args.sources and not args.boards:  # a partial test run must not delete the rest
                        drop_unlisted(Session, plan, bid_jobs)
                    proxy, mode = read_proxy(engine)
                    if args.proxy is not None:
                        proxy, mode = proxy_url(args.proxy), args.proxy_mode
                    if proxy and mode != "off":
                        where = "every job site is read" if mode == "all" else "sites that block this network are read"
                        log.info("Proxy for job fetching: %s through %s", where, urlsplit(proxy).netloc.rpartition("@")[2])
                    else:
                        proxy = None
                    http = Http(proxy, mode)
                    try:
                        run_once(Session, http, plan, keywords, limit, bid_jobs, not args.any_country)
                    finally:
                        http.close()
            except Exception:
                log.exception("Run failed; trying again after the interval")
            if args.once:
                return
            announced = None
            while True:
                minutes = max(1.0, args.interval) if args.interval else max(MIN_MINUTES, read_number(engine, ("job_fetch_minutes", "greenhouse_fetch_minutes"), DEFAULT_MINUTES))
                wait = started + minutes * 60 - time.monotonic()
                if minutes != announced:
                    at = datetime.now() + timedelta(seconds=max(0, wait))
                    log.info("Next run %s (every %g min, set on the Settings page)",
                             f"at {at:%H:%M:%S}" if wait > 0 else "now: the last run took longer than the interval", minutes)
                    announced = minutes
                if wait <= 0:
                    break
                time.sleep(min(wait, 30))
    except KeyboardInterrupt:
        log.info("Stopped.")


if __name__ == "__main__":
    main()
