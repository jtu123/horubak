"""Small timed evidence packs; never spool an entire source or transcript."""
import hashlib
from decimal import Decimal, InvalidOperation
from fractions import Fraction
import json
import math
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from full_stt_media import extract_audio, probe_audio, wait_process
from full_tracking_engine_process import process_options
from full_tracking_engine_media import scaled_dimensions
from full_tracking_job import digest
from media_time import native_time
from recommendation_config import TRACK_EVIDENCE_LIMIT
from recommendation_range import SELECTED_MEDIA_VERSION, analysis_bounds, context_bounds, excerpt_bounds
from tracking_worker import TrackingFailure, trusted_loopback_source

def prepare_selected_audio(store, source, heartbeat):
    with store.source_url(source) as (url, _):
        try:
            return probe_audio(url, source['duration'], heartbeat, 'container')
        except TrackingFailure as error:
            if error.code != 'NO_AUDIO':
                raise
            return None


def speech_clock_offset(metadata):
    if metadata is None:
        return None
    try:
        offset = Decimal(str(metadata['videoOrigin'])) - Decimal(str(metadata['origin']))
        if not offset.is_finite():
            raise ValueError('Invalid audio clock offset')
        return float(offset)
    except (KeyError, ValueError, TypeError) as error:
        raise TrackingFailure('UNSUPPORTED_TIMELINE', '전사 근거의 원본 시각을 확인하지 못했습니다.') from error


def _audio_metadata(url, source, config, heartbeat):
    if _uses_container_clock(config):
        if '_selectedAudioMetadata' in config:
            return config['_selectedAudioMetadata']
        return probe_audio(url, source['duration'], heartbeat, 'container')
    return probe_audio(url, source['duration'], heartbeat)


def _uses_container_clock(config):
    return (config.get('analysisRange') is not None
            or config.get('coverage', {}).get('mediaClockVersion') == SELECTED_MEDIA_VERSION)


def _wait_frame_process(process, deadline, heartbeat, outputs):
    def guard():
        heartbeat()
        # Inspect length without touching the native writer's shared cursor.
        if any(os.fstat(stream.fileno()).st_size > maximum for stream, maximum in outputs):
            raise TrackingFailure('RESULT_LIMIT', '추천 화면 추출이 크기 한도를 초과했습니다.')
    try:
        wait_process(process, max(.001, deadline - time.monotonic()), guard)
    except TrackingFailure as error:
        if error.code == 'STT_TIMEOUT':
            raise TrackingFailure('TIMEOUT', '추천 화면 추출 시간이 초과됐습니다.') from error
        if error.code == 'INVALID_AUDIO':
            raise TrackingFailure('INVALID_VIDEO', '추천할 원본 화면을 읽지 못했습니다.') from error
        raise


