"""Turning a job posting from any source into the columns we save: plain-text description,
work mode, job type, salary, keyword hits, and the keys used to spot the same company or the
same job on two sources."""
import hashlib
import html
import re
import unicodedata
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path


# ---- text -------------------------------------------------------------------
class _TextParser(HTMLParser):
    BLOCK = {"p", "div", "br", "tr", "ul", "ol", "section", "h1", "h2", "h3", "h4", "h5", "h6"}

    def __init__(self):
        super().__init__()
        self.out, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.skip += 1
        elif tag == "li":
            self.out.append("\n- ")
        elif tag in self.BLOCK:
            self.out.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.skip = max(0, self.skip - 1)
        elif tag in self.BLOCK:
            self.out.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.out.append(data)


def html_to_text(markup: str) -> str:
    parser = _TextParser()
    parser.feed(markup or "")
    parser.close()
    out = "".join(parser.out).replace("\xa0", " ")
    out = re.sub(r"[ \t]+", " ", out)
    out = re.sub(r" *\n *", "\n", out)
    return re.sub(r"\n{3,}", "\n\n", out).strip()


def fix_mojibake(value: str) -> str:
    """UTF-8 text that was decoded as Latin-1 ("â€™", "Â "), as some feeds send it."""
    if not value or not re.search("[ÂÃâ][\x80-\xbf€™œ“”–—]|Â", value):
        return value
    try:
        return value.encode("cp1252").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return value.replace("Â", "")


def unescape_html(content: str) -> str:
    """Greenhouse sends the description as entity-escaped HTML (&lt;p&gt;)."""
    return html.unescape(content or "")


def parse_time(value) -> datetime | None:
    """ISO text, "2026-12-15 10:26:39 UTC", or a Unix time in seconds or milliseconds."""
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)) or (isinstance(value, str) and value.isdigit()):
        number = float(value)
        return datetime.fromtimestamp(number / 1000 if number > 1e11 else number, timezone.utc)
    text = str(value).strip().replace(" UTC", "+00:00").replace("Z", "+00:00")
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError:
        try:
            from email.utils import parsedate_to_datetime  # RSS dates
            stamp = parsedate_to_datetime(text)
        except (TypeError, ValueError):
            return None
    return stamp if stamp.tzinfo else stamp.replace(tzinfo=timezone.utc)


def iso(value) -> str:
    stamp = parse_time(value)
    return stamp.isoformat() if stamp else ""


# ---- same company, same job -------------------------------------------------
_COMPANY_NOISE = re.compile(r"\b(inc|llc|ltd|limited|gmbh|corp|corporation|co|company|technologies|technology|labs?|the|group|holdings?"
                            r"|plc|sa|ag|bv|oy|ab|careers?|jobs?|job board|hiring|usa?)\b")


def company_key(name: str) -> str:
    """"Stripe, Inc." and "stripe" give the same key."""
    plain = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    plain = re.sub(r"\.(com|io|ai|co|app|dev|net|org)\b", "", plain)
    return re.sub(r"[^a-z0-9]", "", _COMPANY_NOISE.sub(" ", plain)) or re.sub(r"[^a-z0-9]", "", plain)


def title_key(title: str) -> str:
    """"Data Engineer | Remote" on a job board and "Data Engineer (Remote)" on the company's site match."""
    first = re.split(r"\s+\|\s+", title or "")[0]
    first = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", first)
    first = re.sub(r"\s+[-–—,]\s+[^-–—,]*\b(remote|hybrid|on-?site|anywhere)\b.*$", "", first, flags=re.I)
    return " ".join(re.findall(r"[a-z0-9]+", first.lower()))


# ---- work mode --------------------------------------------------------------
def _mode(value: str) -> str | None:
    """"hybrid" wins: "Hybrid - Remote" or "Remote or hybrid" is hybrid."""
    if re.search(r"\bhybrid\b", value, re.I):
        return "hybrid"
    if re.search(r"\bremote\b|work from home|\bwfh\b|\banywhere\b|telecommut", value, re.I):
        return "remote"
    if re.search(r"\bon[- ]?site\b|\bin[- ]?office\b|\bin[- ]person\b", value, re.I):
        return "onsite"
    return None


