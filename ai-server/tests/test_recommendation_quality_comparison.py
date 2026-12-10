"""Synthetic dry-run contracts establish no model support, quality, or execution approval."""
import copy
from decimal import Decimal
import importlib.util
import json
from pathlib import Path
import socket
import subprocess
import sys

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/recommendation_quality_comparison.py'


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


helpers = load(Path(__file__).with_name('test_recommendation_quality_diagnosis.py'), 'q02_comparison_helpers')
f = helpers.fixtures


@pytest.fixture
def comparison(monkeypatch):
    def offline(*args, **kwargs): pytest.fail('Offline comparison attempted network access')
    monkeypatch.setattr(socket, 'socket', offline)
    monkeypatch.setattr(socket, 'create_connection', offline)
    monkeypatch.syspath_prepend(str(SCRIPT.parent))
    loaded = set(sys.modules)
    module = load(SCRIPT, 'comparison_test_subject')
    assert not any(name == 'app' or name.startswith('app.') for name in set(sys.modules) - loaded)
    return module


def inputs(root):
    registry_manifest, packet = helpers.inputs(root)
    diagnosis = load(SCRIPT.with_name('recommendation_quality_diagnosis.py'), 'q02_comparison_subject')
    diagnosis_ref = f.write_ref(root, 'diagnosis-report.json', helpers.evaluate(diagnosis, root, registry_manifest, packet))
    controls = {name + 'Ref': f.write_ref(root, name + '.txt', b'synthetic shared bytes', raw=True)
                for name in ('prompt', 'policy', 'preprocessing')}
    generation = {'schemaVersion': 1, 'sdkVersion': 'fixture-sdk-1', 'structuredResponseSha256': f.sha(b'schema'),
        'inputKinds': ['video', 'audio'], 'temperature': 0, 'topP': 1, 'maxOutputTokens': 100,
        'thinkingMode': 'budgeted', 'thinkingBudgetTokens': 50, 'seed': 7}
    controls['generationRef'] = f.write_ref(root, 'generation.json', generation)
    controls['requestPolicyRef'] = f.write_ref(root, 'request-policy.json', {'schemaVersion': 1,
        'requiresReservationPerCall': True, 'unreservedAutoCallsDisabled': True,
        'allHttpIncludesRetriesAndFollowups': True})
    arms = []
    for index, model in enumerate(('fixture-model', 'fixture-upper-model')):
        support = {'schemaVersion': 1, 'model': model, 'sdkVersion': 'fixture-sdk-1', 'verified': True,
                   'inputKinds': ['video', 'audio'], 'structuredResponse': True, 'thinkingCompatible': True}
        pricing = {'schemaVersion': 1, 'model': model, 'verified': True, 'inputUsdPerMillion': index + 1,
            'outputUsdPerMillion': (index + 1) * 2, 'thinkingUsdPerMillion': (index + 1) * 3,
            'countTokensUsdPerCall': .001, 'otherHttpUsdPerCall': .002}
        arms.append({'armId': f'arm-{index}', 'blindId': f'blind-{index}', 'model': model,
            'exogenousFingerprint': None, 'modelProfileFingerprint': None, 'requestLineage': [],
            'supportRef': f.write_ref(root, f'support-{index}.json', support),
            'pricingRef': f.write_ref(root, f'pricing-{index}.json', pricing)})
    source = {'sourceGroupId': 'group-0', 'sourceSha256': f.sha(b'source-0'), 'durationSeconds': 300}
    return {'schemaVersion': 1, 'registryRef': registry_manifest['registryRef'], 'diagnosisRef': diagnosis_ref,
        'comparisonKind': 'D_FIXED', 'source': {**source, 'proofRef': f.write_ref(root, 'source-proof.json',
            {'schemaVersion': 1, **source})}, 'codeRevision': 'fixture-code-v1', 'purposeSha256': f.sha(b'purpose'),
        'rangeMode': 'selected', 'requestedRange': {'startSeconds': 150, 'endSeconds': 200},
        'candidate': {'minSeconds': 30, 'maxSeconds': 50, 'maxCount': 2},
        'modelRoutingScope': ['avVerification'], 'controls': controls,
        'input': {'initialPayloadRef': f.write_ref(root, 'initial.json', {'synthetic': 'shared initial packet'}),
            'clockMapRef': f.write_ref(root, 'clock.json', {'synthetic': 'original coordinates'}),
            'selectionRef': f.write_ref(root, 'selection.json', {'synthetic': 'pre-registered selection'}),
            'selectionKind': 'neutral_preregistered', 'preRegistered': True},
        'limits': {'inputTokensPerGenerate': 1000, 'outputTokensPerGenerate': 100, 'thinkingTokensPerGenerate': 50,
            'generateContentCalls': 2, 'countTokensCalls': 3, 'otherHttpCalls': 1, 'allHttpCalls': 6,
            'reservationCeilingUsd': .05}, 'arms': arms,
        'budgetRef': f.write_ref(root, 'budget.json', {'schemaVersion': 1, 'capturedAtUtc': '2026-12-10T00:00:00Z',
            'maxJobUsd': .05, 'ownerRemainingUsd': 1, 'serviceRemainingUsd': 1, 'dayRemainingUsd': 1,
            'maxJobCalls': 10, 'ownerRemainingCalls': 24, 'serviceRemainingCalls': 24, 'dayRemainingCalls': 24}),
        'pilot': {'repeats': 1, 'order': [['arm-0', 'arm-1']], 'blind': True, 'seedControl': 'fixed'}}


