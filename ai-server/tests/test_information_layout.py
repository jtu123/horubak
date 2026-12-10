from copy import deepcopy
from types import SimpleNamespace

import pytest
from information_layout import validate_layout, layout_segments, layout_graph


def fixture():
    source = SimpleNamespace(uploadId='source', generation='1')
    analysis = dict(version=1, id='analysis', sourceUploadId='source', sourceGeneration='1',
                    startSeconds=10, endSeconds=40, state='completed', coverage=[dict(start=10,end=40)],failedRanges=[],
                    regions=[dict(id='r1',kind='slide',start=10,end=25,box=dict(x=0,y=0,width=.5,height=1),confidence=.9)],
                    subjectRegions=[dict(start=10,end=25,box=dict(x=.5,y=0,width=.5,height=1))])
    edit = SimpleNamespace(startSeconds=10,endSeconds=40,aspectRatio='9:16',layout='split',subtitleVisible=False,
                           subtitlePosition='bottom',subtitleSize=26,captionVersion=None,captionSegments=[],
                           informationAnalysis=analysis)
    return edit,source


def test_exact_cut_and_unobserved_intervals():
    edit,source=fixture(); validate_layout(edit,source)
    segments=layout_segments(edit)
    assert [(s['start'],s['end'],s['mode']) for s in segments]==[(10,25,'split'),(25,40,'full')]
    assert segments[0]['material']['x']==0 and segments[0]['subject']['x']==.5


def test_material_fallback_when_subject_not_observed():
    edit,_=fixture(); edit.informationAnalysis['subjectRegions']=[]
    assert layout_segments(edit)[0]['mode']=='material'


@pytest.mark.parametrize('field,value', [('sourceGeneration','2'),('sourceUploadId','other'),('startSeconds',9),('endSeconds',41)])
def test_reject_source_and_range_drift(field,value):
    edit,source=fixture();edit.informationAnalysis[field]=value
    with pytest.raises(ValueError):validate_layout(edit,source)


def test_reject_outside_normalized_box():
    edit,source=fixture();edit.informationAnalysis['regions'][0]['box']['width']=1.1
    with pytest.raises(ValueError):validate_layout(edit,source)


def test_coverage_hole_cannot_inherit_material_geometry():
    edit,source=fixture();edit.informationAnalysis['coverage']=[dict(start=10,end=20),dict(start=21,end=40)]
    validate_layout(edit,source)
    assert [(s['start'],s['end'],s['mode']) for s in layout_segments(edit)]==[(10,20,'split'),(20,21,'full'),(21,25,'split'),(25,40,'full')]


def test_missing_analysis_or_unsupported_ratio_is_rejected():
    edit,source=fixture();edit.informationAnalysis=None
    with pytest.raises(ValueError):validate_layout(edit,source)
    edit,source=fixture();edit.aspectRatio='1:1'
    with pytest.raises(ValueError):validate_layout(edit,source)


def test_filter_plan_preserves_source_order_and_crops():
    edit,_=fixture();text=layout_graph(edit,1080,1920)
    assert 'trim=start=0:end=15' in text and 'trim=start=15:end=30' in text
    assert 'concat=n=2:v=1:a=0' in text and '[information_video]' in text
    assert 'crop=' in text and 'vstack=inputs=2' in text


def test_diagnostic_not_mutated_and_caption_space_reserved():
    edit,source=fixture();before=deepcopy(edit.informationAnalysis)
    edit.subtitleVisible=True;edit.captionVersion=1
    validate_layout(edit,source)
    assert edit.informationAnalysis==before
    assert 'pad=1080:1920:0:0' in layout_graph(edit,1080,1920)
