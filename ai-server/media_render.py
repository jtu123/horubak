"""Bounded, non-model MP4 export of one immutable, user-owned original."""
import asyncio
from decimal import Decimal
import functools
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

from auto_crop_render import (AutoCropSelection, CropPlan, MAX_CROP_COMMAND_BYTES,
                              crop_commands, crop_filter, validate_plan)
from full_tracking_engine_process import process_options, terminate_tree
from information_layout import validate_layout, layout_graph
from full_tracking_store import checked_source, create_store, source_key
from media_render_captions import (CAPTION_BOX_STYLE, CaptionSegment, MAX_JSON_BYTES, validate_captions,
                                   validate_caption_totals, build_ass, MAX_ASS_BYTES, MAX_ASS_EVENTS)

MAX_OUTPUT_BYTES = 128 * 1024 ** 2
PROCESSING_TIMEOUT = 120
TOTAL_TIMEOUT = 180
CHUNK_BYTES = 64 * 1024
MAX_TEMPORARY_BYTES = 256 * 1024 ** 2
ASSEMBLY_PROCESSING_TIMEOUT = 900
ASSEMBLY_TOTAL_TIMEOUT = 960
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


@functools.lru_cache(maxsize=8)
def _ffmpeg_major(binary):
    """FFmpeg 7 added -/filter_complex <file>; FFmpeg 8 removed -filter_complex_script."""
    try:
        output = subprocess.run([binary, "-hide_banner", "-version"], capture_output=True, text=True,
                                timeout=10, **process_options()).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    match = re.match(r"ffmpeg version n?(\d+)\.", output)
    # Unnumbered git builds ("N-...") are newer than any release without the file syntax.
    return int(match.group(1)) if match else (99 if output.startswith("ffmpeg version") else None)


def filter_graph_file_option(binary, graph_name):
    major = _ffmpeg_major(binary)
    return ["-/filter_complex", graph_name] if major is not None and major >= 7 else ["-filter_complex_script", graph_name]


def manual_frame_filter(edit, width, height):
    """Match VideoPreview: object-fit (cover/contain) at object-position X/Y, then CSS scale about that point.

    Scaling the fitted frame by S around (X%, Y%) equals enlarging it by S and cropping the output
    size at (enlarged - output) * X%, so the default 50/50/1 reproduces the former centered output.
    """
    x, y, zoom = (edit.cropX / 100, edit.cropY / 100, edit.scale) if edit.autoCrop is None else (.5, .5, 1)
    if edit.layout == "full":
        frame = (f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
                 f"pad={width}:{height}:(ow-iw)*{x}:(oh-ih)*{y}:color=black")
    else:
        frame = f"scale={width}:{height}:force_original_aspect_ratio=increase"
    if zoom != 1:
        frame += f",scale=ceil(iw*{zoom}/2)*2:ceil(ih*{zoom}/2)*2"
    if edit.layout != "full" or zoom != 1:
        frame += f",crop={width}:{height}:(iw-ow)*{x}:(ih-oh)*{y}"
    return frame + ",setsar=1"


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
    informationAnalysis: dict | None = None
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
    subtitleHighlightColor: str = Field(default="#ffe18b", pattern=r"^#[0-9a-fA-F]{6}$")
    subtitleWordHighlight: StrictBool = False
    captionVersion: StrictInt | None = Field(default=None, ge=1, le=1)
    captionSegments: list[CaptionSegment] = Field(default_factory=list, max_length=1000)
    autoCrop: AutoCropSelection | None = None


class RenderInput(Input):
    ownerId: UUID
    projectId: UUID
    clipId: str = Field(pattern=r"^[A-Za-z0-9_-]{1,100}$")
    source: Source
    edit: Edit
    cropPlan: CropPlan | None = None

    @property
    def duration(self):
        return Decimal(str(self.edit.endSeconds)) - Decimal(str(self.edit.startSeconds))


class AssemblyClip(Input):
    clipId: str = Field(pattern=r"^[A-Za-z0-9_-]{1,100}$")
    edit: Edit


