"""Background generation with pause, resume and stop.

An AI request already in flight cannot be frozen, so pause takes effect at the next checkpoint:
its reply is held and nothing further happens until resume."""
import threading
import traceback

from ..db import session_factory
from ..models import Application, ApplicationEvent
from ..security import get_settings
from . import docgen, facts, llm


class Stopped(Exception):
    pass


class Control:
    def __init__(self):
        self.go = threading.Event()
        self.go.set()
        self.stop = False

    def checkpoint(self):
        self.go.wait()
        if self.stop:
            raise Stopped()


_controls: dict[int, Control] = {}


def control(app_id: int, action: str) -> bool:
    c = _controls.get(app_id)
    if not c:
        return False
    if action == "pause":
        c.go.clear()
    else:
        c.stop = c.stop or action == "stop"
        c.go.set()
    return True


def is_paused(app_id: int) -> bool:
    c = _controls.get(app_id)
    return bool(c and not c.go.is_set())


def job_dict(job) -> dict:
    return {"url": job.url, "title": job.title, "company": job.company, "location": job.location,
            "salary": job.salary, "is_remote": job.is_remote, "source": job.source, "description": job.description}


def job_text(job) -> str:
    return f"{job.title}\nCompany: {job.company}\nLocation: {job.location}\nSalary: {job.salary}\n\n{job.description}"


def _run(app_id: int, ctl: Control) -> None:
    with session_factory()() as db:
        app = db.get(Application, app_id)
        try:
            settings, profile = get_settings(db, app.user_id), app.profile
            blockers = facts.problems(profile)
            if blockers:
                raise facts.FactError("The profile is not ready: " + " ".join(blockers))
            ctl.checkpoint()
            app.stage = "writing"
            db.commit()
            resume, cover, notes = llm.tailor(profile, job_text(app.job), settings, ctl.checkpoint, app.draft_json)
            ctl.checkpoint()
            if any(facts.squash(j["company"]) == facts.squash(app.job.company) for j in resume["experience"]):
                notes = [f"{app.job.company} is also an employer in this resume", *notes]
            app.resume_json, app.cover_letter, app.review_notes, app.stage = resume, cover, notes, "documents"
            db.commit()
            pack = docgen.build_pack(save_dir=settings.get("save_dir") or "", profile_name=profile.name, info=profile.info or {},
                                     job=job_dict(app.job), resume=resume, cover_letter=cover)
            ctl.checkpoint()
            app.output_dir, app.resume_name, app.files = pack["output_dir"], pack["resume_name"], pack["files"]
            app.status, app.stage, app.error = "generated", "done", "; ".join(pack["warnings"])
            db.add(ApplicationEvent(application_id=app.id, type="generated", detail={"warnings": pack["warnings"]}))
        except Stopped:
            db.rollback()
            app.status, app.error = "stopped", ""
            db.add(ApplicationEvent(application_id=app.id, type="stopped", detail={"stage": app.stage}))
        except Exception as exc:
            if not isinstance(exc, (facts.FactError, llm.LLMError)):
                traceback.print_exc()
            db.rollback()
            app.status, app.error = "error", str(exc)[:1000]
            db.add(ApplicationEvent(application_id=app.id, type="error", detail={"error": str(exc)[:1000], "stage": app.stage}))
        finally:
            db.commit()
            _controls.pop(app_id, None)


def start_generation(app_id: int) -> None:
    _controls[app_id] = Control()
    threading.Thread(target=_run, args=(app_id, _controls[app_id]), daemon=True).start()
