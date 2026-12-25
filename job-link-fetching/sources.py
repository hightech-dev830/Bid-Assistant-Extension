"""Where jobs come from. Every source turns its postings into the same dict ("listing"):

    source, board, job_id, company, title, location, published, updated (ISO text),
    url (the job page to open), source_url (the posting on the source),
    complete (False: the description still has to be downloaded with detail()),
    description_html, department, office, custom_fields,
    mode_hint / type_hint (what the source says about remote/hybrid/onsite and job type),
    salary (a parsing.salary_range() dict or None)

Company job sites (Greenhouse, Lever, ...) are read one company at a time; the companies are
in companies/<source>.txt. Job boards (Remote OK, Remotive, ...) are one feed of many companies.
"""
import logging
import re
import threading
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable
from urllib.parse import urlsplit

import httpx

from parsing import fix_mojibake, iso, salary_from_text, salary_range, unescape_html

log = logging.getLogger("jobs")
UA = "Mozilla/5.0 (compatible; job-link-fetching/1.0)"


class BoardGone(Exception):
    """The company's board no longer exists (404)."""


# ---- HTTP -------------------------------------------------------------------
class RateLimit:
    """Spaces requests to one site out across all threads; a 429 pauses them all."""

    def __init__(self, per_second: float):
        self.gap, self.next, self.lock = 1 / per_second, 0.0, threading.Lock()

    def wait(self) -> None:
        with self.lock:
            start = max(time.monotonic(), self.next)
            self.next = start + self.gap
        time.sleep(max(0.0, start - time.monotonic()))

    def pause(self, seconds: float) -> None:
        with self.lock:
            self.next = max(self.next, time.monotonic() + seconds)


# Requests per second per site. Greenhouse answers 429 at about 30/s.
RATES = {"greenhouse.io": 8, "lever.co": 5, "ashbyhq.com": 5, "workable.com": 1, "recruitee.com": 5, "smartrecruiters.com": 4}


