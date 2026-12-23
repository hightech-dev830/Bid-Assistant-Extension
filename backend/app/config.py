"""Local backend configuration, stored in backend/config.json (never in the DB,
because it holds the DB connection itself)."""
import copy
import json
import os
import secrets
from pathlib import Path

from sqlalchemy.engine import URL

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = Path(os.environ.get("BID_CONFIG", ROOT / "config.json"))

DEFAULTS = {
    "db": {
        "host": "localhost",
        "port": 5432,
        "user": "postgres",
        "password": "",
        "database": "bid_assistant",
    },
    # Optional full SQLAlchemy URL. When set it wins over "db" (used for a live DB or tests).
    "database_url": "",
    "jwt_secret": "",
    "port": 8765,
}


def load() -> dict:
    cfg = copy.deepcopy(DEFAULTS)
    if CONFIG_PATH.exists():
        stored = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        for key, value in stored.items():
            if isinstance(value, dict) and isinstance(cfg.get(key), dict):
                cfg[key].update(value)
            else:
                cfg[key] = value
    if not cfg["jwt_secret"]:
        cfg["jwt_secret"] = secrets.token_hex(32)
        save(cfg)
    return cfg


def save(cfg: dict) -> None:
    CONFIG_PATH.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def db_url(cfg: dict, database: str | None = None):
    if cfg.get("database_url"):
        return cfg["database_url"]
    d = cfg["db"]
    return URL.create(
        "postgresql+psycopg",
        username=d["user"],
        password=d["password"] or None,
        host=d["host"],
        port=int(d["port"]),
        database=database or d["database"],
    )