def _read_recommendation_frame(url, target, origin, width, height, source_options, deadline, heartbeat):
    import numpy as np
    frame_bytes = width * height * 3
    with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as details:
        command = [os.getenv('FFMPEG_BINARY', 'ffmpeg'), '-nostdin', '-v', 'info', '-nostats',
                   '-max_alloc', '67108864', '-threads', '1', *source_options, '-copyts', '-ss', native_time(target),
                   '-i', url, '-map', '0:v:0', '-an', '-sn', '-dn',
                   '-vf', f'scale={width}:{height},setsar=1,showinfo', '-frames:v', '1',
                   '-fps_mode', 'passthrough', '-pix_fmt', 'bgr24', '-threads', '1', '-f', 'rawvideo', 'pipe:1']
        try:
            process = subprocess.Popen(command, stdout=output, stderr=details, **process_options())
        except FileNotFoundError as error:
            raise TrackingFailure('TOOLS_UNAVAILABLE', '추천 화면 추출 도구가 준비되지 않았습니다.') from error
        _wait_frame_process(process, deadline, heartbeat, [(output, frame_bytes), (details, 65536)])
        output.seek(0)
        payload = output.read(frame_bytes + 1)
        details.seek(0)
        diagnostic = details.read(65537).decode('utf-8', errors='replace')
    time_base = re.search(r'config in time_base:\s*(\d+)/(\d+)', diagnostic)
    first_frame = re.search(r'\bn:\s*0\s+pts:\s*(-?\d+)([^\r\n]*)', diagnostic)
    if not payload and not first_frame:
        return None
    if len(payload) != frame_bytes or not time_base or not first_frame or int(time_base[2]) == 0:
        raise TrackingFailure('INCOMPLETE_VIDEO', '원본 화면과 시각을 함께 확인하지 못했습니다.')
    unit = int(time_base[1]) / int(time_base[2])
    stamp = round(int(first_frame[1]) * unit - origin, 9)
    # FFmpeg 5.1 showinfo has no duration; keep a point observation until a
    # needed EOF lookup can prove this final frame's actual display interval.
    duration = re.search(r'\bduration:\s*(-?\d+)', first_frame[2])
    ticks = int(duration[1]) if duration else 0
    length = ticks * unit if ticks > 0 else .001
    if ticks < 0 or not math.isfinite(stamp) or not math.isfinite(length) or length <= 0:
        raise TrackingFailure('UNSUPPORTED_TIMELINE', '추천 화면의 원본 표시 구간을 확인하지 못했습니다.')
    return stamp, round(stamp + length, 9), np.frombuffer(payload, np.uint8).reshape(height, width, 3)


def _covering_video_packet(url, target, origin, source_options, deadline, heartbeat):
    """Return None only for valid packet metadata without a covering interval."""
    with tempfile.TemporaryFile() as output:
        command = [os.getenv('FFPROBE_BINARY', 'ffprobe'), '-v', 'error', '-max_alloc', '67108864', *source_options,
                   '-select_streams', 'v:0', '-read_intervals', native_time(target + origin) + '%+#4096',
                   '-show_entries', 'stream=time_base:packet=pts,duration', '-of', 'compact=p=1', url]
        try:
            process = subprocess.Popen(command, stdout=output, stderr=subprocess.DEVNULL, **process_options())
        except FileNotFoundError as error:
            raise TrackingFailure('TOOLS_UNAVAILABLE', '추천 화면의 표시 구간 확인 도구가 준비되지 않았습니다.') from error
        _wait_frame_process(process, min(deadline, time.monotonic() + 30), heartbeat, [(output, 131072)])
        output.seek(0)
        payload = output.read(131073)
    if len(payload) > 131072:
        raise TrackingFailure('RESULT_LIMIT', '추천 화면의 표시 정보가 크기 한도를 초과했습니다.')
    packets, unit = [], None
    for row in payload.decode('utf-8', errors='replace').splitlines():
        fields = row.split('|')
        values = dict(value.split('=', 1) for value in fields[1:] if '=' in value)
        if fields[0] == 'packet':
            packets.append(values)
        elif fields[0] == 'stream':
            match = re.fullmatch(r'(\d+)/(\d+)', values.get('time_base', ''))
            if match and int(match[1]) and int(match[2]):
                unit = int(match[1]) / int(match[2])
    if len(packets) > 4096:
        raise TrackingFailure('RESULT_LIMIT', '추천 화면의 표시 정보가 개수 한도를 초과했습니다.')
    candidates = []
    valid_period, invalid_period = False, False
    if unit is not None:
        for packet in packets:
            try:
                stamp = round(int(packet['pts']) * unit - origin, 9)
                length = int(packet['duration']) * unit
            except (ValueError, KeyError):
                invalid_period = True
                continue
            if not math.isfinite(stamp) or not math.isfinite(length) or length <= 0:
                invalid_period = True
                continue
            valid_period = True
            if 0 <= stamp <= target < stamp + length:
                candidates.append((stamp, round(stamp + length, 9)))
    if candidates:
        # Demux packet order can differ from presentation order for B-frames.
        return max(candidates)
    if valid_period and not invalid_period:
        return None
    raise TrackingFailure('INCOMPLETE_VIDEO', '원본 화면의 유효한 표시 구간을 확인하지 못했습니다.')


