"""Profile mailboxes: Gmail and Outlook accounts connected per profile with OAuth (the account owner signs in to
Google or Microsoft in a popup and agrees). Read only: mail and calendar are read, never sent, changed or deleted.

Used to pick up a code or verification link a site emails during an application (Greenhouse's security code,
Workday's "verify your account"), and to list recent mail and upcoming calendar events on the dashboards.

The OAuth apps are the user's own: a Google Cloud OAuth client (Gmail API and Google Calendar API on) and a
Microsoft Entra app registration, set once in Settings. Sign-in uses the authorization code flow with PKCE; the
backend keeps the refresh token and renews the access token. Message text is not stored."""
import base64
import email
import hashlib
import html
import re
import secrets
import time
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.header import decode_header, make_header
from email.utils import parseaddr, parsedate_to_datetime
from urllib.parse import urlencode

import httpx

from ..models import Mailbox
from . import llm

PROVIDERS = ("gmail", "outlook")
NAMES = {"gmail": "Gmail", "outlook": "Outlook"}
DEFAULT_REDIRECT = "http://localhost:8765/api/oauth/callback"

GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN = "https://oauth2.googleapis.com/token"
GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke"
GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me"
GCAL = "https://www.googleapis.com/calendar/v3"
GOOGLE_SCOPES = ("openid email https://www.googleapis.com/auth/gmail.readonly "
                 "https://www.googleapis.com/auth/calendar.readonly")

MS_AUTH = "https://login.microsoftonline.com/common/oauth2/v2.0"
GRAPH = "https://graph.microsoft.com/v1.0"
MS_SCOPES = "offline_access openid email User.Read Mail.Read Calendars.Read"

# Senders whose emails carry application codes. Others can be passed by the caller.
DEFAULT_SENDERS = ("greenhouse",)
# Account emails with a link to press (Workday's "verify your account").
LINK_SUBJECT = re.compile(r"verif|activat|confirm|validate|candidate account|your account|sign[- ]?up|welcome", re.I)
CODE_SUBJECT = re.compile(r"security code|verification code|verify|confirmation code|one[- ]time|passcode|your code|access code|sign[- ]in code", re.I)


class MailError(Exception):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _http(provider: str = "", settings: dict | None = None) -> httpx.Client:
    """Outlook calls go through the proxy in Settings when it is on: some networks cannot reach
    login.microsoftonline.com directly (the sign-in then times out)."""
    proxy = None
    if provider == "outlook" and settings:
        try:
            proxy = llm.proxy_url(settings)
        except llm.LLMError:
            proxy = None
    return httpx.Client(timeout=20, proxy=proxy)


def _json(r: httpx.Response) -> dict:
    try:
        data = r.json()
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def _why(data: dict, r: httpx.Response) -> str:
    err = data.get("error")
    if isinstance(err, dict):  # Google / Graph API errors
        return str(err.get("message") or err.get("code") or r.status_code)
    return str(data.get("error_description") or err or r.text[:200] or r.status_code).split("\r\n")[0][:240]


# ---- OAuth sign-in ------------------------------------------------------------------------
def apps(settings: dict) -> dict:
    """Which providers have an OAuth app set in Settings, and the redirect URI to register."""
    return {"gmail": bool(settings.get("google_client_id") and settings.get("google_client_secret")),
            "outlook": bool(settings.get("ms_client_id")),
            "redirect_uri": redirect_uri(settings)}


def redirect_uri(settings: dict) -> str:
    return (settings.get("oauth_redirect_uri") or "").strip() or DEFAULT_REDIRECT


_pending: dict[str, dict] = {}  # state -> sign-in in progress (one use, 15 minutes)
_lock = threading.Lock()


def start(provider: str, settings: dict, *, user_id: int, profile_id: int, mailbox_id: int | None = None,
          login_hint: str = "") -> str:
    """The provider's sign-in page address for a popup. The answer comes back to finish() through the callback."""
    if provider == "gmail" and not apps(settings)["gmail"]:
        raise MailError("Add the Google OAuth client ID and secret in Settings > Mailboxes first (the steps are there).")
    if provider == "outlook" and not settings.get("ms_client_id"):
        raise MailError("Add the Microsoft app (client) ID in Settings > Mailboxes first (the steps are there).")
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(32)
    with _lock:
        for key in [k for k, v in _pending.items() if v["expires"] < time.time()]:
            _pending.pop(key, None)
        _pending[state] = {"provider": provider, "user_id": user_id, "profile_id": profile_id, "mailbox_id": mailbox_id,
                           "verifier": verifier, "expires": time.time() + 900}
    common = {"response_type": "code", "redirect_uri": redirect_uri(settings), "state": state,
              "code_challenge": challenge, "code_challenge_method": "S256"}
    if login_hint:
        common["login_hint"] = login_hint
    if provider == "gmail":
        # offline + consent: Google returns a refresh token every time, also when the account agreed before.
        query = {**common, "client_id": settings["google_client_id"], "scope": GOOGLE_SCOPES,
                 "access_type": "offline", "prompt": "consent", "include_granted_scopes": "true"}
        return f"{GOOGLE_AUTH}?{urlencode(query)}"
    query = {**common, "client_id": settings["ms_client_id"], "scope": MS_SCOPES, "response_mode": "query",
             "prompt": "select_account"}
    return f"{MS_AUTH}/authorize?{urlencode(query)}"


