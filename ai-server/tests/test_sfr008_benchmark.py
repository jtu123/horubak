"""Synthetic unit records test the reporter, never actual benchmark acceptance."""
import copy
import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/sfr008_benchmark.py'
spec = importlib.util.spec_from_file_location('sfr008_benchmark', SCRIPT)
benchmark = importlib.util.module_from_spec(spec)
spec.loader.exec_module(benchmark)


def artifact(data):
    return {'data': data, 'sha256': benchmark.digest(data)}


def registry():
    slots = [{'id': f'{split}-{kind}-01', 'split': split, 'videoType': kind, 'source': None}
             for split in ('tuning', 'heldout') for kind in benchmark.VIDEO_TYPES]
    return {'schemaVersion': 1, 'splitUnit': 'independent_source_group', 'requiredGoalsPerSource': 2,
            'requiredRaters': 2, 'minimumHeldOutDuplicatePairs': 30, 'minimumHeldOutProtectedPairs': 30,
            'rubricVersion': benchmark.RUBRIC, 'gradeMax': 4, 'sourceSlots': slots}


def case():
    raters = ['fixture-human-1', 'fixture-human-2']
    labels = {}
    for name, grade, facts, strata in [('a', 4, ['one', 'two'], ['speech']),
                                      ('b', 3, ['two'], ['speech']),
                                      ('c', 0, ['three'], ['visual']),
                                      ('d', 1, ['four'], ['audio', 'silent'])]:
        raw = {'grade': grade, 'evaluable': True, 'evidenceCorrect': True}
        labels[name] = {'raw': {r: copy.deepcopy(raw) for r in raters}, **raw,
                        'majorEvidenceError': False, 'strata': strata, 'coreInfoIds': facts}
    pair = {'ids': ['a', 'b'], 'allowedSuppressions': [['a', 'b']], 'protected': False}
    pair['raw'] = {r: {'allowedSuppressions': [['a', 'b']], 'protected': False} for r in raters}
    protected = {'ids': ['a', 'c'], 'allowedSuppressions': [], 'protected': True}
    protected['raw'] = {r: {'allowedSuppressions': [], 'protected': True} for r in raters}
    return {'sourceSlotId': 'heldout-sports-01', 'purposeId': 'goal', 'purpose': 'Unit test only',
            'pool': artifact([{'id': name, 'evidence': ['unit-fixture']} for name in labels]),
            'candidateLabels': labels, 'pairLabels': [pair, protected]}


def policy():
    return {'identity': {'codeRevision': 'fixture', 'model': 'fixture', 'policyVersion': 'fixture',
                         'inputFingerprint': 'fixture', 'jobId': 'fixture', 'resultVersion': 1,
                         'sourceSha256': 'a' * 64},
            'state': 'completed', 'targetCount': 2, 'rankingIds': ['a', 'b', 'd', 'c'],
            'assessments': [{'candidateId': name, 'status': 'evaluated'} for name in 'abcd'],
            'plannedPairs': [['a', 'b']],
            'judgments': [{'representativeId': 'a', 'candidateId': 'b', 'duplicate': True}],
            'suppressionLinks': [['a', 'b']], 'retainedIds': ['a', 'd', 'c'],
            'targetLimitedIds': ['c'], 'publishedIds': ['a', 'd'],
            'mechanicalValidIds': list('abcd'),
            'usage': {'wallSeconds': 10, 'sourceDurationSeconds': 300, 'inputTokens': 10,
                      'outputTokens': 5, 'countTokensCalls': 1, 'generateContentCalls': 1,
                      'reservedCostUsd': .1, 'actualCostUsd': None, 'costEvidence': None,
                      'provenance': 'synthetic test only'}}


def test_empty_real_shape_registry_is_incomplete_not_pass():
    report = benchmark.evaluate(registry())
    assert report['status'] == 'incomplete'
    assert report['registeredSources'] == 0
    assert len([item for item in report['missing'] if item.startswith('source:')]) == 24
    assert report['metrics'] == {} and report['qualityAccepted'] is False


@pytest.mark.parametrize('field,value', [('rubricVersion', 'old-0-3'), ('gradeMax', 3),
                                        ('requiredRaters', 1), ('minimumHeldOutDuplicatePairs', 0)])
def test_frozen_rubric_and_minimum_requirements_cannot_be_lowered(field, value):
    manifest = registry()
    manifest[field] = value
    assert benchmark.evaluate(manifest)['status'] == 'invalid'