def iter_recommendation_frames(url, start, end, metadata, samples, heartbeat):
    """Keep selected input PTS; an fps output grid is not an evidence timestamp."""
    trusted_loopback_source(url)
    if not isinstance(samples, int) or isinstance(samples, bool) or not 1 <= samples <= 12:
        raise ValueError('Unbounded recommendation samples')
    if not 0 <= start < end <= metadata['duration'] or end - start > 420.001:
        raise ValueError('Unbounded recommendation frame range')
    width, height = scaled_dimensions(metadata)
    timeout = float(os.getenv('TRACKING_CHUNK_TIMEOUT_SECONDS', '180'))
    if not math.isfinite(timeout) or not 5 <= timeout <= 600:
        raise TrackingFailure('CONFIG_INVALID', '추천 화면 처리 제한 설정을 확인해 주세요.')
    deadline = time.monotonic() + timeout
    source_options = ['-protocol_whitelist', 'http,tcp', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0']
    with tempfile.TemporaryFile() as output:
        command = [os.getenv('FFPROBE_BINARY', 'ffprobe'), '-v', 'error', '-max_alloc', '67108864', *source_options,
                   '-show_entries', 'format=start_time', '-of', 'json', url]
        try:
            process = subprocess.Popen(command, stdout=output, stderr=subprocess.DEVNULL, **process_options())
        except FileNotFoundError as error:
            raise TrackingFailure('TOOLS_UNAVAILABLE', '추천 화면의 원본 시각 확인 도구가 준비되지 않았습니다.') from error
        _wait_frame_process(process, min(deadline, time.monotonic() + 30), heartbeat, [(output, 32768)])
        output.seek(0)
        try:
            origin = json.loads(output.read())['format'].get('start_time', '0')
            origin = 0. if origin in ('', 'N/A', None) else float(origin)
            if not math.isfinite(origin):
                raise ValueError('Non-finite media origin')
        except (ValueError, KeyError, TypeError) as error:
            raise TrackingFailure('UNSUPPORTED_TIMELINE', '추천 화면의 원본 시작 시각을 확인하지 못했습니다.') from error
    seen, pending = set(), None
    for index in range(samples):
        heartbeat()
        target = start + (end - start) * index / samples
        if pending and pending[0] <= target < pending[1]:
            continue
        selected = _read_recommendation_frame(url, target, origin, width, height, source_options, deadline, heartbeat)
        if selected is None or selected[0] >= end:
            covering = _covering_video_packet(url, target, origin, source_options, deadline, heartbeat)
            if covering is None:
                # A healthy future frame ends this window's samples. Keep the
                # already observed frames without inventing a display period.
                if selected is not None and selected[0] >= end and pending is not None:
                    break
                raise TrackingFailure('INCOMPLETE_VIDEO', '원본 화면의 유효한 표시 구간을 확인하지 못했습니다.')
            stamp, display_end = covering
            if pending and abs(pending[0] - stamp) < .000001:
                selected = pending[0], display_end, pending[2]
            else:
                selected = _read_recommendation_frame(url, max(0., stamp - .000001), origin, width, height,
                                                      source_options, deadline, heartbeat)
                if selected is None or abs(selected[0] - stamp) >= .000001:
                    raise TrackingFailure('INCOMPLETE_VIDEO', '원본 화면과 표시 구간이 일치하지 않습니다.')
                selected = selected[0], display_end, selected[2]
        stamp, display_end, frame = selected
        display_end = min(metadata['duration'], display_end)
        if not 0 <= stamp < end or display_end <= start or stamp in seen:
            continue
        if pending and pending[0] != stamp:
            seen.add(pending[0])
            yield pending
        pending = stamp, max(display_end, pending[1]) if pending and pending[0] == stamp else display_end, frame
    if pending:
        yield pending


def _video_pts_bounds(url, start, end, heartbeat):
    """Convert decimal container-relative bounds to exact native PTS integers."""
    trusted_loopback_source(url)
    with tempfile.TemporaryFile() as output:
        command = [os.getenv('FFPROBE_BINARY', 'ffprobe'), '-v', 'error', '-max_alloc', '67108864',
                   '-protocol_whitelist', 'http,tcp', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
                   '-select_streams', 'v:0', '-show_entries', 'format=start_time:stream=time_base', '-of', 'json', url]
        try:
            process = subprocess.Popen(command, stdout=output, stderr=subprocess.DEVNULL, **process_options())
        except FileNotFoundError as error:
            raise TrackingFailure('TOOLS_UNAVAILABLE', '추천 영상의 원본 시각 확인 도구가 준비되지 않았습니다.') from error
        _wait_frame_process(process, time.monotonic() + 30, heartbeat, [(output, 32768)])
        output.seek(0)
        try:
            metadata = json.loads(output.read(32769))
            origin = Decimal(str(metadata['format']['start_time']))
            unit = re.fullmatch(r'([1-9]\d{0,9})/([1-9]\d{0,9})', metadata['streams'][0]['time_base'])
            if not origin.is_finite() or not unit or max(int(unit[1]), int(unit[2])) > 2147483647:
                raise ValueError('Invalid native video clock')
            time_base = Fraction(int(unit[1]), int(unit[2]))
            # Fraction preserves every digit of Decimal input, including a tiny
            # offset that Decimal context rounding or a double could collapse.
            first = math.ceil((Fraction(origin) + Fraction(Decimal(str(start)))) / time_base)
            last = math.ceil((Fraction(origin) + Fraction(Decimal(str(end)))) / time_base)
            if not -(2 ** 63) <= first <= last < 2 ** 63:
                raise ValueError('Native video boundary exceeds int64')
        except (ValueError, InvalidOperation, KeyError, IndexError, TypeError) as error:
            raise TrackingFailure('UNSUPPORTED_TIMELINE', '추천 영상의 원본 시각을 확인하지 못했습니다.') from error
    return origin, first, last


def extract_video(url, source, start, end, heartbeat):
    """A 20-second silent motion excerpt, never a whole-source transcode."""
    if not 0 <= start < end <= source['duration'] or end - start > 20.001:
        raise ValueError('Unbounded recommendation video excerpt')
    factor = min(1., 640 / source['width'], 640 / source['height'])
    width = max(2, int(source['width'] * factor) // 2 * 2)
    height = max(2, int(source['height'] * factor) // 2 * 2)
    length = Decimal(str(end)) - Decimal(str(start))
    end_frame = int(length * 8)
    origin, first_pts, end_pts = _video_pts_bounds(url, start, end, heartbeat)
    # Trim exact source PTS before fps can move an excluded frame backwards.
    filters = (f'trim=start_pts={first_pts}:end_pts={end_pts},'
               f'setpts=PTS-({native_time(origin)})/TB-({native_time(start)})/TB,fps=8:round=down:eof_action=pass,'
               f'trim=end_pts={end_frame},scale={width}:{height},setsar=1')
    # Bound demuxing even after select stops emitting, allowing reorder lookahead.
    read_length = length + 2
    with tempfile.TemporaryDirectory(prefix='horubak-rec-video-') as temporary:
        path = Path(temporary) / 'evidence.mp4'
        command = [os.getenv('FFMPEG_BINARY', 'ffmpeg'), '-nostdin', '-v', 'error', '-y', '-max_alloc', '67108864',
                   '-threads', '1', '-protocol_whitelist', 'http,tcp', '-f', 'mov', '-enable_drefs', '0',
                   '-use_absolute_path', '0', '-copyts', '-ss', native_time(start),
                   '-t', native_time(read_length), '-i', url, '-t', native_time(length),
                   '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', filters,
                   '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '1', '-b:v', '600k', '-maxrate', '600k',
                   '-bufsize', '1200k', '-fs', str(4 * 1024 * 1024), '-movflags', '+faststart', str(path)]
        try:
            process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **process_options())
        except FileNotFoundError as error:
            raise TrackingFailure('TOOLS_UNAVAILABLE', '추천 영상 발췌 도구가 준비되지 않았습니다.') from error
        wait_process(process, 120, heartbeat)
        if not 0 < path.stat().st_size < 4 * 1024 * 1024:
            raise TrackingFailure('RESULT_LIMIT', '추천 영상 발췌가 크기 한도를 초과했습니다.')
        return path.read_bytes()


def collect_media(store, source, start, end, config, heartbeat):
    import cv2
    samples = config['framesPerWindow']
    selected = config.get('analysisRange')
    left, right = context_bounds(source, start, end, selected)
    parts, evidence, observations = [], [], []
    audio_metadata = None
    with store.source_url(source) as (url, _):
        frames = iter_recommendation_frames(url, left, right, source, samples, heartbeat)
        try:
            for stamp, display_end, frame in frames:
                heartbeat()
                if selected is not None:
                    stamp, display_end = max(left, stamp), min(right, display_end)
                    if stamp >= display_end:
                        continue
                ok, image = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY, 65])
                if not ok or image.nbytes > 256 * 1024:
                    raise TrackingFailure('RESULT_LIMIT', '추천 프레임이 처리 한도를 초과했습니다.')
                payload = image.tobytes()
                identity = 'frame-' + digest({'time': stamp, 'sha': hashlib.sha256(payload).hexdigest()})[:24]
                evidence.append({'id': identity, 'kind': 'scene', 'start': stamp, 'end': min(right, display_end),
                                 'description': f'원본 {stamp:.3f}초 프레임의 확인된 표시 구간 {stamp:.3f}~{display_end:.3f}초'})
                observations.append({'id': identity, 'kind': 'scene', 'start': stamp, 'end': min(right, display_end)})
                parts.append({'id': identity, 'mimeType': 'image/jpeg', 'data': payload})
        finally:
            frames.close()
        if not parts:
            raise TrackingFailure('NO_VISUAL_EVIDENCE', '추천할 원본 화면을 읽지 못했습니다.')
        excerpt_start, excerpt_end = excerpt_bounds(source, start, end, 20, selected)
        if 'video' in config['capabilities']:
            payload = extract_video(url, source, excerpt_start, excerpt_end, heartbeat)
            identity = 'video-' + digest({'source': source, 'start': excerpt_start, 'end': excerpt_end,
                                          'sha256': hashlib.sha256(payload).hexdigest()})[:24]
            evidence.append({'id': identity, 'kind': 'scene', 'start': excerpt_start, 'end': excerpt_end,
                             'description': '원본의 실제 무음 연속 영상 발췌. 이 구간 밖의 동작은 관측하지 않았습니다.'})
            observations.append({'id': identity, 'kind': 'scene', 'start': excerpt_start, 'end': excerpt_end})
            parts.append({'id': identity, 'mimeType': 'video/mp4', 'data': payload})
        audio_enabled = 'audio' in config['capabilities'] and bool({'speech', 'music'}.intersection(config.get('selectedSignals', ['speech', 'visual'])))
        if audio_enabled or selected is not None and config.get('_needsSpeechClock'):
            try:
                audio_metadata = _audio_metadata(url, source, config, heartbeat)
                if audio_metadata is None or not audio_enabled:
                    return {'parts': parts, 'evidence': evidence, 'observations': observations,
                            '_audioTimeline': audio_metadata}
                audio_start, audio_end = excerpt_bounds(source, start, end, config['audioSeconds'], selected)
                with tempfile.TemporaryDirectory(prefix='horubak-rec-') as temporary:
                    path = Path(temporary) / 'evidence.wav'
                    extract_audio(url, audio_metadata, audio_start, audio_end, path, heartbeat)
                    payload = path.read_bytes()
                if len(payload) > 1024 * 1024:
                    raise TrackingFailure('RESULT_LIMIT', '추천 오디오가 처리 한도를 초과했습니다.')
                identity = 'audio-' + digest({'source': source, 'start': audio_start, 'end': audio_end,
                                              'sha256': hashlib.sha256(payload).hexdigest()})[:24]
                evidence.append({'id': identity, 'kind': 'sound', 'start': audio_start, 'end': audio_end,
                                 'description': '원본의 실제 오디오 발췌. 이 구간 밖의 소리를 관측한 것은 아닙니다.'})
                observations.append({'id': identity, 'kind': 'sound', 'start': audio_start, 'end': audio_end})
                parts.append({'id': identity, 'mimeType': 'audio/wav', 'data': payload})
            except TrackingFailure as error:
                if error.code != 'NO_AUDIO':
                    raise
    result = {'parts': parts, 'evidence': evidence, 'observations': observations}
    if selected is not None:
        result['_audioTimeline'] = audio_metadata
    return result