def take_state(state: str) -> dict:
    """The sign-in a callback belongs to (each state works once)."""
    with _lock:
        item = _pending.pop(state or "", None)
    if not item or item["expires"] < time.time():
        raise MailError("This sign-in link is old or was already used. Press Connect again.")
    return item


def finish(item: dict, code: str, settings: dict) -> tuple[str, dict]:
    """Trades the code from the callback for tokens. Returns (account address, token)."""
    data = {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri(settings),
            "code_verifier": item["verifier"]}
    if item["provider"] == "gmail":
        data.update(client_id=settings.get("google_client_id", ""), client_secret=settings.get("google_client_secret", ""))
        url = GOOGLE_TOKEN
    else:
        data.update(client_id=settings.get("ms_client_id", ""), scope=MS_SCOPES)
        if settings.get("ms_client_secret"):
            data["client_secret"] = settings["ms_client_secret"]
        url = f"{MS_AUTH}/token"
    with _http(item["provider"], settings) as http:
        r = http.post(url, data=data)
    got = _json(r)
    if r.status_code != 200 or "access_token" not in got:
        raise MailError(f"{NAMES[item['provider']]} did not finish the sign-in: {_why(got, r)}")
    token = _token(got)
    if not token["refresh_token"]:
        raise MailError(f"{NAMES[item['provider']]} gave no lasting access (no refresh token). Press Connect again.")
    mb = Mailbox(provider=item["provider"], token=token)
    if item["provider"] == "gmail":
        granted = set(token.get("scope", "").split())
        if "https://www.googleapis.com/auth/gmail.readonly" not in granted:
            raise MailError("Gmail access was not allowed. Press Connect again and tick \"Read your email\" on Google's page.")
    return check(mb, settings), mb.token


def _token(data: dict) -> dict:
    return {"access_token": data["access_token"], "refresh_token": data.get("refresh_token", ""),
            "scope": data.get("scope", ""),
            "expires_at": (_now() + timedelta(seconds=int(data.get("expires_in") or 3600) - 120)).isoformat()}


def _access(mb: Mailbox, settings: dict) -> str:
    """A working access token, renewed with the refresh token when needed (mb.token is updated; commit it)."""
    tok = mb.token or {}
    if tok.get("access_token") and tok.get("expires_at") and datetime.fromisoformat(tok["expires_at"]) > _now():
        return tok["access_token"]
    if not tok.get("refresh_token"):
        raise MailError("Not connected. Press Connect again and sign in.")
    if mb.provider == "gmail":
        url = GOOGLE_TOKEN
        data = {"grant_type": "refresh_token", "refresh_token": tok["refresh_token"],
                "client_id": settings.get("google_client_id", ""), "client_secret": settings.get("google_client_secret", "")}
    else:
        url = f"{MS_AUTH}/token"
        data = {"grant_type": "refresh_token", "refresh_token": tok["refresh_token"], "client_id": settings.get("ms_client_id", ""),
                "scope": MS_SCOPES}
        if settings.get("ms_client_secret"):
            data["client_secret"] = settings["ms_client_secret"]
    with _http(mb.provider, settings) as http:
        r = http.post(url, data=data)
    got = _json(r)
    if r.status_code != 200 or "access_token" not in got:
        raise MailError(f"The {NAMES[mb.provider]} connection has ended ({_why(got, r)}). Press Reconnect and sign in again.")
    new = _token(got)
    new["refresh_token"] = new["refresh_token"] or tok["refresh_token"]
    new["scope"] = new["scope"] or tok.get("scope", "")
    mb.token = new
    return new["access_token"]


def revoke(mb: Mailbox) -> None:
    """Disconnect: Google is told to drop the grant. Microsoft has no per-app revoke for a token; the account owner
    can remove the app at account.live.com/consent/Manage (personal) or myapps.microsoft.com (work)."""
    tok = (mb.token or {}).get("refresh_token") or (mb.token or {}).get("access_token")
    if mb.provider == "gmail" and tok:
        try:
            with _http() as http:
                http.post(GOOGLE_REVOKE, data={"token": tok})
        except httpx.HTTPError:
            pass