@pytest.mark.parametrize('damage', ['group', 'hash', 'exposed'])
def test_cross_split_source_leakage_is_invalid(damage):
    manifest = registry()
    for index, slot in enumerate(manifest['sourceSlots']):
        slot['source'] = {'sourceGroupId': f'source-{index}', 'sha256': f'{index:064x}',
                          'developmentExposed': False, 'provenance': 'unit fixture not real source'}
    original, heldout = manifest['sourceSlots'][0], manifest['sourceSlots'][12]
    if damage == 'group':
        heldout['source']['sourceGroupId'] = original['source']['sourceGroupId']
    elif damage == 'hash':
        heldout['source']['sha256'] = original['source']['sha256']
    else:
        heldout['source']['developmentExposed'] = True
    assert benchmark.evaluate(manifest)['status'] == 'invalid'


def test_ndcg_zero_gold_is_null_and_missing_outputs_contribute_zero():
    assert benchmark.ndcg([], {'a': 0}) is None
    assert benchmark.ndcg([], {'a': 4}) == 0
    assert benchmark.ndcg(['a'], {'a': 4, 'b': 1}) == pytest.approx(15 / (15 + 1 / math.log2(3)))
    with pytest.raises(ValueError):
        benchmark.ndcg(['a', 'a'], {'a': 4})


def test_unsearched_positive_stays_in_both_recall_denominators():
    labels, run = case(), policy()
    extra = {'ids': ['c', 'd'], 'allowedSuppressions': [['c', 'd']], 'protected': False}
    labels['pairLabels'].append(extra)
    metrics = benchmark.case_metrics(labels, run)
    assert metrics['pairSearchRecall'] == .5
    assert metrics['conditionalDecisionRecall'] == 1
    assert metrics['overallGoldRecall'] == .5
    assert metrics['automaticRemovalPrecision'] == 1


def test_wrong_containment_direction_is_a_wrong_judgment_and_removal():
    labels, run = case(), policy()
    run['judgments'][0].update(representativeId='b', candidateId='a')
    run['suppressionLinks'] = [['b', 'a']]
    run['retainedIds'] = ['b', 'd', 'c']
    run['publishedIds'] = ['b', 'd']
    metrics = benchmark.case_metrics(labels, run)
    assert metrics['judgmentPrecision'] == metrics['automaticRemovalPrecision'] == 0
    assert metrics['dedupInformationLost'] == ['one']


def test_target_count_loss_is_separate_and_unevaluated_is_not_omitted():
    labels, run = case(), policy()
    run['assessments'].pop()
    metrics = benchmark.case_metrics(labels, run)
    assert metrics['coverage'] == .75 and metrics['coverageCounts'] == [3, 4]
    assert metrics['dedupInformationLost'] == []
    assert metrics['targetInformationLost'] == ['three']
    assert metrics['protectedDeletionCount'] == 0
    assert metrics['coverageByStratum']['audio'] == {'numerator': 0, 'denominator': 1, 'value': 0}


def labels_bundle(manifest, cases=None):
    return {'schemaVersion': 1, 'rubricVersion': benchmark.RUBRIC, 'registrySha256': benchmark.digest(manifest),
            'raters': [{'id': name, 'kind': 'human', 'blind': True, 'provenance': 'synthetic unit fixture'}
                       for name in ('fixture-human-1', 'fixture-human-2')], 'cases': cases or []}


def one_registered():
    manifest = registry()
    next(slot for slot in manifest['sourceSlots'] if slot['id'] == 'heldout-sports-01')['source'] = {
        'sourceGroupId': 'unit-source', 'sha256': 'a' * 64, 'developmentExposed': False,
        'provenance': 'synthetic unit fixture'}
    return manifest


@pytest.mark.parametrize('damage', ['artifact_hash', 'registry_hash', 'grade', 'agent', 'duplicate_rater',
                                   'rubric', 'raw_disagreement', 'different_pool'])
