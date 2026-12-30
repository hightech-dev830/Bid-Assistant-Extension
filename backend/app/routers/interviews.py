"""Interview rate in detail, for the web dashboard: of the applications sent, how many got an interview, an offer,
any answer; how long the interview took to come; and the rate by profile, platform, template, way of applying,
seniority and week sent. An application counts as interviewed when it reached interview or offer, even if it was
rejected later."""
import re
from collections import defaultdict
from datetime import timedelta
from statistics import median

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import User, now
from ..security import current_user
from ..services import templates
from .tracker import EXTERNAL, SENT, _iso, _load, platform

router = APIRouter(prefix="/api/tracker")

FEW = 10  # fewer applications than this: the rate says little
DAY_BUCKETS = [(0, 3, "0–3 days"), (4, 7, "4–7 days"), (8, 14, "1–2 weeks"), (15, 30, "2–4 weeks"), (31, 10_000, "Over a month")]
HOW = {"auto": "Extension: Auto apply", "manual": "Extension: filled by you", EXTERNAL: "Added by hand"}
SENIORITY = [
    ("Staff / Principal", re.compile(r"\b(staff|principal|distinguished|fellow)\b", re.I)),
    ("Lead / Manager", re.compile(r"\b(lead|manager|head|director|vp|vice president|chief)\b", re.I)),
    ("Senior", re.compile(r"\b(senior|sr\.?|iii|iv)\b", re.I)),
    ("Junior / Entry", re.compile(r"\b(junior|jr\.?|entry|intern|graduate|grad|associate|i)\b", re.I)),
]


def seniority(title: str) -> str:
    for name, pattern in SENIORITY:
        if pattern.search(title or ""):
            return name
    return "Mid / not stated"


def _template(a) -> str:
    if a.mode == EXTERNAL:
        return "Own resume (added by hand)"
    if not a.resume_template:
        return "Not recorded"
    return templates.get(a.resume_template)["name"] if a.resume_template in templates.TEMPLATES else a.resume_template


def _rows(groups: dict, other_below: int = 0, link=None) -> list[dict]:
    """{label: [sent, interviews, offers]} -> rows, most sent first; labels with fewer than other_below sent go to Other."""
    merged = defaultdict(lambda: [0, 0, 0])
    for label, (s, i, o) in groups.items():
        key = label if s >= other_below else "Other"
        m = merged[key]
        m[0], m[1], m[2] = m[0] + s, m[1] + i, m[2] + o
    out = [{"label": k, "sent": s, "interviews": i, "offers": o, "rate": round(i / s, 4) if s else None,
            "few": s < FEW, **({"to": link(k)} if link and k != "Other" and link(k) else {})}
           for k, (s, i, o) in merged.items()]
    return sorted(out, key=lambda r: (r["label"] == "Other", -r["sent"], r["label"]))


@router.get("/interviews")
def interviews(days: int = 0, profile_id: int = 0, tz_offset_min: int = 0,
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    """days: only applications sent in the last N days (0 = all). tz_offset_min: the browser's offset from UTC."""
    offset = timedelta(minutes=tz_offset_min)
    since = now() - timedelta(days=days) if days > 0 else None
    sent = [(a, f) for a, f in _load(db, user)
            if f["group"] in SENT and f["sent_at"] and (not since or f["sent_at"] >= since)
            and (not profile_id or a.profile_id == profile_id)]

    by = {k: defaultdict(lambda: [0, 0, 0]) for k in ("profile", "platform", "template", "how", "seniority")}
    profile_ids, weeks, waits, listed = {}, defaultdict(lambda: [0, 0, 0]), [], []
    answered = offers = rejected = interviewed = 0
    for a, f in sent:
        got = f["interviewed"]
        offer = a.status == "offer"
        interviewed += got
        offers += offer
        rejected += a.status == "rejected"
        answered += got or a.status in ("offer", "rejected")
        name = a.profile.name if a.profile else f"Profile {a.profile_id}"
        profile_ids[name] = a.profile_id
        keys = {"profile": name, "platform": platform(a.job.source), "template": _template(a),
                "how": HOW.get(a.mode, a.mode or "Unknown"), "seniority": seniority(a.job.title)}
        for dim, key in keys.items():
            c = by[dim][key]
            c[0], c[1], c[2] = c[0] + 1, c[1] + got, c[2] + offer
        local = (f["sent_at"] + offset).date()
        w = weeks[local - timedelta(days=local.weekday())]
        w[0], w[1], w[2] = w[0] + 1, w[1] + got, w[2] + offer
        if got:
            wait = max(0, (f["interview_at"] - f["sent_at"]).days) if f["interview_at"] else None
            if wait is not None:
                waits.append(wait)
            listed.append({"id": a.id, "title": a.job.title, "company": a.job.company, "profile_name": name,
                           "platform": keys["platform"], "status": a.status, "sent_at": _iso(f["sent_at"]),
                           "interview_at": _iso(f["interview_at"]), "days": wait})

    n = len(sent)
    today = (now() + offset).date()
    this_week = today - timedelta(days=today.weekday())
    weekly = []
    for i in range(11, -1, -1):
        start = this_week - timedelta(weeks=i)
        s, it, o = weeks.get(start, (0, 0, 0))
        weekly.append({"week": start.isoformat(), "sent": s, "interviews": it, "offers": o,
                       "rate": round(it / s, 4) if s else None, "few": s < FEW})
    while len(weekly) > 4 and not weekly[0]["sent"]:  # from the first week with applications
        weekly.pop(0)
    rate = lambda part, whole: round(part / whole, 4) if whole else None  # noqa: E731
    return {
        "days": days, "profile_id": profile_id, "few": FEW,
        "totals": {"sent": n, "answered": answered, "interviews": interviewed, "offers": offers, "rejected": rejected,
                   "no_answer": n - answered, "interview_rate": rate(interviewed, n), "offer_rate": rate(offers, interviewed),
                   "response_rate": rate(answered, n), "rejection_rate": rate(rejected, n),
                   "sent_per_interview": round(n / interviewed, 1) if interviewed else None},
        "funnel": [{"label": "Sent", "count": n}, {"label": "Got an answer", "count": answered},
                   {"label": "Interview", "count": interviewed}, {"label": "Offer", "count": offers}],
        "time_to_interview": {
            "count": len(waits), "median": median(waits) if waits else None,
            "min": min(waits) if waits else None, "max": max(waits) if waits else None,
            "buckets": [{"label": label, "count": sum(lo <= w <= hi for w in waits)} for lo, hi, label in DAY_BUCKETS],
        },
        "by_profile": _rows(by["profile"], link=lambda k: f"/applications?profile={profile_ids[k]}"),
        "by_platform": _rows(by["platform"], other_below=3),
        "by_template": _rows(by["template"], other_below=3),
        "by_how": _rows(by["how"]),
        "by_seniority": _rows(by["seniority"]),
        "weekly": weekly,
        "interviews": sorted(listed, key=lambda r: r["interview_at"] or "", reverse=True),
    }
