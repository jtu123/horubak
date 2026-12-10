import copy
from uuid import uuid4

import cv2
import numpy as np
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from information_analysis import analyze_frames, detect_region
from information_control import AnalysisInput, checked_input, analyze_request
from full_tracking_store import LocalStore


def payload():
    owner, project, upload, analysis = [str(uuid4()) for _ in range(4)]
    return {'ownerId': owner, 'projectId': project, 'analysisId': analysis, 'attemptId':str(uuid4()),
            'source': {'uploadId': upload, 'filename': 'source.mp4', 'size': 100,
                       'duration': 300.0, 'width': 640, 'height': 360,
                       'objectKey': f'originals/{owner}/{project}/{upload}',
                       'generation': '123', 'checksum': 'checksum'},
            'startSeconds': 150.0, 'endSeconds': 151.0}


def slide():
    frame=np.full((360,640,3),40,np.uint8)
    cv2.rectangle(frame,(35,30),(475,310),(245,245,245),-1)
    for row in range(70,270,35):
        cv2.putText(frame,'KEY DATA 123',(65,row),cv2.FONT_HERSHEY_SIMPLEX,.65,(0,0,0),2)
    return frame


def test_rectangle_detector_records_normalized_visible_material_without_text():
    detection=detect_region(slide())
    assert detection is not None
    box=detection['box']
    assert 0 <= box['x'] < .1 and .6 < box['width'] < .8
    assert 0 <= box['y'] < .12 and .7 < box['height'] < .9
    assert set(detection)=={'kind','box','confidence'}
    assert detection['kind'] in ('slide','board','screen')
    assert 0 <= detection['confidence'] <= 1


def test_blank_frame_has_no_fabricated_material_region():
    assert detect_region(np.zeros((360,640,3),np.uint8)) is None


def test_observations_preserve_source_seconds_and_do_not_cross_blank_cut():
    body=checked_input(AnalysisInput.model_validate(payload()))
    result=analyze_frames(body,[(150.0,slide()),(150.5,np.zeros((360,640,3),np.uint8))])
    assert result['state']=='completed'
    assert result['coverage']==[{'start':150.0,'end':151.0}]
    assert len(result['regions'])==1
    assert result['regions'][0]['start']==150.0 and result['regions'][0]['end']==150.5
    assert result['sourceUploadId']==body['source']['uploadId']
    assert result['sourceGeneration']=='123'
    assert result['failedRanges']==[]


def test_missing_sample_is_partial_not_completed_empty():
    body=checked_input(AnalysisInput.model_validate(payload()))
    result=analyze_frames(body,[(150.0,np.zeros((360,640,3),np.uint8))])
    assert result['state']=='partial' and result['regions']==[]
    assert result['coverage']==[{'start':150.0,'end':150.5}]
    assert result['failedRanges']==[{'start':150.5,'end':151.0,'code':'INCOMPLETE_VIDEO'}]


def test_decode_error_preserves_only_processed_cells():
    body=checked_input(AnalysisInput.model_validate(payload()))
    def frames():
        yield 150.0, slide()
        raise RuntimeError('private decoder detail must not escape')
    result=analyze_frames(body,frames())
    assert result['state']=='partial'
    assert result['failedRanges']==[{'start':150.5,'end':151.0,'code':'INFORMATION_DECODE_FAILED'}]
    assert 'private' not in str(result)


@pytest.mark.parametrize('patch',[{'startSeconds':-1.0},{'startSeconds':151.0},
    {'endSeconds':301.0},{'endSeconds':211.0},{'endSeconds':float('nan')},
    {'startSeconds':True},{'endSeconds':150.0}])
def test_invalid_ranges_are_rejected_before_storage_or_native_work(patch):
    value={**payload(),**patch}
    with pytest.raises((ValidationError,HTTPException)):
        checked_input(AnalysisInput.model_validate(value))


def test_source_object_cannot_reference_another_owner():
    value=payload(); value['source']['objectKey']=f"originals/{uuid4()}/{value['projectId']}/{value['source']['uploadId']}"
    with pytest.raises(HTTPException) as error:
        checked_input(AnalysisInput.model_validate(value))
    assert error.value.status_code==422