DESC_HYBRID = re.compile(r"\bhybrid\b(?![- ](cloud|infrastructure|app|mobile|architecture|search|model|engine|vehicle))"
                         r"|\d+ days (a|per) week (in|at) (the|our|an?) office|days in (the|our) office", re.I)
DESC_REMOTE = re.compile(r"(fully|100%|completely|entirely)[ -]remote|remote[- ]first|\bremote (role|position|job|opportunity)\b"
                         r"|(role|position|job) (is|can be) (fully )?remote|work from anywhere|work remotely from", re.I)
DESC_ONSITE = re.compile(r"\bon[- ]?site\b|\bin[- ]office\b|in the office (five|5) days|\bin[- ]person\b", re.I)
NO_PLACE = {"", "n/a", "na", "tbd", "various", "multiple locations"}


def work_mode(hint: str | None, fields: dict, location: str, title: str, desc: str) -> tuple[str, str]:
    if hint and (mode := _mode(hint)):  # the source says so (Lever, Ashby, Recruitee, remote-only boards)
        return mode, "source"
    for name, value in fields.items():  # e.g. Airbnb's "Workplace Type"
        if isinstance(value, str) and re.search(r"workplace|work ?type|location ?type|remote|work ?model|arrangement|work ?style", name, re.I):
            if mode := _mode(value):
                return mode, "field"
    for source, value in (("location", location), ("title", title)):
        if mode := _mode(value):
            return mode, source
    for mode, pattern in (("hybrid", DESC_HYBRID), ("remote", DESC_REMOTE), ("onsite", DESC_ONSITE)):
        if pattern.search(desc):
            return mode, "description"
    # A posting tied to a city that never mentions remote or hybrid work is on site.
    return ("unspecified" if location.strip().lower() in NO_PLACE else "onsite"), "default"


# ---- job type ---------------------------------------------------------------
# A field value ("Contract", "FullTime", "Vollzeit") is matched loosely; a title only on clear
# wording, so "Deal and Contract Operations" is not a contract job.
FIELD_TYPES = (
    ("internship", r"\bintern(ship)?s?\b|\bco-?op\b|\bapprentice(ship)?\b|\bworking student\b|\bpraktikum\b|\bwerkstudent"),
    ("contract", r"\bcontract(or)?\b|\bfreelance\b|\b1099\b"),
    ("temporary", r"\btemp(orary)?\b|\bseasonal\b|\bfixed[- ]term\b|\bbefristet\b"),
    ("part_time", r"\bpart[- ]?time\b|\bteilzeit\b"),
    ("full_time", r"\bfull[- ]?time\b|\bpermanent\b|\bregular\b|\bsalaried\b|\bvollzeit\b"),
)
TITLE_TYPES = (
    ("internship", r"\bintern(ship)?s?\b|\bco-?op\b|\bapprentice(ship)?\b|\bworking student\b"),
    ("contract", r"\bcontractor\b|\(contract\)|[-–|,]\s*contract\s*$|^contract\b|contract[- ]to[- ]hire|\bfreelance\b|\b1099\b"),
    ("temporary", r"\btemporary\b|\(temp\)|\bseasonal\b|\bfixed[- ]term\b|\bmaternity cover\b"),
    ("part_time", r"\bpart[- ]time\b"),
    ("full_time", r"\bfull[- ]time\b"),
)


def _type(value: str, patterns) -> str | None:
    value = re.sub(r"([a-z])([A-Z])", r"\1 \2", value).replace("_", " ")  # "FullTime", "full_time"
    for kind, pattern in patterns:
        if re.search(pattern, value, re.I):
            return kind
    return None


