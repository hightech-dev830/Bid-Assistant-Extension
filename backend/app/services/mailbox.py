"""Profile mailboxes: read (never send or change) recent email to pick up a code a site sends during an
application, e.g. the Greenhouse security code.

Gmail: IMAP with an app password (Google Account > Security > 2-Step Verification > App passwords).
Outlook / Hotmail / Microsoft 365: Microsoft Graph with Mail.Read. The person signs in once with a device code
(microsoft.com/devicelogin); the backend keeps the refresh token and renews it. The Graph app is the user's own
registration in Microsoft Entra (Settings: ms_client_id), with personal accounts and public client flows allowed.

Only the code is taken from a message; message text is neither stored nor sent anywhere."""
import email
import html
import imaplib
import re
from datetime import datetime, timedelta, timezone
from email.header import decode_header, make_header
from email.utils import parseaddr, parsedate_to_datetime

import httpx

from ..models import Mailbox

GMAIL_HOST = "imap.gmail.com"
AUTH = "https://login.microsoftonline.com/common/oauth2/v2.0"
GRAPH = "https://graph.microsoft.com/v1.0"
SCOPES = "offline_access User.Read Mail.Read"
PROVIDERS = ("gmail", "outlook")
# Senders whose emails carry application codes. Others can be passed by the caller.
DEFAULT_SENDERS = ("greenhouse",)
# Account emails with a link to press (Workday's "verify your account").
LINK_SUBJECT = re.compile(r"verif|activat|confirm|validate|candidate account|your account|sign[- ]?up|welcome", re.I)
CODE_SUBJECT = re.compile(r"security code|verification code|verify|confirmation code|one[- ]time|passcode|your code|access code|sign[- ]in code", re.I)


class MailError(Exception):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _http() -> httpx.Client:
    return httpx.Client(timeout=20)


# ---- Gmail (IMAP) -------------------------------------------------------------------
def _gmail_login(mb: Mailbox) -> imaplib.IMAP4_SSL:
    password = re.sub(r"\s+", "", mb.secret or "")
    if not mb.address or not password:
        raise MailError("Enter the Gmail address and its app password.")
    try:
        conn = imaplib.IMAP4_SSL(GMAIL_HOST, 993, timeout=20)
    except OSError as exc:
        raise MailError(f"Gmail could not be reached: {exc}")
    try:
        conn.login(mb.address, password)
    except imaplib.IMAP4.error:
        raise MailError("Gmail refused the sign-in. Use an app password (Google Account > Security > 2-Step Verification > "
                        "App passwords), not the account password, and check that IMAP is on in Gmail settings.")
    return conn


def _all_mail(conn: imaplib.IMAP4_SSL) -> str:
    """The All Mail folder (its name depends on the account language), else the inbox."""
    ok, rows = conn.list()
    for row in rows or []:
        line = row.decode(errors="replace") if isinstance(row, bytes) else str(row)
        if "\\All" in line:
            name = line.rsplit(' "/" ', 1)[-1].strip()
            return name if name.startswith('"') else f'"{name}"'
    return "INBOX"


def _gmail_messages(mb: Mailbox, since: datetime, senders: tuple[str, ...], links: bool = False) -> list[dict]:
    conn = _gmail_login(mb)
    try:
        conn.select(_all_mail(conn), readonly=True)
        days = max(1, (_now() - since).days + 1)
        who = " OR ".join(f"from:{s}" for s in senders)
        # in:anywhere: spam too, where a first code email from a new sender may land.
        subjects = 'subject:verify OR subject:activate OR subject:confirm' if links else 'subject:"security code" OR subject:"verification code"'
        query = f'in:anywhere newer_than:{days}d ({who} OR {subjects})'
        quoted = '"' + query.replace("\\", "\\\\").replace('"', '\\"') + '"'
        ok, data = conn.uid("SEARCH", "X-GM-RAW", quoted)
        uids = (data[0] or b"").split() if ok == "OK" else []
        out = []
        for uid in uids[-10:]:
            ok, msg = conn.uid("FETCH", uid, "(RFC822)")
            raw = next((part[1] for part in msg or [] if isinstance(part, tuple)), None)
            if raw:
                out.append(_parse_rfc822(raw))
        return out
    finally:
        try:
            conn.logout()
        except Exception:
            pass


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


