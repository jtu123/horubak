"""SFR-014 bounded, server-generated display-coordinate crop plans.

Frame n describes source startSeconds+n/30. FFmpeg normalizes display pixels
before applying that rectangle. Commands contain numeric values only and live
in one bounded temporary file, avoiding platform command-line length limits.
"""
from decimal import Decimal, ROUND_CEILING
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt

MAX_CROP_FRAMES = 1800
MAX_CROP_COMMAND_BYTES = 256 * 1024
# Browser rVFC timestamps are rounded to microseconds. This 3.33 microsecond
# clock tolerance retains exact 30fps grid samples across that representation.
FRAME_EPSILON = 0.0001


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class AutoCropSelection(Input):
    version: StrictInt = Field(ge=1, le=1)
    jobId: UUID


class CropFrame(Input):
    x: float = Field(ge=0, le=1, strict=True)
    y: float = Field(ge=0, le=1, strict=True)
    width: float = Field(gt=0, le=1, strict=True)
    height: float = Field(gt=0, le=1, strict=True)
    mode: Literal["crop", "full"]
    reason: Literal["missing_subject", "unfittable", "gap"] | None = None


class CropPlan(Input):
    version: StrictInt = Field(ge=1, le=1)
    sourceWidth: StrictInt = Field(gt=0, le=4096)
    sourceHeight: StrictInt = Field(gt=0, le=4096)
    startSeconds: float = Field(ge=0, le=36000, strict=True)
    endSeconds: float = Field(gt=0, le=36000, strict=True)
    fps: StrictInt = Field(ge=30, le=30)
    frames: list[CropFrame] = Field(min_length=1, max_length=MAX_CROP_FRAMES)


def pixel(value, size):
    """Same nonnegative half-up, even-pixel grid used by the plan generator."""
    return int(value * size / 2 + .5) * 2


def crop_size(width, height):
    """Largest even pixel rectangle inside the displayed source at 9:16."""
    return (min(width // 2 * 2, int(height * 9 / 16) // 2 * 2),
            min(height // 2 * 2, int(width * 16 / 9) // 2 * 2))


def validate_plan(plan, source, edit):
    if plan is None or edit.autoCrop is None:
        if plan is not None or edit.autoCrop is not None:
            raise ValueError("automatic mode requires its trusted crop plan")
        return
    duration = Decimal(str(edit.endSeconds)) - Decimal(str(edit.startSeconds))
    count = int((duration * 30).to_integral_value(rounding=ROUND_CEILING))
    if (edit.aspectRatio != "9:16" or edit.layout not in {"speaker", "full"}
            or (plan.sourceWidth, plan.sourceHeight) != (source.width, source.height)
            or (plan.startSeconds, plan.endSeconds) != (edit.startSeconds, edit.endSeconds)
            or len(plan.frames) != count):
        raise ValueError("crop plan does not match the saved clip or source")
    width, height = source.width, source.height
    cw, ch = crop_size(width, height)
    if min(cw, ch) < 2:
        raise ValueError("source has no supported crop rectangle")
    for frame in plan.frames:
        if frame.mode == "full":
            if (frame.x, frame.y, frame.width, frame.height) != (0, 0, 1, 1):
                raise ValueError("full frame must describe the full source")
            continue
        values = (frame.x * width, frame.y * height,
                  frame.width * width, frame.height * height)
        expected = (pixel(frame.x, width), pixel(frame.y, height), cw, ch)
        if (any(abs(a - b) > .000001 for a, b in zip(values, expected))
                or expected[0] + cw > width or expected[1] + ch > height):
            raise ValueError("crop rectangle must be bounded on the even pixel grid")


def crop_commands(plan):
    width, height = plan.sourceWidth, plan.sourceHeight
    # Match ceil(native presentation time * 30): sample n activates just
    # after sample n-1. Exact grid times retain their own sample; source cuts
    # can lead by at most one output frame instead of lagging a low-FPS frame.
    lines, previous = [], None
    for index, frame in enumerate(plan.frames):
        state = (frame.mode, pixel(frame.x, width), pixel(frame.y, height))
        if state == previous:
            continue
        timestamp = (index - 1 + FRAME_EPSILON) / 30 if index else 0
        commands = []
        if frame.mode == "crop":
            commands += [f"crop@auto x {state[1]}", f"crop@auto y {state[2]}"]
        if previous is None or frame.mode != previous[0]:
            commands.append(f"overlay@fallback enable {int(frame.mode == 'full')}")
        lines.append(f"{timestamp:.12f} " + ", ".join(commands) + ";\n")
        previous = state
    content = "".join(lines)
    if len(content.encode("ascii")) > MAX_CROP_COMMAND_BYTES:
        raise ValueError("crop commands exceed the temporary byte bound")
    return content


def crop_filter(plan, width, height, filename="crop-commands.txt"):
    # filename is an internal, fixed basename, never a client-supplied path.
    if filename != "crop-commands.txt":
        raise ValueError("unexpected command basename")
    cw, ch = crop_size(plan.sourceWidth, plan.sourceHeight)
    first = next((frame for frame in plan.frames if frame.mode == "crop"), None)
    x = pixel(first.x, plan.sourceWidth) if first else 0
    y = pixel(first.y, plan.sourceHeight) if first else 0
    full = int(plan.frames[0].mode == "full")
    return (f"[0:v]scale={plan.sourceWidth}:{plan.sourceHeight},setsar=1,"
            f"sendcmd=f={filename},split[crop_source][full_source];"
            f"[crop_source]crop@auto=w={cw}:h={ch}:x={x}:y={y}:exact=1,"
            f"scale={width}:{height},setsar=1[cropped];"
            f"[full_source]scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[full_frame];"
            f"[cropped][full_frame]overlay@fallback=0:0:enable={full}:shortest=1[native_crop];"
            "[native_crop]fps=fps=30:start_time=0:round=up,setpts=PTS-STARTPTS[auto_crop]")
