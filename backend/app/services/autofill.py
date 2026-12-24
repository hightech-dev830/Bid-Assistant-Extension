"""Match scanned form fields against the profile info and that profile's saved answers."""
import re
from datetime import date
from difflib import SequenceMatcher

from sqlalchemy.orm import Session

from ..models import Answer, Profile
from .catalog import PATTERNS, ui_type
from .resume_utils import is_current, years_of_experience
from .text import norm

MATCH_THRESHOLD = 0.8
_STOP = {"the", "a", "an", "your", "you", "please", "of", "to", "is", "are", "do", "what", "enter", "provide",
         "select", "required", "optional", "in", "for", "this", "our", "us", "and", "or", "will", "have"}
# If one question mentions one of these and the other does not, they are different questions.
_CRITICAL = ("sponsor", "without", "not", "veteran", "disab", "relocat", "hispanic", "clearance", "previous", "hourly")


def _tokens(text: str) -> set[str]:
    return {t for t in norm(text).split() if t not in _STOP}


def similarity(a: str, b: str) -> float:
    na, nb = norm(a), norm(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ta, tb = _tokens(a), _tokens(b)
    if any(any(t.startswith(c) for t in ta) != any(t.startswith(c) for t in tb) for c in _CRITICAL):
        return 0.0
    if ("years" in ta or "years" in tb) and ta != tb:  # "years with Python" is not "years of experience"
        return 0.0
    shared = len(ta & tb) / max(1, max(len(ta), len(tb)))
    return max(SequenceMatcher(None, na, nb).ratio() if shared >= 0.5 else 0.0, shared)


def _score(label: str, a: Answer) -> float:
    pattern = PATTERNS.get(a.question)
    n = norm(label)
    if pattern and re.search(pattern, n) and ("without" in n.split()) == ("without" in norm(a.question).split()):
        # A sponsorship question also mentions work authorization; let only the sponsorship answer take it.
        if "sponsor" in n and "sponsor" not in norm(a.question):
            return 0.0
        return 0.9
    return similarity(label, a.question)


STATES = dict(zip(
    "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(),
    "Alabama,Alaska,Arizona,Arkansas,California,Colorado,Connecticut,Delaware,Florida,Georgia,Hawaii,Idaho,Illinois,Indiana,Iowa,Kansas,Kentucky,Louisiana,Maine,Maryland,Massachusetts,Michigan,Minnesota,Mississippi,Missouri,Montana,Nebraska,Nevada,New Hampshire,New Jersey,New Mexico,New York,North Carolina,North Dakota,Ohio,Oklahoma,Oregon,Pennsylvania,Rhode Island,South Carolina,South Dakota,Tennessee,Texas,Utah,Vermont,Virginia,Washington,West Virginia,Wisconsin,Wyoming,District of Columbia".split(",")))
_GROUPS = [{"male", "man", "m"}, {"female", "woman", "f"},
           {"united states", "usa", "us", "united states of america", "u s", "u s a"}]
_GROUPS += [{k.lower(), v.lower()} for k, v in STATES.items()]
_DECLINE = re.compile(r"declin|prefer not|(don t|do not) (wish|want)|choose not|not to (say|answer|disclose|identify)")
_YES, _NO = {"yes", "y", "true"}, {"no", "n", "false"}

# (label pattern, info key or function). Specific before general.
PROFILE_RULES = [
    (r"first name|given name", "first_name"), (r"last name|family name|surname", "last_name"),
    (r"preferred name", "first_name"),
    (r"full name|legal name|^name$|your name", lambda i: f"{i.get('first_name', '')} {i.get('last_name', '')}".strip()),
    (r"\be ?mail\b", "email"), (r"\b(phone|mobile|telephone)\b", "phone"),
    (r"linkedin", "linkedin"), (r"github", "github"), (r"portfolio|website|personal site", "website"),
    (r"street|address line 1|^address$|mailing address", "address"),
    (r"current (company|employer)", "current_company"), (r"current (job )?(title|role|position)", "current_title"),
    (r"^(total )?years of (total |professional |work )?experience$", "years"),
    (r"\bcity\b", "city"), (r"^state\b|state province|\bprovince\b", "state"), (r"\bzip\b|postal", "zip"), (r"^country\b", "country"),
    (r"^(current )?location\b|where are you (based|located)", lambda i: ", ".join(x for x in (i.get("city"), i.get("state"), i.get("country")) if x)),
]
AUTOCOMPLETE = {"given-name": "first_name", "family-name": "last_name", "email": "email", "tel": "phone", "street-address": "address",
                "address-line1": "address", "address-level2": "city", "address-level1": "state", "postal-code": "zip", "country-name": "country"}


def _profile_field(field: dict) -> bool:
    """A contact or personal-details field (name, email, links, address...), whether or not the profile has a value."""
    if AUTOCOMPLETE.get((field.get("autocomplete") or "").strip().lower()):
        return True
    label = norm(field.get("label") or field.get("name") or "")
    return bool(label) and len(label.split()) <= 7 and any(re.search(p, label) for p, _ in PROFILE_RULES)


def _profile_value(field: dict, info: dict) -> str:
    key = AUTOCOMPLETE.get((field.get("autocomplete") or "").strip().lower())
    if key and info.get(key):
        return str(info[key])
    label = norm(field.get("label") or field.get("name") or "")
    if not label or len(label.split()) > 7:  # long labels are questions
        return ""
    for pattern, getter in PROFILE_RULES:
        if re.search(pattern, label):
            return str((getter(info) if callable(getter) else info.get(getter)) or "")
    return ""


def choose_option(answer: str, options: list[str]) -> str | None:
    na = norm(answer)
    if not na:
        return None
    normed = [(o, norm(o)) for o in options]
    same = next((g for g in _GROUPS if na in g), {na})
    for o, no in normed:
        if no in same:
            return o
    if _DECLINE.search(na):
        return next((o for o, no in normed if _DECLINE.search(no)), None)
    word = "yes" if na in _YES else "no" if na in _NO else None
    if word:
        return next((o for o, no in normed if no.split()[:1] == [word]), None)
    for o, no in normed:
        if no and (f"{no} ".startswith(f"{na} ") or f"{na} ".startswith(f"{no} ")):
            return o
    scored = [(similarity(answer, o), o) for o, _ in normed]
    best = max(scored, default=(0, None))
    return best[1] if best[0] >= 0.6 else None


def _file_kind(field: dict, file_count: int) -> str | None:
    label = norm(f"{field.get('label', '')} {field.get('name', '')}")
    if "cover" in label:
        return "cover_pdf"
    return "resume_pdf" if re.search(r"resume|\bcv\b", label) or file_count == 1 else None


def _shape(value: str, source_type: str, field: dict) -> str | None:
    """Fit a saved answer to the control on the page."""
    kind = field.get("type", "text")
    options = field.get("options") or []
    if source_type == "date" and field.get("inputType") != "date" and not options:
        value = date.fromisoformat(value).strftime("%m/%d/%Y")
    if kind == "checkbox-group":  # a list, so an option that contains "; " is never split
        picked = [choose_option(v, options) for v in (value if isinstance(value, list) else value.split("; "))]
        return list(dict.fromkeys(p for p in picked if p)) or None
    if isinstance(value, list):
        value = value[0] if value else ""
    if options:
        return choose_option(value, options)
    if kind == "checkbox":
        return "true" if norm(value) in _YES else None
    if field.get("inputType") == "number":
        return re.sub(r"[^\d.]", "", value) or None
    return value


def _question_type(field: dict) -> str:
    """How the AI should shape an answer for this control."""
    kind, options = field.get("type", "text"), field.get("options") or []
    if kind == "checkbox-group":
        return "multiselect"
    if options:
        return "select"
    if kind == "textarea":
        return "textarea"
    return "number" if field.get("inputType") == "number" else "text"


def _unanswered(field: dict, answer_id: int | None) -> dict:
    """A question left for the person, with the control it has on the form, so the panel can offer the same choices."""
    return {"key": field["key"], "label": (field.get("label") or "").strip(), "type": field.get("type", "text"),
            "inputType": field.get("inputType") or "", "options": field.get("options") or [], "answer_id": answer_id}


def match_fields(db: Session, profile: Profile, fields: list[dict], history: list[dict], ai=None) -> dict:
    """`history` is the experience section of the application's generated resume.
    `ai(questions) -> {key: answer}` answers questions about experience and skills from the resume and the job.
    Its answers fill this form only: they belong to this job, so they are not saved to the answer bank."""
    info = dict(profile.info or {})
    if history:
        latest = next((j for j in history if is_current(j)), None)
        info["current_company"], info["current_title"] = (latest["company"], latest["title"]) if latest else ("", history[0]["title"])
        info["years"] = years_of_experience(history)
    bank = db.query(Answer).filter(Answer.user_id == profile.user_id,
                                   (Answer.profile_id == profile.id) | (Answer.profile_id.is_(None))).all()
    bank.sort(key=lambda a: a.profile_id is None)  # the profile's own answers win ties
    files = sum(f.get("type") == "file" for f in fields)
    values, missing = {}, []
    for field in fields:
        label = (field.get("label") or "").strip()
        if field.get("type") == "file":
            kind = _file_kind(field, files)
            if kind:
                values[field["key"]] = {"file": kind, "label": label}
            continue
        value = _profile_value(field, info)
        value = _shape(value, "text", field) if value else None
        best = max(bank, key=lambda a: _score(label, a), default=None) if label else None
        known = best is not None and _score(label, best) >= MATCH_THRESHOLD
        if not value and known and best.answer.strip():
            value = _shape(best.answer, best.field_type, field)
            if value:
                best.hits += 1
        if value:
            values[field["key"]] = {"value": value, "label": label}
        elif label:
            missing.append((field, best if known else None))

    # Experience and technical questions: answered by the AI from the resume and the job description. The standard
    # questions (work authorization, salary, surveys...), personal details and consent boxes stay with the person.
    ai_keys, ai_error = [], ""
    asks = [f for f, best in missing
            if f.get("type") != "checkbox" and not _profile_field(f) and not (best and best.question in PATTERNS)]
    if ai and asks:
        try:
            answers = ai([{"id": f["key"], "question": f["label"].strip(), "type": _question_type(f),
                           "options": (f.get("options") or [])[:80]} for f in asks])
        except Exception as exc:  # the form is still filled with everything else
            answers, ai_error = {}, str(exc)[:300]
        for f in asks:
            raw = answers.get(f["key"])
            value = _shape(raw if isinstance(raw, list) else str(raw).strip(), "text", f) if raw not in (None, "", []) else None
            if value:
                values[f["key"]] = {"value": value, "label": f["label"].strip(), "ai": True}
                ai_keys.append(f["key"])

    unanswered, created = [], {}
    for field, best in missing:
        if field["key"] in values:
            continue
        label = field["label"].strip()
        if best is None:
            best = created.get(norm(label))
        if best is None:  # a new question: saved to the Answers page with the form's own choices
            options = (field.get("options") or [])[:60]
            best = Answer(user_id=profile.user_id, profile_id=profile.id, question=label[:1000], question_norm=norm(label), answer="", hits=0,
                          category="Found on forms", options=options,
                          field_type=ui_type(field.get("inputType") if field.get("inputType") in ("date", "number") else field.get("type", ""), options))
            db.add(best)
            created[norm(label)] = best
        unanswered.append((field, best))
    db.flush()
    db.commit()
    return {"values": values, "ai": ai_keys, "ai_error": ai_error,
            "unanswered": [_unanswered(f, a.id) for f, a in unanswered]}
