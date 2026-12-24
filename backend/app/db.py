"""Database bootstrap. The backend must start even when the DB password is wrong,
so the extension can show a setup form; every DB route then answers 503."""
import bcrypt
from fastapi import HTTPException
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import sessionmaker

from . import config
from .models import Answer, Application, Base, Profile, User
from .services.job_links import migrate_bids

_state = {"engine": None, "Session": None, "error": "Database not initialised"}

SEED_USER = ("jkr", "rootroot123!@#")


def _ensure_database(cfg: dict) -> None:
    admin = create_engine(config.db_url(cfg, "postgres"), isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            name = cfg["db"]["database"]
            exists = conn.execute(text("SELECT 1 FROM pg_database WHERE datname = :n"), {"n": name}).first()
            if not exists:
                conn.execute(text(f'CREATE DATABASE "{name}"'))
    finally:
        admin.dispose()


def _add_missing_columns(engine) -> None:
    """Additive schema upgrade: create_all never alters tables that already exist."""
    existing = inspect(engine)
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            have = {c["name"] for c in existing.get_columns(table.name)}
            for column in table.columns:
                if column.name not in have:
                    kind = column.type.compile(engine.dialect)
                    conn.execute(text(f'ALTER TABLE "{table.name}" ADD COLUMN "{column.name}" {kind}'))


def _seed(Session) -> None:
    from .services.catalog import ensure
    with Session() as db:
        if not db.scalar(select(User).where(User.username == SEED_USER[0])):
            db.add(User(username=SEED_USER[0], password_hash=bcrypt.hashpw(SEED_USER[1].encode(), bcrypt.gensalt()).decode()))
        # Runs cannot survive a backend restart.
        db.query(Application).filter(Application.status == "generating").update(
            {"status": "error", "error": "The backend restarted during generation."})
        db.commit()
        from .services.templates import DEFAULT_ID, REMOVED
        db.query(Profile).filter(Profile.resume_template.in_(REMOVED)).update({"resume_template": DEFAULT_ID})
        db.commit()
        for user in db.scalars(select(User)).all():
            profiles = db.scalars(select(Profile).where(Profile.user_id == user.id)).all()
            if len(profiles) == 1:  # early versions shared answers between profiles
                db.query(Answer).filter(Answer.user_id == user.id, Answer.profile_id.is_(None)).update({"profile_id": profiles[0].id})
                db.commit()
            for profile in profiles:
                ensure(db, profile)


def init_db() -> str | None:
    """(Re)connect using the current config. Returns an error string or None."""
    cfg = config.load()
    if _state["engine"] is not None:
        _state["engine"].dispose()
    _state.update(engine=None, Session=None)
    try:
        if not cfg.get("database_url"):
            _ensure_database(cfg)
        engine = create_engine(config.db_url(cfg), pool_pre_ping=True)
        Base.metadata.create_all(engine)
        _add_missing_columns(engine)
        migrate_bids(engine)
        Session = sessionmaker(engine, expire_on_commit=False)
        _seed(Session)
        _state.update(engine=engine, Session=Session, error=None)
    except Exception as exc:  # surfaced to the setup form
        _state["error"] = str(exc).splitlines()[0][:400]
    return _state["error"]


def db_error() -> str | None:
    return _state["error"]


def session_factory():
    if _state["Session"] is None:
        raise HTTPException(503, f"Database not connected: {_state['error']}")
    return _state["Session"]


def get_db():
    db = session_factory()()
    try:
        yield db
    finally:
        db.close()
