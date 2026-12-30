"""Profile mailboxes: connect Gmail / Outlook accounts per profile with OAuth (a popup to Google or Microsoft),
list recent mail and calendar events, check access, disconnect, and fetch the code or verification link a site
emails during an application. Tokens are never returned."""
import html
import json
import threading
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Body, Depends, HTTPException
from fastapi.responses import HTMLResponse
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
    scope = (mb.token or {}).get("scope", "")
    return {"id": mb.id, "profile_id": mb.profile_id, "profile_name": profile_name, "provider": mb.provider,
            "address": mb.address or "", "enabled": mb.enabled, "status": mb.status, "last_error": mb.last_error or "",
            "calendar": "calendar" in scope.lower(),
            "last_checked_at": mb.last_checked_at.isoformat() if mb.last_checked_at else None,
            "last_code_at": mb.last_code_at.isoformat() if mb.last_code_at else None}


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


@router.get("/mailboxes/apps")
def oauth_apps(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Which providers can connect (their OAuth app is set in Settings) and the redirect URI to register."""
    return mail.apps(get_settings(db, user.id))


@router.get("/profiles/{profile_id}/mailboxes")
def profile_mailboxes(profile_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = own_profile(db, user, profile_id)
    return [mailbox_out(mb, p.name) for mb in db.query(Mailbox).filter(Mailbox.profile_id == p.id).order_by(Mailbox.id)]


@router.post("/profiles/{profile_id}/mailboxes/connect")
def connect(profile_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """{provider: gmail | outlook}: the sign-in page address to open in a popup. When the account owner agrees, the
    callback adds the mailbox to the profile (or renews it, if that account is already there)."""
    p = own_profile(db, user, profile_id)
    provider = body.get("provider")
    if provider not in mail.PROVIDERS:
        raise HTTPException(400, "Choose Gmail or Outlook.")
    try:
        url = mail.start(provider, get_settings(db, user.id), user_id=user.id, profile_id=p.id,
                         login_hint=(p.info or {}).get("email", "") if body.get("hint", True) else "")
    except mail.MailError as exc:
        raise HTTPException(400, str(exc))
    return {"url": url}


@router.post("/mailboxes/{mailbox_id}/reconnect")
def reconnect(mailbox_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The sign-in page address to connect this mailbox again (after its access ended)."""
    mb = own_mailbox(db, user, mailbox_id)
    try:
        url = mail.start(mb.provider, get_settings(db, user.id), user_id=user.id, profile_id=mb.profile_id,
                         mailbox_id=mb.id, login_hint=mb.address)
    except mail.MailError as exc:
        raise HTTPException(400, str(exc))
    return {"url": url}


def _page(ok: bool, title: str, text: str) -> HTMLResponse:
    """The popup's last page: tells the dashboard (window.opener) and closes itself when it worked."""
    msg = json.dumps({"type": "bid-mailbox", "ok": ok})
    color = "#15803d" if ok else "#b91c1c"
    body = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>{html.escape(title)}</title></head>
<body style="font:15px system-ui,sans-serif;max-width:520px;margin:60px auto;padding:0 20px;color:#111">
<h2 style="color:{color}">{html.escape(title)}</h2><p>{html.escape(text)}</p>
<p style="color:#666">{'This window closes by itself.' if ok else 'You can close this window.'}</p>
<script>try{{window.opener&&window.opener.postMessage({msg},"*")}}catch(e){{}}{'setTimeout(function(){window.close()},1500)' if ok else ''}</script>
</body></html>"""
    return HTMLResponse(body, status_code=200 if ok else 400)


@router.get("/oauth/callback", include_in_schema=False)
def oauth_callback(state: str = "", code: str = "", error: str = "", error_description: str = "", db: Session = Depends(get_db)):
    """Google and Microsoft send the browser here after the sign-in (the redirect URI registered in their apps)."""
    try:
        item = mail.take_state(state)
    except mail.MailError as exc:
        return _page(False, "Not connected", str(exc))
    name = mail.NAMES[item["provider"]]
    if error or not code:
        why = "The sign-in was cancelled." if error in ("access_denied", "consent_required") else (error_description or error or "No code came back.")
        return _page(False, f"{name} not connected", why)
    settings = get_settings(db, item["user_id"])
    try:
        address, token = mail.finish(item, code, settings)
    except mail.MailError as exc:
        return _page(False, f"{name} not connected", str(exc))
    except Exception as exc:
        return _page(False, f"{name} not connected", f"Could not finish the sign-in: {exc}")
    profile = db.get(Profile, item["profile_id"])
    if not profile or profile.user_id != item["user_id"]:
        return _page(False, f"{name} not connected", "The profile no longer exists.")
    mb = db.get(Mailbox, item["mailbox_id"]) if item.get("mailbox_id") else None
    if mb and mb.address and address and mb.address.lower() != address.lower():
        mb = None  # signed in to another account: add it as a new mailbox instead of replacing this one
    mb = mb or db.query(Mailbox).filter(Mailbox.profile_id == profile.id, Mailbox.provider == item["provider"],
                                        Mailbox.address.ilike(address)).first()
    if not mb:
        mb = Mailbox(user_id=item["user_id"], profile_id=profile.id, provider=item["provider"])
        db.add(mb)
    mb.address, mb.token, mb.secret, mb.enabled = address, token, "", True
    mb.status, mb.last_error, mb.last_checked_at = "connected", "", _now()
    db.commit()
    return _page(True, f"{name} connected", f"{address} is connected to {profile.name}.")


@router.get("/mailboxes/{mailbox_id}/messages")
def recent_mail(mailbox_id: int, limit: int = 20, q: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The newest messages: from, subject, a short preview, time, unread. `q` searches (Gmail search syntax for Gmail)."""
    mb = own_mailbox(db, user, mailbox_id)
    try:
        items = mail.recent(mb, get_settings(db, user.id), limit, q.strip())
    except mail.MailError as exc:
        mb.status, mb.last_error = "error", str(exc)
        db.commit()
        raise HTTPException(400, str(exc))
    if mb.status != "connected":
        mb.status, mb.last_error = "connected", ""
    db.commit()  # a renewed token
    return {"address": mb.address, "messages": items}


@router.get("/mailboxes/{mailbox_id}/events")
def calendar(mailbox_id: int, days: int = 14, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Calendar events from now until `days` ahead."""
    mb = own_mailbox(db, user, mailbox_id)
    try:
        items = mail.events(mb, get_settings(db, user.id), days)
    except mail.MailError as exc:
        raise HTTPException(400, str(exc))
    finally:
        db.commit()
    return {"address": mb.address, "events": items}


@router.post("/mailboxes/{mailbox_id}/check")
def check(mailbox_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    mb = own_mailbox(db, user, mailbox_id)
    _run_check(db, mb, get_settings(db, user.id))
    return _one(db, mb)


@router.post("/mailboxes/check-all")
def check_all(user: User = Depends(current_user), db: Session = Depends(get_db)):
    settings = get_settings(db, user.id)
    for mb in db.query(Mailbox).filter(Mailbox.user_id == user.id, Mailbox.enabled.is_(True)):
        _run_check(db, mb, settings)
    return all_mailboxes(user, db)


@router.put("/mailboxes/{mailbox_id}")
def update(mailbox_id: int, body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """{enabled}: whether Auto apply reads this mailbox."""
    mb = own_mailbox(db, user, mailbox_id)
    if "enabled" in body:
        mb.enabled = bool(body["enabled"])
    db.commit()
    return _one(db, mb)


@router.delete("/mailboxes/{mailbox_id}")
def disconnect(mailbox_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Disconnect: Google drops the access; the tokens are deleted with the mailbox."""
    mb = own_mailbox(db, user, mailbox_id)
    mail.revoke(mb)
    db.delete(mb)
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
            if mb.last_checked_at and mb.last_checked_at > due:
                continue
            if mb.user_id not in settings:
                settings[mb.user_id] = get_settings(db, mb.user_id)
            _run_check(db, mb, settings[mb.user_id])
    except Exception as exc:
        print(f"[bid-assistant] mailbox check failed: {exc}")
    finally:
        db.close()


def start_checker() -> None:
    """Every enabled mailbox is checked at least every 6 hours: its refresh token stays in use (Microsoft ends
    unused ones after 90 days) and a broken one shows up on the dashboards before an application needs it."""
    def loop():
        time.sleep(60)
        while True:
            _check_due()
            time.sleep(15 * 60)
    threading.Thread(target=loop, name="mailbox-checker", daemon=True).start()
