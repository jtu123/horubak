import logging
import os
import hashlib
import hmac
import subprocess
import tempfile
import threading

from fastapi import FastAPI, UploadFile, File, HTTPException, Request
from fastapi.responses import JSONResponse
from faster_whisper import WhisperModel
from highlight import router as highlight_router
from tracking import create_tracking_router
from full_tracking_control import create_full_tracking_router
from full_stt_control import create_full_stt_router

logger = logging.getLogger(__name__)

app = FastAPI(
    title="Moment AI Server",
    description="AI 영상 하이라이트 분석 서버",
    version="1.0.0",
)

app.include_router(highlight_router)
_analysis_lock = threading.Lock()
app.include_router(create_tracking_router(_analysis_lock))
app.include_router(create_full_tracking_router())
app.include_router(create_full_stt_router())


@app.middleware("http")
async def require_service_token(request: Request, call_next):
    if request.url.path.startswith("/api/"):
        expected = os.getenv("ANALYSIS_SERVICE_TOKEN", "").strip()
        provided = request.headers.get("authorization", "")
        if len(expected) < 32:
            return JSONResponse({"detail": "분석 서버 서비스 토큰이 설정되지 않았습니다."}, status_code=503)
        if not provided.lower().startswith("bearer ") or not hmac.compare_digest(provided[7:].strip(), expected):
            return JSONResponse({"detail": "유효한 서비스 인증이 필요합니다."}, status_code=401)
    return await call_next(request)

model = WhisperModel(
    "small",
    device="cpu",
    compute_type="int8",
)

# 자막 묶음의 첫 테스트용 기준
MAX_SUBTITLE_SECONDS = 3.0
MAX_SUBTITLE_CHARACTERS = 28
MAX_WORD_GAP_SECONDS = 0.6


def make_subtitle(words):
    """단어 목록을 기존 Spring 응답 형식으로 변환한다."""
    return {
        "start": round(words[0].start, 3),
        "end": round(words[-1].end, 3),
        "text": "".join(word.word for word in words).strip(),
    }


def split_subtitles(segment):
    """단어 시간, 길이, 문장부호를 기준으로 자막을 나눈다."""
    words = segment.words or []

    if not words:
        # 단어 시간이 없는 경우 기존 발화 시간을 사용
        text = segment.text.strip()
        start = round(segment.start, 3)
        end = round(segment.end, 3)

        if text and end > start:
            return [{"start": start, "end": end, "text": text}]

        return []

    subtitles = []
    current_words = []

    for word in words:
        if current_words:
            text = "".join(
                item.word for item in current_words
            ) + word.word

            duration = word.end - current_words[0].start
            gap = word.start - current_words[-1].end

            if (
                duration > MAX_SUBTITLE_SECONDS
                or len(text.strip()) > MAX_SUBTITLE_CHARACTERS
                or gap > MAX_WORD_GAP_SECONDS
            ):
                subtitles.append(make_subtitle(current_words))
                current_words = []

        current_words.append(word)

        if word.word.rstrip().endswith((".", "?", "!", "。", "？", "！")):
            subtitles.append(make_subtitle(current_words))
            current_words = []

    if current_words:
        subtitles.append(make_subtitle(current_words))

    # 문장부호 등에 시간이 배정되지 않은 결과는 이웃 자막에 합침
    results = []

    for subtitle in subtitles:
        if not subtitle["text"]:
            continue

        if subtitle["end"] <= subtitle["start"]:
            if results:
                results[-1]["text"] += subtitle["text"]
            continue

        results.append(subtitle)

    return results


@app.get("/")
def root():
    return {"message": "Moment AI Server 실행 성공"}


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/api/health")
def service_health():
    """Authenticated connectivity probe used by the Node backend."""
    return {
        "status": "ok",
        "analysisConfigured": bool(os.getenv("GEMINI_API_KEY", "").strip()),
        "fullTrackingConfigured": bool(os.getenv("FULL_TRACKING_ENABLED", "").strip() == "1"),
    }


@app.post("/api/stt/transcribe")
def transcribe_audio(file: UploadFile = File(...)):
    if not file.filename or not file.filename.lower().endswith((".wav", ".mp4", ".mov")):
        raise HTTPException(
            status_code=400,
            detail="WAV, MP4, MOV 파일만 업로드할 수 있습니다.",
        )

    source_path = None
    wav_path = None

    try:
        with tempfile.NamedTemporaryFile(
            delete=False,
            suffix=os.path.splitext(file.filename)[1].lower(),
        ) as temp_file:
            source_path = temp_file.name
            digest = hashlib.sha256()

            while chunk := file.file.read(1024 * 1024):
                temp_file.write(chunk)
                digest.update(chunk)

        if file.filename.lower().endswith(".wav"):
            wav_path = source_path
        else:
            wav_file = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
            wav_path = wav_file.name
            wav_file.close()
            subprocess.run(
                ["ffmpeg", "-y", "-i", source_path, "-vn", "-ac", "1", "-ar", "16000", wav_path],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=120,
            )

        segments, info = model.transcribe(
            wav_path,
            language=None,
            vad_filter=True,
            condition_on_previous_text=False,
            word_timestamps=True,
        )

        results = []

        for segment in segments:
            results.extend(split_subtitles(segment))

        return {
            "language": info.language,
            "segments": results,
            "sourceSha256": digest.hexdigest(),
        }

    except subprocess.TimeoutExpired as exc:
        raise HTTPException(status_code=504, detail="영상에서 음성을 추출하는 시간이 초과됐습니다.") from exc
    except subprocess.CalledProcessError as exc:
        logger.error("FFmpeg 음성 추출 실패: %s", exc.stderr.decode(errors="replace")[-1000:])
        raise HTTPException(status_code=422, detail="영상에서 음성 트랙을 추출할 수 없습니다.") from exc
    except Exception:
        logger.exception("음성 인식 실패")
        raise HTTPException(
            status_code=500,
            detail="음성 인식에 실패했습니다. FastAPI 로그를 확인하세요.",
        )

    finally:
        for temp_path in (source_path, wav_path):
            if temp_path and os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except OSError:
                    logger.warning(
                        "임시 음성 파일 삭제 실패",
                        exc_info=True,
                    )
