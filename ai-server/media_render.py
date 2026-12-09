"""Bounded, non-model MP4 export of one immutable, user-owned original."""
import asyncio
from decimal import Decimal
import json
import logging
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, ValidationError

from full_tracking_engine_process import process_options, terminate_tree
from full_tracking_store import checked_source, create_store, source_key

MAX_OUTPUT_BYTES = 128 * 1024 ** 2
PROCESSING_TIMEOUT = 120
TOTAL_TIMEOUT = 180
CHUNK_BYTES = 64 * 1024
RATIOS = {"9:16": (1080, 1920), "16:9": (1920, 1080), "1:1": (1080, 1080), "4:5": (1080, 1350)}
FONT_NAME = "Noto Sans CJK KR"
logger = logging.getLogger(__name__)
MESSAGES = {
    "MEDIA_RENDER_NOT_CONFIGURED": (503, "MP4 출력 서버가 연결되지 않았습니다."),
    "MEDIA_RENDER_INVALID": (422, "원본과 저장한 편집 범위를 확인해 주세요."),
    "UNSUPPORTED_RENDER_EDIT": (422, "현재 출력에서 지원하지 않는 편집 설정입니다."),
    "MEDIA_RENDER_BUSY": (503, "다른 영상 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요."),
    "MEDIA_RENDER_TIMEOUT": (504, "영상 출력 제한 시간을 초과했습니다."),
    "MEDIA_RENDER_FAILED": (502, "영상 출력을 완료하지 못했습니다."),
    "MEDIA_RENDER_TOO_LARGE": (413, "출력 영상이 용량 제한을 초과했습니다."),
    "SOURCE_CHANGED": (409, "등록 원본이 변경되었습니다. 원본을 다시 확인해 주세요."),
    "SOURCE_NOT_FOUND": (404, "등록 원본을 찾을 수 없습니다."),
    "TOOLS_UNAVAILABLE": (503, "영상 출력 도구가 준비되지 않았습니다."),
}


def fail(code):
    status, message = MESSAGES[code]
    raise HTTPException(status, {"code": code, "message": message},
                        headers={"Retry-After": "5"} if code == "MEDIA_RENDER_BUSY" else None)


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Source(Input):
    uploadId: UUID
    filename: str = Field(min_length=1, max_length=500)
    size: StrictInt = Field(gt=0, le=4 * 1024 ** 3)
    duration: float = Field(gt=0, le=36000, strict=True)
    width: StrictInt = Field(gt=0, le=4096)
    height: StrictInt = Field(gt=0, le=4096)
    objectKey: str = Field(max_length=500)
    generation: str = Field(pattern=r"^[0-9]{1,30}$")
    checksum: str = Field(min_length=1, max_length=200)


class Edit(Input):
    startSeconds: float = Field(ge=0, le=36000, strict=True)
    endSeconds: float = Field(gt=0, le=36000, strict=True)
    aspectRatio: str = Field(max_length=10)
    layout: str = Field(max_length=30)
    cropX: float = Field(default=50, strict=True)
    cropY: float = Field(default=50, strict=True)
    scale: float = Field(default=1, strict=True)
    subtitleVisible: StrictBool = False
    subtitleSrt: str = Field(default="", max_length=200000)
    subtitleSize: StrictInt = Field(default=26, ge=8, le=96)
    subtitleColor: str = Field(default="#ffffff", pattern=r"^#[0-9a-fA-F]{6}$")
    subtitleBold: StrictBool = True
    subtitlePosition: str = Field(default="bottom", pattern=r"^(top|center|bottom)$")
    subtitleHighlightKeywords: list[str] = Field(default_factory=list, max_length=100)


class RenderInput(Input):
    ownerId: UUID
    projectId: UUID
    clipId: str = Field(pattern=r"^[A-Za-z0-9_-]{1,100}$")
    source: Source
    edit: Edit

    @property
    def duration(self):
        return Decimal(str(self.edit.endSeconds)) - Decimal(str(self.edit.startSeconds))


def validate_srt(text, duration):
    if not text.strip() or len(text.encode("utf-8")) > 200000 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text) or "{\\" in text:
        fail("MEDIA_RENDER_INVALID")
    blocks = re.split(r"\n\s*\n", text.strip().replace("\r\n", "\n"))
    previous = Decimal(0)
    for block in blocks:
        lines = block.splitlines()
        if len(lines) < 3 or not re.fullmatch(r"[1-9][0-9]*", lines[0]):
            fail("MEDIA_RENDER_INVALID")
        match = re.fullmatch(r"(\d{2}):([0-5]\d):([0-5]\d),(\d{3}) --> (\d{2}):([0-5]\d):([0-5]\d),(\d{3})", lines[1])
        if not match:
            fail("MEDIA_RENDER_INVALID")
        values = [int(part) for part in match.groups()]
        start, end = [Decimal(h * 3600 + m * 60 + s) + Decimal(ms) / 1000
                      for h, m, s, ms in (values[:4], values[4:])]
        if not previous <= start < end <= duration or not any(line.strip() for line in lines[2:]):
            fail("MEDIA_RENDER_INVALID")
        previous = start


