"""Profile mailboxes: connect Gmail / Outlook accounts per profile, check access, and fetch the code a site
emails during an application (e.g. Greenhouse's security code). Secrets and tokens are never returned."""
import threading
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db, session_factory
from ..models import Mailbox, Profile, User
from ..security import current_user, get_settings
from ..services import mailbox as mail
from .core import own_profile

router = APIRouter(prefix="/api")
CHECK_EVERY = timedelta(hours=6)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def mailbox_out(mb: Mailbox, profile_name: str = "") -> dict:
    tok = mb.token or {}
    signing_in = mb.provider == "outlook" and bool(tok.get("device_code"))
    return {"id": mb.id, "profile_id": mb.profile_id, "profile_name": profile_name, "provider": mb.provider,
            "address": mb.address or "", "enabled": mb.enabled, "status": mb.status, "last_error": mb.last_error or "",
            "has_password": bool(mb.secret), "last_checked_at": mb.last_checked_at.isoformat() if mb.last_checked_at else None,
            "last_code_at": mb.last_code_at.isoformat() if mb.last_code_at else None,
            "signin": {"user_code": tok["user_code"], "verification_uri": tok["verification_uri"], "interval": tok.get("interval", 5),
                       "expires_at": tok["expires_at"]} if signing_in else None}


def _one(db: Session, mb: Mailbox) -> dict:
    p = db.get(Profile, mb.profile_id)
    return mailbox_out(mb, p.name if p else "")


def own_mailbox(db: Session, user: User, mailbox_id: int) -> Mailbox:
    mb = db.get(Mailbox, mailbox_id)
    if not mb or mb.user_id != user.id:
        raise HTTPException(404, "Mailbox not found")
    return mb


def _run_check(db: Session, mb: Mailbox, settings: dict) -> None:
    """Signs in to the mailbox and records the result."""
    try:
        address = mail.check(mb, settings)
        mb.address = address or mb.address
        mb.status, mb.last_error = "connected", ""
    except mail.MailError as exc:
        mb.status, mb.last_error = "error", str(exc)
    except Exception as exc:  # network trouble and the like
        mb.status, mb.last_error = "error", f"Could not check the mailbox: {exc}"
    mb.last_checked_at = _now()
    db.commit()


@router.get("/mailboxes")
def all_mailboxes(user: User = Depends(current_user), db: Session = Depends(get_db)):
    names = dict(db.query(Profile.id, Profile.name).filter(Profile.user_id == user.id))
    rows = db.query(Mailbox).filter(Mailbox.user_id == user.id).order_by(Mailbox.profile_id, Mailbox.id)
    return [mailbox_out(mb, names.get(mb.profile_id, "")) for mb in rows]


