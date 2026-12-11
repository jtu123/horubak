"""Operator-controlled settings. Secrets never originate in browser requests."""
import os


def integer(name: str, default: int, minimum: int, maximum: int) -> int:
    value = int(os.getenv(name, str(default)))
    if not minimum <= value <= maximum:
        raise ValueError(f"Invalid {name}")
    return value


GEMINI_TIMEOUT_MS = integer("GEMINI_TIMEOUT_MS", 60000, 1000, 90000)
RECOMMENDATION_SCAN_TIMEOUT_MS = integer("RECOMMENDATION_SCAN_TIMEOUT_MS", GEMINI_TIMEOUT_MS, 1000, 180000)
MAX_SEGMENTS = 20000


def gemini_settings() -> tuple[str, str]:
    from fastapi import HTTPException

    key = os.getenv("GEMINI_API_KEY", "").strip()
    model = os.getenv("GEMINI_MODEL", "").strip()
    if not key or not model:
        raise HTTPException(503, "분석 서버의 Gemini 연결 설정이 준비되지 않았습니다.")
    return key, model
