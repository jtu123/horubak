"""Offline synthetic stage observations do not establish event accuracy or causes."""
import copy
import importlib.util
import json
from pathlib import Path
import socket
import subprocess
import sys

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/recommendation_quality_diagnosis.py'


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fixtures = load(Path(__file__).with_name('test_recommendation_quality_registry.py'), 'q01_fixture_helpers')


@pytest.fixture
def diagnosis(monkeypatch):
    def offline(*args, **kwargs):
        pytest.fail('Offline diagnosis attempted network access')
    monkeypatch.setattr(socket, 'socket', offline)
    monkeypatch.setattr(socket, 'create_connection', offline)
    monkeypatch.syspath_prepend(str(SCRIPT.parent))
    loaded = set(sys.modules)
    module = load(SCRIPT, 'quality_diagnosis_test_subject')
    assert not any(name == 'app' or name.startswith('app.') for name in set(sys.modules) - loaded)
    return module


def inputs(root):
    manifest = fixtures.make_inputs(root)
    second = {'id': 'later-success', **fixtures.binding(1), 'metadataRefs': [], 'evidenceRefs': []}
    second['metadataRefs'] = [fixtures.write_ref(root, 'snapshots/second.json',
        fixtures.metadata('run', **fixtures.binding(1), codeRevision='fixture-code-v2'))]
    manifest['historicalRuns'].append(second)
    fixtures.save_manifest(root, manifest)
    registry = load(SCRIPT.with_name('recommendation_quality_registry.py'), 'q01_registry_subject')
    registry_ref = fixtures.write_ref(root, 'registry-report.json', registry.build_registry(root, 'manifest.json'))
    evidence_ref = fixtures.write_ref(root, 'stage-evidence.txt', b'synthetic structural counters only', raw=True)
    fail = {'scan': {'windowCount': 18, 'eventCount': 27},
        'matching': {'artifactCount': 4, 'selectedCount': 3, 'selectedDistinctEventCount': 3},
        'avVerification': {'artifactCount': 2, 'savedCandidateObjectCount': 1, 'savedNullCandidateCount': 1},
        'publication': {'candidateCount': 1, 'ranges': [{'startSeconds': 151, 'endSeconds': 181}]}}
    success = {'runtime': {'state': 'completed'}, 'scan': {'windowCount': 18, 'eventCount': 12},
        'matching': {'artifactCount': 4, 'selectedCount': 4, 'selectedDistinctEventCount': 4},
        'avVerification': {'artifactCount': 4, 'completedCount': 4, 'rejectedCount': 0, 'errorCount': 0,
                           'savedCandidateObjectCount': 4, 'savedNullCandidateCount': 0},
        'evaluation': {'state': 'completed', 'assessedCount': 4, 'totalPoolCount': 4, 'unevaluatedCount': 0,
            'duplicateSuppressedCount': 1, 'targetLimitedCount': 2, 'publishedAssessmentRecordCount': 1},
        'publication': {'candidateCount': 1, 'ranges': [{'startSeconds': 150, 'endSeconds': 185}]}}
    rows = []
    for index, (record, stages) in enumerate(zip(manifest['historicalRuns'], (fail, success))):
        rows.append({'recordId': record['id'], **{key: record[key] for key in ('jobId', 'resultVersion', 'sourceSha256')},
            'stages': stages, 'provenance': [{'stage': stage, 'artifactId': f'fixture-{index}-{stage}',
                                             'ref': evidence_ref} for stage in stages]})
    packet = {'schemaVersion': 1, 'scope': 'curated_stage_observations', 'registrySha256': registry_ref['sha256'],
              'rows': rows}
    return {'schemaVersion': 1, 'registryRef': registry_ref}, packet


def evaluate(diagnosis, root, manifest, packet):
    manifest['observationsRef'] = fixtures.write_ref(root, 'observations.json', json.dumps(packet, allow_nan=True).encode(), raw=True)
    fixtures.write_ref(root, 'diagnosis-manifest.json', manifest)
    return diagnosis.build_diagnosis(root, 'diagnosis-manifest.json')


def invalid(report):
    assert report['status'] == 'invalid', report
    assert report['qualityAccepted'] is False and report['freshSemanticValidation'] is False
    assert report['errors']


def test_historical_failure_and_later_success_preserve_separate_observed_paths(diagnosis, tmp_path):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    report = evaluate(diagnosis, root, manifest, packet)
    assert report['status'] == 'incomplete', report
    old, new = report['rows']
    assert old['recordId'] == 'historical-failure'
    assert new['recordId'] == 'later-success'
    assert old['identity']['jobId'] != new['identity']['jobId']
    assert old['stageFacts']['scan']['eventCount'] == 27
    assert new['stageFacts']['evaluation']['assessedCount'] == 4
    assert new['stageFacts']['evaluation']['publishedAssessmentRecordCount'] == 1
    assert new['stageFacts']['evaluation']['duplicateSuppressedCount'] == 1
    assert new['stageFacts']['evaluation']['targetLimitedCount'] == 2
    assert report['qualityAccepted'] is False and report['freshSemanticValidation'] is False
    assert report['causalConclusion'] == 'not_established'


