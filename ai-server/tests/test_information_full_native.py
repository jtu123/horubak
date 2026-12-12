import hashlib
import json
import os
from pathlib import Path
import subprocess
from uuid import uuid4

import cv2
import numpy as np
import pytest

import information_job as jobs
from full_tracking_store import LocalStore


def test_actual_local_source_is_analyzed_through_all_three_windows(tmp_path,monkeypatch):
    ffmpeg=os.getenv('TEST_FFMPEG_BINARY');ffprobe=os.getenv('TEST_FFPROBE_BINARY')
    if not ffmpeg or not ffprobe: pytest.skip('Set TEST_FFMPEG_BINARY and TEST_FFPROBE_BINARY for actual local output verification')
    monkeypatch.setenv('FFMPEG_BINARY',ffmpeg);monkeypatch.setenv('FFPROBE_BINARY',ffprobe)
    store=LocalStore(tmp_path/'store');owner,project,upload,identity=map(str,(uuid4(),uuid4(),uuid4(),uuid4()))
    source={'uploadId':upload,'filename':'generated-material-125.5s.mp4','size':1,'duration':125.5,'width':640,'height':360,
            'objectKey':f'originals/{owner}/{project}/{upload}','generation':'1','checksum':'fixture'}
    frame=np.full((360,640,3),40,np.uint8);cv2.rectangle(frame,(35,30),(475,310),(245,245,245),-1)
    for row in range(70,270,35):cv2.putText(frame,'KEY DATA 123',(65,row),cv2.FONT_HERSHEY_SIMPLEX,.65,(0,0,0),2)
    png=tmp_path/'slide.png';ok,encoded=cv2.imencode('.png',frame);assert ok;png.write_bytes(encoded.tobytes())
    media=store.path(source['objectKey']);media.parent.mkdir(parents=True)
    subprocess.run([ffmpeg,'-v','error','-y','-loop','1','-framerate','2','-i',str(png),'-t','125.5','-c:v','libx264',
                    '-threads','1','-pix_fmt','yuv420p','-movflags','+faststart','-f','mp4',str(media)],check=True,capture_output=True,timeout=30)
    stat=media.stat();source.update(size=stat.st_size,generation=str(stat.st_mtime_ns))
    jobs.create_job(store,identity,source)
    result=jobs.run_job(store,identity)
    assert result['state']=='completed' and result['completedChunks']==3 and result['processedSeconds']==125.5
    assert result['regionCount']==251
    windows=[]
    for stamp,bounds,count in [(0,(0,60),120),(60,(60,120),120),(120,(120,125.5),11)]:
        window,sha=jobs.read_window(store,identity,stamp)
        assert (window['startSeconds'],window['endSeconds'])==bounds
        assert len(window['regions'])==count and window['coverage']==[{'start':bounds[0],'end':bounds[1]}]
        assert all(bounds[0]<=row['start']<row['end']<=bounds[1] for row in window['regions'])
        windows.append({'bounds':bounds,'regions':count,'digest':sha})
    out=os.getenv('TEST_INFORMATION_FULL_EVIDENCE')
    if out:
        target=Path(out);target.mkdir(parents=True,exist_ok=True)
        (target/'native-job.json').write_text(json.dumps({'job':result,'windows':windows,'sourceSha256':hashlib.sha256(media.read_bytes()).hexdigest(),
            'kind':'Generated actual local video; real CV/native decoder, no fixed analyzer/model calls; not field accuracy or10hperformance'},ensure_ascii=False,indent=2),encoding='utf-8')
