"""Bounded full-rate cut detection before assigning sampled material intervals."""
import os
import re
import subprocess
import threading
import time

from full_tracking_engine_process import process_options, terminate_tree
from media_time import native_time
from tracking_worker import TrackingFailure, trusted_loopback_source


def scene_cuts(url, start, end, heartbeat=lambda: None):
    heartbeat()
    trusted_loopback_source(url)
    command=[os.getenv('FFMPEG_BINARY','ffmpeg'),'-nostdin','-nostats','-v','info','-max_alloc','67108864',
             '-threads','1','-protocol_whitelist','http,tcp','-f','mov','-enable_drefs','0','-use_absolute_path','0',
             '-ss',native_time(start),'-t',native_time(end-start),'-i',url,'-map','0:v:0','-an','-sn','-dn',
             '-vf',f"trim=duration={native_time(end-start)},select='gt(scene,0.3)',showinfo",'-fps_mode','passthrough','-frames:v','121','-threads','1','-f','null','-']
    try:
        process=subprocess.Popen(command,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,**process_options())
    except OSError as error:
        raise TrackingFailure('TOOLS_UNAVAILABLE','장면 경계 분석 도구가 준비되지 않았습니다.') from error
    buffer=bytearray(); overflow=threading.Event()
    def read():
        while True:
            block=process.stderr.read(4096)
            if not block:
                return
            if len(buffer)+len(block)>262144:
                overflow.set(); return
            buffer.extend(block)
    reader=threading.Thread(target=read,name='information-cut-log',daemon=True)
    reader.start()
    deadline=time.monotonic()+60
    try:
        while process.poll() is None:
            heartbeat()
            if overflow.is_set() or time.monotonic()>deadline:
                raise TrackingFailure('INFORMATION_CUT_FAILED','장면 경계를 끝까지 확인하지 못했습니다.')
            time.sleep(.02)
        reader.join(timeout=2)
        if reader.is_alive() or overflow.is_set() or process.returncode:
            raise TrackingFailure('INFORMATION_CUT_FAILED','장면 경계를 끝까지 확인하지 못했습니다.')
        values=[start+float(item) for item in re.findall(rb'\bpts_time:([-+0-9.eE]+)',bytes(buffer))]
        if len(values)>=121:
            raise TrackingFailure('INFORMATION_CUT_FAILED','장면 전환이 많아 이 구간을 확인하지 못했습니다.')
        return sorted(set(value for value in values if start<value<end))
    finally:
        if process.poll() is None:
            terminate_tree(process)
        reader.join(timeout=2)
        process.stderr.close()