def test_unknown_request_fields_are_rejected():
    with pytest.raises(ValidationError):
        AnalysisInput.model_validate({**payload(),'url':'https://untrusted.invalid'})


def test_cached_analysis_reuses_canonical_result_and_conflicting_id_is_rejected(tmp_path):
    body=checked_input(AnalysisInput.model_validate(payload()))
    store=LocalStore(tmp_path)
    result=analyze_frames(body,[(150.0,slide()),(150.5,slide())])
    calls=[]
    def run(value,storage):
        calls.append(value); return copy.deepcopy(result)
    first=analyze_request(body,store=store,runner=run)
    assert analyze_request(body,store=store,runner=run)==first and len(calls)==1
    with pytest.raises(HTTPException) as error:
        analyze_request({**body,'endSeconds':151.5},store=store,runner=run)
    assert error.value.status_code==409 and len(calls)==1


def test_native_error_after_expected_frames_does_not_publish_complete_coverage():
    body=checked_input(AnalysisInput.model_validate(payload()))
    def frames():
        yield 150.0, slide()
        yield 150.5, slide()
        raise RuntimeError('bad native exit')
    result=analyze_frames(body,frames())
    assert result['state']=='partial'
    assert result['coverage']==[{'start':150.0,'end':150.5}]
    assert all(item['end']<=150.5 for item in result['regions'])


def test_resume_keeps_committed_prefix_and_does_not_invent_unprocessed_cells():
    body=checked_input(AnalysisInput.model_validate(payload()))
    previous=analyze_frames(body,[(150.0,slide())])
    result=analyze_frames(body,[(150.5,slide())],previous=previous)
    assert result['state']=='completed' and len(result['regions'])==2
    assert result['coverage']==[{'start':150.0,'end':151.0}]


@pytest.mark.parametrize('cut',[1.0,1.25])
def test_actual_canonical_video_decoder_and_cached_result(tmp_path,monkeypatch,cut):
    import os
    from pathlib import Path
    import subprocess
    from information_control import run_analysis
    root=Path('C:/Users/권준한/Documents/ChatGPT/AI 결합 강의·연설·팟캐스트 하이라이트 숏폼 자동 제작 시스템')
    ffmpeg=root/'.cache/sports-tools/ffmpeg.exe'
    probe=root/'.cache/sfr008-implementation-20261204/backend/node_modules/ffprobe-static/bin/win32/x64/ffprobe.exe'
    if not ffmpeg.exists() or not probe.exists():
        pytest.skip('Local native media tools unavailable')
    monkeypatch.setenv('FFMPEG_BINARY',str(ffmpeg));monkeypatch.setenv('FFPROBE_BINARY',str(probe))
    body=payload();body['startSeconds']=0.0;body['endSeconds']=2.0;body['source']['duration']=2.0
    store=LocalStore(tmp_path/'store')
    target=store.path(body['source']['objectKey']);target.parent.mkdir(parents=True)
    raw=slide().tobytes()*int(cut*4)+np.zeros((360,640,3),np.uint8).tobytes()*(8-int(cut*4))
    command=[str(ffmpeg),'-nostdin','-v','error','-f','rawvideo','-pixel_format','bgr24','-video_size','640x360',
             '-framerate','4','-i','pipe:0','-an','-c:v','libx264','-pix_fmt','yuv420p','-r','30',str(target)+'.mp4']
    subprocess.run(command,input=raw,check=True,timeout=20)
    Path(str(target)+'.mp4').rename(target)
    body['source']['size']=target.stat().st_size;body['source']['generation']=str(target.stat().st_mtime_ns)
    body=checked_input(AnalysisInput.model_validate(body))
    result=analyze_request(body,store=store)
    assert result['state']=='completed' and result['coverage']==[{'start':0.0,'end':2.0}]
    assert len(result['regions'])==int(np.floor(cut*2))
    assert max(item['end'] for item in result['regions']) <= cut+1/30+1e-6
    assert all(abs(item['start']*2-round(item['start']*2))<1e-9 for item in result['regions'])
    assert analyze_request(body,store=store)==result
    # A changed generation cannot be concealed by a completed persisted result.
    target.write_bytes(b'changed source')
    with pytest.raises(HTTPException) as error:
        analyze_request(body,store=store)
    assert error.value.status_code==409