class Http:
    """GET with retries and per-site rate limits, optionally through a proxy.

    mode "all": every site is read through the proxy; a site the proxy cannot reach (refused,
    dropped, HTTP 403) is read directly for the rest of the run, and when the proxy itself does
    not answer at all, every site is read directly.
    mode "blocked": sites are read directly; a site that blocks direct access is read through
    the proxy for the rest of the run."""

    CONNECT_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout, httpx.ProxyError, httpx.RemoteProtocolError, httpx.ReadError)

    def __init__(self, proxy: str | None = None, mode: str = "blocked"):
        options = dict(timeout=httpx.Timeout(60, connect=15), follow_redirects=True, headers={"User-Agent": UA, "Accept": "application/json, application/rss+xml, */*"})
        self.direct = httpx.Client(**options)
        self.proxied = httpx.Client(proxy=proxy, **options) if proxy else None
        self.proxy_first = bool(self.proxied) and mode == "all"
        self.switched: set[str] = set()  # sites read the other way (direct instead of proxy, or the reverse)
        self.proxy_answered, self.proxy_failures, self.proxy_dead = False, 0, False
        self.limits: dict[str, RateLimit] = {}
        self.lock = threading.Lock()

    def reset_routes(self) -> None:
        """Forget which sites were switched to the other route and whether the proxy is down: after a
        network outage, read every site the usual way again."""
        with self.lock:
            self.switched.clear()
            self.proxy_answered, self.proxy_failures, self.proxy_dead = False, 0, False

    def close(self) -> None:
        self.direct.close()
        if self.proxied:
            self.proxied.close()

    def _site(self, url: str) -> str:
        return ".".join((urlsplit(url).hostname or "").split(".")[-2:])

    def _limit(self, site: str) -> RateLimit:
        with self.lock:
            if site not in self.limits:
                self.limits[site] = RateLimit(RATES.get(site, 2))
            return self.limits[site]

    def _client(self, site: str) -> httpx.Client:
        if not self.proxied or self.proxy_dead:
            return self.direct
        return self.proxied if self.proxy_first != (site in self.switched) else self.direct

    def _switch(self, site: str, client: httpx.Client, why: str) -> bool:
        """Read the site the other way from now on; False when it already was."""
        with self.lock:
            if not self.proxied or self.proxy_dead or site in self.switched:
                return False
            if client is self.proxied and not self.proxy_answered:
                self.proxy_failures += 1
                if self.proxy_failures >= 5:  # five sites and not one answer: the proxy is down
                    self.proxy_dead = True
                    log.warning("    the proxy does not answer (%s): reading every site directly this run", why)
                    return True
            self.switched.add(site)
        if client is self.proxied:
            log.info("    %s cannot be read through the proxy (%s): reading it directly", site, why)
        else:
            log.info("    %s blocks direct access (%s): reading it through the proxy", site, why)
        return True

    def get(self, url: str) -> httpx.Response | None:
        """The response, or None on 404."""
        site, error = self._site(url), "unknown error"
        for attempt in range(6):
            self._limit(site).wait()
            client = self._client(site)
            try:
                r = client.get(url)
            except self.CONNECT_ERRORS as exc:
                why = f"{type(exc).__name__}: {exc}"[:200]
                if self._switch(site, client, type(exc).__name__):
                    continue
                error = why
                if attempt >= 1:  # refused or unreachable twice: the site blocks this network, more tries will not help
                    break
                time.sleep(2)
                continue
            except httpx.HTTPError as exc:
                error = f"{type(exc).__name__}: {exc}"[:200]
                time.sleep(2 * (attempt + 1))
                continue
            if client is self.proxied:
                self.proxy_answered = True
            if r.status_code == 404:
                return None
            if r.status_code == 403:
                if self._switch(site, client, "HTTP 403"):
                    continue
                hint = "" if self.proxied else "; set a proxy in Settings -> Job fetching"
                raise RuntimeError(f"HTTP 403, the site blocks this network{hint}")
            if r.status_code == 429:
                try:
                    delay = float(r.headers.get("Retry-After", ""))
                except ValueError:
                    delay = 0.0
                delay = max(delay, 5.0 * (attempt + 1))  # Workable answers "Retry-After: 0"
                log.warning("    %s rate limit: pausing requests to it for %.0fs", site, delay)
                self._limit(site).pause(delay)
                error = "HTTP 429 (rate limited)"
                continue
            if r.status_code >= 500:
                error = f"HTTP {r.status_code}"
                time.sleep(2 * (attempt + 1))
                continue
            r.raise_for_status()
            return r
        raise RuntimeError(error)

    def json(self, url: str):
        r = self.get(url)
        if r is None:
            return None
        try:
            return r.json()
        except ValueError:
            raise RuntimeError(f"not JSON (HTTP {r.status_code}, {r.headers.get('content-type', '?')}); the site may show a bot check")


# ---- helpers ----------------------------------------------------------------
def listing(source: str, board: str, job_id, **values) -> dict:
    job = {"source": source, "board": board, "job_id": str(job_id), "company": "", "title": "", "location": "",
           "published": "", "updated": "", "url": "", "source_url": "", "complete": True, "description_html": "",
           "department": "", "office": "", "custom_fields": {}, "mode_hint": None, "type_hint": None, "salary": None}
    job.update({k: v for k, v in values.items() if v is not None})
    for key in ("company", "title", "location", "department", "office"):
        job[key] = " ".join(str(job[key] or "").split())
    job["published"] = iso(job["published"])
    job["updated"] = iso(job["updated"]) or job["published"]
    return job


def _join(*parts) -> str:
    return ", ".join(dict.fromkeys(p.strip() for p in parts if isinstance(p, str) and p.strip()))


def _truthy(value) -> bool:
    return value is True or str(value).lower() in ("true", "1", "yes")


