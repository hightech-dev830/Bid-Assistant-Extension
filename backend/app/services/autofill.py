"""Match scanned form fields against the profile info and that profile's saved answers."""
import re
from datetime import date
from difflib import SequenceMatcher

from sqlalchemy.orm import Session

from ..models import Answer, Profile
from .catalog import PATTERNS, ui_type
from .resume_utils import _month, is_current, years_of_experience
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
    (r"\be ?mail\b", "email"),
    # Phone parts on forms that split the number (Workday): device type, country code and extension come before
    # the number itself, which would otherwise match them all.
    (r"phone (device )?type|type of phone|phone kind|device type", lambda i: "Mobile"),
    (r"country (phone |calling |dialing )?code|phone (country )?code|dialing code|calling code", lambda i: i.get("country") or "United States"),
    (r"\bextension\b|\bext\b", lambda i: ""),
    (r"\b(phone|mobile|telephone)\b", "phone"),
    (r"linkedin", "linkedin"), (r"github", "github"), (r"portfolio|website|personal site", "website"),
    (r"street|address line 1|^address$|mailing address", "address"),
    # The latest role on this job's resume: "Current job title", "Most recent employer", "Where have you most recently worked?"
    (r"(current|present|most recent|latest|last|previous) (job )?(title|role|position)", "current_title"),
    (r"(current|present|most recent|latest|last|previous) (company|employer|workplace|job)|(most recent(ly)?|last|latest) (worked|employed)"
     r"|where (do|did|have) you (currently |most recently |recently |last )?(work|worked)|who is your (current )?employer", "current_company"),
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
            # "Why are you leaving your current role?" asks for an answer, not the job title.
            if getter in ("current_title", "current_company") and re.search(r"\b(why|how|reason|leav\w*|describe|tell|explain|duties|responsibilit\w*|size|industry)\b", label):
                continue
            return str((getter(info) if callable(getter) else info.get(getter)) or "")
    return ""


_RANGE = re.compile(r"(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)")


def _bounds(option: str) -> tuple[float, float] | None:
    """The numbers an option covers: "8-13 years" (8, 13), "15+ years" (15, inf), "less than 2" (0, 2)."""
    text = option.lower().replace(",", "")
    m = _RANGE.search(text)
    if m:
        return float(m.group(1)), float(m.group(2))
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:\+|or more|and (?:above|over|up)|plus)", text) or \
        re.search(r"(?:more than|over|at least|above)\s*(\d+(?:\.\d+)?)", text)
    if m:
        return float(m.group(1)), float("inf")
    m = re.search(r"(?:less than|under|fewer than|below|up to)\s*(\d+(?:\.\d+)?)", text)
    if m:
        return 0.0, float(m.group(1))
    return None


def pick_range(number: float, options: list[str]) -> str | None:
    """The option whose range holds `number`; when ranges overlap, the one that starts lower."""
    fits = [(b[0], o) for o in options if (b := _bounds(o)) and b[0] <= number <= b[1]]
    return min(fits)[1] if fits else None


def choose_option(answer: str, options: list[str]) -> str | None:
    na = norm(answer)
    if not na:
        return None
    normed = [(o, norm(o)) for o in options]
    for o, no in normed:  # the answer is one of the options
        if no == na:
            return o
    if re.fullmatch(r"\d+(\.\d+)?", na.replace(" ", "")) and any(_bounds(o) for o in options):
        return pick_range(float(na.replace(" ", "")), options)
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
    if kind == "checkbox":
        return "checkbox"
    if kind == "radio" and options:
        return "radio"
    if options:
        return "select"
    if field.get("inputType") == "date":
        return "date"
    if kind == "textarea":
        return "textarea"
    return "number" if field.get("inputType") == "number" else "text"


def _unanswered(field: dict, answer_id: int | None) -> dict:
    """A question left for the person, with the control it has on the form, so the panel can offer the same choices."""
    return {"key": field["key"], "label": (field.get("label") or "").strip(), "type": field.get("type", "text"),
            "inputType": field.get("inputType") or "", "options": field.get("options") or [], "answer_id": answer_id}


def _state_name(value: str) -> str:
    """A US state written as its full name: "DE" and a misspelled "Delware" both give "Delaware"."""
    v = (value or "").strip()
    if v.upper() in STATES:
        return STATES[v.upper()]
    best = max(STATES.values(), key=lambda name: SequenceMatcher(None, name.lower(), v.lower()).ratio())
    return best if v and SequenceMatcher(None, best.lower(), v.lower()).ratio() >= 0.75 else v


def _location(info: dict) -> str:
    return ", ".join(x for x in (info.get("city"), _state_name(info.get("state") or ""), info.get("country")) if x)


_LOCATION_ASK = re.compile(r"\blocation\b|\bcity\b|where (do|will) you (live|reside|plan to (live|reside|work))|where are you (based|located)|\breside\b")
_COVER_LETTER = re.compile(r"cover ?letter")


def _from_ai(raw, field: dict):
    """An AI answer fitted to the control; None when it does not fit. False for a box to leave unchecked."""
    kind, options = field.get("type", "text"), field.get("options") or []
    if raw in (None, "", []):
        return None
    if kind == "checkbox":
        return "true" if (raw is True or norm(str(raw)) in _YES) else False
    if kind == "checkbox-group":
        picked = [choose_option(str(v), options) for v in (raw if isinstance(raw, list) else [raw])]
        return list(dict.fromkeys(p for p in picked if p)) or None
    if isinstance(raw, list):
        raw = raw[0] if raw else ""
    if options:
        return choose_option(str(raw), options)
    return _shape(str(raw).strip(), "text", field)