def test_contradictory_labels_fail_closed(damage):
    manifest = one_registered()
    first = case()
    second = copy.deepcopy(first)
    second.update(purposeId='save', purpose='Another unit purpose')
    bundle = labels_bundle(manifest, [first, second])
    if damage == 'artifact_hash': first['pool']['sha256'] = '0' * 64
    elif damage == 'registry_hash': bundle['registrySha256'] = '0' * 64
    elif damage == 'grade': first['candidateLabels']['a']['grade'] = 5
    elif damage == 'agent': bundle['raters'][0]['kind'] = 'agent'
    elif damage == 'duplicate_rater': bundle['raters'][1] = copy.deepcopy(bundle['raters'][0])
    elif damage == 'rubric': bundle['rubricVersion'] = '0-3'
    elif damage == 'raw_disagreement': first['candidateLabels']['a']['raw']['fixture-human-2']['grade'] = 1
    else: second['pool'] = artifact([{'id': name, 'different': True} for name in 'abcd'])
    assert benchmark.evaluate(manifest, bundle)['status'] == 'invalid'


def test_missing_second_human_and_consensus_are_incomplete():
    manifest = one_registered()
    sample = case()
    sample['candidateLabels']['a'].pop('grade')
    bundle = labels_bundle(manifest, [sample])
    bundle['raters'].pop()
    report = benchmark.evaluate(manifest, bundle)
    assert report['status'] == 'incomplete'
    assert 'human-raters:2' in report['missing']


def test_run_cannot_use_public_result_alone_or_a_changed_pool():
    manifest = one_registered()
    bundle = labels_bundle(manifest, [case()])
    runs = {'schemaVersion': 1, 'registrySha256': benchmark.digest(manifest),
            'labelsSha256': benchmark.digest(bundle), 'cases': [{
                'sourceSlotId': 'heldout-sports-01', 'purposeId': 'goal',
                'candidatePoolSha256': '0' * 64, 'systems': {'policy': artifact({'publishedIds': ['a']})}}]}
    assert benchmark.evaluate(manifest, bundle, runs, mode='report')['status'] == 'invalid'


def test_cli_refuses_duplicate_json_keys_and_does_not_overwrite_inputs(tmp_path):
    broken = tmp_path / 'registry.json'
    broken.write_text('{"schemaVersion":1,"schemaVersion":1}', encoding='utf-8')
    output = tmp_path / 'report.json'
    run = subprocess.run([sys.executable, '-B', str(SCRIPT), 'validate', '--registry', str(broken),
                          '--output', str(output)], capture_output=True)
    assert run.returncode == 2 and json.loads(output.read_text())['status'] == 'invalid'
    original = broken.read_bytes()
    run = subprocess.run([sys.executable, '-B', str(SCRIPT), 'validate', '--registry', str(broken),
                          '--output', str(broken)], capture_output=True)
    assert run.returncode == 2 and broken.read_bytes() == original


