"""Native synthetic-source checks; no user media or provider requests."""
import json
import subprocess

import pytest

from recommendation_media import collect_media
from test_recommendation_media import color_source, held_source, native_tools


@pytest.mark.parametrize('origin', [0, 17.5])
def test_native_video_payload_uses_selected_original_interval(tmp_path, origin):
    ffmpeg, ffprobe = native_tools()
    store, original, _ = color_source(tmp_path, 70, 35, origin=origin)
    pack = collect_media(store, original, 20, 60,
                         {'framesPerWindow': 4, 'capabilities': ['images', 'video'],
                          'analysisRange': {'startSeconds': 20, 'endSeconds': 60}}, lambda: None)
    video = next(item for item in pack['parts'] if item['mimeType'] == 'video/mp4')
    reference = next(item for item in pack['evidence'] if item['id'] == video['id'])
    assert (reference['start'], reference['end']) == (30, 50)
    assert all(20 <= item['start'] < item['end'] <= 60 for item in pack['evidence'] + pack['observations'])
    path = tmp_path / 'excerpt.mp4'
    path.write_bytes(video['data'])
    metadata = json.loads(subprocess.check_output([ffprobe, '-v', 'error', '-show_entries', 'format=duration',
                                                 '-of', 'json', str(path)], timeout=30))
    assert float(metadata['format']['duration']) == pytest.approx(20, abs=.15)
    colors = []
    for stamp in (0, 10):
        payload = subprocess.check_output([ffmpeg, '-nostdin', '-v', 'error', '-ss', str(stamp), '-i', str(path),
                                           '-frames:v', '1', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24',
                                           '-f', 'rawvideo', 'pipe:1'], timeout=30)
        assert len(payload) == 3
        colors.append(payload)
    assert colors[0][0] > 200 and colors[0][2] < 30
    assert colors[1][2] > 200 and colors[1][0] < 30


def test_native_held_frame_is_reused_only_for_its_selected_display_period(tmp_path):
    native_tools()
    store, original, timeline = held_source(tmp_path, single=True, origin=7)
    assert timeline == [(0, 1000)]
    pack = collect_media(store, original, 900, 950,
                         {'framesPerWindow': 4, 'capabilities': ['images'],
                          'analysisRange': {'startSeconds': 900, 'endSeconds': 950}}, lambda: None)
    assert len(pack['parts']) == len(pack['evidence']) == 1
    assert pack['evidence'][0]['start'] == 900 and pack['evidence'][0]['end'] == 950
    assert pack['observations'][0]['start'] == 900 and pack['observations'][0]['end'] == 950