@pytest.mark.parametrize('background,foreground,kind', [((240,240,240),(10,10,10),'screen'),((30,90,30),(245,245,245),'board')])
def test_borderless_text_screen_and_board_are_observed(background,foreground,kind):
    frame=np.full((360,640,3),background,np.uint8)
    for row in range(65,290,40):
        cv2.putText(frame,'SCREEN KEY DATA 123',(55,row),cv2.FONT_HERSHEY_SIMPLEX,.7,foreground,2)
    result=detect_region(frame)
    assert result is not None and result['kind']==kind
    assert result['box']['height']>.5


def test_cut_inside_a_sampling_cell_ends_old_geometry_at_the_cut():
    body=checked_input(AnalysisInput.model_validate(payload()))
    result=analyze_frames(body,[(150.0,slide()),(150.5,slide())],cuts=[150.25])
    assert len(result['regions'])==1 and result['regions'][0]['start']==150.5
    assert all(not(item['start']<=150.3<item['end']) for item in result['regions'])


def test_failed_cut_pass_does_not_decode_or_publish_observed_geometry(tmp_path,monkeypatch):
    import information_control as control
    from tracking_worker import TrackingFailure
    body=payload();store=LocalStore(tmp_path/'store')
    target=store.path(body['source']['objectKey']);target.parent.mkdir(parents=True);target.write_bytes(b'local fixture')
    body['source']['size']=target.stat().st_size;body['source']['generation']=str(target.stat().st_mtime_ns)
    monkeypatch.setattr('full_tracking_engine_media.probe_full_source',lambda *_:{'width':640,'height':360,'duration':300.0})
    monkeypatch.setattr('full_tracking_engine_media.iter_frames',lambda *_:pytest.fail('cut failure decoded frames'))
    def fail(*_): raise TrackingFailure('TIMEOUT','private native error')
    monkeypatch.setattr(control,'scene_cuts',fail)
    result=control.run_analysis(checked_input(AnalysisInput.model_validate(body)),store)
    assert result['state']=='partial' and result['regions']==[] and result['coverage']==[]
    assert result['failedRanges']==[{'start':150.0,'end':151.0,'code':'INFORMATION_CUT_FAILED'}]


def test_cancel_before_native_work_is_partial_and_new_attempt_resumes(tmp_path,monkeypatch):
    import information_control as control
    body=checked_input(AnalysisInput.model_validate(payload()))
    store=LocalStore(tmp_path)
    control.cancel_request(control.CancelInput.model_validate({key:body[key] for key in ('ownerId','projectId','analysisId','attemptId')}),store)
    def work(body,store,previous,progress,heartbeat):
        heartbeat()
        return analyze_frames(body,[(150.0,slide()),(150.5,slide())],previous=previous)
    monkeypatch.setattr(control,'run_analysis',work)
    stopped=analyze_request(body,store=store)
    assert stopped['state']=='partial' and stopped['coverage']==[] and stopped['regions']==[]
    assert stopped['failedRanges'][0]['code']=='CANCELLED'
    repeated=analyze_request(body,store=store)
    assert repeated['failedRanges'][0]['code']=='CANCELLED'
    resumed=analyze_request({**body,'attemptId':str(uuid4())},store=store)
    assert resumed['state']=='completed' and len(resumed['regions'])==2


def test_observation_gap_is_not_bridged_even_below_a_nanosecond():
    body=checked_input(AnalysisInput.model_validate(payload()))
    result=analyze_frames(body,[(150.0,slide()),(150.5000000001,slide())])
    assert result['state']=='partial' and result['coverage']==[{'start':150.0,'end':150.5}]


def test_failure_after_partial_final_sample_resumes_from_its_real_start():
    body=payload();body['endSeconds']=151.2;body=checked_input(AnalysisInput.model_validate(body))
    def frames():
        yield 150.0,slide()
        yield 150.5,slide()
        yield 151.0,slide()
        raise RuntimeError('decoder exit')
    result=analyze_frames(body,frames())
    assert result['state']=='partial' and result['coverage']==[{'start':150.0,'end':151.0}]