def collect_event_media(store, source, ranges, config, heartbeat):
    """Observe every supplied interval directly, without a central-window sample."""
    lower, upper = analysis_bounds(source, {'analysisRange': config['analysisRange']} if config.get('analysisRange') is not None else {})
    if not 1 <= len(ranges) <= 2 or any(not lower <= left < right <= upper or right - left > 20.001
                                      for left, right in ranges):
        raise ValueError('Unbounded continuous recommendation media')
    parts, evidence, observations = [], [], []
    with store.source_url(source) as (url, _):
        audio_metadata = None
        audio_enabled = 'audio' in config['capabilities'] and bool({'speech', 'music'}.intersection(config.get('selectedSignals', [])))
        if audio_enabled:
            try:
                audio_metadata = _audio_metadata(url, source, config, heartbeat)
            except TrackingFailure as error:
                if error.code != 'NO_AUDIO':
                    raise
        for left, right in ranges:
            heartbeat()
            payload = extract_video(url, source, left, right, heartbeat)
            identity = 'video-' + digest({'source': source, 'start': left, 'end': right,
                                          'sha256': hashlib.sha256(payload).hexdigest()})[:24]
            evidence.append({'id': identity, 'kind': 'scene', 'start': left, 'end': right,
                             'description': '원본 시각에 고정된 실제 무음 연속 영상 발췌입니다.'})
            observations.append({'id': identity, 'kind': 'scene', 'start': left, 'end': right})
            parts.append({'id': identity, 'mimeType': 'video/mp4', 'data': payload})
            if audio_metadata is not None:
                with tempfile.TemporaryDirectory(prefix='horubak-event-audio-') as temporary:
                    path = Path(temporary) / 'evidence.wav'
                    extract_audio(url, audio_metadata, left, right, path, heartbeat)
                    payload = path.read_bytes()
                if len(payload) > 1024 * 1024:
                    raise TrackingFailure('RESULT_LIMIT', '추천 오디오가 처리 한도를 초과했습니다.')
                identity = 'audio-' + digest({'source': source, 'start': left, 'end': right,
                                              'sha256': hashlib.sha256(payload).hexdigest()})[:24]
                evidence.append({'id': identity, 'kind': 'sound', 'start': left, 'end': right,
                                 'description': '원본 시각에 고정된 실제 오디오 발췌입니다.'})
                observations.append({'id': identity, 'kind': 'sound', 'start': left, 'end': right})
                parts.append({'id': identity, 'mimeType': 'audio/wav', 'data': payload})
    if sum(len(part['data']) for part in parts) > 8 * 1024 * 1024:
        raise TrackingFailure('RESULT_LIMIT', '연속 장면 근거가 요청 크기 상한을 초과했습니다.')
    result = {'parts': parts, 'evidence': evidence, 'observations': observations}
    if _uses_container_clock(config):
        result['_audioTimeline'] = config.get('_selectedAudioMetadata', audio_metadata)
    return result