def validate_request(body):
    try:
        value = RenderInput.model_validate(body)
        source = value.source.model_dump(mode="json")
        if checked_source(source) != source_key(str(value.ownerId), str(value.projectId), str(value.source.uploadId)):
            fail("MEDIA_RENDER_INVALID")
        if value.source.width * value.source.height > 4096 * 2160 or not re.search(r"\.(mp4|mov|webm)$", value.source.filename, re.I):
            fail("MEDIA_RENDER_INVALID")
        if not Decimal(30) <= value.duration <= Decimal(60) or Decimal(str(value.edit.endSeconds)) > Decimal(str(value.source.duration)):
            fail("MEDIA_RENDER_INVALID")
        edit = value.edit
        if edit.aspectRatio not in RATIOS:
            fail("MEDIA_RENDER_INVALID")
        if edit.layout not in {"full", "speaker"} or (edit.cropX, edit.cropY, edit.scale) != (50, 50, 1) or edit.subtitleVisible and edit.subtitleHighlightKeywords:
            fail("UNSUPPORTED_RENDER_EDIT")
        if edit.subtitleVisible:
            validate_srt(edit.subtitleSrt, value.duration)
        return value
    except (ValidationError, ValueError, TypeError, KeyError):
        fail("MEDIA_RENDER_INVALID")


def retry_cleanup(backlog):
    # A failed deletion may keep one bounded output, never an unbounded series.
    # Retry only directories this router itself created before admitting work.
    for directory in list(backlog):
        try:
            shutil.rmtree(directory)
        except FileNotFoundError:
            pass
        except OSError:
            fail("MEDIA_RENDER_FAILED")
        backlog.remove(directory)


def source_options(filename):
    webm = filename.lower().endswith(".webm")
    options = ["-protocol_whitelist", "http,tcp", "-f", "matroska" if webm else "mov"]
    return options if webm else options + ["-enable_drefs", "0", "-use_absolute_path", "0"]