def job_type(hint: str | None, fields: dict, title: str, desc: str) -> tuple[str, str]:
    if hint and (kind := _type(hint, FIELD_TYPES)):
        return kind, "source"
    for name, value in fields.items():  # e.g. "Employment Type", "Time Type"
        if isinstance(value, str) and re.search(r"employment|job ?type|time ?type|worker ?type|position ?type|contract", name, re.I):
            if kind := _type(value, FIELD_TYPES):
                return kind, "field"
    if kind := _type(title, TITLE_TYPES):
        return kind, "title"
    # The description mentions plenty of contracts and interns that are not the job itself, so only clear phrases count.
    for kind, pattern in (
            ("part_time", r"\b(this is a|is a|a|the) part[- ]time (role|position|job)\b"),
            ("full_time", r"\bfull[- ]time\b|\bpermanent (role|position)\b"),
            ("temporary", r"\bfixed[- ]term\b|\btemporary (role|position|contract|assignment)\b"),
            ("contract", r"\bcontract (role|position|opportunity|assignment)\b|\bcontract[- ]to[- ]hire\b|\b1099\b"),
            ("internship", r"\b(this|our|the) internship\b")):
        if re.search(pattern, desc, re.I):
            return kind, "description"
    # Postings that name no type are nearly always salaried full-time roles.
    return "full_time", "default"


# ---- salary -----------------------------------------------------------------
CURRENCY = {"$": "USD", "£": "GBP", "€": "EUR", "usd": "USD", "cad": "CAD", "eur": "EUR", "gbp": "GBP", "aud": "AUD"}
_CUR = r"(?:[$£€]|USD|CAD|EUR|GBP|AUD)"
SALARY_RE = re.compile(
    rf"(?P<cur>{_CUR})\s?(?P<lo>\d[\d,]*(?:\.\d+)?)\s?(?P<lk>[kK])?\s*(?:-|–|—|to)\s*{_CUR}?\s?(?P<hi>\d[\d,]*(?:\.\d+)?)\s?(?P<hk>[kK])?"
    rf"(?P<tail>[^\n]{{0,40}})")
NO_SALARY = {"salary_min": None, "salary_max": None, "salary_currency": "", "salary_period": "", "salary_text": ""}


def salary_period(label: str, high: float) -> str:
    if re.search(r"hour|\bhr\b|/h\b", label or "", re.I):
        return "hour"
    if re.search(r"month", label or "", re.I):
        return "month"
    if re.search(r"year|annual|salary|\bote\b|yr", label or "", re.I):
        return "year"
    return "hour" if high < 500 else "year"


def money(value: float) -> str:
    return f"{value:,.2f}" if value < 1000 and value != int(value) else f"{value:,.0f}"


def salary_range(low, high, currency: str = "", period: str = "", label: str = "") -> dict:
    """A salary the source gives as numbers. Missing or zero numbers mean no salary."""
    try:
        low, high = float(low or 0), float(high or 0)
    except (TypeError, ValueError):
        return dict(NO_SALARY)
    if not low and not high:
        return dict(NO_SALARY)
    low, high = low or high, high or low
    period = salary_period(period or label, high)
    currency = (currency or "").upper()
    amount = money(low) if low == high else f"{money(low)} - {money(high)}"
    return {"salary_min": low, "salary_max": high, "salary_currency": currency, "salary_period": period,
            "salary_text": f"{label + ': ' if label else ''}{amount}{' ' + currency if currency else ''} per {period}"}


def salary_from_text(text: str) -> dict:
    """"$120,000 - $150,000" or "$120-150k" in a description."""
    for m in SALARY_RE.finditer(text or ""):
        if re.match(r"\s*(million|billion|m\b|bn?\b)", m["tail"], re.I):  # "$5 - 10 million" is funding, not pay
            continue
        lo, hi = float(m["lo"].replace(",", "")), float(m["hi"].replace(",", ""))
        hi *= 1000 if m["hk"] else 1
        lo *= 1000 if m["lk"] or (m["hk"] and lo < 1000) else 1
        if hi < lo or lo < 10:
            continue
        tail = re.split(r"[.;:()]|\s{2,}", m["tail"])[0]  # "/year. Total compensation ..." -> "/year"
        found = (m.group(0)[:m.start("tail") - m.start()] + tail).strip()
        return {"salary_min": lo, "salary_max": hi, "salary_currency": CURRENCY.get(m["cur"].lower(), m["cur"].upper()),
                "salary_period": salary_period(m["tail"], hi), "salary_text": found[:300]}
    return dict(NO_SALARY)


