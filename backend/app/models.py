from datetime import datetime, timezone

from sqlalchemy import (JSON, Boolean, DateTime, ForeignKey, Integer, LargeBinary,
                        String, Text, UniqueConstraint)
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
    resume_template: Mapped[str | None] = mapped_column(String(40), default="modern", nullable=True)
    # manual: always resume_template; random: a random template for each resume pack (NULL means manual).
    resume_template_mode: Mapped[str | None] = mapped_column(String(10), default="manual", nullable=True)
    # The initial resume as uploaded; it goes to DeepSeek as it is. base_resume_text is no longer used.
    base_resume_filename: Mapped[str] = mapped_column(String(255), default="")
    base_resume: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    base_resume_text: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)



class Mailbox(Base):
    """A profile's email account, read (never written) to pick up codes sites email during an application, e.g. the
    Greenhouse security code. Gmail: IMAP with an app password. Outlook: Microsoft Graph, signed in once with a
    device code; the refresh token is renewed by the backend."""
    __tablename__ = "mailboxes"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    profile_id: Mapped[int] = mapped_column(ForeignKey("profiles.id"), index=True)
    provider: Mapped[str] = mapped_column(String(20))  # gmail | outlook
    address: Mapped[str] = mapped_column(String(320), default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    # Gmail: the app password. Never returned by the API.
    secret: Mapped[str] = mapped_column(Text, default="")
    # Outlook: refresh_token, access_token, expires_at; while signing in: device_code, user_code, interval.
    token: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | connected | error
    last_error: Mapped[str] = mapped_column(Text, default="")
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_code_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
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
    resume_template: Mapped[str | None] = mapped_column(String(40), nullable=True)  # the template its files use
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


class JobLinkBid(Base):
    """Bid status of a job fetched by job-link-fetching (table fetched_jobs, owned by the fetcher).
    Keyed by the job's source (greenhouse, lever, remoteok, ...) and its id there, which stay the same
    when the fetcher saves the job again. The fetcher keeps a job that has a status other than "new"
    instead of replacing it."""
    __tablename__ = "job_link_bids"
    __table_args__ = (UniqueConstraint("user_id", "source", "job_id", name="uq_job_link_bids_user_source_job"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    source: Mapped[str] = mapped_column(String(40), index=True)  # fetched_jobs.source
    job_id: Mapped[str] = mapped_column(String(200))             # fetched_jobs.job_id
    board: Mapped[str] = mapped_column(String(120), default="")
    # new | bidding | applied | interview | offer | rejected | skipped
    status: Mapped[str] = mapped_column(String(20), default="new", index=True)
    # manual: set on the web dashboard | extension: follows the extension's application
    status_source: Mapped[str] = mapped_column(String(20), default="manual")
    notes: Mapped[str] = mapped_column(Text, default="")
    application_id: Mapped[int | None] = mapped_column(Integer, nullable=True)  # latest extension application
    status_changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class JobLinkMark(Base):
    """What a profile did with a fetched job on the web dashboard: opened its link, marked it applied.
    profile_id NULL: opened with no profile chosen. The extension's applications are read from
    applications, not copied here. A row stays when its job is removed, so the company is still known
    as applied to."""
    __tablename__ = "job_link_marks"
    __table_args__ = (UniqueConstraint("user_id", "profile_id", "source", "job_id", name="uq_job_link_marks"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    profile_id: Mapped[int | None] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"), nullable=True, index=True)
    source: Mapped[str] = mapped_column(String(40))   # fetched_jobs.source
    job_id: Mapped[str] = mapped_column(String(200))  # fetched_jobs.job_id
    company: Mapped[str] = mapped_column(String(300), default="")
    company_key: Mapped[str] = mapped_column(String(200), default="", index=True)
    title: Mapped[str] = mapped_column(String(500), default="")
    opened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class RemovedJobLink(Base):
    """A fetched job removed on the web dashboard. Its fetched_jobs row is deleted, and the fetcher
    skips the job from then on, so it does not come back on the next run."""
    __tablename__ = "job_link_removed"
    __table_args__ = (UniqueConstraint("source", "job_id", name="uq_job_link_removed_source_job"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    source: Mapped[str] = mapped_column(String(40), index=True)  # fetched_jobs.source
    job_id: Mapped[str] = mapped_column(String(200))             # fetched_jobs.job_id
    board: Mapped[str] = mapped_column(String(120), default="")
    company: Mapped[str] = mapped_column(String(300), default="")
    title: Mapped[str] = mapped_column(String(500), default="")
    url: Mapped[str] = mapped_column(Text, default="")
    removed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    removed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
