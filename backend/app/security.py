from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session

from . import config
from .db import get_db
from .models import Setting, User

DEFAULT_SETTINGS = {
    "save_dir": "",
    "active_profile_id": None,          # legacy: the extension keeps the active profile per browser now
    # Step 1, the first resume JSON: deepseek_web (the DeepSeek web chat, driven by the extension) or an API run by
    # the backend: deepseek | api (Claude) | claude_code | openai. draft_model is its model ("" = the provider's default).
    "draft_provider": "deepseek_web",
    "draft_model": "",
    "deepseek_max_edits": 6,
    # Step 2, the final resume and cover letter. Each provider keeps its own model setting.
    "claude_provider": "api",          # api | claude_code | openai | deepseek
    "anthropic_api_key": "",
    "claude_model": "claude-opus-5-6",
    "claude_effort": "medium",
    "claude_code_model": "",
    "openai_api_key": "",
    "openai_model": "",
    "deepseek_api_key": "",
    "deepseek_model": "deepseek-chat",
    # Autofill answers: a light, fast model picks dropdown choices and writes the answers the saved ones do not cover.
    # "" provider = step 2's provider; "" model = that provider's light model (llm.LIGHT_MODELS).
    "autofill_provider": "",
    "autofill_model": "",
    # Profile mailboxes, connected with OAuth (services/mailbox.py). Google: an OAuth client ("Web application") in
    # your Google Cloud project with the Gmail API and Google Calendar API on. Microsoft: an app registration in
    # Microsoft Entra (any organization + personal accounts) with the redirect URI as "Mobile and desktop" (no
    # secret) or "Web" (then the secret is needed). Both register oauth_redirect_uri ("" = the default).
    "google_client_id": "",
    "google_client_secret": "",
    "ms_client_id": "",
    "ms_client_secret": "",
    "oauth_redirect_uri": "",
    # Auto apply presses Submit itself once every required field is filled (and checks for the success message).
    "auto_submit": True,
    # The password Auto apply uses to create and sign in to accounts on job sites that need one (Workday), with
    # the profile's email. One password for every site and profile. Never returned by GET /api/settings.
    "site_password": "",
    # Proxy for the API calls and the Claude Code session (not for the DeepSeek web chat, which runs in the browser).
    "proxy_enabled": False,
    "proxy_url": "",                   # http://host:port or socks5://host:port
    "proxy_username": "",
    "proxy_password": "",
    # job-link-fetching/job_fetcher.py: minutes between runs, newest matching jobs kept per
    # company (older ones are replaced), and its own proxy (not the AI proxy above):
    # host:port, http://[user:pass@]host:port or socks5://host:port.
    # Mode all: every job site through the proxy (a site the proxy cannot reach goes direct);
    # blocked: only sites that block this network; off: no proxy.
    "job_fetch_minutes": 60,
    "job_fetch_per_company": 5,
    "job_fetch_proxy_url": "",
    "job_fetch_proxy_mode": "all",
}
SECRET_KEYS = ("anthropic_api_key", "openai_api_key", "deepseek_api_key", "proxy_password", "site_password",
               "google_client_secret", "ms_client_secret")


def verify_password(password: str, hashed: str) -> bool:
    return bcrypt.checkpw(password.encode(), hashed.encode())


def make_token(user: User) -> str:
    payload = {"sub": str(user.id), "exp": datetime.now(timezone.utc) + timedelta(days=30)}
    return jwt.encode(payload, config.load()["jwt_secret"], algorithm="HS256")


def current_user(authorization: str = Header(default=""), db: Session = Depends(get_db)) -> User:
    token = authorization.removeprefix("Bearer ").strip()
    try:
        payload = jwt.decode(token, config.load()["jwt_secret"], algorithms=["HS256"])
        user = db.get(User, int(payload["sub"]))
    except Exception:
        user = None
    if not user:
        raise HTTPException(401, "Not logged in")
    return user


def get_settings(db: Session, user_id: int) -> dict:
    out = dict(DEFAULT_SETTINGS)
    for row in db.query(Setting).filter(Setting.user_id == user_id):
        if row.key in out:
            out[row.key] = row.value
    return out


def put_settings(db: Session, user_id: int, values: dict) -> None:
    rows = {r.key: r for r in db.query(Setting).filter(Setting.user_id == user_id)}
    for key, value in values.items():
        if key not in DEFAULT_SETTINGS:
            continue
        if key in rows:
            rows[key].value = value
        else:
            db.add(Setting(user_id=user_id, key=key, value=value))
    db.commit()
