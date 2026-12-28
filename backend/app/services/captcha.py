"""Transcribes reCAPTCHA v2 audio challenges with OpenAI Whisper, so an Auto apply run that meets one does not
have to stop for the person. The extension finds the audio URL in the challenge iframe and sends it here;
the backend downloads the MP3 (Google does not set CORS on the extension) and passes it to Whisper.

Nothing here tries to bypass a CAPTCHA that Google has refused: when the challenge says "Try again later" or no
audio URL is given, the extension hands the step back to the person."""
import io

import httpx

from . import llm


class CaptchaError(llm.LLMError):
    pass


def solve_image(screenshot_url: str, prompt: str, rows: int, cols: int, settings: dict) -> list:
    """Uses GPT-4o vision to identify which reCAPTCHA tiles match the prompt. Returns 1-based indices."""
    import json as _json, re as _re
    total = rows * cols
    client = llm._openai_client(settings)
    grid = "\n".join(f"  Row {r + 1}: tiles {r * cols + 1}\u2013{(r + 1) * cols}" for r in range(rows))
    try:
        response = client.chat.completions.create(
            model="gpt-4o",
            messages=[{"role": "user", "content": [
                {"type": "text", "text": (
                    f"This screenshot shows a reCAPTCHA image challenge popup. "
                    f"The challenge has a {rows}\u00d7{cols} grid ({total} tiles).\n"
                    f"Instruction: \"{prompt}\"\n\n"
                    f"Tiles numbered 1\u2013{total}, left to right, top to bottom:\n{grid}\n\n"
                    f"Which tiles match? Reply with ONLY a JSON array, e.g. [1,4,7]. None: []"
                )},
                {"type": "image_url", "image_url": {"url": screenshot_url, "detail": "high"}}
            ]}],
            max_tokens=100,
            temperature=0,
        )
    except Exception as exc:
        raise llm._friendly("OpenAI", __import__("openai"), exc, settings) from exc
    text = str(response.choices[0].message.content).strip()
    match = _re.search(r'\[[\d,\s]*\]', text)
    if not match:
        raise CaptchaError(f"Vision AI did not return tile positions: {text[:120]}")
    return [t for t in _json.loads(match.group()) if isinstance(t, int) and 1 <= t <= total]


def transcribe(audio_url: str, settings: dict) -> str:
    """Downloads the audio and returns Whisper's text. Raises LLMError on failure."""
    if not audio_url.startswith("https://www.google.com/recaptcha/") and not audio_url.startswith("https://recaptcha.net/recaptcha/") \
            and not audio_url.startswith("https://www.recaptcha.net/recaptcha/") and not audio_url.startswith("https://www.gstatic.com/recaptcha/"):
        raise CaptchaError("The audio URL is not a reCAPTCHA audio challenge.")
    client = llm._openai_client(settings)
    try:
        with httpx.Client(timeout=30, proxy=llm.proxy_url(settings)) as http:
            r = http.get(audio_url, headers={"User-Agent": "Mozilla/5.0"})
    except httpx.HTTPError as exc:
        raise CaptchaError(f"The reCAPTCHA audio could not be downloaded: {exc}")
    if r.status_code != 200 or not r.content:
        raise CaptchaError(f"The reCAPTCHA audio could not be downloaded ({r.status_code}).")
    # Whisper reads the file by name; a .mp3 extension is enough for the server to pick the decoder.
    audio = io.BytesIO(r.content)
    audio.name = "challenge.mp3"
    try:
        result = client.audio.transcriptions.create(model="whisper-1", file=audio, language="en", response_format="text",
                                                    prompt="A short English phrase of words and digits, read one by one.")
    except Exception as exc:
        raise llm._friendly("OpenAI", __import__("openai"), exc, settings) from exc
    text = str(result).strip()
    if not text:
        raise CaptchaError("Whisper returned no words for the audio.")
    return text
