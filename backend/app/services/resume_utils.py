"""Helpers for reading AI replies and resume JSON, and for profile readiness."""
import json
import re
from datetime import date, datetime

EXPERIENCE_KEYS = ("experience", "employment_history", "work_experience", "work_history",
                   "professional_experience", "employment")
COMPANY_KEYS = ("company", "employer", "organization", "company_name")
EDUCATION_KEYS = ("education", "educations", "education_history", "educational_background", "academic_background",
                  "academics", "academic_history", "degrees")
CERT_KEYS = ("certifications", "certificates", "certification", "licenses_and_certifications", "licenses")
_EDU_FIELDS = (("degree", ("degree", "degree_name", "qualification", "program", "title")),
               ("field", ("field", "major", "field_of_study", "area_of_study", "specialization", "subject")),
               ("school", ("school", "institution", "university", "college", "school_name", "institution_name")),
               ("location", ("location", "city")))
_DATE_KEYS = ("dates", "date", "date_range", "period", "years", "year", "graduation_date", "graduation_year", "graduated")
RESUME_TYPES = {".docx": b"PK", ".pdf": b"%PDF-"}


def extract_json(text: str):
    """The JSON object in an AI reply (code fences and surrounding prose are ignored), or None."""
    start, end = (text or "").find("{"), (text or "").rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        value = json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def pick(d: dict, *keys, default=None):
    """Case-insensitive lookup of the first non-empty key."""
    if not isinstance(d, dict):
        return default
    lowered = {str(k).lower().replace(" ", "_"): v for k, v in d.items()}
    for key in keys:
        if key in lowered and lowered[key] not in (None, "", [], {}):
            return lowered[key]
    return default


def problems(profile) -> list[str]:
    """Why this profile cannot generate resumes yet. Empty means ready."""
    out, info = [], profile.info or {}
    if not (info.get("first_name") and info.get("last_name") and info.get("email")):
        out.append("Fill in first name, last name and email.")
    if not profile.base_resume:
        out.append("Upload the initial resume.")
    return out


# Placeholders AI models leave in letters: [Your Name], {Company Name}, <Hiring Manager's Name>.
_HOLDER = re.compile(r"\[([^\[\]\n]{2,60})\]|\{\{?([^{}\n]{2,60}?)\}?\}|<([^<>\n]{2,60})>")
_HOLDER_WORDS = re.compile(r"\b(your|my|candidate|applicant|name|company|organi[sz]ation|employer|position|role|job|title|"
                           r"hiring|manager|recruiter|recipient|date|address|phone|email|e-mail|linkedin|city|state|"
                           r"location|website|portfolio|platform|source|team|department|contact|signature)\b", re.I)


def fill_placeholders(text: str, info: dict | None = None, job: dict | None = None) -> str:
    """Puts the real name, company and contact details in place of placeholders such as [Your Name]. A placeholder
    with no value to put in is removed, and so is a line left empty by that (a sign-off with no name keeps its
    "Best regards," line)."""
    info, job = info or {}, job or {}
    name = f"{info.get('first_name') or ''} {info.get('last_name') or ''}".strip()
    place = ", ".join(x for x in (info.get("city"), info.get("state")) if x)

    def value(inner: str) -> str:
        k = inner.lower()
        if not _HOLDER_WORDS.search(k):
            return None  # brackets that are not a placeholder stay as they are
        if re.search(r"hiring|recruiter|recipient|manager", k):
            return "Hiring Manager"
        if re.search(r"company|organi[sz]ation|employer", k):
            return job.get("company") or ""
        if re.search(r"position|role|job|title", k):
            return job.get("title") or ""
        if re.search(r"e-?mail", k):
            return info.get("email") or ""
        if "phone" in k:
            return info.get("phone") or ""
        if re.search(r"platform|source|job board", k):
            return "LinkedIn"
        if "website" in k or "portfolio" in k:
            return info.get("website") or ""
        if "linkedin" in k:
            return info.get("linkedin") or ""
        if re.search(r"address|city|state|location", k):
            return place
        if "name" in k or "signature" in k:
            return name
        return ""

    def swap(m):
        inner = next(g for g in m.groups() if g is not None)
        v = value(inner.strip())
        return m.group(0) if v is None else v

    lines = []
    for line in (text or "").splitlines():
        new = _HOLDER.sub(swap, line)
        if new != line:
            new = re.sub(r"[ \t]{2,}", " ", new)
            new = re.sub(r"\s+([,.;:!?])", r"\1", new).strip()
            new = re.sub(r"^[,;:|\-–—\s]+|[;|\-–—\s]+$", "", new)
            if not re.search(r"\w", new):
                continue
            new = re.sub(r"^(Dear|Hello|Hi)\s*,", "Dear Hiring Manager,", new)
        lines.append(new)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def squash(text) -> str:
    """Letters and digits only."""
    return re.sub(r"[^a-z0-9]", "", str(text or "").lower())


