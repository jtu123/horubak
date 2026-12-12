"""Private analysis API behind the demo's authenticated project API."""
import os
import secrets
import threading

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers

from highlight import router as highlight_router
from full_tracking_control import create_full_tracking_router
from full_stt_control import create_full_stt_router
from recommendation_control import create_recommendation_router
from information_control import create_information_router
from information_jobs_control import create_information_jobs_router
from media_render import create_media_router
from media_render_jobs import create_render_jobs_router
from natural_edit import router as natural_edit_router

_analysis_lock = threading.Lock()


class ServiceBoundary:
    """Authenticate and bound streaming bodies before multipart parsing."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        if not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        headers = Headers(scope=scope)
        configured = os.getenv("ANALYSIS_SERVICE_TOKEN", "")
        if len(configured) < 32:
            return await JSONResponse({"detail": "분석 서버 인증 설정이 준비되지 않았습니다."}, 503)(scope, receive, send)
        provided = headers.get("authorization", "")
        if not secrets.compare_digest(provided.encode(), f"Bearer {configured}".encode()):
            return await JSONResponse({"detail": "분석 서비스 인증이 필요합니다."}, 401)(scope, receive, send)
        # 원본 영상은 저장소에 직접 올라가므로 이 서버가 받는 요청은 모두 작은 JSON이다.
        maximum = 4 * 1024 * 1024
        length = headers.get("content-length")
        if length is not None:
            try:
                valid_length = 0 <= int(length) <= maximum
            except ValueError:
                valid_length = False
            if not valid_length:
                return await JSONResponse({"detail": "분석 요청 크기 제한을 초과했습니다."}, 413)(scope, receive, send)
        total = 0

        async def limited_receive():
            nonlocal total
            message = await receive()
            if message["type"] == "http.request":
                total += len(message.get("body", b""))
                if total > maximum:
                    raise HTTPException(413, "분석 요청 크기 제한을 초과했습니다.")
            return message

        return await self.app(scope, limited_receive, send)


app = FastAPI(title="호루박 분석 서버", version="1.1.0", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(ServiceBoundary)
app.include_router(highlight_router)
app.include_router(create_full_tracking_router())
app.include_router(create_full_stt_router())
app.include_router(create_recommendation_router())
app.include_router(create_media_router(_analysis_lock))
app.include_router(create_render_jobs_router())
app.include_router(create_information_router(_analysis_lock))
app.include_router(create_information_jobs_router())
app.include_router(natural_edit_router)


@app.get("/health")
@app.get("/api/health")
def health():
    return {"status": "ok"}
