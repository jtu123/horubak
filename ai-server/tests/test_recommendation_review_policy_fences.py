"""Changed evidence semantics must not resume an older frozen executor policy."""
import copy
import uuid

import pytest

import recommendation_config as config
import recommendation_job as jobs
import recommendation_range as ranges
import recommendation_scan as scan
from test_full_tracking_job import MemoryStore, source
from test_recommendation_continuous_job import operator_env


def test_corrected_policies_have_new_identities(operator_env, monkeypatch):
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_REFINEMENT_ENABLED', 'true')
    current = config.configuration()
    assert current['refinementPolicy']['version'] == 'fresh-local-v2-observations'
    assert current['coverage']['mediaClockVersion'] == 'container-audio-stt-v5-exact-audio'
    assert ranges.SELECTED_MEDIA_VERSION == current['coverage']['mediaClockVersion']
    plan = {'source': source(90), 'input': {'signals': ['visual']}, 'configuration': current}
    for old_version in ('container-audio-stt-v3', 'container-audio-stt-v4-strict-video'):
        old_media = copy.deepcopy(current)
        old_media['coverage']['mediaClockVersion'] = old_version
        old_plan = {**plan, 'configuration': old_media}
        assert scan.source_fingerprint(plan, 'a' * 64) != scan.source_fingerprint(old_plan, 'a' * 64)


@pytest.mark.parametrize('changed', ['refinement', 'media-v3', 'media-v4'])
@pytest.mark.parametrize('selected', [False, True])
def test_prior_frozen_policy_is_rejected_before_media_or_provider(operator_env, monkeypatch, changed, selected):
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_REFINEMENT_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    store, identity = MemoryStore(), str(uuid.uuid4())
    current_refinement = config.REFINEMENT_POLICY_VERSION
    current_media = ranges.SELECTED_MEDIA_VERSION
    if changed == 'refinement':
        monkeypatch.setattr(config, 'REFINEMENT_POLICY_VERSION', 'fresh-local-v1')
    else:
        old_version = 'container-audio-stt-v3' if changed == 'media-v3' else 'container-audio-stt-v4-strict-video'
        monkeypatch.setattr(config, 'SELECTED_MEDIA_VERSION', old_version)
        monkeypatch.setattr(ranges, 'SELECTED_MEDIA_VERSION', old_version)
    request = {'purpose': '범위 정책의 안전한 재시도'}
    if selected:
        request['analysisRange'] = {'startSeconds': 10.6, 'endSeconds': 60}
    jobs.create_job(store, identity, source(90), request)
    frozen_plan = copy.deepcopy(jobs.plan_for(store, identity))
    monkeypatch.setattr(config, 'REFINEMENT_POLICY_VERSION', current_refinement)
    monkeypatch.setattr(config, 'SELECTED_MEDIA_VERSION', current_media)
    monkeypatch.setattr(ranges, 'SELECTED_MEDIA_VERSION', current_media)
    monkeypatch.setattr(jobs, 'generate_chunk', lambda *args: pytest.fail('Old policy reached provider'))
    status = jobs.run_job(store, identity, collect=lambda *args: pytest.fail('Old policy reached media'))
    assert status['state'] == 'failed' and status['error']['code'] == 'CONFIG_CHANGED'
    assert not status['resumeAllowed']
    assert jobs.job_status(store, identity)['usage']['calls'] == 0
    assert jobs.plan_for(store, identity) == frozen_plan


def test_legacy_omitted_range_configuration_is_unchanged(operator_env, monkeypatch):
    legacy = config.configuration()
    assert legacy['promptVersion'] == 'purpose-evidence-v2'
    assert not {'coverage', 'refinementPolicy', 'analysisMediaVersion'} & legacy.keys()
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_REFINEMENT_ENABLED', 'true')
    assert config.compatible_configuration(legacy, config.configuration())
