"""Crop contract and numeric command generation, independent of native tools."""
from copy import deepcopy
from uuid import uuid4

from fastapi import HTTPException
import pytest

import media_render as media
from auto_crop_render import MAX_CROP_COMMAND_BYTES, crop_commands, crop_filter, crop_size
from test_media_render import payload


def automatic_payload():
    body = payload()
    body['source'].update(width=640, height=360)
    body['edit'].update(startSeconds=.25, endSeconds=30.25, layout='speaker',
                        autoCrop={'version': 1, 'jobId': str(uuid4())})
    cw, ch = crop_size(640, 360)
    frame = {'x': 40 / 640, 'y': 0, 'width': cw / 640,
             'height': ch / 360, 'mode': 'crop'}
    body['cropPlan'] = {'version': 1, 'sourceWidth': 640, 'sourceHeight': 360,
                        'startSeconds': .25, 'endSeconds': 30.25,
                        'fps': 30, 'frames': [deepcopy(frame) for _ in range(900)]}
    return body


def test_saved_manual_values_can_survive_explicit_auto_mode():
    body = automatic_payload()
    body['edit'].update(cropX=68, cropY=41, scale=1.5)
    value = media.validate_request(body)
    assert (value.edit.cropX, value.edit.cropY, value.edit.scale) == (68, 41, 1.5)
    assert len(value.cropPlan.frames) == 900
    del body['edit']['autoCrop']
    with pytest.raises(HTTPException):
        media.validate_request(body)


@pytest.mark.parametrize('change', ['missing_plan', 'missing_mode', 'range', 'source', 'fps',
                                  'short', 'long', 'offgrid', 'overflow', 'dimensions',
                                  'full_geometry', 'nonfinite', 'expression', 'ratio', 'boolean_version', 'float_fps'])
def test_untrusted_or_mismatched_plan_is_rejected(change):
    body = automatic_payload()
    plan = body['cropPlan']
    frame = plan['frames'][0]
    if change == 'missing_plan': del body['cropPlan']
    elif change == 'missing_mode': del body['edit']['autoCrop']
    elif change == 'range': plan['startSeconds'] = .5
    elif change == 'source': plan['sourceWidth'] = 642
    elif change == 'fps': plan['fps'] = 60
    elif change == 'short': plan['frames'].pop()
    elif change == 'long': plan['frames'] *= 3
    elif change == 'offgrid': frame['x'] = 41 / 640
    elif change == 'overflow': frame['x'] = .99
    elif change == 'dimensions': frame['width'] = .5
    elif change == 'full_geometry': frame['mode'] = 'full'
    elif change == 'nonfinite': frame['x'] = float('nan')
    elif change == 'expression': frame['x'] = 'if(1,0,0)'
    elif change == 'ratio': body['edit']['aspectRatio'] = '16:9'
    elif change == 'boolean_version': plan['version'] = True
    elif change == 'float_fps': plan['fps'] = 30.0
    with pytest.raises(HTTPException) as error:
        media.validate_request(body)
    assert error.value.detail['code'] == 'MEDIA_RENDER_INVALID'


def test_frame_commands_switch_modes_without_command_line_growth():
    body = automatic_payload()
    for frame in body['cropPlan']['frames'][30:45]:
        frame.update(x=0, y=0, width=1, height=1, mode='full', reason='gap')
    body['cropPlan']['frames'][60]['x'] = 200 / 640
    plan = media.validate_request(body).cropPlan
    commands = crop_commands(plan)
    assert '0.966670000000 overlay@fallback enable 1;' in commands
    assert '1.466670000000 crop@auto x 40, crop@auto y 0, overlay@fallback enable 0;' in commands
    assert '1.966670000000 crop@auto x 200' in commands
    assert len(commands) < MAX_CROP_COMMAND_BYTES
    filters = crop_filter(plan, 1080, 1920)
    assert 'setsar=1,sendcmd=' in filters
    assert '[native_crop]fps=fps=30:start_time=0:round=up,setpts=PTS-STARTPTS' in filters
    assert 'crop@auto=w=202:h=360' in filters
    assert len(filters) < 1000


def test_maximum_plan_uses_bounded_numeric_temporary_file():
    body = automatic_payload()
    body['edit']['endSeconds'] = body['cropPlan']['endSeconds'] = 60.25
    body['cropPlan']['frames'] *= 2
    for index, frame in enumerate(body['cropPlan']['frames']):
        frame['x'] = (index % 100) * 2 / 640
    plan = media.validate_request(body).cropPlan
    commands = crop_commands(plan)
    assert len(commands.splitlines()) == 1800
    assert len(commands.encode('ascii')) < MAX_CROP_COMMAND_BYTES


def test_full_only_and_portrait_crop_geometry():
    assert crop_size(360, 640) == (360, 640)
    assert crop_size(360, 800) == (360, 640)
    body = automatic_payload()
    for frame in body['cropPlan']['frames']:
        frame.update(x=0, y=0, width=1, height=1, mode='full')
    plan = media.validate_request(body).cropPlan
    assert crop_commands(plan) == '0.000000000000 overlay@fallback enable 1;\n'


def test_automatic_clip_is_rejected_before_assembly_processing():
    body = automatic_payload()
    assembly = {'ownerId': body['ownerId'], 'projectId': body['projectId'], 'source': body['source'],
                'aspectRatio': '9:16', 'clips': [{'clipId': body['clipId'], 'edit': body['edit']}]}
    with pytest.raises(HTTPException) as error:
        media.validate_assembly(assembly)
    assert error.value.detail['code'] == 'UNSUPPORTED_RENDER_EDIT'
