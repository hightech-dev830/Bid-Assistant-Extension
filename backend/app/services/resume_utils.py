"""Helpers for reading AI replies and resume JSON."""
import json

EXPERIENCE_KEYS = ("experience", "employment_history", "work_experience", "work_history",
                   "professional_experience", "employment")
COMPANY_KEYS = ("company", "employer", "organization", "company_name")


def extract_json(text: str):
    """The JSON object in an AI reply (code fences and surrounding prose are ignored), or None."""
    start, end = (text or "").find("{"), (text or "").rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        value = json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def pick(d: dict, *keys, default=None):
    """Case-insensitive lookup of the first non-empty key."""
    if not isinstance(d, dict):
        return default
    lowered = {str(k).lower().replace(" ", "_"): v for k, v in d.items()}
    for key in keys:
        if key in lowered and lowered[key] not in (None, "", [], {}):
            return lowered[key]
    return default
