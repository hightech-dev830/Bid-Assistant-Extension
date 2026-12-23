from datetime import datetime, timezone

from sqlalchemy import (JSON, Boolean, DateTime, ForeignKey, Integer, LargeBinary,
                        String, Text)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def now() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(80), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(200))
    role: Mapped[str] = mapped_column(String(20), default="admin")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Setting(Base):
    """Per-user key/value settings (save dir, Claude provider, API key, ...)."""
    __tablename__ = "settings"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    key: Mapped[str] = mapped_column(String(80), index=True)
    value: Mapped[dict | list | str | int | bool | None] = mapped_column(JSON, nullable=True)


class Profile(Base):
    __tablename__ = "profiles"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))  # label shown in the UI
    # Personal info used for the resume header and autofill.
    info: Mapped[dict] = mapped_column(JSON, default=dict)
    # Instructions for the first draft (DeepSeek web chat).
    deepseek_prompt: Mapped[str] = mapped_column(Text, default="")
    # Instructions for the final resume and cover letter (Claude or OpenAI).
    claude_prompt: Mapped[str] = mapped_column(Text, default="")
    # Look of the generated resume and cover letter: an id from services/templates.py.
    resume_template: Mapped[str | None] = mapped_column(String(40), default="classic", nullable=True)
    # The initial resume as uploaded; it goes to DeepSeek as it is. base_resume_text is no longer used.
    base_resume_filename: Mapped[str] = mapped_column(String(255), default="")
    base_resume: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    base_resume_text: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Job(Base):
    __tablename__ = "jobs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    url: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(80), default="")
    title: Mapped[str] = mapped_column(String(300), default="")
    company: Mapped[str] = mapped_column(String(300), default="")
    location: Mapped[str] = mapped_column(String(300), default="")
    salary: Mapped[str] = mapped_column(String(300), default="")
    is_remote: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    description: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Application(Base):
    __tablename__ = "applications"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    profile_id: Mapped[int] = mapped_column(ForeignKey("profiles.id"), index=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("jobs.id"), index=True)
    mode: Mapped[str] = mapped_column(String(20), default="auto")  # auto | manual
    # started | generating | stopped | generated | filled | applied | interview | offer | rejected | error
    status: Mapped[str] = mapped_column(String(30), default="started", index=True)
    stage: Mapped[str] = mapped_column(String(60), default="")
    error: Mapped[str] = mapped_column(Text, default="")
    review_notes: Mapped[list | None] = mapped_column(JSON, default=list, nullable=True)
    draft_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # DeepSeek's first draft
    resume_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    cover_letter: Mapped[str] = mapped_column(Text, default="")
    output_dir: Mapped[str] = mapped_column(Text, default="")
    resume_name: Mapped[str] = mapped_column(String(255), default="")
    files: Mapped[dict] = mapped_column(JSON, default=dict)  # kind -> absolute path
    autofill_total: Mapped[int] = mapped_column(Integer, default=0)
    autofill_filled: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str] = mapped_column(Text, default="")
    applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)

    job: Mapped[Job] = relationship(lazy="joined")
    profile: Mapped[Profile] = relationship(lazy="joined")


class ApplicationEvent(Base):
    """Status history and pipeline log; the base for later bid result tracking."""
    __tablename__ = "application_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    application_id: Mapped[int] = mapped_column(ForeignKey("applications.id", ondelete="CASCADE"), index=True)
    type: Mapped[str] = mapped_column(String(60))
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Answer(Base):
    """Autofill answer bank. profile_id NULL means the answer applies to every profile.
    An empty answer is a question seen on a form that still needs an answer."""
    __tablename__ = "answers"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    profile_id: Mapped[int | None] = mapped_column(ForeignKey("profiles.id"), nullable=True, index=True)
    question: Mapped[str] = mapped_column(Text)
    question_norm: Mapped[str] = mapped_column(Text, default="", index=True)
    answer: Mapped[str] = mapped_column(Text, default="")
    field_type: Mapped[str] = mapped_column(String(30), default="")
    options: Mapped[list] = mapped_column(JSON, default=list)
    category: Mapped[str | None] = mapped_column(String(40), default="", nullable=True)
    hits: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