def test_stored_artifacts_and_missing_stages_never_imply_completion_or_zero(diagnosis, tmp_path):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    report = evaluate(diagnosis, root, manifest, packet)
    row = report['rows'][0]
    assert row['stageFacts']['avVerification']['artifactCount'] == 2
    assert row['stageFacts']['avVerification']['completedCount'] is None
    assert row['stageFacts']['avVerification']['rejectedCount'] is None
    assert row['stageFacts']['evaluation']['duplicateSuppressedCount'] is None
    assert row['stageFacts']['evaluation']['targetLimitedCount'] is None
    assert row['observedFlow']['avRejectionRecorded'] is None
    assert row['observedFlow']['evaluationSuppressionRecorded'] is None
    assert row['axes'] == {'coverage': 'unknown', 'modelFinding': 'unknown', 'independentLabel': 'unjudged'}
    assert row['missingReasons']



@pytest.mark.parametrize('field,value', [('recordId', 'unregistered-row'), ('jobId', fixtures.binding(9)['jobId']),
    ('resultVersion', 2), ('sourceSha256', fixtures.sha(b'other-source'))])
def test_observation_identity_must_match_the_exact_registered_run(diagnosis, tmp_path, field, value):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    packet['rows'][0][field] = value
    invalid(evaluate(diagnosis, root, manifest, packet))


@pytest.mark.parametrize('target', ['registry', 'observations', 'provenance'])
def test_wrong_reference_or_packet_binding_hash_is_invalid(diagnosis, tmp_path, target):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    if target == 'registry': packet['registrySha256'] = '0' * 64
    elif target == 'provenance': packet['rows'][0]['provenance'][0]['ref']['sha256'] = '0' * 64
    manifest['observationsRef'] = fixtures.write_ref(root, 'observations.json', packet)
    if target == 'observations': manifest['observationsRef']['sha256'] = '0' * 64
    fixtures.write_ref(root, 'diagnosis-manifest.json', manifest)
    invalid(diagnosis.build_diagnosis(root, 'diagnosis-manifest.json'))


@pytest.mark.parametrize('value', [True, -1, 1.5, float('nan'), float('inf')])
def test_stage_counters_are_finite_nonnegative_integers(diagnosis, tmp_path, value):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    packet['rows'][0]['stages']['scan']['eventCount'] = value
    invalid(evaluate(diagnosis, root, manifest, packet))