def _get(mb: Mailbox, settings: dict, url: str, params: dict | None = None, headers: dict | None = None) -> dict:
    access = _access(mb, settings)
    with _http(mb.provider, settings) as http:
        r = http.get(url, params=params, headers={"Authorization": f"Bearer {access}", **(headers or {})})
    data = _json(r)
    if r.status_code == 401:
        raise MailError(f"{NAMES[mb.provider]} refused the access ({_why(data, r)}). Press Reconnect and sign in again.")
    if r.status_code == 403 and mb.provider == "gmail" and "has not been used" in r.text:
        raise MailError("Turn on the Gmail API and the Google Calendar API in your Google Cloud project, then try again.")
    if r.status_code != 200:
        raise MailError(f"{NAMES[mb.provider]} answered {r.status_code}: {_why(data, r)}")
    return data


# ---- reading ---------------------------------------------------------------------------------
def check(mb: Mailbox, settings: dict) -> str:
    """Signs in and reads the account's address. Raises MailError. Renews the token on the way."""
    if mb.provider == "gmail":
        return _get(mb, settings, f"{GMAIL}/profile").get("emailAddress") or mb.address
    me = _get(mb, settings, f"{GRAPH}/me", {"$select": "mail,userPrincipalName"})
    return me.get("mail") or me.get("userPrincipalName") or mb.address


def _iso(value: str | None) -> str | None:
    return value.replace("Z", "+00:00") if value else None


def recent(mb: Mailbox, settings: dict, limit: int = 20, query: str = "") -> list[dict]:
    """The newest messages (every folder but trash), newest first: id, from, from_name, subject, preview, received_at, unread."""
    limit = max(1, min(int(limit or 20), 50))
    if mb.provider == "gmail":
        params = {"maxResults": limit}
        if query:
            params["q"] = query
        ids = [m["id"] for m in _get(mb, settings, f"{GMAIL}/messages", params).get("messages", [])]
        _access(mb, settings)  # renew once here, not in every thread

        def one(mid):
            m = _get(mb, settings, f"{GMAIL}/messages/{mid}",
                     [("format", "metadata"), ("metadataHeaders", "From"), ("metadataHeaders", "Subject")])
            heads = {h["name"].lower(): h["value"] for h in (m.get("payload") or {}).get("headers", [])}
            name, address = parseaddr(heads.get("from", ""))
            when = datetime.fromtimestamp(int(m.get("internalDate", "0")) / 1000, timezone.utc)
            return {"id": mid, "from": address.lower(), "from_name": name or address, "subject": heads.get("subject", ""),
                    "preview": html.unescape(m.get("snippet", "")), "received_at": when.isoformat(),
                    "unread": "UNREAD" in (m.get("labelIds") or [])}
        with ThreadPoolExecutor(max_workers=8) as pool:
            return list(pool.map(one, ids))
    params = {"$top": str(limit), "$select": "id,subject,from,receivedDateTime,bodyPreview,isRead"}
    if query:
        params["$search"] = f'"{query.replace(chr(34), "")}"'
    else:
        params["$orderby"] = "receivedDateTime desc"
    out = []
    for m in _get(mb, settings, f"{GRAPH}/me/messages", params).get("value", []):
        who = (m.get("from") or {}).get("emailAddress") or {}
        out.append({"id": m["id"], "from": (who.get("address") or "").lower(), "from_name": who.get("name") or who.get("address") or "",
                    "subject": m.get("subject") or "", "preview": m.get("bodyPreview") or "",
                    "received_at": _iso(m.get("receivedDateTime")), "unread": not m.get("isRead", True)})
    return out


