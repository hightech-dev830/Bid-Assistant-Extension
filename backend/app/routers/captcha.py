"""Audio transcription for reCAPTCHA v2 audio challenges."""
from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import User
from ..security import current_user, get_settings
from ..services import captcha, llm

router = APIRouter(prefix="/api/captcha")


@router.post("/transcribe")
def transcribe(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    url = (body.get("audio_url") or "").strip()
    if not url:
        raise HTTPException(400, "audio_url is required.")
    try:
        return {"text": captcha.transcribe(url, get_settings(db, user.id))}
    except llm.LLMError as exc:
        raise HTTPException(400, str(exc))


@router.post("/solve-image")
def solve_image(body: dict = Body(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    screenshot = (body.get("screenshot") or "").strip()
    prompt = (body.get("prompt") or "").strip()
    rows = body.get("rows", 3)
    cols = body.get("cols", 3)
    if not screenshot or not prompt:
        raise HTTPException(400, "screenshot and prompt are required.")
    try:
        return {"tiles": captcha.solve_image(screenshot, prompt, rows, cols, get_settings(db, user.id))}
    except llm.LLMError as exc:
        raise HTTPException(400, str(exc))