def test_invalid_frame_sequence_closes_owned_generator():
    body=checked_input(AnalysisInput.model_validate(payload()));closed=[]
    def frames():
        try:
            yield 150.0,slide()
            yield 150.7,slide()
        finally:
            closed.append(True)
    result=analyze_frames(body,frames())
    assert result['state']=='partial' and closed==[True]


def test_native_cut_reader_bounds_input_and_reaps_on_cancellation(monkeypatch):
    import io
    import information_media as media
    from tracking_worker import TrackingFailure
    commands=[];terminated=[];checks=[]
    class Process:
        stderr=io.BytesIO(b'')
        returncode=None
        def poll(self): return self.returncode
    process=Process()
    def start(command,**kwargs): commands.append(command);return process
    def reap(value): terminated.append(value);value.returncode=1
    def heartbeat():
        checks.append(True)
        if len(checks)>1: raise TrackingFailure('CANCELLED','stop')
    monkeypatch.setattr(media.subprocess,'Popen',start);monkeypatch.setattr(media,'terminate_tree',reap)
    with pytest.raises(TrackingFailure) as error:
        media.scene_cuts('http://127.0.0.1:1234/canonical',150,200,heartbeat)
    assert error.value.code=='CANCELLED' and terminated==[process] and process.stderr.closed
    command=commands[0]
    assert command.index('-t') < command.index('-i')
    assert 'trim=duration=50,' in command[command.index('-vf')+1]


def test_router_keeps_cancel_available_while_shared_analysis_lock_is_busy(monkeypatch):
    import threading
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import information_control as control
    lock=threading.Lock();lock.acquire();captured=[]
    monkeypatch.setattr(control,'cancel_request',lambda value:captured.append(value.model_dump(mode='json')) or {'cancelled':True})
    app=FastAPI();app.include_router(control.create_information_router(lock))
    body=payload()
    try:
        with TestClient(app) as client:
            response=client.post('/api/information/analyze',json=body)
            assert response.status_code==409 and response.json()['detail']['code']=='INFORMATION_BUSY'
            response=client.post('/api/information/cancel',json={key:body[key] for key in ('ownerId','projectId','analysisId','attemptId')})
            assert response.status_code==200 and response.json()=={'cancelled':True}
    finally:
        lock.release()
    assert len(captured)==1 and captured[0]['ownerId']==body['ownerId']