# ---- Outlook (Microsoft Graph) ----------------------------------------------------------
def outlook_start(client_id: str) -> dict:
    """Starts a device-code sign-in: the person opens verification_uri and enters user_code."""
    if not client_id:
        raise MailError("Add the Microsoft app ID in Settings first (see the help next to it).")
    with _http() as http:
        r = http.post(f"{AUTH}/devicecode", data={"client_id": client_id, "scope": SCOPES})
    data = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if r.status_code != 200 or "device_code" not in data:
        raise MailError("Microsoft did not start the sign-in: " + (data.get("error_description") or r.text[:200]).split("\r\n")[0])
    return {"device_code": data["device_code"], "user_code": data["user_code"], "verification_uri": data["verification_uri"],
            "interval": int(data.get("interval") or 5), "expires_at": (_now() + timedelta(seconds=int(data.get("expires_in") or 900))).isoformat()}


def outlook_poll(client_id: str, token: dict) -> tuple[str, dict]:
    """One look at a device-code sign-in: ('pending', token), ('connected', new token) or MailError."""
    if datetime.fromisoformat(token["expires_at"]) < _now():
        raise MailError("The sign-in code expired. Press Connect again.")
    with _http() as http:
        r = http.post(f"{AUTH}/token", data={"grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                                             "client_id": client_id, "device_code": token["device_code"]})
    data = r.json()
    if r.status_code == 200:
        return "connected", _token(data)
    error = data.get("error", "")
    if error in ("authorization_pending", "slow_down"):
        return "pending", {**token, "interval": token.get("interval", 5) + (5 if error == "slow_down" else 0)}
    if error == "authorization_declined":
        raise MailError("The sign-in was declined.")
    raise MailError("Microsoft sign-in failed: " + (data.get("error_description") or error).split("\r\n")[0])


def _token(data: dict) -> dict:
    return {"access_token": data["access_token"], "refresh_token": data.get("refresh_token", ""),
            "expires_at": (_now() + timedelta(seconds=int(data.get("expires_in") or 3600) - 120)).isoformat()}


def _outlook_access(mb: Mailbox, client_id: str) -> str:
    """A working access token, renewed with the refresh token when needed (mb.token is updated; commit it)."""
    tok = mb.token or {}
    if tok.get("access_token") and tok.get("expires_at") and datetime.fromisoformat(tok["expires_at"]) > _now():
        return tok["access_token"]
    if not tok.get("refresh_token"):
        raise MailError("Not signed in. Press Connect and sign in to the Outlook account.")
    if not client_id:
        raise MailError("The Microsoft app ID is missing in Settings.")
    with _http() as http:
        r = http.post(f"{AUTH}/token", data={"grant_type": "refresh_token", "client_id": client_id, "scope": SCOPES,
                                             "refresh_token": tok["refresh_token"]})
    data = r.json()
    if r.status_code != 200:
        raise MailError("The Outlook sign-in has ended. Press Connect to sign in again. ("
                        + (data.get("error_description") or data.get("error", "")).split("\r\n")[0][:160] + ")")
    new = _token(data)
    new["refresh_token"] = new["refresh_token"] or tok["refresh_token"]
    mb.token = new
    return new["access_token"]


def _graph(access: str, path: str, params: dict | None = None) -> dict:
    with _http() as http:
        r = http.get(f"{GRAPH}{path}", params=params, headers={"Authorization": f"Bearer {access}"})
    if r.status_code != 200:
        raise MailError(f"Outlook answered {r.status_code}: {r.text[:200]}")
    return r.json()


def _outlook_messages(mb: Mailbox, client_id: str, since: datetime) -> list[dict]:
    access = _outlook_access(mb, client_id)
    stamp = since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    # Every folder (junk too), newest first.
    data = _graph(access, "/me/messages", {"$filter": f"receivedDateTime ge {stamp}", "$orderby": "receivedDateTime desc",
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


# ---- both -------------------------------------------------------------------------------
def check(mb: Mailbox, settings: dict) -> str:
    """Signs in and reads the account's address. Raises MailError. Renews the Outlook token on the way."""
    if mb.provider == "gmail":
        conn = _gmail_login(mb)
        try:
            conn.select("INBOX", readonly=True)
        finally:
            conn.logout()
        return mb.address
    access = _outlook_access(mb, settings.get("ms_client_id", ""))
    me = _graph(access, "/me", {"$select": "mail,userPrincipalName"})
    return me.get("mail") or me.get("userPrincipalName") or mb.address


def messages(mb: Mailbox, settings: dict, since: datetime, senders: tuple[str, ...], links: bool = False) -> list[dict]:
    """Code-like messages (or, with `links`, account-verification messages) received after `since`, newest first."""
    found = _gmail_messages(mb, since, senders, links) if mb.provider == "gmail" else _outlook_messages(mb, settings.get("ms_client_id", ""), since)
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