class RenderSession:
    """Own the slot, files and native child until response completion or failure."""
    def __init__(self, lock, value, directory=None, deadline=None, cleanup_backlog=None):
        self.lock, self.value = lock, value
        self.cancel = threading.Event()
        self.process = None
        self.deadline = deadline if deadline is not None else time.monotonic() + TOTAL_TIMEOUT
        self.processing_deadline = min(self.deadline, time.monotonic() + PROCESSING_TIMEOUT)
        self.directory = Path(directory) if directory else Path(tempfile.mkdtemp(prefix="horubak-render-"))
        self.directory.mkdir(parents=True, exist_ok=True)
        self.output = self.directory / "output.mp4"
        self.closed = False
        self.cleanup_backlog = cleanup_backlog

    def close(self):
        if not self.closed:
            self.cancel.set()
            # Callers await the encoding thread before cleanup; response owns no child.
            try:
                shutil.rmtree(self.directory)
            except FileNotFoundError:
                pass
            except OSError:
                if self.cleanup_backlog is not None:
                    self.cleanup_backlog.append(self.directory)
                logger.error("MEDIA_RENDER_TEMP_CLEANUP_FAILED")
            finally:
                self.closed = True
                self.lock.release()

    def run(self, arguments, *, deadline=None, capture=False):
        deadline = min(deadline or self.processing_deadline, self.deadline)
        if self.cancel.is_set() or time.monotonic() >= deadline:
            fail("MEDIA_RENDER_TIMEOUT")
        capture_path = self.directory / "probe.json"
        with open(capture_path if capture else os.devnull, "wb") as stdout:
            try:
                process = subprocess.Popen(arguments, cwd=self.directory, stdout=stdout,
                                           stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                           **process_options())
            except FileNotFoundError:
                fail("TOOLS_UNAVAILABLE")
            self.process = process
            try:
                while True:
                    if self.cancel.is_set() or time.monotonic() >= deadline:
                        fail("MEDIA_RENDER_TIMEOUT")
                    if self.output.exists() and self.output.stat().st_size > MAX_OUTPUT_BYTES:
                        fail("MEDIA_RENDER_TOO_LARGE")
                    if capture and capture_path.stat().st_size > CHUNK_BYTES:
                        fail("MEDIA_RENDER_FAILED")
                    try:
                        code = process.wait(timeout=min(.05, max(.001, deadline - time.monotonic())))
                        break
                    except subprocess.TimeoutExpired:
                        continue
            except BaseException:
                terminate_tree(process)
                raise
            finally:
                self.process = None
        if code:
            fail("MEDIA_RENDER_FAILED")
        if self.output.exists() and self.output.stat().st_size > MAX_OUTPUT_BYTES:
            fail("MEDIA_RENDER_TOO_LARGE")
        if capture:
            if capture_path.stat().st_size > CHUNK_BYTES:
                fail("MEDIA_RENDER_FAILED")
            return capture_path.read_bytes()
        return b""

    def probe(self, path, *, original=False):
        arguments = [os.getenv("FFPROBE_BINARY", "ffprobe"), "-v", "error", "-max_alloc", "67108864", "-threads", "1"]
        if original:
            arguments += source_options(self.value.source.filename)
        else:
            arguments += ["-protocol_whitelist", "file", "-f", "mov"]
        arguments += ["-show_entries", "format=duration:stream=codec_type,codec_name,width,height,duration,sample_aspect_ratio:stream_tags=rotate:stream_side_data_list",
                      "-of", "json", str(path)]
        try:
            data = json.loads(self.run(arguments, capture=True))
            streams = data["streams"]
            video = next(stream for stream in streams if stream["codec_type"] == "video")
            duration = float(video.get("duration") or data["format"]["duration"])
            width, height = int(video["width"]), int(video["height"])
            if not math.isfinite(duration) or not 0 < duration <= 36000 or not 0 < width <= 4096 or not 0 < height <= 4096 or width * height > 4096 * 2160:
                fail("MEDIA_RENDER_FAILED")
            if original:
                sar = video.get("sample_aspect_ratio", "1:1").split(":")
                ratio = float(sar[0]) / float(sar[1]) if len(sar) == 2 and float(sar[0]) and float(sar[1]) else 1
                rotation = float(video.get("tags", {}).get("rotate", 0))
                for item in video.get("side_data_list", []):
                    if "rotation" in item:
                        rotation = float(item["rotation"])
                if not math.isfinite(ratio) or not .1 <= ratio <= 10 or not math.isfinite(rotation) or abs(rotation % 90) > .01:
                    fail("MEDIA_RENDER_FAILED")
                width = max(1, round(width * ratio))
                if round(rotation) % 180:
                    width, height = height, width
                if (width, height) != (self.value.source.width, self.value.source.height) or duration + .1 < self.value.edit.endSeconds:
                    fail("SOURCE_CHANGED")
            elif (video["codec_name"] != "h264" or (width, height) != RATIOS[self.value.edit.aspectRatio]
                  or abs(duration - float(self.value.duration)) > .2
                  or any(stream["codec_type"] not in {"video", "audio"} or
                         stream["codec_type"] == "audio" and stream["codec_name"] != "aac" for stream in streams)):
                fail("MEDIA_RENDER_FAILED")
            return streams
        except (ValueError, KeyError, TypeError, StopIteration):
            fail("MEDIA_RENDER_FAILED")

    def encode(self):
        try:
            store = create_store()
        except (ValueError, ImportError):
            fail("MEDIA_RENDER_NOT_CONFIGURED")
        source = self.value.source.model_dump(mode="json")
        try:
            # Check immutable generation synchronously before starting the loopback reader.
            with store.open_source(source, 0, 0):
                pass
        except Exception as error:
            if isinstance(error, FileNotFoundError):
                fail("SOURCE_NOT_FOUND")
            if isinstance(error, ValueError):
                fail("SOURCE_CHANGED")
            # GCS classes are optional for the explicit local storage driver.
            try:
                from google.api_core.exceptions import NotFound, PreconditionFailed
                if isinstance(error, NotFound):
                    fail("SOURCE_NOT_FOUND")
                if isinstance(error, PreconditionFailed):
                    fail("SOURCE_CHANGED")
            except ImportError:
                pass
            raise
        width, height = RATIOS[self.value.edit.aspectRatio]
        edit = self.value.edit
        filters = "scale=trunc(iw*sar):ih,setsar=1,"
        if edit.layout == "full":
            filters += f"scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1"
        else:
            filters += f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1"
        if edit.subtitleVisible:
            (self.directory / "captions.srt").write_text(edit.subtitleSrt, encoding="utf-8")
            color = "&H00" + edit.subtitleColor[5:7] + edit.subtitleColor[3:5] + edit.subtitleColor[1:3]
            alignment = {"bottom": 2, "center": 5, "top": 8}[edit.subtitlePosition]
            filters += (f",subtitles=filename=captions.srt:force_style='FontName={FONT_NAME},FontSize={edit.subtitleSize},"
                        f"PrimaryColour={color},Bold={-1 if edit.subtitleBold else 0},Alignment={alignment},MarginV=40'")
        with store.source_url(source) as (url, _):
            streams = self.probe(url, original=True)
            arguments = [os.getenv("FFMPEG_BINARY", "ffmpeg"), "-nostdin", "-v", "error", "-y", "-max_alloc", "67108864", "-threads", "1", "-filter_threads", "1",
                         *source_options(source["filename"])]
            arguments += ["-ss", str(edit.startSeconds), "-i", url, "-t", str(self.value.duration),
                          "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-vf", filters,
                          "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-threads", "1", "-pix_fmt", "yuv420p",
                          "-c:a", "aac", "-movflags", "+faststart", "output.mp4"]
            self.run(arguments)
        if not self.output.is_file() or not self.output.stat().st_size:
            fail("MEDIA_RENDER_FAILED")
        output_streams = self.probe(self.output)
        if any(stream["codec_type"] == "audio" for stream in streams) != any(stream["codec_type"] == "audio" for stream in output_streams):
            fail("MEDIA_RENDER_FAILED")


