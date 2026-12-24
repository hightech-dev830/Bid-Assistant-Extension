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
    "deepseek_max_edits": 6,
    "claude_provider": "api",          # api | claude_code | openai
    "anthropic_api_key": "",
    "claude_model": "claude-opus-5-6",
    "claude_effort": "medium",
    "claude_code_model": "",
    "openai_api_key": "",
    "openai_model": "",
    # Proxy for the Claude / OpenAI API calls and the Claude Code session (not for DeepSeek, which runs in the browser).
    "proxy_enabled": False,
    "proxy_url": "",                   # http://host:port or socks5://host:port
    "proxy_username": "",
    "proxy_password": "",
    # job-link-fetching/job_fetcher.py: minutes between runs, newest matching jobs kept per
    # company (older ones are replaced), and whether sites that block this network are read
    # through the proxy above.
    "job_fetch_minutes": 60,
    "job_fetch_per_company": 5,
    "job_fetch_use_proxy": False,
}
SECRET_KEYS = ("anthropic_api_key", "openai_api_key", "proxy_password")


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
