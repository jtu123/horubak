"""Native synthetic-source checks; no user media or provider requests."""
import json
import subprocess

import pytest

from recommendation_media import collect_event_media, collect_media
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


def test_native_continuous_collection_reads_each_requested_interval_instead_of_the_center(tmp_path):
    ffmpeg, _ = native_tools()
    store, original, _ = color_source(tmp_path, 60, 30, origin=7.5)
    selected = {'startSeconds': 5, 'endSeconds': 55}
    pack = collect_event_media(store, original, [(5, 25), (35, 55)],
                               {'capabilities': ['images', 'video'], 'selectedSignals': ['visual'],
                                'analysisRange': selected}, lambda: None)
    assert [(row['start'], row['end']) for row in pack['evidence']] == [(5, 25), (35, 55)]
    assert [(row['id'], row['start'], row['end']) for row in pack['observations']] == [
        (row['id'], row['start'], row['end']) for row in pack['evidence']]
    for index, part in enumerate(pack['parts']):
        assert part['mimeType'] == 'video/mp4' and part['id'] == pack['evidence'][index]['id']
        path = tmp_path / f'continuous-{index}.mp4'
        path.write_bytes(part['data'])
        for stamp in (0, 19):
            pixel = subprocess.check_output([ffmpeg, '-nostdin', '-v', 'error', '-ss', str(stamp), '-i', str(path),
                                             '-frames:v', '1', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24',
                                             '-f', 'rawvideo', 'pipe:1'], timeout=30)
            assert len(pixel) == 3
            assert pixel[index * 2] > 200 and pixel[2 - index * 2] < 30


@pytest.mark.parametrize('ranges', [[], [(5, 15), (15, 25), (25, 35)], [(5, 25.002)],
                                   [(4.999999999999, 20)], [(40, 55.000000000001)],
                                   [(float('nan'), 20)], [(30, 29)]])
def test_continuous_collection_rejects_invalid_or_outside_ranges_before_opening_source(ranges):
    class Store:
        def source_url(self, *_):
            pytest.fail('Invalid ranges must not open the source')
    with pytest.raises(ValueError):
        collect_event_media(Store(), {'duration': 60}, ranges,
                            {'analysisRange': {'startSeconds': 5, 'endSeconds': 55}}, lambda: None)