def match_fields(db: Session, profile: Profile, fields: list[dict], history: list[dict], ai=None, cover_letter: str = "") -> dict:
    """`history` is the experience section of the application's generated resume, `cover_letter` its cover letter.
    Profile details and saved answers that clearly fit a question are filled at once. Everything else goes to
    `ai(questions, candidate, saved) -> {key: answer}` in one call: it picks dropdown choices and writes answers
    from the saved answers, the resume and the job. Its answers fill this form only: they are not saved."""
    info = dict(profile.info or {})
    if history:
        # The current role, else the one that ended last.
        latest = next((j for j in history if is_current(j)), None) or max(
            history, key=lambda j: _month(j.get("end_date")) or _month(j.get("start_date")) or 0)
        info["current_company"], info["current_title"] = latest.get("company", ""), latest.get("title", "")
        info["years"] = years_of_experience(history)
    bank = db.query(Answer).filter(Answer.user_id == profile.user_id,
                                   (Answer.profile_id == profile.id) | (Answer.profile_id.is_(None))).all()
    bank.sort(key=lambda a: a.profile_id is None)  # the profile's own answers win ties
    files = sum(f.get("type") == "file" for f in fields)
    values, missing, decided = {}, [], set()
    for field in fields:
        label = (field.get("label") or "").strip()
        nl = norm(label)
        if field.get("type") == "file":
            kind = _file_kind(field, files)
            if kind:
                values[field["key"]] = {"file": kind, "label": label}
            continue
        # The cover letter asked for as text instead of a file.
        if field.get("type") == "textarea" and _COVER_LETTER.search(nl) and cover_letter.strip():
            values[field["key"]] = {"value": cover_letter.strip(), "label": label}
            continue
        # A location search box lists places only after typing: type the city, then take the closest suggestion.
        if field.get("type") == "combobox" and field.get("search") and _LOCATION_ASK.search(nl) and info.get("city"):
            values[field["key"]] = {"value": _location(info), "search": info["city"], "label": label}
            continue
        value = _profile_value(field, info)
        value = _shape(value, "text", field) if value else None
        best = max(bank, key=lambda a: _score(label, a), default=None) if label else None
        known = best is not None and _score(label, best) >= MATCH_THRESHOLD
        if not value and known and best.answer.strip():
            if field.get("type") == "checkbox" and norm(best.answer) in _NO:
                decided.add(field["key"])  # saved as "leave it unchecked"
                continue
            value = _shape(best.answer, best.field_type, field)
            if value:
                best.hits += 1
        if value:
            values[field["key"]] = {"value": value, "label": label}
        elif label:
            missing.append((field, best if known else None))

    # One AI call for the rest: dropdowns whose choices do not match a saved answer word for word, questions
    # asked in other words, consents, and written answers about experience.
    ai_keys, ai_error = [], ""
    asks = [f for f, _ in missing]
    if ai and asks:
        saved, seen = [], set()
        for a in bank:
            if a.answer.strip() and norm(a.question) not in seen:
                seen.add(norm(a.question))
                saved.append({"question": a.question, "answer": a.answer.strip()[:400]})
        candidate = {"name": f"{info.get('first_name', '')} {info.get('last_name', '')}".strip(), "location": _location(info),
                     "years_of_experience": info.get("years"), "current_title": info.get("current_title"),
                     "current_company": info.get("current_company"), "today": date.today().isoformat()}
        questions = [{"id": f["key"], "question": f["label"].strip(), "type": _question_type(f),
                      **({"options": (f.get("options") or [])[:120]} if f.get("options") else {}),
                      **({"required": True} if f.get("required") else {})} for f in asks]
        def apply(answers: dict, fields: list[dict]):
            for f in fields:
                value = _from_ai(answers.get(f["key"]), f)
                if value is False:
                    decided.add(f["key"])
                elif value:
                    entry = {"value": value, "label": f["label"].strip(), "ai": True}
                    if f.get("type") == "combobox" and f.get("search"):
                        entry["search"] = value if isinstance(value, str) else value[0]
                    values[f["key"]] = entry
                    ai_keys.append(f["key"])

        def ask(qs: list[dict]) -> dict:
            """One retry: a busy Claude Code session or a reply that is not JSON usually works the second time."""
            try:
                return ai(qs, candidate, saved)
            except Exception:
                return ai(qs, candidate, saved)

        try:
            apply(ask(questions), asks)
        except Exception as exc:  # the form is still filled with everything else
            ai_error = str(exc)[:300]
        # A second, smaller call for what is still empty: written questions and required ones. A light model
        # sometimes leaves an open question ("Why are you excited about this role?") as null in a long form.
        again = [f for f in asks if f["key"] not in values and f["key"] not in decided
                 and (f.get("type") in ("text", "textarea") or f.get("required"))]
        if again and not ai_error:
            ids = {f["key"] for f in again}
            try:
                apply(ask([{**q, "required": True} for q in questions if q["id"] in ids]), again)
            except Exception as exc:
                ai_error = str(exc)[:300]

    unanswered, created = [], {}
    for field, best in missing:
        if field["key"] in values or field["key"] in decided:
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