def events(mb: Mailbox, settings: dict, days: int = 14, limit: int = 50) -> list[dict]:
    """Calendar events from now until `days` ahead, soonest first: title, start, end, all_day, location, organizer, link."""
    days, limit = max(1, min(int(days or 14), 90)), max(1, min(int(limit or 50), 100))
    start, end = _now(), _now() + timedelta(days=days)
    out = []
    if mb.provider == "gmail":
        data = _get(mb, settings, f"{GCAL}/calendars/primary/events",
                    {"timeMin": start.isoformat(), "timeMax": end.isoformat(), "singleEvents": "true", "orderBy": "startTime",
                     "maxResults": limit})
        for e in data.get("items", []):
            s, f = e.get("start") or {}, e.get("end") or {}
            out.append({"id": e.get("id"), "title": e.get("summary") or "(no title)", "start": s.get("dateTime") or s.get("date"),
                        "end": f.get("dateTime") or f.get("date"), "all_day": "date" in s, "location": e.get("location") or "",
                        "organizer": (e.get("organizer") or {}).get("email", ""), "link": e.get("hangoutLink") or e.get("htmlLink") or ""})
        return out
    data = _get(mb, settings, f"{GRAPH}/me/calendarView",
                {"startDateTime": start.strftime("%Y-%m-%dT%H:%M:%SZ"), "endDateTime": end.strftime("%Y-%m-%dT%H:%M:%SZ"),
                 "$orderby": "start/dateTime", "$top": str(limit),
                 "$select": "id,subject,start,end,isAllDay,location,organizer,webLink,onlineMeeting"},
                headers={"Prefer": 'outlook.timezone="UTC"'})
    for e in data.get("value", []):
        def utc(x):
            v = (x or {}).get("dateTime")
            return (v[:19] + "+00:00") if v else None
        out.append({"id": e.get("id"), "title": e.get("subject") or "(no title)", "start": utc(e.get("start")), "end": utc(e.get("end")),
                    "all_day": bool(e.get("isAllDay")), "location": (e.get("location") or {}).get("displayName") or "",
                    "organizer": ((e.get("organizer") or {}).get("emailAddress") or {}).get("address", ""),
                    "link": (e.get("onlineMeeting") or {}).get("joinUrl") or e.get("webLink") or ""})
    return out


def _decode(value: str) -> str:
    try:
        return str(make_header(decode_header(value or "")))
    except Exception:
        return value or ""


def _parse_rfc822(raw: bytes) -> dict:
    msg = email.message_from_bytes(raw)
    plain, rich = "", ""
    for part in msg.walk():
        kind = part.get_content_type()
        if part.get_content_maintype() == "multipart" or part.get("Content-Disposition", "").startswith("attachment"):
            continue
        try:
            text = part.get_payload(decode=True).decode(part.get_content_charset() or "utf-8", errors="replace")
        except Exception:
            continue
        if kind == "text/plain" and not plain:
            plain = text
        elif kind == "text/html" and not rich:
            rich = text
    try:
        received = parsedate_to_datetime(msg.get("Date"))
        received = received if received.tzinfo else received.replace(tzinfo=timezone.utc)
    except Exception:
        received = None
    return {"from": parseaddr(_decode(msg.get("From", "")))[1].lower(), "subject": _decode(msg.get("Subject", "")),
            "received_at": received, "text": html_text(rich) if rich else plain, "html": rich}


def _gmail_messages(mb: Mailbox, settings: dict, since: datetime, senders: tuple[str, ...], links: bool = False) -> list[dict]:
    days = max(1, (_now() - since).days + 1)
    who = " OR ".join(f"from:{s}" for s in senders)
    subjects = ('subject:verify OR subject:activate OR subject:confirm' if links
                else 'subject:"security code" OR subject:"verification code"')
    # Spam too (includeSpamTrash), where a first code email from a new sender may land.
    found = _get(mb, settings, f"{GMAIL}/messages", {"q": f"newer_than:{days}d ({who} OR {subjects})", "maxResults": 10,
                                                     "includeSpamTrash": "true"}).get("messages", [])
    out = []
    for m in found:
        raw = _get(mb, settings, f"{GMAIL}/messages/{m['id']}", {"format": "raw"}).get("raw")
        if raw:
            out.append(_parse_rfc822(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))))
    return out


def _outlook_messages(mb: Mailbox, settings: dict, since: datetime) -> list[dict]:
    stamp = since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    # Every folder (junk too), newest first.
    data = _get(mb, settings, f"{GRAPH}/me/messages", {"$filter": f"receivedDateTime ge {stamp}", "$orderby": "receivedDateTime desc",
                                                       "$top": "25", "$select": "subject,from,receivedDateTime,body"})
    out = []
    for m in data.get("value", []):
        body = m.get("body") or {}
        text = body.get("content", "")
        out.append({"from": ((m.get("from") or {}).get("emailAddress") or {}).get("address", "").lower(), "subject": m.get("subject") or "",
                    "received_at": datetime.fromisoformat(m["receivedDateTime"].replace("Z", "+00:00")),
                    "text": html_text(text) if body.get("contentType") == "html" else text,
                    "html": text if body.get("contentType") == "html" else ""})
    return out


