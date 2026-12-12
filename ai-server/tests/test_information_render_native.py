import json
import os
from pathlib import Path
import subprocess
import threading

import cv2
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
import media_render as media
from full_tracking_store import LocalStore
from test_media_render import payload


@pytest.mark.parametrize('size',[(180,320),(1080,1920)])
def test_actual_two_scene_information_output(tmp_path,monkeypatch,size):
    ffmpeg=os.getenv('TEST_FFMPEG_BINARY');ffprobe=os.getenv('TEST_FFPROBE_BINARY')
    if not ffmpeg or not ffprobe: pytest.skip('Set TEST_FFMPEG_BINARY and TEST_FFPROBE_BINARY for actual local output verification')
    store=LocalStore(tmp_path/'store');body=payload();source=store.path(body['source']['objectKey']);source.parent.mkdir(parents=True)
    frames=[]
    for name,color,x in [('first',(0,0,255),20),('second',(0,255,0),60)]:
        frame=np.zeros((180,320,3),np.uint8)
        cv2.rectangle(frame,(x,10),(x+150,115),color,-1)
        cv2.putText(frame,'MATERIAL',(x+5,50),cv2.FONT_HERSHEY_SIMPLEX,.5,(255,255,255),1)
        cv2.rectangle(frame,(250,40),(310,175),(255,0,0),-1)
        image=tmp_path/(name+'.png');ok,png=cv2.imencode('.png',frame);assert ok;image.write_bytes(png.tobytes());frames.append(image)
    subprocess.run([ffmpeg,'-v','error','-y','-loop','1','-framerate','2','-t','16','-i',str(frames[0]),
        '-loop','1','-framerate','2','-t','16','-i',str(frames[1]),'-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=32',
        '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-map','2:a','-c:v','libx264','-threads','1',
        '-c:a','aac','-pix_fmt','yuv420p','-movflags','+faststart','-f','mp4',str(source)],check=True,capture_output=True,timeout=30)
    stat=source.stat();body['source'].update(size=stat.st_size,duration=32,width=320,height=180,generation=str(stat.st_mtime_ns))
    body['edit'].update(startSeconds=1,endSeconds=31,layout='split')
    body['edit']['informationAnalysis']=dict(version=1,id='fixture',sourceUploadId=body['source']['uploadId'],sourceGeneration=body['source']['generation'],
        startSeconds=1,endSeconds=31,state='completed',coverage=[dict(start=1,end=31)],failedRanges=[],
        regions=[dict(id='a',kind='slide',start=1,end=16,box=dict(x=20/320,y=10/180,width=150/320,height=105/180),confidence=1),
                 dict(id='b',kind='slide',start=16,end=31,box=dict(x=60/320,y=10/180,width=150/320,height=105/180),confidence=1)],
        subjectRegions=[dict(start=1,end=31,box=dict(x=250/320,y=40/180,width=60/320,height=135/180))])
    monkeypatch.setenv('MEDIA_RENDER_ENABLED','1');monkeypatch.setenv('FFMPEG_BINARY',ffmpeg);monkeypatch.setenv('FFPROBE_BINARY',ffprobe)
    monkeypatch.setattr(media,'create_store',lambda:store)
    # The geometric filter is resolution independent; use a bounded native fixture.
    monkeypatch.setitem(media.RATIOS,'9:16',size)
    stderr_path=tmp_path/'ffmpeg-stderr.txt'
    original_popen=media.subprocess.Popen
    error_files=[]
    def traced_popen(args,*a,**kw):
        if args[0]==ffmpeg:
            errors=stderr_path.open('ab');error_files.append(errors);kw['stderr']=errors
        return original_popen(args,*a,**kw)
    monkeypatch.setattr(media.subprocess,'Popen',traced_popen)
    app=FastAPI();app.include_router(media.create_media_router(threading.Lock()))
    with TestClient(app) as client: response=client.post('/api/media/render',json=body)
    for errors in error_files: errors.close()
    assert response.status_code==200,(response.text[:600],stderr_path.read_text(errors='replace'))
    output=tmp_path/'information.mp4';output.write_bytes(response.content)
    streams=json.loads(subprocess.check_output([ffprobe,'-v','error','-show_streams','-of','json',str(output)]))['streams']
    assert any(s['codec_type']=='audio' for s in streams)
    video=next(s for s in streams if s['codec_type']=='video');assert (video['width'],video['height'])==size
    assert abs(float(video['duration'])-30)<.6
    for position,channel in [(2,2),(16,1)]:
        pixels=subprocess.check_output([ffmpeg,'-v','error','-ss',str(position),'-i',str(output),'-frames:v','1','-f','rawvideo','-pix_fmt','bgr24','pipe:1'],timeout=15)
        frame=np.frombuffer(pixels,np.uint8).reshape(size[1],size[0],3)
        assert float(frame[int(size[1]*.30),size[0]//2,channel])>150
        assert float(frame[int(size[1]*.80),size[0]//2,0])>150
    evidence=os.getenv('TEST_INFORMATION_EVIDENCE')
    if evidence:
        target=Path(evidence);target.mkdir(parents=True,exist_ok=True)
        (target/f'two-scene-information-{size[0]}.mp4').write_bytes(output.read_bytes())
        (target/'fixture-source.mp4').write_bytes(source.read_bytes())
        (target/'fixture-analysis.json').write_text(json.dumps(body,indent=2),encoding='utf-8')
        (target/'probe.json').write_text(json.dumps(streams,indent=2),encoding='utf-8')


def test_many_information_cells_use_session_graph_file_and_cleanup(tmp_path, monkeypatch):
    """A normal30s/2fps plan exceeds Windows CLI limits when crops move."""
    body=payload()
    body['edit'].update(startSeconds=0,endSeconds=30,layout='split',subtitleVisible=False)
    regions=[];subjects=[]
    for index in range(60):
        start=index*.5;end=start+.5
        regions.append(dict(id=str(index),kind='slide',start=start,end=end,
            box=dict(x=.1+(index%2)*.1,y=.1,width=.5,height=.7),confidence=.8))
        subjects.append(dict(start=start,end=end,box=dict(x=.6,y=.1,width=.3,height=.8)))
    body['edit']['informationAnalysis']=dict(version=1,id='native-review',
        sourceUploadId=body['source']['uploadId'],sourceGeneration=body['source']['generation'],
        startSeconds=0,endSeconds=30,state='completed',coverage=[dict(start=0,end=30)],
        failedRanges=[],regions=regions,subjectRegions=subjects)
    value=media.validate_request(body)
    lock=threading.Lock();lock.acquire()
    directory=tmp_path/'session'
    session=media.RenderSession(lock,value,directory=directory)
    calls=[]
    def capture(args):
        assert '-filter_complex' not in args
        option=next(item for item in ('-/filter_complex','-filter_complex_script') if item in args)
        name=args[args.index(option)+1]
        assert Path(name).name==name
        graph=(directory/name).read_text(encoding='utf-8')
        assert len(graph)>32767 and '[information_output]' in graph
        assert len(subprocess.list2cmdline(args))<32767
        calls.append(args)
    monkeypatch.setattr(session,'run',capture)
    try:
        session.encode_clip(value.edit,'http://127.0.0.1/source','output.mp4')
        assert len(calls)==1 and directory.exists()
    finally:
        session.close()
    assert not directory.exists() and not lock.locked()