def dependency_evidence(store, source, reference, kind, start, end, analysis_range=None, *, context_seconds=60, speech_offset=0):
    if reference is None:
        return []
    import full_stt_job
    import full_tracking_job
    module = full_stt_job if kind == 'speech' else full_tracking_job
    status = module.job_status(store, reference['jobId'])
    plan = module.plan_for(store, reference['jobId'])
    if (status['state'] != 'completed' or status['sourceSha256'] != reference['sourceSha256']
            or plan['source'] != source):
        raise TrackingFailure('DEPENDENCY_CHANGED', '같은 원본의 완료된 전사·추적 결과가 필요합니다.')
    chunk = module.CHUNK_SECONDS
    lower, upper = analysis_bounds(source, {'analysisRange': analysis_range} if analysis_range is not None else {})
    if not lower <= start < end <= upper:
        raise ValueError('Dependency request exceeds the analysis range')
    left, right = max(lower, start - context_seconds), min(upper, end + context_seconds)
    read_left = max(0., left - .5) if kind != 'speech' and context_seconds == 0 else left
    read_right = right
    offset = Decimal(0)
    if kind == 'speech' and analysis_range is not None:
        if speech_offset is None:
            raise TrackingFailure('DEPENDENCY_CHANGED', '선택 구간 전사의 오디오 시각을 확인하지 못했습니다.')
        offset = Decimal(str(speech_offset))
        read_left = max(0., float(Decimal(str(left)) - offset))
        read_right = min(source['duration'], float(Decimal(str(right)) - offset))
        if read_left >= read_right:
            return []
    output, track_groups = [], []
    for index in range(int(read_left // chunk), min(math.ceil(read_right / chunk), status['totalChunks'])):
        window = module.read_window(store, reference['jobId'], index * chunk)
        if not window:
            raise TrackingFailure('DEPENDENCY_CHANGED', '의존 분석의 불변 구간을 읽지 못했습니다.')
        if kind == 'speech':
            for item in window['segments']:
                first, last = item['startSeconds'], item['endSeconds']
                if analysis_range is not None:
                    first = float(Decimal(str(first)) + offset)
                    last = float(Decimal(str(last)) + offset)
                # Stored STT segments have text but no word timings. A crossing
                # segment cannot be clipped without transmitting outside words.
                if analysis_range is not None and not left <= first < last <= right:
                    continue
                if first < right and last > left:
                    description = item['text'] if len(item['text']) <= 1000 else item['text'][:970] + ' … (표시용 발췌)'
                    output.append({'id': f'speech-{reference["jobId"]}-{item["segmentIndex"]}', 'kind': kind,
                                   'start': first, 'end': last, 'description': description})
        else:
            group = []
            for item in window['tracks']:
                stamps = [point['time'] for point in item.get('observations', [])
                          if ((point.get('time', -1) < right and point.get('time', -1) + .5 > left)
                              if context_seconds == 0 else left <= point.get('time', -1) < right)]
                if stamps:
                    first, last = min(stamps), max(stamps)
                    entry = {'id': f'track-{reference["jobId"]}-{item["id"]}-{index}', 'kind': kind,
                             'start': max(left, first), 'end': min(right, last + .5),
                             'description': str(item.get('label', '피사체'))[:100] + ' — 표본 추적이며 신원/사건 인식이 아닙니다.'}
                    output.append(entry)
                    group.append((len(stamps), last - first, entry))
            track_groups.append(group)
    if len(output) > 2000 or sum(len(item['description']) for item in output) > 60000:
        raise TrackingFailure('RESULT_LIMIT', '추천 구간의 전사·피사체 근거가 입력 한도를 초과했습니다.')
    if kind == 'speech':
        return output
    for group in track_groups:
        group.sort(key=lambda item: (-item[0], -item[1], item[2]['id']))
    selected = []
    for rank in range(max((len(group) for group in track_groups), default=0)):
        for group in track_groups:
            if rank < len(group):
                selected.append(group[rank][2])
                if len(selected) == TRACK_EVIDENCE_LIMIT:
                    return selected
    return selected