# ---- company job sites ------------------------------------------------------
def greenhouse_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json(f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs")
    if data is None:
        raise BoardGone("board not found (404)")
    out = []
    for j in data.get("jobs") or []:
        if str(j.get("id", "")).isdigit():
            out.append(listing("greenhouse", board, j["id"], company=j.get("company_name") or name, title=j.get("title"),
                               location=(j.get("location") or {}).get("name"), published=j.get("first_published"),
                               updated=j.get("updated_at"), url=j.get("absolute_url"),
                               source_url=f"https://job-boards.greenhouse.io/{board}/jobs/{j['id']}", complete=False))
    return out


def greenhouse_detail(http: Http, job: dict) -> dict | None:
    j = http.json(f"https://boards-api.greenhouse.io/v1/boards/{job['board']}/jobs/{job['job_id']}?pay_transparency=true")
    if j is None:
        return None
    ranges = [r for r in j.get("pay_input_ranges") or [] if r.get("max_cents") or r.get("min_cents")]
    pay = None
    if ranges:
        parts = [salary_range((r.get("min_cents") or 0) / 100, (r.get("max_cents") or 0) / 100, r.get("currency_type"),
                              label=(r.get("title") or "").strip().rstrip(":")) for r in ranges]
        pay = {**parts[0], "salary_text": "; ".join(p["salary_text"] for p in parts)}
    return {**job, "complete": True, "description_html": unescape_html(j.get("content")), "salary": pay,
            "department": ", ".join(d["name"] for d in j.get("departments") or [] if d.get("name")),
            "office": ", ".join(o["name"] for o in j.get("offices") or [] if o.get("name")),
            "custom_fields": {m.get("name", ""): m.get("value") for m in j.get("metadata") or [] if m.get("value") not in (None, "", [])},
            "url": j.get("absolute_url") or job["url"], "updated": iso(j.get("updated_at")) or job["updated"]}


def lever_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json(f"https://api.lever.co/v0/postings/{board}?mode=json")
    if data is None:  # companies hosted in the EU
        data = http.json(f"https://api.eu.lever.co/v0/postings/{board}?mode=json")
    if data is None:
        raise BoardGone("board not found (404)")
    out = []
    for j in data if isinstance(data, list) else []:
        cat = j.get("categories") or {}
        body = (j.get("description") or "") + "".join(f"<h3>{x.get('text', '')}</h3><ul>{x.get('content', '')}</ul>" for x in j.get("lists") or [])
        body += j.get("additional") or ""
        pay = j.get("salaryRange") or {}
        out.append(listing("lever", board, j.get("id"), company=name, title=j.get("text"),
                           location=_join(*(cat.get("allLocations") or [cat.get("location")])), published=j.get("createdAt"),
                           url=j.get("hostedUrl"), source_url=j.get("hostedUrl"), description_html=body,
                           department=_join(cat.get("department"), cat.get("team")), type_hint=cat.get("commitment"),
                           mode_hint=j.get("workplaceType") if j.get("workplaceType") != "unspecified" else None,
                           salary=salary_range(pay.get("min"), pay.get("max"), pay.get("currency"), pay.get("interval")) if pay
                           else salary_from_text(j.get("salaryDescriptionPlain") or "")))
    return out


def ashby_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json(f"https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true")
    if data is None:
        raise BoardGone("board not found (404)")
    out = []
    for j in data.get("jobs") or []:
        if j.get("isListed") is False:
            continue
        comp = j.get("compensation") or {}
        base = next((c for c in comp.get("summaryComponents") or [] if c.get("compensationType") == "Salary" and (c.get("minValue") or c.get("maxValue"))), None)
        pay = salary_range(base.get("minValue"), base.get("maxValue"), base.get("currencyCode"), base.get("interval")) if base else None
        if pay and comp.get("compensationTierSummary"):
            pay["salary_text"] = comp["compensationTierSummary"]
        others = [s.get("location") for s in j.get("secondaryLocations") or [] if isinstance(s, dict)]
        out.append(listing("ashby", board, j.get("id"), company=name, title=j.get("title"), location=_join(j.get("location"), *others),
                           published=j.get("publishedAt"), url=j.get("jobUrl"), source_url=j.get("jobUrl"),
                           description_html=j.get("descriptionHtml"), department=_join(j.get("department"), j.get("team")),
                           type_hint=j.get("employmentType"), mode_hint=j.get("workplaceType") or ("remote" if j.get("isRemote") else None),
                           salary=pay))
    return out


def workable_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json(f"https://apply.workable.com/api/v1/widget/accounts/{board}?details=true")
    if data is None:
        raise BoardGone("board not found (404)")
    company = (data.get("name") or name).strip()
    out = []
    for j in data.get("jobs") or []:
        out.append(listing("workable", board, j.get("shortcode") or j.get("id"), company=company, title=j.get("title"),
                           location=_join(j.get("city"), j.get("state"), j.get("country")), published=j.get("published_on") or j.get("created_at"),
                           url=j.get("url") or j.get("shortlink"), source_url=j.get("url") or j.get("shortlink"),
                           description_html=j.get("description"), department=j.get("department"), type_hint=j.get("employment_type"),
                           mode_hint="remote" if _truthy(j.get("telecommuting")) else None))
    return out


def recruitee_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json(f"https://{board}.recruitee.com/api/offers/")
    if data is None:
        raise BoardGone("board not found (404)")
    out = []
    for j in data.get("offers") or []:
        if j.get("status") not in (None, "published"):
            continue
        mode = "hybrid" if _truthy(j.get("hybrid")) else "remote" if _truthy(j.get("remote")) else "onsite" if _truthy(j.get("on_site")) else None
        pay = j.get("salary") or {}
        out.append(listing("recruitee", board, j.get("id"), company=j.get("company_name") or name, title=j.get("title"),
                           location=j.get("location"), published=j.get("published_at") or j.get("created_at"), updated=j.get("updated_at"),
                           url=j.get("careers_url"), source_url=j.get("careers_url"),
                           description_html=(j.get("description") or "") + (j.get("requirements") or ""),
                           department=j.get("department"), type_hint=j.get("employment_type_code"), mode_hint=mode,
                           salary=salary_range(pay.get("min"), pay.get("max"), pay.get("currency"), pay.get("period")) if pay.get("max") or pay.get("min") else None))
    return out


def smartrecruiters_list(http: Http, board: str, name: str) -> list[dict]:
    out, offset = [], 0
    while offset < 2000:
        data = http.json(f"https://api.smartrecruiters.com/v1/companies/{board}/postings?limit=100&offset={offset}")
        if data is None:
            raise BoardGone("board not found (404)")
        items = data.get("content") or []
        for j in items:
            loc = j.get("location") or {}
            mode = "hybrid" if _truthy(loc.get("hybrid")) else "remote" if _truthy(loc.get("remote")) else None
            out.append(listing("smartrecruiters", board, j.get("id"), company=(j.get("company") or {}).get("name") or name, title=j.get("name"),
                               location=loc.get("fullLocation") or _join(loc.get("city"), loc.get("region"), loc.get("country")),
                               published=j.get("releasedDate"), url=f"https://jobs.smartrecruiters.com/{board}/{j.get('id')}",
                               source_url=f"https://jobs.smartrecruiters.com/{board}/{j.get('id')}", complete=False,
                               department=(j.get("department") or {}).get("label"), type_hint=(j.get("typeOfEmployment") or {}).get("label"),
                               mode_hint=mode, custom_fields={f.get("fieldLabel", ""): f.get("valueLabel") for f in j.get("customField") or [] if f.get("valueLabel")}))
        offset += len(items)
        if not items or offset >= (data.get("totalFound") or 0):
            break
    return out


def smartrecruiters_detail(http: Http, job: dict) -> dict | None:
    j = http.json(f"https://api.smartrecruiters.com/v1/companies/{job['board']}/postings/{job['job_id']}")
    if j is None:
        return None
    sections = (j.get("jobAd") or {}).get("sections") or {}
    body = "".join(f"<h3>{s.get('title', '')}</h3>{s.get('text', '')}" for s in sections.values() if isinstance(s, dict) and s.get("text"))
    return {**job, "complete": True, "description_html": body, "url": j.get("postingUrl") or j.get("applyUrl") or job["url"]}


# ---- job boards (one feed, many companies) ----------------------------------
def remoteok_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json("https://remoteok.com/api") or []
    return [listing("remoteok", board, j["id"], company=fix_mojibake(j.get("company")), title=fix_mojibake(j.get("position")),
                    location=fix_mojibake(j.get("location")), published=j.get("date") or j.get("epoch"), url=j.get("apply_url") or j.get("url"),
                    source_url=j.get("url"), description_html=fix_mojibake(j.get("description")), mode_hint="remote", custom_fields={"tags": j.get("tags") or []},
                    salary=salary_range(j.get("salary_min"), j.get("salary_max"), "USD", "year"))
            for j in data if isinstance(j, dict) and j.get("id") and j.get("position")]


def remotive_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json("https://remotive.com/api/remote-jobs") or {}
    out = []
    for j in data.get("jobs") or []:
        pay = salary_from_text(j.get("salary") or "")
        if not pay["salary_text"] and j.get("salary"):
            pay["salary_text"] = str(j["salary"])[:300]
        out.append(listing("remotive", board, j.get("id"), company=j.get("company_name"), title=j.get("title"),
                           location=j.get("candidate_required_location"), published=j.get("publication_date"), url=j.get("url"),
                           source_url=j.get("url"), description_html=j.get("description"), department=j.get("category"),
                           type_hint=j.get("job_type"), mode_hint="remote", salary=pay, custom_fields={"tags": j.get("tags") or []}))
    return out


def himalayas_list(http: Http, board: str, name: str) -> list[dict]:
    out = []
    for offset in range(0, 200, 20):  # 20 per request; the newest 200
        data = http.json(f"https://himalayas.app/jobs/api?limit=20&offset={offset}") or {}
        jobs = data.get("jobs") or []
        for j in jobs:
            link = j.get("guid") or j.get("applicationLink")
            places = j.get("locationRestrictions") or []
            out.append(listing("himalayas", board, link, company=j.get("companyName"), title=j.get("title"),
                               location=", ".join(p if isinstance(p, str) else str(p.get("name", "")) for p in places) or "Anywhere",
                               published=j.get("pubDate"), url=j.get("applicationLink") or link, source_url=link,
                               description_html=j.get("description") or j.get("excerpt"), type_hint=j.get("employmentType"), mode_hint="remote",
                               salary=salary_range(j.get("minSalary"), j.get("maxSalary"), j.get("currency") or j.get("salaryCurrency") or "USD", "year")))
        if len(jobs) < 20:
            break
    return out


def jobicy_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json("https://jobicy.com/api/jobs?count=100") or http.json("https://jobicy.com/api/v2/remote-jobs?count=100") or {}
    return [listing("jobicy", board, j.get("id"), company=j.get("companyName"), title=j.get("jobTitle"), location=j.get("jobGeo"),
                    published=j.get("pubDate"), url=j.get("url"), source_url=j.get("url"), description_html=j.get("jobDescription"),
                    department=", ".join(j.get("jobIndustry") or []), type_hint=", ".join(j.get("jobType") or []), mode_hint="remote",
                    salary=salary_range(j.get("salaryMin") or j.get("annualSalaryMin"), j.get("salaryMax") or j.get("annualSalaryMax"),
                                        j.get("salaryCurrency"), j.get("salaryPeriod") or "year"))
            for j in data.get("jobs") or [] if j.get("id")]


def arbeitnow_list(http: Http, board: str, name: str) -> list[dict]:
    out = []
    for page in (1, 2, 3):
        data = http.json(f"https://www.arbeitnow.com/api/job-board-api?page={page}") or {}
        jobs = data.get("data") or []
        for j in jobs:
            out.append(listing("arbeitnow", board, j.get("slug"), company=j.get("company_name"), title=j.get("title"), location=j.get("location"),
                               published=j.get("created_at"), url=j.get("url"), source_url=j.get("url"), description_html=j.get("description"),
                               type_hint=", ".join(j.get("job_types") or []), mode_hint="remote" if j.get("remote") else None,
                               custom_fields={"tags": j.get("tags") or []}))
        if not jobs or not (data.get("links") or {}).get("next"):
            break
    return out


def weworkremotely_list(http: Http, board: str, name: str) -> list[dict]:
    r = http.get("https://weworkremotely.com/remote-jobs.rss")
    if r is None:
        return []
    try:
        root = ET.fromstring(r.content)
    except ET.ParseError:
        raise RuntimeError("the feed is not RSS; the site may show a bot check")
    out = []
    for item in root.iter("item"):
        get = lambda tag: (item.findtext(tag) or "").strip()  # noqa: E731
        company, _, title = get("title").partition(": ")
        if not title:
            company, title = "", company
        out.append(listing("weworkremotely", board, get("guid") or get("link"), company=company, title=title, location=get("region"),
                           published=get("pubDate"), url=get("link"), source_url=get("link"), description_html=get("description"),
                           department=get("category"), type_hint=get("type"), mode_hint="remote"))
    return out


def workingnomads_list(http: Http, board: str, name: str) -> list[dict]:
    data = http.json("https://www.workingnomads.com/api/exposed_jobs/") or []
    out = []
    for j in data if isinstance(data, list) else []:
        number = re.search(r"/(\d+)/?$", j.get("url") or "")
        out.append(listing("workingnomads", board, number.group(1) if number else j.get("url"), company=j.get("company_name"),
                           title=j.get("title"), location=j.get("location"), published=j.get("pub_date"), url=j.get("url"),
                           source_url=j.get("url"), description_html=j.get("description"), department=j.get("category_name"),
                           mode_hint="remote", custom_fields={"tags": [t for t in (j.get("tags") or "").split(",") if t]}))
    return out


# ---- registry ---------------------------------------------------------------
@dataclass
class Source:
    name: str
    label: str
    fetch: Callable[[Http, str, str], list[dict]]
    company_site: bool                      # True: one board per company, listed in companies/<name>.txt
    detail: Callable[[Http, dict], dict | None] | None = None  # downloads the description when the list has none
    min_hours: float = 0                    # job boards that ask for few calls: reuse the last feed in between
    expires: bool = False                   # a job leaving the feed only aged out of it ("expired"), it may still be open
    priority: int = 1                       # the same job on two sources: the lower number is kept
    notes: str = field(default="")


SOURCES = {s.name: s for s in (
    Source("greenhouse", "Greenhouse", greenhouse_list, True, detail=greenhouse_detail),
    Source("lever", "Lever", lever_list, True),
    Source("ashby", "Ashby", ashby_list, True),
    Source("workable", "Workable", workable_list, True),
    Source("recruitee", "Recruitee", recruitee_list, True),
    Source("smartrecruiters", "SmartRecruiters", smartrecruiters_list, True, detail=smartrecruiters_detail),
    Source("remoteok", "Remote OK", remoteok_list, False, min_hours=1, expires=True, priority=2),
    Source("remotive", "Remotive", remotive_list, False, min_hours=6, expires=True, priority=2, notes="asks for at most 4 calls a day"),
    Source("himalayas", "Himalayas", himalayas_list, False, min_hours=6, expires=True, priority=2, notes="refreshes once a day"),
    Source("jobicy", "Jobicy", jobicy_list, False, min_hours=1, expires=True, priority=2),
    Source("arbeitnow", "Arbeitnow", arbeitnow_list, False, min_hours=1, expires=True, priority=2),
    Source("weworkremotely", "We Work Remotely", weworkremotely_list, False, min_hours=1, expires=True, priority=2),
    Source("workingnomads", "Working Nomads", workingnomads_list, False, min_hours=1, expires=True, priority=2),
)}
FEED = "feed"  # the board name of a job board's single feed


def read_companies(path: Path) -> list[tuple[str, str]]:
    """companies/<source>.txt: one company per line, "token  # Company Name". The name is used
    when the site's API does not give one (Lever, Ashby)."""
    out, seen = [], set()
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        token, _, name = line.partition("#")
        token = token.strip()
        if not token:
            continue
        m = re.search(r"(?:greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com/(?:api/v1/widget/accounts/)?|smartrecruiters\.com/(?:v1/companies/)?)/?([\w.-]+)", token)
        token = m.group(1) if m else re.sub(r"\.recruitee\.com.*$", "", re.sub(r"^https?://", "", token))
        if token.lower() not in seen:
            seen.add(token.lower())
            out.append((token, name.strip() or token))
    return out