def seal(comparison, manifest):
    fingerprint = comparison.exogenous_fingerprint(manifest)
    for arm in manifest['arms']:
        arm['exogenousFingerprint'] = fingerprint
        arm['modelProfileFingerprint'] = comparison.model_profile_fingerprint(arm, fingerprint) if all(
            arm.get(key) is not None for key in ('model', 'supportRef', 'pricingRef')) else None


def evaluate(comparison, root, manifest, *, reseal=True):
    if reseal: seal(comparison, manifest)
    f.write_ref(root, 'comparison-manifest.json', manifest)
    return comparison.build_comparison(root, 'comparison-manifest.json')


def never_execute(report):
    assert report['executionAllowed'] is False and report['qualityAccepted'] is False
    assert report['providerCalls'] == 0 and report['actualEffectEstablished'] is False
    assert report['generalizationClaimAllowed'] is False


@pytest.mark.parametrize('selection', ['neutral_preregistered', 'known_regression'])
def test_fixed_packet_preserves_selection_class_and_only_future_stage_interpretation(comparison, tmp_path, selection):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    manifest['input']['selectionKind'] = selection
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'ready' and report['localManifestReady'] is True, report
    assert report['packetSelectionClass'] == selection
    assert report['permittedFutureInterpretation'] == 'stage_response_difference'
    never_execute(report)
    assert [Decimal(row['worstCaseCostUsd']) for row in report['arms']] == [Decimal('.0077'), Decimal('.0104')]
    assert Decimal(report['pairWorstCaseCostUsd']) == Decimal('.0181')
    assert report['pairWorstCaseCalls'] == 12 and [arm['worstCaseCalls'] for arm in report['arms']] == [6, 6]



def change_ref(root, owner, key, **changes):
    path = owner[key]['path']
    value = json.loads((root / path).read_bytes())
    value.update(changes)
    owner[key] = f.write_ref(root, path, value)


def test_adaptive_child_packets_may_differ_but_only_total_routing_effect_can_be_interpreted(comparison, tmp_path):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    manifest.update(comparisonKind='E_ADAPTIVE', modelRoutingScope=['scan', 'matching'])
    for index, arm in enumerate(manifest['arms']):
        arm['requestLineage'] = [
            {'requestId': 'initial', 'parentId': None, 'inputRef': manifest['input']['initialPayloadRef'],
             'sourceSha256': manifest['source']['sourceSha256'], 'startSeconds': 150, 'endSeconds': 200, 'reason': 'initial'},
            {'requestId': 'child', 'parentId': 'initial', 'inputRef': f.write_ref(root, f'child-{index}.json', {'arm': index}),
             'sourceSha256': manifest['source']['sourceSha256'], 'startSeconds': 152 + index, 'endSeconds': 180 + index,
             'reason': 'model_selected_followup'}]
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'ready', report
    assert report['permittedFutureInterpretation'] == 'routing_regime_total_effect'
    never_execute(report)


@pytest.mark.parametrize('field', ['policyRef', 'thinkingTokensPerGenerate', 'temperature', 'initialPayloadRef'])
def test_per_arm_non_model_overrides_cannot_masquerade_as_model_only(comparison, tmp_path, field):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    manifest['arms'][1][field] = .5
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'invalid', report
    never_execute(report)


