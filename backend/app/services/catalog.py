"""Common application questions: (category, question, type, options, starting answer, label pattern).

Starting answers exist only where one is true for anyone (declining an optional survey).
Everything else depends on the person and stays empty until they answer it."""
from sqlalchemy.orm import Session

from ..models import Answer, Profile
from .text import norm

DECLINE = "Decline to answer"
B, S, M, T, L, N, D = "boolean", "select", "multiselect", "text", "textarea", "number", "date"

CATALOG = [
    ("Work eligibility", "Are you legally authorized to work in the United States?", B, [], "", r"(authori[sz]ed|eligible|legal right) to work|work authori[sz]ation"),
    ("Work eligibility", "Will you now or in the future require sponsorship for employment visa status?", B, [], "", r"sponsor"),
    ("Work eligibility", "Current work authorization type", S, ["U.S. citizen", "Permanent resident", "H-1B", "OPT / CPT", "TN", "EAD", "Other"], "", r"(visa|immigration) (status|type)|citizenship"),
    ("Work eligibility", "Are you at least 18 years old?", B, [], "", r"(at least|over) 18|18 years"),
    ("Work eligibility", "Can you pass a background check?", B, [], "", r"background (check|screen)"),
    ("Work eligibility", "Are you subject to a non-compete agreement?", B, [], "", r"non ?compete|restrictive covenant"),
    ("Availability", "When can you start?", D, [], "", r"(when|how soon) can you start|start date|date available|available to start"),
    ("Availability", "Notice period", S, ["Immediately", "1 week", "2 weeks", "3 weeks", "1 month", "2 months or more"], "", r"notice period"),
    ("Availability", "Desired employment type", M, ["Full-time", "Part-time", "Contract", "Contract-to-hire"], "", r"(employment|job) type"),
    ("Availability", "Are you willing to relocate?", B, [], "", r"relocat"),
    ("Availability", "Are you willing to work on site or hybrid?", B, [], "", r"hybrid|on ?site|in (the )?office"),
    ("Availability", "Are you willing to travel?", S, ["No", "Up to 10%", "Up to 25%", "Up to 50%", "More than 50%"], "", r"\btravel"),
    ("Availability", "Preferred time zone", S, ["Eastern", "Central", "Mountain", "Pacific"], "", r"time ?zone"),
    ("Compensation", "What are your salary expectations?", N, [], "", r"(salary|compensation|pay) (expectation|requirement|range)|(desired|expected) (salary|compensation|pay)"),
    ("Compensation", "Desired hourly rate", N, [], "", r"hourly (rate|pay)"),
    ("Experience", "Highest level of education completed", S, ["High school", "Associate's degree", "Bachelor's degree", "Master's degree", "Doctorate", "Other"], "", r"(highest|level of) (level of )?(education|degree)|education level"),
    ("Experience", "Do you have experience working remotely?", B, [], "", r"experience work(ing)? remote"),
    ("Experience", "Do you have people management experience?", B, [], "", r"(people|team) management|manag(ed|ing) (people|a team)"),
    ("Experience", "English proficiency", S, ["Basic", "Conversational", "Professional", "Fluent", "Native"], "", r"english"),
    ("Experience", "Have you previously worked for this company?", B, [], "", r"(previously|ever) (worked|been employed)|former employee"),
    ("Experience", "Do you have an active security clearance?", B, [], "", r"clearance"),
    ("General", "How did you hear about this job?", S, ["Company website", "LinkedIn", "Indeed", "Job board", "Referral", "Recruiter", "Other"], "", r"how did you (hear|find|learn)|referral source"),
    ("General", "Were you referred by an employee?", B, [], "", r"referred by"),
    ("General", "May we contact your current employer?", B, [], "", r"contact your (current|present) employer"),
    ("General", "Do you agree to receive text messages about this application?", B, [], "", r"(sms|text message)"),
    ("General", "Pronouns", S, ["He/him", "She/her", "They/them", DECLINE], "", r"pronoun"),
    ("Voluntary survey", "Gender", S, ["Male", "Female", "Non-binary", DECLINE], DECLINE, r"\bgender\b|\bsex\b"),
    ("Voluntary survey", "Are you Hispanic or Latino?", S, ["Yes", "No", DECLINE], DECLINE, r"hispanic|latin[ox]"),
    ("Voluntary survey", "Race / Ethnicity", S, ["American Indian or Alaska Native", "Asian", "Black or African American", "Hispanic or Latino", "Native Hawaiian or Other Pacific Islander", "White", "Two or more races", DECLINE], DECLINE, r"\brace\b|ethnicity"),
    ("Voluntary survey", "Veteran status", S, ["I am not a protected veteran", "I am a protected veteran", DECLINE], DECLINE, r"veteran"),
    ("Voluntary survey", "Disability status", S, ["Yes, I have a disability", "No, I do not have a disability", DECLINE], DECLINE, r"disabilit"),
    ("Voluntary survey", "Sexual orientation", S, ["Heterosexual", "Gay or lesbian", "Bisexual", "Other", DECLINE], DECLINE, r"sexual orientation"),
    ("Written answers", "Why do you want to work here?", L, [], "", r"why (do you want|are you interested)|interests you"),
    ("Written answers", "Is there anything else you would like us to know?", L, [], "", r"anything else|additional information"),
]
PATTERNS = {q: pattern for _, q, _, _, _, pattern in CATALOG}
# Old seed questions replaced by a catalog entry or calculated from the work history.
_RENAMED = {"When can you start? / Notice period": "Notice period"}


def ui_type(form_type: str, options: list[str]) -> str:
    """Map a scanned form control to the answer editor used in the dashboard."""
    names = {norm(o) for o in options or []}
    if form_type in ("checkbox", "boolean") or (names and names <= {"yes", "no"}):
        return B
    if form_type == "checkbox-group":
        return M
    if options:
        return S
    return form_type if form_type in (S, M, L, N, D) else T


def snap(value: str, kind: str, options: list[str]) -> str:
    """Fit an old free-text answer to a typed question; unknown values are kept as they are."""
    if kind == B:
        return {"yes": "Yes", "y": "Yes", "true": "Yes", "no": "No", "n": "No", "false": "No"}.get(norm(value), "")
    if kind == D:
        return ""
    for option in options:
        if norm(option) == norm(value):
            return option
    return value


def ensure(db: Session, profile: Profile) -> None:
    """Give a profile every catalog question, keeping answers it already has."""
    rows = {a.question: a for a in db.query(Answer).filter(Answer.user_id == profile.user_id, Answer.profile_id == profile.id)}
    for old, new in _RENAMED.items():
        if old in rows and new not in rows:
            rows[old].question, rows[old].question_norm = new, norm(new)
            rows[new] = rows.pop(old)
    for category, question, kind, options, start, _ in CATALOG:
        row = rows.get(question)
        if not row:
            db.add(Answer(user_id=profile.user_id, profile_id=profile.id, question=question, question_norm=norm(question),
                          category=category, field_type=kind, options=options, answer=start))
        elif not row.category:
            row.category, row.field_type, row.options = category, kind, options
            row.answer = snap(row.answer, kind, options) or start
    db.commit()