class AssemblyInput(Input):
    ownerId: UUID
    projectId: UUID
    source: Source
    aspectRatio: str = Field(max_length=10)
    clips: list[AssemblyClip] = Field(min_length=1, max_length=20)

    @property
    def duration(self):
        return sum((Decimal(str(clip.edit.endSeconds)) - Decimal(str(clip.edit.startSeconds))
                    for clip in self.clips), Decimal(0))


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
        manual = (edit.cropX, edit.cropY, edit.scale) != (50, 50, 1)
        if edit.layout not in {"full", "speaker", "material", "split"} or (edit.subtitleVisible and edit.subtitleHighlightKeywords and edit.captionVersion is None):
            fail("UNSUPPORTED_RENDER_EDIT")
        # Manual position/zoom mirrors the editor preview for the two plain layouts only.
        if edit.autoCrop is None and manual and (edit.layout not in {"full", "speaker"}
                                                 or not (0 <= edit.cropX <= 100 and 0 <= edit.cropY <= 100 and 1 <= edit.scale <= 2)):
            fail("UNSUPPORTED_RENDER_EDIT")
        validate_plan(value.cropPlan, value.source, edit)
        if edit.layout in {"material", "split"}:
            if edit.informationAnalysis is None:
                fail("UNSUPPORTED_RENDER_EDIT")
            validate_layout(edit, value.source)
        elif edit.informationAnalysis is not None:
            fail("MEDIA_RENDER_INVALID")
        validate_captions(edit, value.duration)
        validate_caption_totals([edit])
        if edit.subtitleVisible and edit.captionVersion is None:
            validate_srt(edit.subtitleSrt, value.duration)
        return value
    except (ValidationError, ValueError, TypeError, KeyError):
        fail("MEDIA_RENDER_INVALID")


def validate_assembly(body):
    try:
        value = AssemblyInput.model_validate(body)
        if value.aspectRatio not in RATIOS or len({clip.clipId for clip in value.clips}) != len(value.clips):
            fail("MEDIA_RENDER_INVALID")
        for clip in value.clips:
            if clip.edit.autoCrop is not None or clip.edit.layout in {"material", "split"}:
                fail("UNSUPPORTED_RENDER_EDIT")
            validate_request({"ownerId": value.ownerId, "projectId": value.projectId,
                              "source": value.source.model_dump(), "clipId": clip.clipId,
                              "edit": clip.edit.model_dump()})
        validate_caption_totals([clip.edit for clip in value.clips])
        if value.duration > 1200:
            fail("MEDIA_RENDER_INVALID")
        return value
    except (ValidationError, ValueError, TypeError, KeyError):
        fail("MEDIA_RENDER_INVALID")