def test_router_rejects_invalid_range_before_running_analysis(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import information_control as control
    monkeypatch.setattr(control,'analyze_request',lambda *_:pytest.fail('invalid request reached analysis'))
    app=FastAPI();app.include_router(control.create_information_router())
    with TestClient(app) as client:
        response=client.post('/api/information/analyze',json={**payload(),'endSeconds':211.0})
        assert response.status_code==422


def test_empty_resume_retains_committed_prefix_coverage_with_its_regions():
    body=checked_input(AnalysisInput.model_validate(payload()))
    previous=analyze_frames(body,[(150.0,slide())])
    result=analyze_frames(body,[],previous=previous)
    assert result['state']=='partial' and result['coverage']==previous['coverage']
    assert result['regions']==previous['regions']
    assert result['failedRanges']==[{'start':150.5,'end':151.0,'code':'INCOMPLETE_VIDEO'}]


def test_combined_native_deadline_is_checked_before_new_media_work(tmp_path,monkeypatch):
    import information_control as control
    ticks=iter([0.0,75.0])
    monkeypatch.setattr(control.time,'monotonic',lambda:next(ticks))
    def work(body,store,previous,progress,heartbeat):
        heartbeat()
        pytest.fail('Expired analysis reached native work')
    monkeypatch.setattr(control,'run_analysis',work)
    with pytest.raises(HTTPException) as error:
        control.analyze_request(checked_input(AnalysisInput.model_validate(payload())),store=LocalStore(tmp_path))
    assert error.value.status_code==503 and error.value.detail['code']=='TIMEOUT'


def test_exact_decimal_sixty_second_range_accepts_fractional_source_endpoints():
    value={**payload(),'startSeconds':14.001,'endSeconds':74.001}
    assert checked_input(AnalysisInput.model_validate(value))['endSeconds']==74.001


def test_true_decimal_overflow_is_rejected_without_tolerance_expansion():
    value={**payload(),'startSeconds':0.0,'endSeconds':60.00000000000001}
    with pytest.raises(ValidationError):
        AnalysisInput.model_validate(value)


def test_fractional_sampling_clock_uses_the_same_origin_as_native_frames(monkeypatch):
    monkeypatch.setattr('information_analysis.detect_region',lambda frame:None)
    body={**payload(),'startSeconds':14.001,'endSeconds':74.001}
    result=analyze_frames(body,((14.001+i*.5,None) for i in range(120)))
    assert result['state']=='completed'
    assert result['coverage']==[{'start':14.001,'end':74.001}]


def test_exact_decimal_native_frame_cap_does_not_request_an_outside_sample(monkeypatch):
    import io
    from full_tracking_engine_media import iter_frames
    class Process:
        stdout=io.BytesIO(bytes(2*2*3*120))
        def poll(self):return 0
        def wait(self,timeout=None):return 0
    def spawn(arguments,**kwargs):
        assert arguments[arguments.index('-frames:v')+1]=='120'
        return Process()
    monkeypatch.setattr('full_tracking_engine_media.subprocess.Popen',spawn)
    observed=list(iter_frames('http://127.0.0.1:8000/source',14.001,74.001,
                             {'width':2,'height':2},2,lambda:None))
    assert len(observed)==120 and all(14.001<=stamp<74.001 for stamp,_ in observed)


def test_native_fractional_sixty_second_clip_completes_without_outside_samples(tmp_path,monkeypatch):
    from pathlib import Path
    import subprocess
    from full_tracking_engine_media import iter_frames,probe_full_source
    root=Path('C:/Users/권준한/Documents/ChatGPT/AI 결합 강의·연설·팟캐스트 하이라이트 숏폼 자동 제작 시스템')
    ffmpeg=root/'.cache/sports-tools/ffmpeg.exe'
    probe=root/'.cache/sfr008-implementation-20261204/backend/node_modules/ffprobe-static/bin/win32/x64/ffprobe.exe'
    if not ffmpeg.exists() or not probe.exists():pytest.skip('Local native media tools unavailable')
    monkeypatch.setenv('FFMPEG_BINARY',str(ffmpeg));monkeypatch.setenv('FFPROBE_BINARY',str(probe))
    value={**payload(),'startSeconds':14.001,'endSeconds':74.001}
    store=LocalStore(tmp_path/'store');target=store.path(value['source']['objectKey'])
    target.parent.mkdir(parents=True)
    subprocess.run([str(ffmpeg),'-nostdin','-v','error','-f','lavfi','-i','color=c=white:s=64x64:r=25:d=74.04',
        '-c:v','libx264','-pix_fmt','yuv420p','-threads','1','-f','mp4',str(target)],check=True,timeout=30)
    value['source'].update(size=target.stat().st_size,generation=str(target.stat().st_mtime_ns),duration=74.04,width=64,height=64)
    body=checked_input(AnalysisInput.model_validate(value))
    native_spawn=subprocess.Popen
    def spawn(arguments,**kwargs):
        if '-frames:v' in arguments:assert arguments[arguments.index('-frames:v')+1]=='120'
        return native_spawn(arguments,**kwargs)
    monkeypatch.setattr('full_tracking_engine_media.subprocess.Popen',spawn)
    with store.source_url(body['source']) as (url,_):
        metadata=probe_full_source(url)
        result=analyze_frames(body,iter_frames(url,14.001,74.001,metadata,2,lambda:None))
    assert result['state']=='completed' and result['coverage']==[{'start':14.001,'end':74.001}]
    assert result['failedRanges']==[]


def test_fractional_millisecond_origin_does_not_stop_at_binary_addition_gap(monkeypatch):
    monkeypatch.setattr('information_analysis.detect_region',lambda frame:None)
    body={**payload(),'startSeconds':.001,'endSeconds':60.001}
    result=analyze_frames(body,((.001+i*.5,None) for i in range(120)))
    assert result['state']=='completed' and result['coverage']==[{'start':.001,'end':60.001}]


def test_resume_native_clock_keeps_the_original_clip_grid(monkeypatch):
    import io
    from full_tracking_engine_media import iter_frames
    class Process:
        stdout=io.BytesIO(bytes(2*2*3*4))
        def poll(self):return 0
        def wait(self,timeout=None):return 0
    monkeypatch.setattr('full_tracking_engine_media.subprocess.Popen',lambda *args,**kwargs:Process())
    frames=list(iter_frames('http://127.0.0.1:8000/source',3.501,5.501,
        {'width':2,'height':2},2,lambda:None,time_origin=.001))
    assert [stamp for stamp,_ in frames]==[.001+i*.5 for i in range(7,11)]
    body={**payload(),'startSeconds':.001,'endSeconds':5.501}
    monkeypatch.setattr('information_analysis.detect_region',lambda frame:None)
    previous=analyze_frames(body,((.001+i*.5,None) for i in range(7)))
    result=analyze_frames(body,frames,previous=previous)
    assert result['state']=='completed' and result['coverage']==[{'start':.001,'end':5.501}]


def test_fresh_attempt_cancellation_after_cached_read_is_not_erased(tmp_path,monkeypatch):
    import information_control as control
    body=checked_input(AnalysisInput.model_validate(payload()));store=LocalStore(tmp_path)
    prefix=analyze_frames(body,[(150.0,slide())])
    analyze_request(body,store=store,runner=lambda *_:prefix)
    retry={**body,'attemptId':str(uuid4())};native=[]
    read=store.read_json;cancelled=[]
    def read_then_cancel(key):
        result=read(key)
        if key.endswith('/state.json') and not cancelled:
            cancelled.append(True)
            control.cancel_request(control.CancelInput.model_validate({k:retry[k] for k in ('ownerId','projectId','analysisId','attemptId')}),store)
        return result
    monkeypatch.setattr(store,'read_json',read_then_cancel)
    def work(body,store,previous,progress,heartbeat):
        heartbeat();native.append(True)
        return analyze_frames(body,[(150.5,slide())],previous=previous)
    monkeypatch.setattr(control,'run_analysis',work)
    result=analyze_request(retry,store=store)
    assert native==[] and result['state']=='partial'
    assert result['coverage']==prefix['coverage'] and result['failedRanges'][0]['code']=='CANCELLED'


def test_native_exit_wait_checks_cancellation_and_reaps_process(monkeypatch):
    import io,subprocess
    import full_tracking_engine_media as media
    from tracking_worker import TrackingFailure
    class Process:
        stdout=io.BytesIO(bytes(2*2*3));waiting=False;returncode=None
        def poll(self):return self.returncode
        def wait(self,timeout=None):
            self.waiting=True
            raise subprocess.TimeoutExpired('ffmpeg',timeout)
    process=Process();reaped=[]
    def heartbeat():
        if process.waiting:raise TrackingFailure('CANCELLED','stop after frames')
    def reap(p):reaped.append(p);p.returncode=1
    monkeypatch.setattr(media.subprocess,'Popen',lambda *args,**kwargs:process)
    monkeypatch.setattr(media,'terminate_tree',reap)
    with pytest.raises(TrackingFailure) as error:
        list(media.iter_frames('http://127.0.0.1:8000/source',0,.5,{'width':2,'height':2},2,heartbeat))
    assert error.value.code=='CANCELLED' and reaped==[process] and process.stdout.closed


def test_late_old_attempt_cancel_cannot_erase_new_attempt_cancel(tmp_path,monkeypatch):
    import information_control as control
    body=checked_input(AnalysisInput.model_validate(payload()));store=LocalStore(tmp_path)
    old={**body,'attemptId':str(uuid4())}
    for request in (body,old):
        control.cancel_request(control.CancelInput.model_validate({k:request[k] for k in ('ownerId','projectId','analysisId','attemptId')}),store)
    def work(body,store,previous,progress,heartbeat):
        heartbeat()
        return analyze_frames(body,[(150.0,slide()),(150.5,slide())])
    monkeypatch.setattr(control,'run_analysis',work)
    result=analyze_request(body,store=store)
    assert result['state']=='partial' and result['failedRanges'][0]['code']=='CANCELLED'