# ---- keywords ---------------------------------------------------------------
def _keyword_regex(word: str) -> str:
    """Spaces and slashes are loose ("ML Ops" also finds "MLOps", "CI/CD" also "CI-CD").
    A word over 3 letters also matches longer forms ("Operation" -> "Operations",
    "Infra" -> "Infrastructure"); a short word or acronym only matches itself ("IT", "AI")."""
    out = []
    for part in re.split(r"(\s+|/)", word):
        if part == "/":
            out.append(r"\s*[/&-]?\s*")
        elif part.isspace():
            out.append(r"[\s-]?")
        elif part:
            out.append(re.escape(part))
    last = re.split(r"[\s/]+", word)[-1]
    tail = r"\w*" if len(last) > 3 and not last.isupper() else "s?"
    return rf"(?<![A-Za-z0-9]){''.join(out)}{tail}(?![A-Za-z0-9])"


class Keywords:
    def __init__(self, words: list[str]):
        self.words = words
        # All-caps words of up to 3 letters are case-sensitive, so "IT" does not match "it".
        self.patterns = [(w, re.compile(_keyword_regex(w), 0 if w.isupper() and len(w) <= 3 else re.I)) for w in words]

    @property
    def active(self) -> bool:
        return bool(self.patterns)

    def match(self, title: str) -> list[str]:
        return [w for w, pattern in self.patterns if pattern.search(title)]


def read_keywords(path: Path) -> Keywords:
    """One keyword per line, # starts a comment. An empty or missing file keeps every job."""
    words = []
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            word = " ".join(line.split("#", 1)[0].split())
            if word and word.lower() not in (w.lower() for w in words):
                words.append(word)
    return Keywords(words)


# ---- the saved row ----------------------------------------------------------
# Fields whose change is logged as an "updated" event (old -> new). A changed description is only flagged.
TRACKED = ("title", "location", "department", "work_mode", "job_type", "salary_text", "url")


def build_row(job: dict) -> dict:
    """The DB columns for one complete job from sources.py."""
    description_html = job.get("description_html") or ""
    desc = html_to_text(description_html)
    fields = job.get("custom_fields") or {}
    title, location = (job.get("title") or "").strip(), (job.get("location") or "").strip()
    mode, mode_source = work_mode(job.get("mode_hint"), fields, location, title, desc)
    kind, kind_source = job_type(job.get("type_hint"), fields, title, desc)
    pay = job.get("salary") if (job.get("salary") or {}).get("salary_text") else salary_from_text(desc)
    row = {
        "source": job["source"],
        "board": job["board"],
        "job_id": str(job["job_id"])[:200],
        "company": (job.get("company") or job["board"]).strip()[:300],
        "company_key": company_key(job.get("company") or job["board"])[:200],
        "title": title[:500],
        "url": job.get("url") or job.get("source_url") or "",
        "source_url": job.get("source_url") or job.get("url") or "",
        "location": location[:500],
        "department": (job.get("department") or "")[:500],
        "office": (job.get("office") or "")[:500],
        "work_mode": mode,
        "work_mode_source": mode_source,
        "job_type": kind,
        "job_type_source": kind_source,
        **pay,
        "description": desc,
        "description_html": description_html,
        "custom_fields": fields,
        "first_published": parse_time(job.get("published")),
        "source_updated_at": parse_time(job.get("updated")),
    }
    key = "\x1f".join(str(row[f]) for f in (*TRACKED, "description_html"))
    row["content_hash"] = hashlib.sha256(key.encode("utf-8")).hexdigest()
    return row
