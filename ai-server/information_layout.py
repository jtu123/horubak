"""Display-coordinate layout shared by bounded material/split MP4 rendering."""
import math


def _box(value):
    if not isinstance(value, dict) or set(value) != {'x', 'y', 'width', 'height'}:
        raise ValueError('invalid information box')
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in value.values()):
        raise ValueError('invalid information coordinates')
    if (value['x'] < 0 or value['y'] < 0 or value['width'] <= 0 or value['height'] <= 0
            or value['x'] + value['width'] > 1 or value['y'] + value['height'] > 1):
        raise ValueError('information box outside source')


def validate_layout(edit, source):
    data = edit.informationAnalysis
    if (not isinstance(data, dict) or data.get('version') != 1 or edit.aspectRatio != '9:16'
            or data.get('sourceUploadId') != str(source.uploadId) or data.get('sourceGeneration') != source.generation
            or data.get('startSeconds') != edit.startSeconds or data.get('endSeconds') != edit.endSeconds
            or data.get('state') not in {'completed', 'partial'}):
        raise ValueError('information source or clip changed')
    for key in ('regions', 'subjectRegions', 'coverage', 'failedRanges'):
        rows = data.get(key, [])
        if not isinstance(rows, list) or len(rows) > (240 if key == 'subjectRegions' else 120):
            raise ValueError('information plan limit')
        for item in rows:
            start, end = item.get('start'), item.get('end')
            if (isinstance(start, bool) or isinstance(end, bool) or not isinstance(start, (int, float))
                    or not isinstance(end, (int, float)) or not math.isfinite(start) or not math.isfinite(end)
                    or not edit.startSeconds <= start < end <= edit.endSeconds):
                raise ValueError('information interval outside clip')
            if key in {'regions', 'subjectRegions'}:
                _box(item.get('box'))
    if not data.get('regions'):
        raise ValueError('no information observed')
    if edit.subtitleVisible:
        if edit.subtitlePosition != 'bottom' or edit.captionVersion != 1:
            raise ValueError('information layout needs canonical bottom captions')
        # Reserve enough height for the declared text at its configured size.
        columns = max(1, int(1000 / (edit.subtitleSize * 1.2)))
        for cue in edit.captionSegments:
            lines = sum(max(1, math.ceil(len(line) / columns)) for line in cue.text.split('\n'))
            if lines * edit.subtitleSize * 1.3 + 80 > 230:
                raise ValueError('caption does not fit information layout band')


def layout_segments(edit):
    data = edit.informationAnalysis
    boundaries = {edit.startSeconds, edit.endSeconds}
    for key in ('regions', 'subjectRegions', 'coverage', 'failedRanges'):
        for item in data.get(key, []):
            boundaries.update((item['start'], item['end']))
    times = sorted(boundaries)
    rows = []
    for start, end in zip(times, times[1:]):
        covered = any(r['start'] <= start and end <= r['end'] for r in data['coverage'])
        failed = any(r['start'] < end and start < r['end'] for r in data.get('failedRanges', []))
        material = next((r['box'] for r in data['regions'] if r['start'] <= start and end <= r['end']), None) if covered and not failed else None
        subject = next((r['box'] for r in data.get('subjectRegions', []) if r['start'] <= start and end <= r['end']), None)
        mode = 'full' if material is None else 'split' if edit.layout == 'split' and subject else 'material'
        row = {'start': start, 'end': end, 'mode': mode, 'material': material, 'subject': subject if mode == 'split' else None}
        if rows and all(rows[-1][k] == row[k] for k in ('mode', 'material', 'subject')):
            rows[-1]['end'] = end
        else:
            rows.append(row)
    if len(rows) > 120:
        raise ValueError('too many information layout changes')
    return rows


def _fit(width, height, contain=True):
    mode = 'decrease' if contain else 'increase'
    fit = f'scale={width}:{height}:force_original_aspect_ratio={mode}'
    return fit + (f',pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1' if contain else f',crop={width}:{height},setsar=1')


def _crop(box):
    return (f"crop=w=max(2\\,trunc(iw*{box['width']}/2)*2):h=max(2\\,trunc(ih*{box['height']}/2)*2)"
            f":x=trunc(iw*{box['x']}/2)*2:y=trunc(ih*{box['y']}/2)*2,")


def layout_graph(edit, width, height):
    rows = layout_segments(edit)
    graph = [f'[0:v:0]scale=trunc(iw*sar):ih,setsar=1,tpad=stop=1:stop_mode=clone,fps=30,split={len(rows)}' + ''.join(f'[source{i}]' for i in range(len(rows)))]
    available = int(height * (.88 if edit.subtitleVisible else 1) / 2) * 2
    top = int(height * .6 / 2) * 2
    for i, row in enumerate(rows):
        prefix = f"[source{i}]trim=start={row['start']-edit.startSeconds:g}:end={row['end']-edit.startSeconds:g},setpts=PTS-STARTPTS,"
        if row['mode'] == 'full':
            graph.append(prefix + _fit(width, available) + f',pad={width}:{height}:0:0:color=black[segment{i}]')
        elif row['mode'] == 'material':
            graph.append(prefix + _crop(row['material']) + _fit(width, available) + f',pad={width}:{height}:0:0:color=black[segment{i}]')
        else:
            graph.append(prefix + f'split=2[material{i}][subject{i}]')
            graph.append(f'[material{i}]' + _crop(row['material']) + _fit(width, top) + f'[top{i}]')
            graph.append(f'[subject{i}]' + _crop(row['subject']) + _fit(width, available-top, False) + f'[bottom{i}]')
            graph.append(f'[top{i}][bottom{i}]vstack=inputs=2,pad={width}:{height}:0:0:color=black[segment{i}]')
    graph.append(''.join(f'[segment{i}]' for i in range(len(rows))) + f'concat=n={len(rows)}:v=1:a=0[information_video]')
    return ';'.join(graph)
