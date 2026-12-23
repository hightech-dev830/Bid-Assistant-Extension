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