async def read_body(request):
    if isinstance(request, Request):
        body = bytearray()
        async for block in request.stream():
            if len(body) + len(block) > MAX_JSON_BYTES:
                fail("MEDIA_RENDER_INVALID")
            body.extend(block)
        return json.loads(body)
    # Minimal endpoint test doubles implement json(), not an ASGI body stream.
    return await request.json()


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
    def __init__(self, lock, value, directory=None, deadline=None, cleanup_backlog=None, *, processing_timeout=PROCESSING_TIMEOUT):
        self.lock, self.value = lock, value
        self.cancel = threading.Event()
        self.process = None
        self.deadline = deadline if deadline is not None else time.monotonic() + TOTAL_TIMEOUT
        self.processing_deadline = min(self.deadline, time.monotonic() + processing_timeout)
        self.directory = Path(directory) if directory else Path(tempfile.mkdtemp(prefix="horubak-render-"))
        self.directory.mkdir(parents=True, exist_ok=True)
        self.output = self.directory / "output.mp4"
        self.closed = False
        self.cleanup_backlog = cleanup_backlog
        # Background jobs report encoded output seconds; the synchronous route leaves this off.
        self.on_progress = None
        self.progress_done = 0.0
        self._progress_read = 0.0

    @property
    def aspect_ratio(self):
        return self.value.edit.aspectRatio

    @property
    def source_end(self):
        return self.value.edit.endSeconds

    def check_files(self):
        if self.output.exists() and self.output.stat().st_size > MAX_OUTPUT_BYTES:
            fail("MEDIA_RENDER_TOO_LARGE")
        if isinstance(self.value, RenderInput) and self.value.cropPlan is not None:
            command_file = self.directory / "crop-commands.txt"
            if command_file.exists() and command_file.stat().st_size > MAX_CROP_COMMAND_BYTES:
                fail("MEDIA_RENDER_TOO_LARGE")
        if isinstance(self.value, AssemblyInput):
            observed = sum(path.stat().st_size for path in self.directory.iterdir() if path.is_file())
            if observed > MAX_TEMPORARY_BYTES:
                fail("MEDIA_RENDER_TOO_LARGE")

    def check_processing(self):
        if self.cancel.is_set() or time.monotonic() >= self.processing_deadline:
            fail("MEDIA_RENDER_TIMEOUT")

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
        self.check_files()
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
                    self.check_files()
                    self.report_progress()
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
        self.check_files()
        if capture:
            if capture_path.stat().st_size > CHUNK_BYTES:
                fail("MEDIA_RENDER_FAILED")
            return capture_path.read_bytes()
        return b""

    def report_progress(self, force=False):
        """Read FFmpeg -progress output at most once a second and report the output fraction."""
        if self.on_progress is None or not force and time.monotonic() - self._progress_read < 1:
            return
        self._progress_read = time.monotonic()
        current = 0.0
        try:
            for line in (self.directory / "progress.txt").read_text(encoding="ascii", errors="ignore").splitlines()[-40:]:
                if line.startswith("out_time_us=") and line[12:].strip().isdigit():
                    current = int(line[12:]) / 1e6
        except OSError:
            pass
        total = float(self.value.duration) or 1.0
        self.on_progress(max(0.0, min(.99, (self.progress_done + current) / total)))

    def probe(self, path, *, original=False):
        arguments = [os.getenv("FFPROBE_BINARY", "ffprobe"), "-v", "error", "-max_alloc", "67108864", "-threads", "1"]
        if original:
            arguments += source_options(self.value.source.filename)
        else:
            arguments += ["-protocol_whitelist", "file", "-f", "mov"]
        arguments += ["-show_entries", "format=duration:stream=codec_type,codec_name,width,height,duration,sample_aspect_ratio,r_frame_rate,sample_rate,channels:stream_tags=rotate:stream_side_data_list",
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
                if (width, height) != (self.value.source.width, self.value.source.height) or duration + .1 < self.source_end:
                    fail("SOURCE_CHANGED")
            elif (video["codec_name"] != "h264" or (width, height) != RATIOS[self.aspect_ratio]
                  or abs(duration - float(self.value.duration)) > .2
                  or any(stream["codec_type"] not in {"video", "audio"} or
                         stream["codec_type"] == "audio" and stream["codec_name"] != "aac" for stream in streams)):
                fail("MEDIA_RENDER_FAILED")
            if not original and isinstance(self.value, AssemblyInput):
                audios = [stream for stream in streams if stream["codec_type"] == "audio"]
                if (video.get("r_frame_rate") != "30/1" or len(audios) != int(self.source_has_audio)
                        or any(stream.get("sample_rate") != "48000" or stream.get("channels") != 2 for stream in audios)):
                    fail("MEDIA_RENDER_FAILED")
            return streams
        except (ValueError, KeyError, TypeError, StopIteration):
            fail("MEDIA_RENDER_FAILED")

    def source_store(self):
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
        return store, source

    def prepare_captions(self):
        edits = [clip.edit for clip in self.value.clips] if isinstance(self.value, AssemblyInput) else [self.value.edit]
        contents, size, events = {}, 0, 0
        try:
            for index, edit in enumerate(edits):
                if edit.subtitleVisible and edit.captionVersion == 1:
                    text = build_ass(edit, check=self.check_processing)
                    if edit.layout in {"material", "split"}:
                        text = text.replace("PlayResX: 384", "PlayResX: 1080").replace("PlayResY: 288", "PlayResY: 1920")
                    size += len(text.encode("utf-8"))
                    events += text.count("\nDialogue:")
                    if size > MAX_ASS_BYTES or events > MAX_ASS_EVENTS:
                        raise ValueError("ASS request limit")
                    contents[f"captions-{index:03}.ass"] = text
        except ValueError:
            fail("MEDIA_RENDER_INVALID")
        for name, text in contents.items():
            (self.directory / name).write_text(text, encoding="utf-8")

    def encode_clip(self, edit, url, filename, *, normalized=False, audio=False, index=0):
        width, height = RATIOS[self.aspect_ratio if normalized else edit.aspectRatio]
        filters = "scale=trunc(iw*sar):ih,setsar=1," + manual_frame_filter(edit, width, height)
        information = edit.layout in {"material", "split"}
        crop_plan = self.value.cropPlan if isinstance(self.value, RenderInput) else None
        if crop_plan is not None:
            try:
                (self.directory / "crop-commands.txt").write_text(crop_commands(crop_plan), encoding="ascii")
            except ValueError:
                fail("MEDIA_RENDER_INVALID")
            filters = crop_filter(crop_plan, width, height)
        if information:
            filters = "null"
        caption_filter = ""
        if edit.subtitleVisible:
            if edit.captionVersion == 1:
                name = f"captions-{index:03}.ass"
            else:
                name = "captions.srt"
                (self.directory / name).write_text(edit.subtitleSrt, encoding="utf-8")
            color = "&H00" + edit.subtitleColor[5:7] + edit.subtitleColor[3:5] + edit.subtitleColor[1:3]
            alignment = {"bottom": 2, "center": 5, "top": 8}[edit.subtitlePosition]
            caption_filter = (f"subtitles=filename={name}:force_style='FontName={FONT_NAME},FontSize={edit.subtitleSize},"
                        f"PrimaryColour={color},Bold={-1 if edit.subtitleBold else 0},Alignment={alignment},MarginV=40,{CAPTION_BOX_STYLE}'")
        if caption_filter:
            filters += (";[auto_crop]" if crop_plan is not None else ",") + caption_filter
        if crop_plan is not None:
            filters += "[render_video]" if caption_filter else ";[auto_crop]null[render_video]"
        duration = Decimal(str(edit.endSeconds)) - Decimal(str(edit.startSeconds))
        arguments = [os.getenv("FFMPEG_BINARY", "ffmpeg"), "-nostdin", "-v", "error", "-y", "-max_alloc", "67108864", "-threads", "1", "-filter_threads", "1",
                     *source_options(self.value.source.filename), *(["-noaccurate_seek"] if crop_plan is not None else []),
                     "-ss", str(edit.startSeconds), "-i", url]
        audio_map = "[normalized_audio]" if normalized and audio else "0:a:0?"
        video_map = "[render_video]" if crop_plan is not None else "[information_output]" if information else "0:v:0"
        arguments += ["-t", str(duration), "-map", video_map, "-map", audio_map, "-sn", "-dn"]
        if normalized:
            filters += ",fps=30,setpts=PTS-STARTPTS"
            if audio:
                # A stream may exist in the original but have no samples after
                # this seek. A finite silent clock keeps EOF/tails renderable;
                # normalize=0 preserves the source signal's amplitude.
                arguments += ["-filter_complex", f"anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={duration}[silence];"
                              "[0:a:0]aresample=48000:async=1:first_pts=0,asetpts=PTS-STARTPTS[source_audio];"
                              "[silence][source_audio]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[normalized_audio]",
                              "-ar", "48000", "-ac", "2"]
        if information:
            # A bounded 120-cell graph can exceed Windows' command-line limit.
            # This server-generated file stays in the session's cleaned directory.
            graph_name = f"information-{index:03}.ffgraph"
            (self.directory / graph_name).write_text(layout_graph(edit, width, height) + ";[information_video]" + filters + "[information_output]", encoding="utf-8")
            arguments += ["-filter_complex_threads", "1", *filter_graph_file_option(arguments[0], graph_name)]
        elif crop_plan is not None:
            arguments += ["-filter_complex_threads", "1", "-filter_complex", filters,
                          "-r", "30", "-fps_mode", "cfr", "-af", "atrim=start=0,aresample=async=1:first_pts=0"]
        else:
            arguments += ["-vf", filters]
        if crop_plan is None:
            # 화면이 소리보다 늦게 시작하는 원본(예: video start_time 0.25초)을 0초부터 자르면 화면 길이가 모자라
            # 출력 검사(±0.2초)에 걸린다. cfr은 원본 프레임 수를 유지한 채 빈 앞부분을 첫 프레임으로 채운다.
            arguments += ["-fps_mode", "cfr"]
        if self.on_progress is not None:
            (self.directory / "progress.txt").unlink(missing_ok=True)
            arguments += ["-progress", "progress.txt"]
        arguments += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-threads", "1", "-pix_fmt", "yuv420p",
                      "-c:a", "aac", "-movflags", "+faststart", "-fs", str(MAX_OUTPUT_BYTES + 1), filename]
        self.run(arguments)
        self.progress_done += float(duration)

    def encode(self):
        self.prepare_captions()
        store, source = self.source_store()
        with store.source_url(source) as (url, _):
            streams = self.probe(url, original=True)
            self.encode_clip(self.value.edit, url, "output.mp4")
        if not self.output.is_file() or not self.output.stat().st_size:
            fail("MEDIA_RENDER_FAILED")
        output_streams = self.probe(self.output)
        if any(stream["codec_type"] == "audio" for stream in streams) != any(stream["codec_type"] == "audio" for stream in output_streams):
            fail("MEDIA_RENDER_FAILED")


