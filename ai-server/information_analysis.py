"""Bounded local information-region observations in display-normalized coordinates."""
import math

import cv2
import numpy as np

SAMPLE_FPS = 2
POLICY_VERSION = 'information-cv-2'


def detect_region(frame):
    """Find a large rectangular material surface with internal text-like edges."""
    height, width = frame.shape[:2]
    if height < 20 or width < 20:
        return None
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 50, 140)
    contours, _ = cv2.findContours(edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    choices = []
    for contour in contours:
        perimeter = cv2.arcLength(contour, True)
        polygon = cv2.approxPolyDP(contour, .025 * perimeter, True)
        if len(polygon) != 4 or not cv2.isContourConvex(polygon):
            continue
        x, y, w, h = cv2.boundingRect(polygon)
        fraction = w * h / (width * height)
        if not .06 <= fraction <= .95 or w < width * .2 or h < height * .15:
            continue
        inset = edges[y+3:y+h-3, x+3:x+w-3]
        if not inset.size or np.count_nonzero(inset) / inset.size < .008:
            continue
        # Require text-like detail inside the surface, beyond its outer border.
        detail, _ = cv2.findContours(inset, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        glyphs = sum(1 for item in detail if 2 <= cv2.boundingRect(item)[2] <= w * .3
                     and 3 <= cv2.boundingRect(item)[3] <= h * .2)
        if glyphs < 6:
            continue
        hsv = cv2.cvtColor(frame[y:y+h, x:x+w], cv2.COLOR_BGR2HSV)
        green = float(np.mean((hsv[:, :, 0] > 30) & (hsv[:, :, 0] < 95) & (hsv[:, :, 1] > 40)))
        kind = 'board' if green > .35 else 'slide'
        choices.append((fraction, {'kind': kind, 'box': {'x': x/width, 'y': y/height,
                         'width': min(w,width-x)/width, 'height': min(h,height-y)/height},
                         'confidence': min(.95, .55 + min(glyphs,40) / 100)}))
    if choices:
        return max(choices, key=lambda row: row[0])[1]
    # Borderless screen captures and boards may have no enclosing surface edge.
    glyphs = [cv2.boundingRect(item) for item in contours]
    glyphs = [(x,y,w,h) for x,y,w,h in glyphs if 2 <= w <= width*.12 and 5 <= h <= height*.12]
    rows = []
    for box in sorted(glyphs,key=lambda item:item[1]+item[3]/2):
        center=box[1]+box[3]/2
        if rows and abs(center-rows[-1][0]) < max(3,box[3]*.4):
            rows[-1][1].append(box)
        else:
            rows.append((center,[box]))
    aligned=[box for _,row in rows if len(row)>=8 for box in row]
    if len([row for _,row in rows if len(row)>=8]) < 3:
        return None
    x=max(0,min(box[0] for box in aligned)-8); y=max(0,min(box[1] for box in aligned)-8)
    right=min(width,max(box[0]+box[2] for box in aligned)+8)
    bottom=min(height,max(box[1]+box[3] for box in aligned)+8)
    if (right-x)*(bottom-y) < width*height*.06:
        return None
    hsv=cv2.cvtColor(frame[y:bottom,x:right],cv2.COLOR_BGR2HSV)
    green=float(np.mean((hsv[:,:,0]>30)&(hsv[:,:,0]<95)&(hsv[:,:,1]>40)))
    return {'kind':'board' if green>.35 else 'screen','box':{'x':x/width,'y':y/height,
        'width':(right-x)/width,'height':(bottom-y)/height},'confidence':.6}


def analyze_frames(body, frames, *, previous=None, progress=None, cuts=()):
    start, end = body['startSeconds'], body['endSeconds']
    source = body['source']
    result = {'version': 1, 'id': body['analysisId'], 'sourceUploadId': source['uploadId'],
              'sourceGeneration': source['generation'], 'startSeconds': start, 'endSeconds': end,
              'coverage': [], 'regions': [], 'failedRanges': [], 'state': 'partial'}
    cursor = start
    if previous and previous['coverage']:
        cursor = previous['coverage'][0]['end']
        result['regions'] = list(previous['regions'])
        result['coverage'] = [{'start': start, 'end': cursor}]
    sample_index = round((cursor-start)*SAMPLE_FPS)
    code = 'INCOMPLETE_VIDEO'
    failed = False
    last_cell_start = cursor
    iterator = iter(frames)
    try:
        for stamp, frame in iterator:
            if not math.isfinite(stamp) or stamp != cursor or not start <= stamp < end:
                break
            last_cell_start = stamp
            observed_end = min(end, start + (sample_index+1) / SAMPLE_FPS)
            found = detect_region(frame)
            if found and not any(stamp < cut < observed_end for cut in cuts):
                result['regions'].append({'id': f"region-{len(result['regions'])}",
                    'start': stamp, 'end': observed_end, **found})
            cursor = observed_end
            sample_index += 1
            result['coverage'] = [{'start': start, 'end': cursor}]
            if progress and (round((cursor-start)*SAMPLE_FPS) % 10 == 0):
                snapshot = {**result, 'failedRanges': [] if cursor == end else [
                    {'start': cursor, 'end': end, 'code': 'INCOMPLETE_VIDEO'}]}
                progress(snapshot)
    except Exception as error:
        failed = True
        code = getattr(error, 'code', 'INFORMATION_DECODE_FAILED')
        if code not in {'INCOMPLETE_VIDEO','INVALID_VIDEO','TIMEOUT','TOOLS_UNAVAILABLE','CANCELLED'}:
            code = 'INFORMATION_DECODE_FAILED'
    finally:
        close = getattr(iterator, 'close', None)
        if close:
            close()
    if failed and cursor >= end:
        cursor = last_cell_start
        result['regions'] = [item for item in result['regions'] if item['end'] <= cursor]
        result['coverage'] = [{'start': start, 'end': cursor}] if cursor > start else []
    if cursor < end:
        result['failedRanges'] = [{'start': cursor, 'end': end, 'code': code}]
    else:
        result['state'] = 'completed'
    return result