def complete_fixture():
    """Full-size synthetic contract exercise; not real people/media/billing."""
    manifest = registry()
    for index, slot in enumerate(manifest['sourceSlots']):
        slot['source'] = {'sourceGroupId': f'unit-{index}', 'sha256': f'{index + 1:064x}',
                          'developmentExposed': False, 'provenance': 'unit fixture, not an actual original'}
    cases, run_cases = [], []
    for index, slot in enumerate(manifest['sourceSlots']):
        for purpose in ('first', 'second'):
            sample = case()
            sample.update(sourceSlotId=slot['id'], purposeId=purpose, purpose='Unit purpose ' + purpose)
            for name in 'abcd':
                sample['candidateLabels'][name]['strata'] = list(benchmark.STRATA)
            sample['candidateLabels']['a']['coreInfoIds'] = ['one', 'two', 'four']
            sample['candidateLabels']['b']['coreInfoIds'] = ['two', 'four']
            sample['pairLabels'] = []
            for pair, allowed in [(['a', 'b'], [['a', 'b']]), (['a', 'd'], [['a', 'd']]),
                                  (['b', 'd'], [['b', 'd']]), (['a', 'c'], []),
                                  (['b', 'c'], []), (['c', 'd'], [])]:
                answer = {'allowedSuppressions': allowed, 'protected': not bool(allowed)}
                sample['pairLabels'].append({'ids': pair, **copy.deepcopy(answer),
                    'raw': {name: copy.deepcopy(answer) for name in ('fixture-human-1', 'fixture-human-2')}})
            cases.append(sample)
            run = policy()
            run['identity'].update(jobId=f"unit-{slot['id']}-{purpose}", sourceSha256=slot['source']['sha256'],
                                   purpose=sample['purpose'], candidatePoolSha256=sample['pool']['sha256'])
            run['plannedPairs'] = [row['ids'] for row in sample['pairLabels']]
            run['judgments'] = [{'representativeId': pair[0], 'candidateId': pair[1], 'duplicate': True}
                                for pair in [('a', 'b'), ('a', 'd'), ('b', 'd')]]
            run['usage'].update(actualCostUsd=0, costEvidence=artifact({'unitFixtureNotActualInvoice': True}))
            perfect, reverse = list('abdc'), list('cdba')
            systems = {'time': artifact({'rankingIds': perfect if index % 2 == 0 else reverse, 'provenance': 'unit'}),
                       'keyword': artifact({'rankingIds': reverse if index % 2 == 0 else perfect, 'provenance': 'unit'}),
                       'restricted': artifact({'rankingIds': reverse, 'provenance': 'unit'}), 'policy': artifact(run)}
            run_cases.append({'sourceSlotId': slot['id'], 'purposeId': purpose,
                              'candidatePoolSha256': sample['pool']['sha256'], 'systems': systems})
    labels = labels_bundle(manifest, cases)
    usage = copy.deepcopy(run_cases[0]['systems']['policy']['data']['usage'])
    runs = {'schemaVersion': 1, 'registrySha256': benchmark.digest(manifest), 'labelsSha256': benchmark.digest(labels),
            'cases': run_cases, 'operational': artifact({'environment': 'synthetic-unit-only',
                'evidence': [{'id': 'unit-not-execution-proof', 'sha256': 'f' * 64}],
                'checks': {name: True for name in ('v1Compatibility', 'evaluationOffRestore', 'manualClipRestore',
                                                 'originalMediaReplay', 'zeroModelRestore')}}),
            'longWorkload': artifact({'workload': {'kind': 'max_candidate_pool', 'candidateIds': [f'unit-{i}' for i in range(600)]}, 'usage': usage,
                                     'accepted': True, 'provenance': 'unit-not-actual-workload'})}
    return manifest, labels, runs


def rehash_policy(runs, position=0):
    entry = runs['cases'][position]['systems']['policy']
    entry['sha256'] = benchmark.digest(entry['data'])


def test_ready_and_quality_pass_are_distinct_and_not_oracle_baselines():
    manifest, labels, runs = complete_fixture()
    ready = benchmark.evaluate(manifest, labels)
    assert ready['status'] == 'ready' and ready['qualityAccepted'] is False
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'pass' and report['qualityAccepted'] is True
    assert report['metrics']['rankingBySystem']['policy'] == 1
    assert report['metrics']['strongestBaseline'] == 'time'
    assert report['metrics']['rankingBySystem'][report['metrics']['strongestBaseline']] < 1
    assert report['metrics']['ndcgImprovement'] >= .05
    assert report['metrics']['usage']['actualCostUsd'] == 0
    assert report['metrics']['usage']['reservedCostUsd'] > 0


@pytest.mark.parametrize('damage', ['purpose', 'identity_pool', 'reused_job', 'unknown_rank', 'unplanned_judgment',
                                   'duplicate_assessment', 'target_partition', 'invalid_cost', 'raw_shape'])
def test_complete_record_contradictions_are_invalid(damage):
    manifest, labels, runs = complete_fixture()
    run = runs['cases'][0]['systems']['policy']['data']
    if damage == 'purpose': run['identity']['purpose'] = 'different purpose'
    elif damage == 'identity_pool': run['identity']['candidatePoolSha256'] = '0' * 64
    elif damage == 'reused_job': runs['cases'][1]['systems']['policy']['data']['identity']['jobId'] = run['identity']['jobId']; rehash_policy(runs, 1)
    elif damage == 'unknown_rank': run['rankingIds'].append('not-in-pool')
    elif damage == 'unplanned_judgment': run['plannedPairs'] = [['a', 'b']]
    elif damage == 'duplicate_assessment': run['assessments'].append(copy.deepcopy(run['assessments'][0]))
    elif damage == 'target_partition': run['targetLimitedIds'] = ['c', 'd']
    elif damage == 'invalid_cost': run['usage']['actualCostUsd'] = True
    else:
        labels['cases'][0]['candidateLabels']['a']['raw'] = []
        runs['labelsSha256'] = benchmark.digest(labels)
    rehash_policy(runs)
    assert benchmark.evaluate(manifest, labels, runs, mode='report')['status'] == 'invalid'