class AssemblySession(RenderSession):
    def __init__(self, *args, **kwargs):
        self.source_has_audio = False
        if kwargs.get("deadline") is None:
            kwargs["deadline"] = time.monotonic() + ASSEMBLY_TOTAL_TIMEOUT
        super().__init__(*args, processing_timeout=ASSEMBLY_PROCESSING_TIMEOUT, **kwargs)

    @property
    def aspect_ratio(self):
        return self.value.aspectRatio

    @property
    def source_end(self):
        return max(clip.edit.endSeconds for clip in self.value.clips)

    def encode(self):
        self.prepare_captions()
        store, source = self.source_store()
        with store.source_url(source) as (url, _):
            streams = self.probe(url, original=True)
            self.source_has_audio = any(stream["codec_type"] == "audio" for stream in streams)
            files = []
            for index, clip in enumerate(self.value.clips):
                filename = f"segment-{index:03}.mp4"
                self.encode_clip(clip.edit, url, filename, normalized=True, audio=self.source_has_audio, index=index)
                files.append(filename)
            (self.directory / "concat.txt").write_text("".join(f"file '{name}'\n" for name in files), encoding="ascii")
            self.run([os.getenv("FFMPEG_BINARY", "ffmpeg"), "-nostdin", "-v", "error", "-y", "-max_alloc", "67108864",
                      "-f", "concat", "-safe", "1", "-protocol_whitelist", "file", "-i", "concat.txt",
                      "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart",
                      "-fs", str(MAX_OUTPUT_BYTES + 1), "output.mp4"])
        if not self.output.is_file() or not self.output.stat().st_size:
            fail("MEDIA_RENDER_FAILED")
        output_streams = self.probe(self.output)
        if any(stream["codec_type"] == "audio" for stream in output_streams) != self.source_has_audio:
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