class RenderResponse(StreamingResponse):
    """ASGI response scope owns cleanup even if the body is never iterated."""
    def __init__(self, session):
        self.session = session
        size = session.output.stat().st_size
        if not 0 < size <= MAX_OUTPUT_BYTES:
            fail("MEDIA_RENDER_TOO_LARGE")
        self.expected_bytes = size
        super().__init__(self.blocks(), media_type="video/mp4", headers={
            "X-Horubak-Render-Protocol": "mp4-v1", "X-Horubak-Render-Bytes": str(size),
            "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="output.mp4"',
        })

    async def blocks(self):
        with self.session.output.open("rb") as stream:
            remaining = self.expected_bytes
            while remaining:
                block = stream.read(min(CHUNK_BYTES, remaining))
                if not block:
                    fail("MEDIA_RENDER_FAILED")
                remaining -= len(block)
                yield block
            if stream.read(1):
                fail("MEDIA_RENDER_FAILED")

    async def __call__(self, scope, receive, send):
        tasks = []
        try:
            remaining = self.session.deadline - time.monotonic()
            if remaining <= 0:
                fail("MEDIA_RENDER_TIMEOUT")
            tasks = [asyncio.create_task(self.stream_response(send)),
                     asyncio.create_task(self.listen_for_disconnect(receive))]
            done, _ = await asyncio.wait(tasks, timeout=remaining, return_when=asyncio.FIRST_COMPLETED)
            if not done:
                fail("MEDIA_RENDER_TIMEOUT")
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await self.body_iterator.aclose()
            self.session.close()


def create_media_router(analysis_lock):
    router = APIRouter(prefix="/api/media")
    cleanup_backlog = []

    @router.get("/config")
    def config():
        return {"protocol": "mp4-v1", "enabled": os.getenv("MEDIA_RENDER_ENABLED") == "1", "mode": "cloud",
                "maxClipSeconds": 60, "maxOutputBytes": MAX_OUTPUT_BYTES,
                "processingTimeoutSeconds": PROCESSING_TIMEOUT, "totalTimeoutSeconds": TOTAL_TIMEOUT,
                "layouts": ["full", "speaker"]}

    @router.post("/render")
    async def render(request: Request):
        deadline = time.monotonic() + TOTAL_TIMEOUT
        if os.getenv("MEDIA_RENDER_ENABLED") != "1":
            fail("MEDIA_RENDER_NOT_CONFIGURED")
        try:
            value = validate_request(await asyncio.wait_for(request.json(), timeout=max(.001, deadline - time.monotonic())))
        except TimeoutError:
            fail("MEDIA_RENDER_TIMEOUT")
        except (ValueError, UnicodeError):
            fail("MEDIA_RENDER_INVALID")
        if not analysis_lock.acquire(blocking=False):
            fail("MEDIA_RENDER_BUSY")
        try:
            retry_cleanup(cleanup_backlog)
            session = RenderSession(analysis_lock, value, deadline=deadline, cleanup_backlog=cleanup_backlog)
        except BaseException:
            analysis_lock.release()
            raise
        work = asyncio.create_task(asyncio.to_thread(session.encode))
        try:
            while not work.done():
                await asyncio.wait([work], timeout=.05)
                if work.done():
                    break
                if time.monotonic() >= session.deadline:
                    fail("MEDIA_RENDER_TIMEOUT")
                if await request.is_disconnected():
                    raise asyncio.CancelledError
            work.result()
            return RenderResponse(session)
        except BaseException as error:
            session.cancel.set()
            while not work.done():
                try:
                    await asyncio.shield(work)
                except asyncio.CancelledError:
                    continue
                except BaseException:
                    break
            if not work.cancelled():
                work.exception()  # Retrieve thread failures even when the HTTP caller canceled.
            session.close()
            if isinstance(error, (HTTPException, asyncio.CancelledError)):
                raise
            fail("MEDIA_RENDER_FAILED")

    return router