def test_full_public_only_artifact_is_incomplete_not_a_pass():
    manifest, labels, runs = complete_fixture()
    runs['cases'][0]['systems']['policy'] = artifact({'publishedIds': ['a']})
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete'
    assert any(value.startswith('policy:') for value in report['missing'])


def test_missing_actual_cost_or_operational_evidence_cannot_be_replaced_by_reservation():
    manifest, labels, runs = complete_fixture()
    run = runs['cases'][0]['systems']['policy']['data']
    run['usage']['actualCostUsd'] = None
    rehash_policy(runs)
    runs.pop('operational')
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete'
    assert report['metrics']['usage']['actualCostUsd'] is None
    assert report['metrics']['usage']['reservedCostUsd'] > 0
    assert any(value.startswith('actual-cost:') for value in report['missing'])
    assert 'operational' in report['missing']


def test_known_protected_loss_fails_and_remains_visible_when_other_data_is_missing():
    manifest, labels, runs = complete_fixture()
    position = 24  # First heldout case; tuning rows never decide pilot quality.
    run = runs['cases'][position]['systems']['policy']['data']
    run['judgments'].append({'representativeId': 'a', 'candidateId': 'c', 'duplicate': True})
    run.update(suppressionLinks=[['a', 'c']], retainedIds=['a', 'b', 'd'], publishedIds=['a', 'b'], targetLimitedIds=['d'])
    rehash_policy(runs, position)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'fail'
    assert {'protectedDeletion', 'dedupInformationPreserved'} <= set(report['failedChecks'])
    run['usage']['actualCostUsd'] = None
    rehash_policy(runs, position)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete' and 'protectedDeletion' in report['failedChecks']


def test_unlabeled_positive_is_unknown_not_an_assumed_false_positive():
    labels, run = case(), policy()
    run['plannedPairs'].append(['c', 'd'])
    run['judgments'].append({'representativeId': 'c', 'candidateId': 'd', 'duplicate': True})
    result = benchmark.case_metrics(labels, run)
    assert result['judgmentPrecision'] is None
    assert result['pairCounts']['unlabeledJudgments'] == 1


def test_null_idcg_in_complete_data_remains_incomplete_not_perfect():
    manifest, labels, runs = complete_fixture()
    for sample in labels['cases']:
        for row in sample['candidateLabels'].values():
            row['grade'] = 0
            for raw in row['raw'].values(): raw['grade'] = 0
    runs['labelsSha256'] = benchmark.digest(labels)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete'
    assert report['metrics']['rankingBySystem']['policy'] is None
    assert report['metrics']['ndcgImprovement'] is None


def test_two_purposes_cannot_double_count_minimum_independent_gold_pairs():
    manifest, labels, _ = complete_fixture()
    for sample in labels['cases']:
        sample['pairLabels'] = [row for row in sample['pairLabels'] if row['ids'] != ['b', 'd']]
    report = benchmark.evaluate(manifest, labels)
    assert report['status'] == 'incomplete' and 'heldout-duplicate-pairs:30' in report['missing']


@pytest.mark.parametrize('value', ['NaN', 'Infinity', '-Infinity'])
def test_nonfinite_json_is_rejected_before_reporting(tmp_path, value):
    source = tmp_path / 'bad.json'
    source.write_text('{"number":' + value + '}', encoding='utf-8')
    with pytest.raises(ValueError, match='Non-finite'):
        benchmark.read_json(source)


def test_oversized_input_is_bounded_before_json_parsing(tmp_path):
    source = tmp_path / 'large.json'
    with source.open('wb') as stream:
        stream.truncate(16 * 1024 * 1024 + 2)
    with pytest.raises(ValueError, match='16MiB'):
        benchmark.read_json(source)


def test_maximum_or_documented_equivalent_workload_does_not_require_ten_hour_original():
    manifest, labels, runs = complete_fixture()
    measured = runs['longWorkload']['data']
    assert measured['usage']['sourceDurationSeconds'] == 300
    measured['workload'] = {'kind': 'equivalent_workload', 'referenceCandidates': 600,
                            'rationale': 'Unit calibration description, not real performance evidence',
                            'evidence': artifact({'unitMeasuredCalibration': True})}
    runs['longWorkload'] = artifact(measured)
    assert benchmark.evaluate(manifest, labels, runs, mode='report')['status'] == 'pass'
    measured['workload'].pop('evidence')
    runs['longWorkload'] = artifact(measured)
    assert benchmark.evaluate(manifest, labels, runs, mode='report')['status'] == 'invalid'