def _month(value: str) -> int | None:
    value = (value or "").strip()
    for fmt in ("%b %Y", "%B %Y", "%m/%Y", "%Y-%m", "%Y"):
        try:
            d = datetime.strptime(value.replace(".", ""), fmt)
            return d.year * 12 + d.month
        except ValueError:
            continue
    return None


def is_current(job: dict) -> bool:
    return squash(job.get("end_date")) in ("present", "current", "now")


def years_of_experience(experience: list[dict]) -> int:
    """Whole years actually worked; overlapping jobs are counted once."""
    months, today = set(), date.today()
    for job in experience or []:
        start = _month(job.get("start_date"))
        end = today.year * 12 + today.month if is_current(job) else _month(job.get("end_date"))
        if start and end:
            months.update(range(start, end + 1))
    return len(months) // 12


def _education_rows(value) -> list[dict]:
    """Education in any common shape (list of objects or lines, one object, text) as
    [{degree, field, school, location, dates}]. A plain line is kept whole as the degree."""
    if isinstance(value, dict):
        value = [value]
    elif isinstance(value, str):
        value = [line.lstrip("-•* ").strip() for line in value.splitlines()]
    rows = []
    for item in value if isinstance(value, list) else []:
        if isinstance(item, dict):
            row = {k: str(pick(item, *keys, default="")).strip() for k, keys in _EDU_FIELDS}
            start, end = pick(item, "start_date", "start", "from"), pick(item, "end_date", "end", "to")
            row["dates"] = str(pick(item, *_DATE_KEYS, default="") or " – ".join(str(x) for x in (start, end) if x)).strip()
        elif str(item or "").strip():
            row = {"degree": str(item).strip(), "field": "", "school": "", "location": "", "dates": ""}
        else:
            continue
        if any(row.values()):
            rows.append(row)
    return rows


def _cert_rows(value) -> list[str]:
    """Certifications as one line each; an object becomes "Name – Issuer – Year"."""
    if isinstance(value, str):
        value = value.splitlines()
    out = []
    for item in value if isinstance(value, list) else [value]:
        text = " – ".join(str(v).strip() for v in item.values() if str(v or "").strip()) if isinstance(item, dict) else str(item or "")
        if text.lstrip("-•* ").strip():
            out.append(text.lstrip("-•* ").strip())
    return out


def clean(draft: dict) -> dict:
    """The AI's JSON in one fixed shape."""
    as_list = lambda v: [str(x).strip() for x in (v if isinstance(v, list) else [v]) if str(x or "").strip()]
    rows = lambda v: [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []
    raw = pick(draft, "skills", default={})
    return {
        "headline": str(pick(draft, "headline", "title", default="")), "summary": str(pick(draft, "summary", default="")),
        "skills": {str(k): as_list(v) for k, v in (raw if isinstance(raw, dict) else {"Skills": raw}).items()},
        "experience": [{"title": str(pick(j, "title", "role", "position", default="")), "company": str(pick(j, *COMPANY_KEYS, default="")),
                        "location": str(pick(j, "location", default="")), "start_date": str(pick(j, "start_date", "start", default="")),
                        "end_date": str(pick(j, "end_date", "end", default="")), "bullets": as_list(pick(j, "bullets", "achievements", "responsibilities", default=[]))}
                       for j in rows(pick(draft, *EXPERIENCE_KEYS, default=[]))],
        "education": _education_rows(pick(draft, *EDUCATION_KEYS, default=[])),
        "certifications": _cert_rows(pick(draft, *CERT_KEYS, default=[])),
    }
