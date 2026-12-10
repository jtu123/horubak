import json
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, Field
from settings import GEMINI_TIMEOUT_MS, gemini_settings

router = APIRouter()

class NaturalEditRequest(BaseModel):
    instruction: str = Field(min_length=1, max_length=2000)
    current: dict = Field(default_factory=dict)

class NaturalEditCommand(BaseModel):
    target: Literal['subtitle', 'video', 'canvas', 'clip']
    property: Literal['position', 'size', 'aspectRatio', 'range']
    value: str = Field(min_length=1, max_length=20)
    summary: str = Field(min_length=1, max_length=200)
    needsConfirmation: bool = False
    clarification: str | None = None
    startSeconds: float | None = None
    endSeconds: float | None = None

@router.post('/api/edit/interpret', response_model=NaturalEditCommand)
def interpret(request: NaturalEditRequest):
    key, model = gemini_settings()
    instruction = request.instruction.strip()
    prompt = f'''사용자의 한국어 영상 편집 요청을 아래 JSON 명령으로 변환하세요.
허용 target: subtitle, video, canvas, clip
허용 property: position, size, aspectRatio, range
허용 value: position은 top/center/bottom, size는 increase/decrease, aspectRatio는 9:16/1:1/16:9/4:5
구간 요청이면 property=range, value=custom으로 하고 startSeconds와 endSeconds에 초 단위 숫자를 넣으세요.
예를 들어 “10초부터 40초까지”는 startSeconds=10, endSeconds=40입니다.
요청이 모호하거나 영상 편집과 무관하면 needsConfirmation=true로 하고 clarification에 재질문을 작성하세요.
자막의 위, 위쪽, 상단은 top, 아래, 밑, 하단은 bottom으로 해석합니다.
현재 편집 상태: {json.dumps(request.current, ensure_ascii=False)}
사용자 요청: {instruction}'''
    try:
        with genai.Client(api_key=key, http_options=types.HttpOptions(timeout=GEMINI_TIMEOUT_MS, api_version='v1', retry_options=types.HttpRetryOptions(attempts=1))) as client:
            response = client.models.generate_content(
                model=model,
                contents=prompt,
                config=types.GenerateContentConfig(response_mime_type='application/json', response_schema=NaturalEditCommand, max_output_tokens=500),
            )
            return NaturalEditCommand.model_validate_json(response.text)
    except errors.APIError as exc:
        raise HTTPException(502, f'Gemini 요청 오류({exc.code})') from exc
    except (httpx.TimeoutException, TimeoutError) as exc:
        raise HTTPException(504, '자연어 편집 해석 시간이 초과됐습니다.') from exc
    except Exception as exc:
        raise HTTPException(502, '자연어 편집 명령을 해석하지 못했습니다.') from exc