def test_overall_recall_includes_missing_judgments_even_when_every_pair_was_searched():
    manifest, labels, runs = complete_fixture()
    for position in range(24, 48):
        runs['cases'][position]['systems']['policy']['data']['judgments'].pop()
        rehash_policy(runs, position)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'fail' and report['failedChecks'] == ['overallGoldRecall']
    assert report['metrics']['pairSearchRecall'] == 1
    assert report['metrics']['overallGoldRecall'] == pytest.approx(2 / 3)


def test_actual_removal_precision_gate_cannot_be_hidden_by_information_survival():
    manifest, labels, runs = complete_fixture()
    for position in (24, 25):
        for candidate in 'abd': labels['cases'][position]['candidateLabels'][candidate]['coreInfoIds'] = ['one']
        run = runs['cases'][position]['systems']['policy']['data']
        run['judgments'][0].update(representativeId='b', candidateId='a')
        run.update(suppressionLinks=[['b', 'a']], retainedIds=['b', 'd', 'c'], publishedIds=['b', 'd'])
        rehash_policy(runs, position)
    runs['labelsSha256'] = benchmark.digest(labels)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'fail' and report['failedChecks'] == ['automaticRemovalPrecision']
    assert report['metrics']['automaticRemovalPrecision'] == pytest.approx(22 / 24)


def test_coverage_and_ranking_improvement_use_the_frozen_thresholds():
    manifest, labels, runs = complete_fixture()
    for position in (24, 25, 26):
        runs['cases'][position]['systems']['policy']['data']['assessments'] = []
        rehash_policy(runs, position)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'fail' and report['failedChecks'] == ['coverage']
    assert report['metrics']['coverage'] == .875
    manifest, labels, runs = complete_fixture()
    for position in range(24, 48):
        ranking = list('cdba') if position == 24 else list('abdc')
        runs['cases'][position]['systems']['keyword'] = artifact({'rankingIds': ranking, 'provenance': 'unit'})
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'fail' and report['failedChecks'] == ['ndcgImprovement']
    assert 0 < report['metrics']['ndcgImprovement'] < .05