@pytest.mark.parametrize('missing', ['upper-model', 'support', 'price', 'thinking-price', 'packet', 'fixed-seed', 'call-quota', 'ledger'])
def test_missing_proof_stays_incomplete_without_model_or_zero_cost_defaults(comparison, tmp_path, missing):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    if missing == 'upper-model': manifest['arms'][1]['model'] = None
    elif missing == 'support': manifest['arms'][1]['supportRef'] = None
    elif missing == 'price': manifest['arms'][1]['pricingRef'] = None
    elif missing == 'thinking-price': change_ref(root, manifest['arms'][1], 'pricingRef', thinkingUsdPerMillion=None)
    elif missing == 'packet': manifest['input']['initialPayloadRef'] = None
    elif missing == 'fixed-seed': change_ref(root, manifest['controls'], 'generationRef', seed=None)
    elif missing == 'call-quota': change_ref(root, manifest, 'budgetRef', ownerRemainingCalls=None)
    else: manifest['budgetRef'] = None
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'incomplete' and report['localManifestReady'] is False, report
    if missing in ('price', 'thinking-price'): assert report['arms'][1]['worstCaseCostUsd'] is None
    never_execute(report)


@pytest.mark.parametrize('limit', ['ownerRemainingUsd', 'serviceRemainingUsd', 'dayRemainingUsd', 'maxJobUsd',
    'ownerRemainingCalls', 'serviceRemainingCalls', 'dayRemainingCalls', 'maxJobCalls'])
def test_budget_must_fit_both_arms_together_and_each_job(comparison, tmp_path, limit):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    remaining = (5 if limit == 'maxJobCalls' else 10) if limit.endswith('Calls') else (.009 if limit == 'maxJobUsd' else .015)
    change_ref(root, manifest, 'budgetRef', **{limit: remaining})
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'incomplete', report
    assert Decimal(report['pairWorstCaseCostUsd']) == Decimal('.0181')
    assert report['pairWorstCaseCalls'] == 12 and [arm['worstCaseCalls'] for arm in report['arms']] == [6, 6]
    never_execute(report)


