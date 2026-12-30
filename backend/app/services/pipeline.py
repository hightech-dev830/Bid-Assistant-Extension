"""Background generation with pause, resume and stop.

An AI request already in flight cannot be frozen, so pause takes effect at the next checkpoint:
its reply is held and nothing further happens until resume."""
import threading
import traceback

from ..db import session_factory
from ..models import Application, ApplicationEvent
from ..security import get_settings
from . import docgen, llm, templates
from .resume_utils import fill_placeholders, problems, squash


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
            blockers = problems(profile)
            if blockers:
                raise llm.LLMError("The profile is not ready: " + " ".join(blockers))
            if not app.draft_json:
                if llm.drafts_in_browser(settings):
                    raise llm.LLMError("There is no DeepSeek resume JSON for this application yet.")
                # Step 1 through an API: the first resume JSON is kept even when step 2 fails.
                ctl.checkpoint()
                app.stage = "drafting"
                db.commit()
                app.draft_json = llm.draft(profile, job_text(app.job), settings, ctl.checkpoint)
                db.commit()
            ctl.checkpoint()
            app.stage = "writing"
            db.commit()
            resume, cover = llm.tailor(profile, job_text(app.job), app.draft_json, settings, ctl.checkpoint)
            cover = fill_placeholders(cover, profile.info, job_dict(app.job))
            ctl.checkpoint()
            notes = []
            if any(squash(j["company"]) == squash(app.job.company) for j in resume["experience"]):
                notes.append(f"{app.job.company} is also an employer in this resume")
            app.resume_json, app.cover_letter, app.review_notes, app.stage = resume, cover, notes, "documents"
            db.commit()
            previous = db.query(Application.resume_template).filter(
                Application.profile_id == profile.id, Application.id != app.id, Application.resume_template.isnot(None)
            ).order_by(Application.id.desc()).limit(1).scalar()
            template = templates.pick(profile.resume_template_mode, profile.resume_template, previous)
            pack = docgen.build_pack(save_dir=settings.get("save_dir") or "", profile_name=profile.name, info=profile.info or {},
                                     job=job_dict(app.job), resume=resume, cover_letter=cover,
                                     template=template, folder=app.output_dir or None)
            ctl.checkpoint()
            app.output_dir, app.resume_name, app.files = pack["output_dir"], pack["resume_name"], pack["files"]
            app.resume_template = template
            app.status, app.stage, app.error = "generated", "done", "; ".join(pack["warnings"])
            db.add(ApplicationEvent(application_id=app.id, type="generated", detail={"warnings": pack["warnings"], "template": template}))
        except Stopped:
            db.rollback()
            app.status, app.error = "stopped", ""
            db.add(ApplicationEvent(application_id=app.id, type="stopped", detail={"stage": app.stage}))
        except Exception as exc:
            if not isinstance(exc, llm.LLMError):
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