def test_evidence_stratum_decline_cannot_be_hidden_by_overall_ranking_gain():
    manifest, labels, runs = complete_fixture()
    for position, sample in enumerate(labels['cases']):
        for row in sample['candidateLabels'].values(): row['strata'] = [benchmark.STRATA[(position // 2) % 5]]
        if position >= 24 and (position // 2) % 5 == 2:
            run = runs['cases'][position]['systems']['policy']['data']
            run.update(rankingIds=list('cdba'), retainedIds=list('cda'), publishedIds=list('cd'), targetLimitedIds=['a'])
            rehash_policy(runs, position)
    runs['labelsSha256'] = benchmark.digest(labels)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'fail' and report['failedChecks'] == ['stratumDecline']
    assert report['metrics']['ndcgImprovement'] >= .05
    assert report['metrics']['evidenceStratumDelta']['action'] < -.05


@pytest.mark.parametrize('state', ['partial', 'failed', 'cancelled', 'interrupted'])
def test_partial_and_failed_runs_are_kept_in_metrics_but_cannot_pass(state):
    manifest, labels, runs = complete_fixture()
    runs['cases'][24]['systems']['policy']['data']['state'] = state
    rehash_policy(runs, 24)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete'
    assert len(report['metrics']['cases']) == 48
    assert any(item.startswith('incomplete-run:') for item in report['missing'])


@pytest.mark.parametrize('damage', ['published_order', 'retained_order', 'target_count', 'purpose_target'])
def test_target_selection_must_match_ranked_retained_order_and_fixed_purpose_count(damage):
    manifest, labels, runs = complete_fixture()
    run = runs['cases'][0]['systems']['policy']['data']
    if damage == 'published_order': run['publishedIds'].reverse()
    elif damage == 'retained_order': run['retainedIds'] = list('acd'); run['publishedIds'] = list('ac'); run['targetLimitedIds'] = ['d']
    elif damage == 'target_count': run['targetCount'] = True
    else:
        run = runs['cases'][1]['systems']['policy']['data']
        run.update(targetCount=1, publishedIds=['a'], targetLimitedIds=['d', 'c'])
        rehash_policy(runs, 1)
    rehash_policy(runs)
    assert benchmark.evaluate(manifest, labels, runs, mode='report')['status'] == 'invalid'


def mixed_stratum_fixture(informative_action=False):
    manifest, labels, runs = complete_fixture()
    for position, sample in enumerate(labels['cases']):
        for name, strata in zip('abcd', (['speech'], ['visual'], ['action'], ['audio', 'silent'])):
            sample['candidateLabels'][name]['strata'] = strata
        if informative_action:
            for name, grade in (('c', 1), ('d', 2)):
                sample['candidateLabels'][name]['grade'] = grade
                for raw in sample['candidateLabels'][name]['raw'].values(): raw['grade'] = grade
        run = runs['cases'][position]['systems']['policy']['data']
        run.update(rankingIds=list('abcd'), retainedIds=list('acd'), publishedIds=list('ac'), targetLimitedIds=['d'])
        rehash_policy(runs, position)
    runs['labelsSha256'] = benchmark.digest(labels)
    return manifest, labels, runs


def test_mixed_evidence_uses_only_stratum_gain_at_original_ranking_positions():
    manifest, labels, runs = mixed_stratum_fixture(informative_action=True)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    expected = 1 / math.log2(5) - (1 / math.log2(4) + 1 / math.log2(3)) / 2
    assert report['status'] == 'fail' and 'stratumDecline' in report['failedChecks']
    assert report['metrics']['ndcgImprovement'] > .05
    assert report['metrics']['evidenceStratumDelta']['audio'] == pytest.approx(expected)
    assert report['metrics']['evidenceStratumDelta']['silent'] == pytest.approx(expected)
    assert report['metrics']['evidenceStratumCounts']['audio'] == {
        'informativeCases': 24, 'measuredCases': 24, 'measuredSources': 12}


def test_uninformative_stratum_is_incomplete_without_hiding_an_observed_other_decline():
    manifest, labels, runs = mixed_stratum_fixture()
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete'
    assert 'stratumDecline' in report['failedChecks']
    assert report['metrics']['evidenceStratumDelta']['action'] is None
    assert report['metrics']['evidenceStratumDelta']['audio'] < -.05
    assert 'informative-evidence-stratum:action' in report['missing']


@pytest.mark.parametrize('field', ['grade', 'evaluable', 'evidenceCorrect', 'coreInfoIds', 'strata', 'majorEvidenceError'])
def test_null_consensus_is_incomplete_and_keeps_other_cases_and_all_measured_usage(field):
    manifest, labels, runs = complete_fixture()
    labels['cases'][0]['candidateLabels']['a'][field] = None
    runs['labelsSha256'] = benchmark.digest(labels)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete' and report['errors'] == []
    assert len(report['metrics']['cases']) == 47
    assert report['metrics']['usage']['runCount'] == 48
    assert report['metrics']['usage']['countTokensCalls'] == 48
    assert report['metrics']['unscoredCaseIds'] == ['tuning-lecture-01:first']


def test_null_consensus_does_not_hide_an_independent_measured_failure():
    manifest, labels, runs = complete_fixture()
    labels['cases'][0]['candidateLabels']['a']['grade'] = None
    runs['labelsSha256'] = benchmark.digest(labels)
    run = runs['cases'][24]['systems']['policy']['data']
    run['judgments'].append({'representativeId': 'a', 'candidateId': 'c', 'duplicate': True})
    run.update(suppressionLinks=[['a', 'c']], retainedIds=['a', 'b', 'd'], publishedIds=['a', 'b'], targetLimitedIds=['d'])
    rehash_policy(runs, 24)
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'incomplete'
    assert {'protectedDeletion', 'dedupInformationPreserved'} <= set(report['failedChecks'])


def test_source_sha_mismatch_is_rejected_after_the_changed_artifact_is_rehashed():
    manifest, labels, runs = complete_fixture()
    entry = runs['cases'][0]['systems']['policy']
    entry['data']['identity']['sourceSha256'] = 'f' * 64
    rehash_policy(runs)
    assert benchmark.artifact(entry)['identity']['sourceSha256'] == 'f' * 64
    report = benchmark.evaluate(manifest, labels, runs, mode='report')
    assert report['status'] == 'invalid'
    assert report['errors'] == ['Unbound run identity/source/purpose/pool']