@router.get("/profiles/{profile_id}/mailboxes")
def profile_mailboxes(profile_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = own_profile(db, user, profile_id)
    return [mailbox_out(mb, p.name) for mb in db.query(Mailbox).filter(Mailbox.profile_id == p.id).order_by(Mailbox.id)]


@router.post("/profiles/{profile_id}/mailboxes")
def add_mailbox(profile_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Gmail: {provider: gmail, address, app_password}: signs in first and saves only if that works.
    Outlook: {provider: outlook}: starts the Microsoft sign-in; the answer carries the code to enter."""
    p = own_profile(db, user, profile_id)
    provider = body.get("provider")
    if provider not in mail.PROVIDERS:
        raise HTTPException(400, "Choose Gmail or Outlook.")
    settings = get_settings(db, user.id)
    mb = Mailbox(user_id=user.id, profile_id=p.id, provider=provider, address=(body.get("address") or "").strip(), token={})
    try:
        if provider == "gmail":
            mb.secret = "".join((body.get("app_password") or "").split())
            mb.address = mail.check(mb, settings)
            mb.status, mb.last_checked_at = "connected", _now()
        else:
            mb.token = mail.outlook_start(settings.get("ms_client_id", ""))
    except mail.MailError as exc:
        raise HTTPException(400, str(exc))
    db.add(mb)
    db.commit()
    return mailbox_out(mb, p.name)


@router.post("/mailboxes/{mailbox_id}/connect")
def reconnect(mailbox_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Outlook: starts a new Microsoft sign-in for this mailbox (e.g. after the sign-in ended)."""
    mb = own_mailbox(db, user, mailbox_id)
    if mb.provider != "outlook":
        raise HTTPException(400, "Only Outlook mailboxes sign in with Microsoft. For Gmail, enter a new app password.")
    try:
        mb.token = {**(mb.token or {}), **mail.outlook_start(get_settings(db, user.id).get("ms_client_id", ""))}
    except mail.MailError as exc:
        raise HTTPException(400, str(exc))
    mb.status = "pending"
    db.commit()
    return _one(db, mb)


@router.post("/mailboxes/{mailbox_id}/poll")
def poll(mailbox_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Outlook: one look at whether the person finished signing in. Call every signin.interval seconds."""
    mb = own_mailbox(db, user, mailbox_id)
    tok = mb.token or {}
    if mb.provider != "outlook" or not tok.get("device_code"):
        return _one(db, mb)
    settings = get_settings(db, user.id)
    try:
        state, new = mail.outlook_poll(settings.get("ms_client_id", ""), tok)
    except mail.MailError as exc:
        keep = {k: v for k, v in tok.items() if k in ("access_token", "refresh_token", "expires_at")}
        mb.token = keep if keep.get("refresh_token") else {}
        mb.status, mb.last_error = "error", str(exc)
        db.commit()
        return _one(db, mb)
    if state == "pending":
        mb.token = new
        db.commit()
        return _one(db, mb)
    mb.token = new
    _run_check(db, mb, settings)
    return _one(db, mb)


@router.post("/mailboxes/{mailbox_id}/check")
def check(mailbox_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    mb = own_mailbox(db, user, mailbox_id)
    if mb.provider == "outlook" and (mb.token or {}).get("device_code"):
        return poll(mailbox_id, user, db)
    _run_check(db, mb, get_settings(db, user.id))
    return _one(db, mb)


@router.post("/mailboxes/check-all")
def check_all(user: User = Depends(current_user), db: Session = Depends(get_db)):
    settings = get_settings(db, user.id)
    for mb in db.query(Mailbox).filter(Mailbox.user_id == user.id, Mailbox.enabled.is_(True)):
        if not (mb.token or {}).get("device_code"):
            _run_check(db, mb, settings)
    return all_mailboxes(user, db)


@router.put("/mailboxes/{mailbox_id}")
def update(mailbox_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """{enabled}, and for Gmail {address, app_password} (checked before saving)."""
    mb = own_mailbox(db, user, mailbox_id)
    if "enabled" in body:
        mb.enabled = bool(body["enabled"])
    if mb.provider == "gmail" and (body.get("app_password") or body.get("address")):
        trial = Mailbox(provider="gmail", address=(body.get("address") or mb.address).strip(),
                        secret="".join((body.get("app_password") or "").split()) or mb.secret)
        try:
            mail.check(trial, {})
        except mail.MailError as exc:
            raise HTTPException(400, str(exc))
        mb.address, mb.secret = trial.address, trial.secret
        mb.status, mb.last_error, mb.last_checked_at = "connected", "", _now()
    db.commit()
    return _one(db, mb)


@router.delete("/mailboxes/{mailbox_id}")
def remove(mailbox_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.delete(own_mailbox(db, user, mailbox_id))
    db.commit()
    return {"ok": True}


def _since(value) -> datetime:
    """An ISO time or epoch milliseconds; at most a day back, default 15 minutes."""
    try:
        if isinstance(value, (int, float)):
            when = datetime.fromtimestamp(value / 1000, timezone.utc)
        else:
            when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            when = when if when.tzinfo else when.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        when = _now() - timedelta(minutes=15)
    return max(when, _now() - timedelta(days=1))


@router.post("/mailboxes/code")
def find_code(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """{profile_id, since, senders?}: the newest code emailed to the profile's mailboxes after `since`.
    One look; the caller asks again every few seconds while it waits. {code: null} while none has come."""
    p = own_profile(db, user, int(body.get("profile_id") or 0))
    since = _since(body.get("since"))
    senders = tuple(s.lower() for s in body.get("senders") or ()) or mail.DEFAULT_SENDERS
    boxes = db.query(Mailbox).filter(Mailbox.profile_id == p.id, Mailbox.enabled.is_(True)).all()
    if not boxes:
        return {"code": None, "mailboxes": 0, "errors": ["This profile has no mailbox. Add one in the profile's Mailboxes section."]}
    settings = get_settings(db, user.id)
    best, errors = None, []
    for mb in boxes:
        try:
            for m in mail.messages(mb, settings, since, senders):
                code = mail.extract_code(m["subject"], m["text"])
                if code and (not best or (m["received_at"] or since) > (best[1]["received_at"] or since)):
                    best = (mb, m, code)
                    break  # newest first: the first code found is this mailbox's latest
            if mb.status != "connected":
                mb.status, mb.last_error = "connected", ""
        except mail.MailError as exc:
            mb.status, mb.last_error = "error", str(exc)
            errors.append(f"{mb.address or mb.provider}: {exc}")
        except Exception as exc:
            errors.append(f"{mb.address or mb.provider}: {exc}")
    if best:
        best[0].last_code_at = _now()
    db.commit()
    if not best:
        return {"code": None, "mailboxes": len(boxes), "errors": errors}
    mb, m, code = best
    return {"code": code, "mailbox": mb.address, "from": m["from"], "subject": m["subject"],
            "received_at": m["received_at"].isoformat() if m["received_at"] else None, "errors": errors}


@router.post("/mailboxes/link")
def find_link(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """{profile_id, since, hosts?, senders?}: the newest account-verification link (Workday's "verify your account")
    emailed to the profile's mailboxes after `since`. One look; the caller asks again while it waits."""
    p = own_profile(db, user, int(body.get("profile_id") or 0))
    since = _since(body.get("since"))
    hosts = tuple(str(h).lower() for h in body.get("hosts") or ())
    senders = tuple(s.lower() for s in body.get("senders") or ()) or ("myworkday", "workday")
    boxes = db.query(Mailbox).filter(Mailbox.profile_id == p.id, Mailbox.enabled.is_(True)).all()
    if not boxes:
        return {"link": None, "mailboxes": 0, "errors": ["This profile has no mailbox. Add one in the profile's Mailboxes section."]}
    settings = get_settings(db, user.id)
    best, errors = None, []
    for mb in boxes:
        try:
            for m in mail.messages(mb, settings, since, senders, links=True):
                link = mail.extract_link(m, hosts)
                if link and (not best or (m["received_at"] or since) > (best[1]["received_at"] or since)):
                    best = (mb, m, link)
                    break
        except mail.MailError as exc:
            mb.status, mb.last_error = "error", str(exc)
            errors.append(f"{mb.address or mb.provider}: {exc}")
        except Exception as exc:
            errors.append(f"{mb.address or mb.provider}: {exc}")
    db.commit()
    if not best:
        return {"link": None, "mailboxes": len(boxes), "errors": errors}
    mb, m, link = best
    return {"link": link, "mailbox": mb.address, "from": m["from"], "subject": m["subject"],
            "received_at": m["received_at"].isoformat() if m["received_at"] else None, "errors": errors}


# ---- keeping access alive -----------------------------------------------------------
def _check_due() -> None:
    try:
        db = session_factory()()
    except HTTPException:
        return  # database not connected yet
    try:
        settings = {}
        due = _now() - CHECK_EVERY
        for mb in db.query(Mailbox).filter(Mailbox.enabled.is_(True)):
            if (mb.token or {}).get("device_code") or (mb.last_checked_at and mb.last_checked_at > due):
                continue
            if mb.user_id not in settings:
                settings[mb.user_id] = get_settings(db, mb.user_id)
            _run_check(db, mb, settings[mb.user_id])
    except Exception as exc:
        print(f"[bid-assistant] mailbox check failed: {exc}")
    finally:
        db.close()


def start_checker() -> None:
    """Every enabled mailbox is signed in to at least every 6 hours: an Outlook sign-in then stays alive (its
    refresh token is renewed) and a broken one shows up on the dashboards before an application needs it."""
    def loop():
        time.sleep(60)
        while True:
            _check_due()
            time.sleep(15 * 60)
    threading.Thread(target=loop, name="mailbox-checker", daemon=True).start()