@pytest.mark.parametrize('damage', ['schema', 'duplicate-row', 'unknown-stage', 'arbitrary-pointer', 'raw-body'])
def test_ambiguous_or_unbounded_observation_schema_is_rejected(diagnosis, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    if damage == 'schema': packet['schemaVersion'] = True
    elif damage == 'duplicate-row': packet['rows'].append(copy.deepcopy(packet['rows'][0]))
    elif damage == 'unknown-stage': packet['rows'][0]['stages']['inventedStage'] = {'eventCount': 1}
    elif damage == 'arbitrary-pointer': packet['rows'][0]['provenance'][0]['keys'] = ['jobs[*].rawPayload']
    else: packet['rows'][0]['rawProviderBody'] = 'SYNTHETIC_RAW_PROVIDER_BODY_729438'
    report = evaluate(diagnosis, root, manifest, packet)
    invalid(report)
    assert not fixtures.contains_text(report, 'SYNTHETIC_RAW_PROVIDER_BODY_729438')


def test_partial_and_empty_publication_remain_observations_without_absence_claim(diagnosis, tmp_path):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    packet['rows'][1]['stages']['runtime']['state'] = 'partial'
    packet['rows'][1]['stages']['publication'] = {'candidateCount': 0, 'ranges': []}
    packet['rows'][1]['stages']['evaluation']['publishedAssessmentRecordCount'] = 0
    report = evaluate(diagnosis, root, manifest, packet)
    assert report['status'] == 'incomplete', report
    row = report['rows'][1]
    assert row['stageFacts']['runtime']['state'] == 'partial'
    assert row['stageFacts']['publication']['candidateCount'] == 0
    assert row['axes']['modelFinding'] == 'unknown'
    assert row['axes']['independentLabel'] == 'unjudged'
    assert report['causalConclusion'] == 'not_established'


@pytest.mark.parametrize('claim', ['fresh-validation', 'root-cause', 'accuracy'])
def test_packets_cannot_claim_new_semantic_validation_or_causal_accuracy(diagnosis, tmp_path, claim):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    row = packet['rows'][0]
    if claim == 'fresh-validation':
        row['recordedOutcome'] = {'label': 'historical_goal_miss_and_false_goal_publication',
                                  'evidenceType': 'documented_claim', 'freshSemanticValidation': True}
        row['provenance'].append({**row['provenance'][0], 'stage': 'recordedOutcome'})
    elif claim == 'root-cause': row['rootCause'] = 'model_failure'
    else: row['stages']['publication']['semanticAccuracy'] = 1
    invalid(evaluate(diagnosis, root, manifest, packet))


def test_previous_documented_outcome_retains_its_age_and_claim_status(diagnosis, tmp_path):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    row = packet['rows'][0]
    outcome = {'label': 'historical_goal_miss_and_false_goal_publication',
               'evidenceType': 'documented_claim', 'freshSemanticValidation': False}
    row['recordedOutcome'] = outcome
    row['provenance'].append({**row['provenance'][0], 'stage': 'recordedOutcome'})
    report = evaluate(diagnosis, root, manifest, packet)
    assert report['rows'][0]['recordedOutcome'] == outcome
    assert report['freshSemanticValidation'] is False and report['qualityAccepted'] is False


def test_cli_creates_only_a_new_report_without_modifying_any_inputs(diagnosis, tmp_path):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    evaluate(diagnosis, root, manifest, packet)
    before = {p.relative_to(root): p.read_bytes() for p in root.rglob('*') if p.is_file()}
    command = [sys.executable, str(SCRIPT), '--root', str(root), '--manifest', 'diagnosis-manifest.json',
               '--output', 'diagnosis-report.json']
    result = subprocess.run(command, capture_output=True, text=True, timeout=15)
    assert result.returncode == 3, result.stdout + result.stderr
    saved = (root / 'diagnosis-report.json').read_bytes()
    for relative, data in before.items(): assert (root / relative).read_bytes() == data
    assert set(p.relative_to(root) for p in root.rglob('*') if p.is_file()) == set(before) | {Path('diagnosis-report.json')}
    assert json.loads(saved)['freshSemanticValidation'] is False
    assert subprocess.run(command, capture_output=True, text=True, timeout=15).returncode == 2
    assert (root / 'diagnosis-report.json').read_bytes() == saved



@pytest.mark.parametrize('damage', ['assessed-pool', 'disjoint-pool', 'selected-events', 'published-records'])
def test_comparable_same_result_counters_cannot_contradict_their_pool(diagnosis, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    stages = packet['rows'][1]['stages']
    if damage == 'assessed-pool': stages['evaluation']['assessedCount'] = 5
    elif damage == 'disjoint-pool': stages['evaluation']['targetLimitedCount'] = 3
    elif damage == 'selected-events': stages['matching']['selectedDistinctEventCount'] = 5
    else: stages['evaluation']['publishedAssessmentRecordCount'] = 5
    invalid(evaluate(diagnosis, root, manifest, packet))


def test_known_stage_requires_its_own_matching_provenance(diagnosis, tmp_path):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    packet['rows'][0]['provenance'] = [p for p in packet['rows'][0]['provenance'] if p['stage'] != 'scan']
    invalid(evaluate(diagnosis, root, manifest, packet))


def test_explicit_completion_count_is_not_limited_by_retained_artifact_count(diagnosis, tmp_path):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    packet['rows'][0]['stages']['avVerification']['completedCount'] = 7
    report = evaluate(diagnosis, root, manifest, packet)
    assert report['status'] == 'incomplete', report
    facts = report['rows'][0]['stageFacts']['avVerification']
    assert facts['completedCount'] == 7 and facts['artifactCount'] == 2



@pytest.mark.parametrize('published,assessments', [(0, 1), (1, 4)])
def test_published_assessment_records_cannot_exceed_published_candidates(diagnosis, tmp_path, published, assessments):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    row = packet['rows'][1]
    row['stages']['publication'] = {'candidateCount': published, 'ranges': [] if published == 0 else [
        {'startSeconds': 150, 'endSeconds': 185}]}
    row['stages']['evaluation']['publishedAssessmentRecordCount'] = assessments
    report = evaluate(diagnosis, root, manifest, packet)
    invalid(report)
    assert report['errors'] == ['inconsistent_counts']


@pytest.mark.parametrize('damage,error', [
    ('selected-request', 'request_binding_mismatch'), ('omitted-request', 'request_binding_mismatch'),
    ('publication-outside', 'interval_outside_selected_scope'), ('effective-outside', 'interval_outside_selected_scope'),
    ('expected-outside', 'interval_outside_selected_scope'), ('uncited-axis', 'uncited_observation'),
    ('branch-overclaim', 'branch_scope_overclaim')])
def test_request_interval_axis_and_branch_boundaries(diagnosis, tmp_path, damage, error):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    row = packet['rows'][0]
    if damage == 'selected-request': row['request'] = {'rangeMode': 'selected', 'requestedRange': {'startSeconds': 151, 'endSeconds': 200}}
    elif damage == 'omitted-request': row['request'] = {'rangeMode': 'omitted', 'requestedRange': None}
    elif damage == 'publication-outside': row['stages']['publication']['ranges'] = [{'startSeconds': 149, 'endSeconds': 179}]
    elif damage == 'effective-outside': row['request'] = {'effectiveAnalysisRanges': [{'start': 149, 'end': 179}]}
    elif damage == 'expected-outside': row['request'] = {'expectedAnalysisRange': [149, 179]}
    elif damage == 'uncited-axis': row['axes'] = {'coverage': 'full'}
    else:
        row['scopedBranchObservations'] = [{'scopeEnum': 'one_saved_coarse_seed_lineage_not_whole_job',
            'wholeJobCountsImplied': True, 'semanticRootCauseImplied': False}]
        row['provenance'].append({**row['provenance'][0], 'stage': 'scopedBranchObservations'})
    if 'request' in row: row['provenance'].append({**row['provenance'][0], 'stage': 'request'})
    report = evaluate(diagnosis, root, manifest, packet)
    invalid(report)
    assert report['errors'] == [error]



@pytest.mark.parametrize('unknown', ['publication', 'duplicates', 'target-limit'])
def test_known_disjoint_counter_lower_bounds_reject_with_one_unknown(diagnosis, tmp_path, unknown):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    stages = packet['rows'][1]['stages']
    evaluation = stages['evaluation']
    evaluation.update(totalPoolCount=4, duplicateSuppressedCount=3, targetLimitedCount=3,
                      publishedAssessmentRecordCount=None)
    stages['publication'].update(candidateCount=3, ranges=None)
    if unknown == 'publication':
        stages['publication']['candidateCount'] = None
    elif unknown == 'duplicates':
        evaluation['duplicateSuppressedCount'] = None
    else:
        evaluation['targetLimitedCount'] = None
    report = evaluate(diagnosis, root, manifest, packet)
    invalid(report)
    assert report['errors'] == ['inconsistent_counts']


@pytest.mark.parametrize('artifacts,objects,nulls', [(0, 1, None), (0, None, 1), (2, 2, 1)])
def test_saved_av_subsets_and_their_known_sum_fit_the_artifact_inventory(
        diagnosis, tmp_path, artifacts, objects, nulls):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    packet['rows'][0]['stages']['avVerification'].update(artifactCount=artifacts,
        savedCandidateObjectCount=objects, savedNullCandidateCount=nulls,
        completedCount=None, rejectedCount=None, errorCount=None)
    report = evaluate(diagnosis, root, manifest, packet)
    invalid(report)
    assert report['errors'] == ['inconsistent_counts']


@pytest.mark.parametrize('case', ['partial-pool', 'partial-av', 'unknown-av-total'])
def test_partial_counter_lower_bounds_preserve_unknowns_and_separate_request_scope(diagnosis, tmp_path, case):
    root = tmp_path / 'evidence'
    manifest, packet = inputs(root)
    row = packet['rows'][1]
    if case == 'partial-pool':
        row['stages']['evaluation'].update(duplicateSuppressedCount=2, targetLimitedCount=None)
    elif case == 'partial-av':
        row['stages']['avVerification'].update(artifactCount=2, savedCandidateObjectCount=1,
            savedNullCandidateCount=None, completedCount=7, rejectedCount=None, errorCount=None)
    else:
        row['stages']['avVerification'].update(artifactCount=None, savedCandidateObjectCount=3,
            savedNullCandidateCount=4, completedCount=1, rejectedCount=None, errorCount=None)
    report = evaluate(diagnosis, root, manifest, packet)
    assert report['status'] == 'incomplete' and report['errors'] == [], report
    facts = report['rows'][1]['stageFacts']
    if case == 'partial-pool':
        assert facts['evaluation']['duplicateSuppressedCount'] == 2
        assert facts['evaluation']['targetLimitedCount'] is None
        assert report['rows'][1]['observedFlow']['targetLimitRecorded'] is None
    elif case == 'partial-av':
        assert facts['avVerification']['artifactCount'] == 2
        assert facts['avVerification']['savedNullCandidateCount'] is None
        assert facts['avVerification']['completedCount'] == 7
    else:
        assert facts['avVerification']['artifactCount'] is None
        assert facts['avVerification']['savedCandidateObjectCount'] == 3
        assert facts['avVerification']['savedNullCandidateCount'] == 4
        assert facts['avVerification']['completedCount'] == 1
    assert report['qualityAccepted'] is False and report['freshSemanticValidation'] is False