@pytest.mark.parametrize('damage', ['source', 'range', 'request-fingerprint', 'model-profile', 'http-sum'])
def test_source_scope_fingerprints_and_all_http_accounting_are_bound(comparison, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    seal(comparison, manifest)
    if damage == 'source': manifest['source']['sourceSha256'] = f.sha(b'wrong source')
    elif damage == 'range': manifest['requestedRange']['endSeconds'] = 301
    elif damage == 'request-fingerprint': manifest['arms'][1]['exogenousFingerprint'] = '0' * 64
    elif damage == 'model-profile': manifest['arms'][1]['modelProfileFingerprint'] = '0' * 64
    else: manifest['limits']['allHttpCalls'] = 5
    report = evaluate(comparison, root, manifest, reseal=False)
    assert report['status'] == 'invalid', report
    never_execute(report)


@pytest.mark.parametrize('damage', ['support-incompatible', 'unreserved-calls', 'wrong-ref-sha', 'negative-price', 'output-cap', 'thinking-cap', 'unsafe-path', 'noninteger-quota'])
def test_known_incompatibility_and_bad_proof_are_invalid(comparison, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    if damage == 'support-incompatible': change_ref(root, manifest['arms'][1], 'supportRef', thinkingCompatible=False)
    elif damage == 'unreserved-calls': change_ref(root, manifest['controls'], 'requestPolicyRef', unreservedAutoCallsDisabled=False)
    elif damage == 'negative-price': change_ref(root, manifest['arms'][1], 'pricingRef', inputUsdPerMillion=-1)
    elif damage == 'output-cap': change_ref(root, manifest['controls'], 'generationRef', maxOutputTokens=101)
    elif damage == 'thinking-cap': change_ref(root, manifest['controls'], 'generationRef', thinkingBudgetTokens=51)
    elif damage == 'unsafe-path': manifest['diagnosisRef']['path'] = 'C:/Users/Fixture/private.json'
    elif damage == 'noninteger-quota': change_ref(root, manifest, 'budgetRef', ownerRemainingCalls=24.5)
    else: manifest['diagnosisRef']['sha256'] = '0' * 64
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'invalid', report
    never_execute(report)
    assert not f.contains_text(report, 'C:/Users/Fixture/private.json')


def test_repeated_pair_cost_includes_both_arms_for_every_repeat(comparison, tmp_path):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    manifest['pilot'].update(repeats=2, order=[['arm-0', 'arm-1'], ['arm-1', 'arm-0']])
    change_ref(root, manifest, 'budgetRef', ownerRemainingUsd=.02)
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'incomplete', report
    assert Decimal(report['pairWorstCaseCostUsd']) == Decimal('.0362')
    assert report['pairWorstCaseCalls'] == 24
    never_execute(report)


def test_cli_is_create_only_and_preserves_current_and_historical_input_bytes(comparison, tmp_path):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    evaluate(comparison, root, manifest)
    before = {p.relative_to(root): p.read_bytes() for p in root.rglob('*') if p.is_file()}
    command = [sys.executable, str(SCRIPT), '--root', str(root), '--manifest', 'comparison-manifest.json', '--output', 'dry-run.json']
    result = subprocess.run(command, capture_output=True, text=True, timeout=15)
    assert result.returncode == 0, result.stdout + result.stderr
    saved = (root / 'dry-run.json').read_bytes()
    never_execute(json.loads(saved))
    for relative, original in before.items(): assert (root / relative).read_bytes() == original
    assert subprocess.run(command, capture_output=True, text=True, timeout=15).returncode == 2
    assert (root / 'dry-run.json').read_bytes() == saved



def test_arm_label_renames_preserve_exogenous_and_model_profile_fingerprints(comparison, tmp_path):
    manifest = inputs(tmp_path / 'evidence')
    renamed = copy.deepcopy(manifest)
    labels = {'arm-0': 'renamed-a', 'arm-1': 'renamed-b'}
    for arm in renamed['arms']:
        arm['armId'] = labels[arm['armId']]
        arm['blindId'] = 'renamed-' + arm['blindId']
    renamed['pilot']['order'] = [[labels[name] for name in pair] for pair in manifest['pilot']['order']]
    fingerprint = comparison.exogenous_fingerprint(manifest)
    assert comparison.exogenous_fingerprint(renamed) == fingerprint
    for original, changed in zip(manifest['arms'], renamed['arms']):
        assert comparison.model_profile_fingerprint(original, fingerprint) == comparison.model_profile_fingerprint(changed, fingerprint)




@pytest.mark.parametrize('damage', ['source', 'scope', 'initial-packet'])
def test_adaptive_lineage_must_bind_source_scope_and_shared_initial_packet(comparison, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    manifest['comparisonKind'] = 'E_ADAPTIVE'
    node = {'requestId': 'initial', 'parentId': None, 'inputRef': manifest['input']['initialPayloadRef'],
            'sourceSha256': manifest['source']['sourceSha256'], 'startSeconds': 150, 'endSeconds': 200, 'reason': 'initial'}
    if damage == 'source': node['sourceSha256'] = f.sha(b'other source')
    elif damage == 'scope': node['startSeconds'] = 149
    else: node['inputRef'] = f.write_ref(root, 'wrong-initial.json', {'synthetic': 'different initial packet'})
    manifest['arms'][0]['requestLineage'] = [node]
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'invalid', report
    never_execute(report)



def test_contradictory_partial_diagnosis_cannot_reach_comparison_readiness(comparison, tmp_path):
    root = tmp_path / 'evidence'
    manifest = inputs(root)
    packet = json.loads((root / 'observations.json').read_bytes())
    stages = packet['rows'][1]['stages']
    stages['evaluation'].update(totalPoolCount=4, duplicateSuppressedCount=3,
        targetLimitedCount=3, publishedAssessmentRecordCount=None)
    stages['publication'].update(candidateCount=None, ranges=None)
    diagnosis = load(SCRIPT.with_name('recommendation_quality_diagnosis.py'), 'q02_partial_counter_subject')
    prior = helpers.evaluate(diagnosis, root, {'schemaVersion': 1, 'registryRef': manifest['registryRef']}, packet)
    manifest['diagnosisRef'] = f.write_ref(root, 'diagnosis-report.json', prior)
    report = evaluate(comparison, root, manifest)
    assert report['status'] == 'invalid' and report['localManifestReady'] is False, report
    assert report['errors'] == ['invalid_prior_report']
    assert prior['status'] == 'invalid' and prior['errors'] == ['inconsistent_counts']
    never_execute(report)