def messages(mb: Mailbox, settings: dict, since: datetime, senders: tuple[str, ...], links: bool = False) -> list[dict]:
    """Code-like messages (or, with `links`, account-verification messages) received after `since`, newest first."""
    found = _gmail_messages(mb, settings, since, senders, links) if mb.provider == "gmail" else _outlook_messages(mb, settings, since)
    subject = LINK_SUBJECT if links else CODE_SUBJECT
    keep = [m for m in found if (not m["received_at"] or m["received_at"] >= since)
            and (any(s in m["from"] for s in senders) or subject.search(m["subject"]))]
    return sorted(keep, key=lambda m: m["received_at"] or since, reverse=True)


def html_text(markup: str) -> str:
    markup = re.sub(r"(?is)<(script|style|head)\b.*?</\1>", " ", markup)
    markup = re.sub(r"(?i)<br\s*/?>|</(p|div|tr|td|th|h\d|li|table|center)>", "\n", markup)
    return html.unescape(re.sub(r"<[^>]+>", " ", markup))


_TOKEN = re.compile(r"[A-Za-z0-9]{4,12}")
_WORD = re.compile(r"[A-Z]?[a-z]+|[A-Z]+")


def _strong(t: str) -> bool:
    """Surely a code: has a digit, or mixes upper and lower case in a way words do not (hG7k, XyZabc)."""
    return bool(re.search(r"\d", t)) or not _WORD.fullmatch(t)


def extract_code(subject: str, text: str) -> str | None:
    """The code in a code email, in this order: a line that is only a code-like token, shortly after a line that
    mentions the code; then anywhere; what follows "code:" / "code is"; a capitals-only line after the code line
    (XKCDQWRT); a 6 to 8 digit number."""
    lines = [ln.strip(" \t:.-\u2013\u2014*\u200b\u00a0") for ln in (text or "").splitlines()]
    lines = [ln for ln in lines if ln]
    near = set()
    for i, ln in enumerate(lines):
        if re.search(r"\b(code|passcode|pin)\b", ln, re.I):
            near.update(range(i + 1, i + 4))
    tokens = [(i, ln) for i, ln in enumerate(lines) if _TOKEN.fullmatch(ln)]
    for i, t in tokens:
        if i in near and _strong(t):
            return t
    for i, t in tokens:
        if _strong(t) and len(t) >= 6:
            return t
    for where in (text or "", subject or ""):
        m = re.search(r"\b(?:code|passcode|pin)\b[^A-Za-z0-9\n]{0,4}(?:is\b[^A-Za-z0-9\n]{0,3}|:\s*)([A-Za-z0-9]{4,12})\b", where, re.I)
        if m and (_strong(m.group(1)) or m.group(1).isupper()):
            return m.group(1)
    for i, t in tokens:
        if i in near and t.isupper() and len(t) >= 6:
            return t
    m = re.search(r"(?<![\d#])\d{6,8}(?!\d)", text or "")
    return m.group(0) if m else None


_HREF = re.compile(r"""href\s*=\s*["']([^"']+)["']""", re.I)
_URL = re.compile(r"https?://[^\s<>\"')\]]+", re.I)
_VERIFY_PATH = re.compile(r"verif|activat|confirm|validat|token=|/login\?.*(code|key)=", re.I)
_NOT_VERIFY = re.compile(r"unsubscribe|privacy|terms|logo|\.(png|jpe?g|gif|svg)(\?|$)|help|support|preferences|facebook|twitter|linkedin\.com|instagram|youtube", re.I)


def extract_link(message: dict, hosts: tuple[str, ...] = ()) -> str | None:
    """The account-verification link in an email: a link whose address reads like verifying (verify, activate,
    confirm, a token), preferring one on `hosts` (the site's own address). Without such a link, the email's only
    link to the site itself (some sites send a bare "click here" link). None otherwise."""
    found = [html.unescape(u) for u in _HREF.findall(message.get("html") or "")] + _URL.findall(message.get("text") or "")
    urls = [u for u in dict.fromkeys(x.strip().rstrip(".,;") for x in found)
            if u.lower().startswith(("http://", "https://")) and not _NOT_VERIFY.search(u)]

    def host_of(url: str) -> str:
        return re.sub(r"^https?://", "", url, flags=re.I).split("/")[0].split("?")[0].lower()

    def on_site(url: str) -> bool:
        h = host_of(url)
        return any(x and (h == x.lower() or h.endswith("." + x.lower())) for x in hosts)

    verify = [u for u in urls if _VERIFY_PATH.search(u)]
    if verify:
        return next((u for u in verify if on_site(u)), None) or next((u for u in verify if "workday" in host_of(u)), None) or verify[0]
    site = list(dict.fromkeys(u for u in urls if on_site(u)))
    return site[0] if len(site) == 1 else None
