"""Keeps generated resumes tied to the uploaded initial resume.

Nothing is extracted from the file. The generated JSON is compared with the file's plain text:
every employer, title, date, school and number has to be found there."""
import io
import re
import zipfile
from datetime import date, datetime

import docx
import pypdf

from .resume_utils import COMPANY_KEYS, EXPERIENCE_KEYS, pick

_BLANK = re.compile(r"\{[^{}\n]{2,60}\}|\((?:role|job) title\)", re.I)
_NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")
_WHEN = r"(?:[A-Z][a-z]{2,8}\.? \d{4}|\d{1,2}/\d{4})"
_RANGE = re.compile(rf"({_WHEN})\s*(?:-|–|—|to)\s*(?:{_WHEN}|present|current|now)", re.I)


class FactError(Exception):
    pass


def read_file(data: bytes) -> str:
    """Plain text of a Word or PDF resume."""
    if data[:5] == b"%PDF-":
        try:
            text = "\n".join(page.extract_text() or "" for page in pypdf.PdfReader(io.BytesIO(data)).pages)
        except pypdf.errors.PyPdfError as exc:
            raise FactError("This PDF could not be opened.") from exc
    else:
        try:
            doc = docx.Document(io.BytesIO(data))
        except (zipfile.BadZipFile, KeyError, ValueError) as exc:
            raise FactError("This is not a Word (.docx) or PDF file.") from exc
        lines = []
        for block in doc.iter_inner_content():
            if hasattr(block, "rows"):
                for row in block.rows:
                    lines += dict.fromkeys(cell.text.strip() for cell in row.cells)
            else:
                lines.append(block.text.strip())
        text = "\n".join(line for line in lines if line)
    if len(text.strip()) < 200:
        raise FactError("This file has almost no text. If it is a scanned picture, upload the Word file instead.")
    blanks = sorted(set(_BLANK.findall(text)))
    if blanks:
        raise FactError(f"This resume still has blanks: {', '.join(blanks[:4])}. Fill them in, then upload it again.")
    return text


def problems(profile) -> list[str]:
    """Why this profile cannot generate resumes yet. Empty means ready."""
    out, info, text = [], profile.info or {}, profile.base_resume_text or ""
    if not (info.get("first_name") and info.get("last_name") and info.get("email")):
        out.append("Fill in first name, last name and email.")
    if not profile.base_resume or not text or _BLANK.search(text):
        out.append("Upload the initial resume.")
    return out


def _norm(text) -> str:
    return re.sub(r"[^a-z0-9+#]+", " ", str(text or "").lower()).strip()


def squash(text) -> str:
    """Letters and digits only: PDF text breaks words at line ends."""
    return re.sub(r"[^a-z0-9]", "", str(text or "").lower())


def _numbers(text) -> set[str]:
    return {n.replace(",", "").rstrip(".") for n in _NUMBER.findall(str(text or ""))}


def _month(value: str) -> int | None:
    value = value.strip()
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
        start = _month(job["start_date"])
        end = today.year * 12 + today.month if is_current(job) else _month(job["end_date"])
        if start and end:
            months.update(range(start, end + 1))
    return len(months) // 12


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
        "education": [{k: str(pick(e, *keys, default="")) for k, keys in (("degree", ("degree",)), ("field", ("field",)), ("school", ("school", "institution", "university")), ("dates", ("dates", "date")))}
                      for e in rows(pick(draft, "education", default=[]))],
        "certifications": as_list(pick(draft, "certifications", default=[])),
    }


def check(resume: dict, source: str, cover_letter: str = "", job_text: str = "") -> tuple[list[str], list[str]]:
    """Compare a cleaned resume with the initial resume's text. Returns (violations, review_notes);
    violations trigger a rewrite and then block the resume. Unsupported skills are dropped from `resume`."""
    flat, words = squash(source), f" {_norm(source)} "
    has = lambda v: f" {_norm(v)} " in words or (len(squash(v)) >= 12 and squash(v) in flat)
    violations, notes = [], []
    if not resume["experience"]:
        violations.append("There are no jobs in the resume.")
    for job in resume["experience"]:
        name = job["company"] or "a job"
        near = [flat[max(0, m.start() - 250):m.end() + 250] for m in re.finditer(re.escape(squash(job["company"])), flat)] if squash(job["company"]) else []
        # Title and dates must stand next to that employer, not just somewhere in the file.
        if not any(all(squash(job[k]) and squash(job[k]) in part for k in ("title", "start_date", "end_date")) for part in near):
            violations.append(f"The employer, title and dates of {name} must be copied exactly as they stand together in the initial resume.")
        if not has(job["location"]):
            violations.append(f"The location of {name} is not in the initial resume.")
        if not job["bullets"]:
            violations.append(f"{name} has no bullets.")
    for edu in resume["education"]:
        if any(v and not has(v) for v in edu.values()):
            violations.append(f"The education entry {edu['school']} must be copied exactly from the initial resume.")
    used = squash(" ".join([j["start_date"] for j in resume["experience"]] + [e["dates"] for e in resume["education"]]))
    if any(squash(start) not in used for start in _RANGE.findall(source)):
        violations.append("Include every job and every education entry of the initial resume.")

    allowed = _numbers(source) | {str(years_of_experience(resume["experience"]))}
    for where, text in [("headline", resume["headline"]), ("summary", resume["summary"])] + [("bullet", b) for j in resume["experience"] for b in j["bullets"]]:
        extra = _numbers(text) - allowed
        if extra:
            violations.append(f"The {where} uses numbers that are not in the initial resume ({', '.join(sorted(extra))}): {text[:120]}")
        for word in re.findall(r"(?<=[a-z,;(] )[A-Z][\w+#.]*[\w+#]", text):  # names, usually tools
            if not has(word):
                notes.append(f"'{word}' is not in the initial resume")
    if _numbers(cover_letter) - allowed - _numbers(job_text):
        violations.append("The cover letter uses numbers that are not in the initial resume or the job description.")

    for group, items in list(resume["skills"].items()):
        notes += [f"Skill left out because it is not in the initial resume: {s}" for s in items if not has(s)]
        resume["skills"][group] = [s for s in items if has(s)]
        if not resume["skills"][group]:
            del resume["skills"][group]
    resume["certifications"] = [c for c in resume["certifications"] if has(c)]
    return violations, sorted(set(notes))