def render_jobs_available():
    """Background jobs need durable storage for state and the finished MP4."""
    driver = os.getenv("TRACKING_STORAGE_DRIVER", "")
    return (driver == "local" and bool(os.getenv("TRACKING_LOCAL_DIRECTORY"))
            or driver == "gcs" and bool(os.getenv("TRACKING_GCS_BUCKET")))


def create_media_router(analysis_lock):
    router = APIRouter(prefix="/api/media")
    cleanup_backlog = []

    @router.get("/config")
    def config():
        return {"protocol": "mp4-v1", "enabled": os.getenv("MEDIA_RENDER_ENABLED") == "1", "mode": "cloud",
                "maxClipSeconds": 60, "maxOutputBytes": MAX_OUTPUT_BYTES,
                "processingTimeoutSeconds": PROCESSING_TIMEOUT, "totalTimeoutSeconds": TOTAL_TIMEOUT,
                "layouts": ["full", "speaker"], "wordHighlightVersion": 1, "autoCropVersion": 1, "informationLayoutVersion": 1,
                "manualCropVersion": 1,
                **({"renderJobVersion": 1} if render_jobs_available() else {}),
                "assembly": {"version": 1, "maxClips": 20, "maxSeconds": 1200,
                             "maxOutputBytes": MAX_OUTPUT_BYTES, "maxTemporaryBytes": MAX_TEMPORARY_BYTES,
                             "processingTimeoutSeconds": ASSEMBLY_PROCESSING_TIMEOUT,
                             "totalTimeoutSeconds": ASSEMBLY_TOTAL_TIMEOUT}}

    @router.post("/render")
    async def render(request: Request):
        return await render_request(request, assembly=False)

    @router.post("/render-assembly")
    async def render_assembly(request: Request):
        return await render_request(request, assembly=True)

    async def render_request(request, *, assembly):
        deadline = time.monotonic() + (ASSEMBLY_TOTAL_TIMEOUT if assembly else TOTAL_TIMEOUT)
        if os.getenv("MEDIA_RENDER_ENABLED") != "1":
            fail("MEDIA_RENDER_NOT_CONFIGURED")
        try:
            body = await asyncio.wait_for(read_body(request), timeout=max(.001, deadline - time.monotonic()))
            value = validate_assembly(body) if assembly else validate_request(body)
        except TimeoutError:
            fail("MEDIA_RENDER_TIMEOUT")
        except (ValueError, UnicodeError):
            fail("MEDIA_RENDER_INVALID")
        if not analysis_lock.acquire(blocking=False):
            fail("MEDIA_RENDER_BUSY")
        try:
            retry_cleanup(cleanup_backlog)
            session_type = AssemblySession if assembly else RenderSession
            session = session_type(analysis_lock, value, deadline=deadline, cleanup_backlog=cleanup_backlog)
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
