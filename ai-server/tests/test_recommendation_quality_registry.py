"""Synthetic local contract checks; these fixtures establish no model quality claim."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/recommendation_quality_registry.py'
VIDEO_TYPES = ('lecture', 'speech', 'podcast', 'interview', 'meeting', 'sports', 'game',
               'demonstration', 'vlog', 'screen_tutorial', 'music_performance', 'silent_scene')
META_FIELDS = ('codeRevision', 'configSha256', 'model', 'policyVersion', 'profileFingerprint')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def write_ref(root, relative, value, *, raw=False):
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    content = value if raw else json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
    path.write_bytes(content)
    return {'path': relative, 'sha256': sha(content)}


def save_manifest(root, manifest):
    return write_ref(root, 'manifest.json', manifest)


def metadata(kind, **changes):
    value = {'schemaVersion': 1, 'kind': kind, 'provenance': 'captured_metadata',
             'capturedAtUtc': '2026-12-10T00:00:00Z', 'codeRevision': 'fixture-code-v1',
             'configSha256': sha(b'synthetic effective config'), 'model': 'fixture-model',
             'policyVersion': 'fixture-policy-v1', 'profileFingerprint': sha(b'fixture profile')}
    value.update(changes)
    return value


def binding(index=0):
    return {'jobId': f'00000000-0000-4000-8000-{index:012d}', 'resultVersion': 1,
            'sourceGroupId': 'group-0', 'sourceSha256': sha(b'source-0'), 'purposeId': 'goal',
            'rangeMode': 'selected', 'requestedRange': {'startSeconds': 150, 'endSeconds': 200}}


def make_inputs(root):
    root.mkdir()
    groups, slots = [], []
    for index, (split, kind) in enumerate((split, kind) for split in ('tuning', 'heldout')
                                        for kind in VIDEO_TYPES):
        digest = sha(f'source-{index}'.encode())
        groups.append({'sourceGroupId': f'group-{index}', 'canonicalSourceSha256': digest,
                       'developmentExposed': False, 'variantSha256s': []})
        slots.append({'id': f'{split}-{kind}-01', 'split': split, 'videoType': kind,
                      'source': {'sourceGroupId': f'group-{index}', 'sha256': digest,
                                 'developmentExposed': False, 'provenance': 'synthetic only'}})
    evaluation = {'schemaVersion': 1, 'splitUnit': 'independent_source_group',
                  'requiredGoalsPerSource': 2, 'requiredRaters': 2, 'minimumHeldOutDuplicatePairs': 30,
                  'minimumHeldOutProtectedPairs': 30, 'rubricVersion': 'sfr008-purpose-0-4-v1',
                  'gradeMax': 4, 'sourceSlots': slots}
    run = {'id': 'historical-failure', **binding(), 'metadataRefs': [], 'evidenceRefs': []}
    run['metadataRefs'] = [write_ref(root, 'snapshots/run.json', metadata('run', **binding()))]
    manifest = {'schemaVersion': 1, 'evaluationSetRef': write_ref(root, 'evaluation-set.json', evaluation),
                'sourceGroups': groups, 'historicalRuns': [run],
                'latestCode': {'metadataRefs': [write_ref(root, 'snapshots/code.json', metadata('code'))],
                               'evidenceRefs': []},
                'capturedRuntime': {'metadataRefs': [write_ref(root, 'snapshots/runtime.json', metadata('runtime'))],
                                    'evidenceRefs': []}}
    save_manifest(root, manifest)
    return manifest


@pytest.fixture
def reader(monkeypatch):
    def forbidden_network(*args, **kwargs):
        pytest.fail('The offline registry attempted network access')
    monkeypatch.setattr(socket, 'socket', forbidden_network)
    monkeypatch.setattr(socket, 'create_connection', forbidden_network)
    loaded = set(sys.modules)
    spec = importlib.util.spec_from_file_location('recommendation_quality_registry_test_subject', SCRIPT)
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    assert not any(name == 'app' or name.startswith('app.') for name in set(sys.modules) - loaded)
    return module


def report_for(reader, root, manifest):
    save_manifest(root, manifest)
    return reader.build_registry(root, 'manifest.json')


def contains_text(value, needle):
    if isinstance(value, str):
        return needle in value
    if isinstance(value, dict):
        return any(contains_text(item, needle) for pair in value.items() for item in pair)
    if isinstance(value, list):
        return any(contains_text(item, needle) for item in value)
    return False


def assert_invalid(report):
    assert report['status'] == 'invalid', report
    assert report['qualityAccepted'] is False
    assert report['errors']


def run_cli(root, *, manifest='manifest.json', output='report.json'):
    return subprocess.run([sys.executable, str(SCRIPT), '--root', str(root), '--manifest', manifest,
                           '--output', output], capture_output=True, text=True, timeout=15)


def test_complete_metadata_is_ready_but_never_quality_acceptance(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    report = report_for(reader, root, manifest)
    assert report['status'] == 'ready', report
    assert report['qualityAccepted'] is False
    assert report['sourceAvailability']['registeredSlots'] == 24
    assert report['historicalRuns'][0]['identity'] == binding()
    assert report['limitations']


def test_cli_creates_only_new_report_and_preserves_all_input_bytes(tmp_path):
    root = tmp_path / 'evidence'
    make_inputs(root)
    before = {p.relative_to(root): (p.read_bytes(), p.stat().st_mtime_ns)
              for p in root.rglob('*') if p.is_file()}
    result = run_cli(root)
    assert result.returncode == 0, result.stdout + result.stderr
    report_path = root / 'report.json'
    first_report = report_path.read_bytes()
    assert json.loads(first_report)['qualityAccepted'] is False
    assert set(p.relative_to(root) for p in root.rglob('*') if p.is_file()) == set(before) | {Path('report.json')}
    for relative, original in before.items():
        path = root / relative
        assert (path.read_bytes(), path.stat().st_mtime_ns) == original
    second = run_cli(root)
    assert second.returncode == 2
    assert report_path.read_bytes() == first_report


def test_missing_metadata_is_unknown_without_latest_code_defaults(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['historicalRuns'][0]['metadataRefs'] = []
    manifest['historicalRuns'][0].update(rangeMode='unknown', requestedRange=None)
    manifest['capturedRuntime'] = None
    report = report_for(reader, root, manifest)
    assert report['status'] == 'incomplete', report
    historical = report['historicalRuns'][0]
    assert historical['metadata'] == dict.fromkeys(META_FIELDS)
    assert historical['identity']['requestedRange'] is None
    assert historical['missingReasons']
    assert report['capturedRuntime'] is None
    assert report['qualityAccepted'] is False



def test_historical_failure_and_success_keep_distinct_code_and_profiles(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    second = {'id': 'later-success', **binding(1), 'metadataRefs': [], 'evidenceRefs': []}
    second['metadataRefs'] = [write_ref(root, 'snapshots/later-run.json', metadata(
        'run', **binding(1), codeRevision='fixture-code-v2', profileFingerprint=sha(b'profile v2')))]
    manifest['historicalRuns'].append(second)
    report = report_for(reader, root, manifest)
    assert report['status'] == 'ready', report
    old, new = report['historicalRuns']
    assert [old['id'], new['id']] == ['historical-failure', 'later-success']
    assert old['metadata']['codeRevision'] == 'fixture-code-v1'
    assert new['metadata']['codeRevision'] == 'fixture-code-v2'
    assert old['metadata']['profileFingerprint'] != new['metadata']['profileFingerprint']
    manifest['historicalRuns'][1]['metadataRefs'] = [write_ref(
        root, 'snapshots/later-run.json', metadata('run', **binding(1)))]
    repeated = report_for(reader, root, manifest)
    assert repeated['status'] == 'ready', repeated
    assert repeated['historicalRuns'][0]['metadata'] == repeated['historicalRuns'][1]['metadata']


@pytest.mark.parametrize('field,value', [
    ('codeRevision', 'different-code'), ('configSha256', sha(b'different config')),
    ('model', 'different-model'), ('policyVersion', 'different-policy'),
    ('profileFingerprint', sha(b'different profile')),
    ('jobId', '00000000-0000-4000-8000-000000000999'), ('sourceSha256', sha(b'different source')),
])
def test_conflicting_snapshots_within_one_historical_row_are_invalid(reader, tmp_path, field, value):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    changed = metadata('run', **binding())
    changed[field] = value
    manifest['historicalRuns'][0]['metadataRefs'].append(write_ref(root, 'snapshots/conflict.json', changed))
    assert_invalid(report_for(reader, root, manifest))


def test_documented_claim_stays_a_claim_and_does_not_certify_execution(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(
        root, 'snapshots/run.json', metadata('run', **binding(), provenance='documented_claim'))]
    report = report_for(reader, root, manifest)
    assert report['status'] == 'ready', report
    row = report['historicalRuns'][0]
    assert row['metadata']['model'] == 'fixture-model'
    assert row['provenance']['model'][0]['provenance'] == 'documented_claim'
    assert report['qualityAccepted'] is False
    assert report['limitations']


def test_source_constants_and_evidence_text_do_not_become_effective_runtime(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    evidence = write_ref(root, 'source/constants.py', b'MODEL = "not-a-runtime-capture"\nCONFIG = "declared"\n', raw=True)
    manifest['historicalRuns'][0].update(metadataRefs=[], evidenceRefs=[evidence])
    manifest['capturedRuntime'] = {'metadataRefs': [], 'evidenceRefs': [evidence]}
    report = report_for(reader, root, manifest)
    assert report['status'] == 'incomplete', report
    assert report['historicalRuns'][0]['metadata'] == dict.fromkeys(META_FIELDS)
    assert report['capturedRuntime']['metadata'] == dict.fromkeys(META_FIELDS)
    assert 'not-a-runtime-capture' not in json.dumps(report)


@pytest.mark.parametrize('damage', ['duplicate-row-id', 'duplicate-job-result'])
def test_historical_record_identity_cannot_be_duplicated(reader, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    second = copy.deepcopy(manifest['historicalRuns'][0])
    if damage == 'duplicate-row-id':
        second['jobId'] = binding(1)['jobId']
    else:
        second['id'] = 'same-result-relabelled'
    manifest['historicalRuns'].append(second)
    assert_invalid(report_for(reader, root, manifest))


@pytest.mark.parametrize('missing_binding', ['jobId', 'sourceSha256', 'both'])
def test_unbound_run_metadata_remains_unknown(reader, tmp_path, missing_binding):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    snapshot = metadata('run', **binding())
    for field in ('jobId', 'sourceSha256') if missing_binding == 'both' else (missing_binding,):
        snapshot.pop(field)
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(root, 'snapshots/run.json', snapshot)]
    report = report_for(reader, root, manifest)
    assert report['status'] == 'incomplete', report
    assert report['historicalRuns'][0]['metadata'] == dict.fromkeys(META_FIELDS)
    assert report['historicalRuns'][0]['missingReasons']


@pytest.mark.parametrize('target', ['evaluation', 'metadata', 'evidence'])
def test_exact_byte_hash_mismatch_is_invalid(reader, tmp_path, target):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    if target == 'evaluation':
        reference = manifest['evaluationSetRef']
    elif target == 'metadata':
        reference = manifest['historicalRuns'][0]['metadataRefs'][0]
    else:
        reference = write_ref(root, 'evidence/result.txt', b'synthetic record', raw=True)
        manifest['historicalRuns'][0]['evidenceRefs'] = [reference]
    with (root / reference['path']).open('ab') as stream:
        stream.write(b' ')
    assert_invalid(report_for(reader, root, manifest))


@pytest.mark.parametrize('payload', [b'{', b'{"schemaVersion":1,"schemaVersion":1}',
    b'{"schemaVersion":NaN}', b'{"outer":{"a":1,"a":2}}', b'\xff',
    b'[' * 2000 + b'0' + b']' * 2000],
    ids=['malformed', 'duplicate-top-key', 'nan', 'duplicate-nested-key', 'invalid-utf8', 'excessive-depth'])
@pytest.mark.parametrize('target', ['manifest', 'metadata', 'evaluation'])
def test_malformed_or_ambiguous_json_is_rejected_safely(reader, tmp_path, target, payload):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    if target == 'manifest':
        (root / 'manifest.json').write_bytes(payload)
    else:
        reference = write_ref(root, f'{target}-bad.json', payload, raw=True)
        if target == 'metadata':
            manifest['historicalRuns'][0]['metadataRefs'] = [reference]
        else:
            manifest['evaluationSetRef'] = reference
        save_manifest(root, manifest)
    assert_invalid(reader.build_registry(root, 'manifest.json'))


@pytest.mark.parametrize('target', ['manifest', 'metadata', 'evaluation', 'evidence'])
def test_reads_over_16_mib_are_rejected(reader, tmp_path, target):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    payload = b' ' * (16 * 1024 * 1024 + 1)
    if target == 'manifest':
        (root / 'manifest.json').write_bytes(payload)
    else:
        reference = write_ref(root, f'{target}-oversized.json', payload, raw=True)
        if target == 'metadata':
            manifest['historicalRuns'][0]['metadataRefs'] = [reference]
        elif target == 'evaluation':
            manifest['evaluationSetRef'] = reference
        else:
            manifest['historicalRuns'][0]['evidenceRefs'] = [reference]
        save_manifest(root, manifest)
    assert_invalid(reader.build_registry(root, 'manifest.json'))


@pytest.mark.parametrize('target', ['manifest', 'group', 'run', 'record', 'reference', 'snapshot'])
def test_unknown_fields_are_rejected_without_echoing_credentials(reader, tmp_path, target):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    secret = 'DO_NOT_COPY_CREDENTIAL_OR_RAW_TRANSCRIPT_729438'
    if target == 'snapshot':
        snapshot = metadata('run', **binding(), apiKey=secret)
        manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(root, 'snapshots/run.json', snapshot)]
    else:
        value = {'manifest': manifest, 'group': manifest['sourceGroups'][0],
                 'run': manifest['historicalRuns'][0], 'record': manifest['latestCode'],
                 'reference': manifest['evaluationSetRef']}[target]
        value['rawProviderPayload'] = secret
    report = report_for(reader, root, manifest)
    assert_invalid(report)
    assert secret not in json.dumps(report)
    assert not contains_text(report, str(root))


def test_evidence_contents_are_not_copied_into_report_or_cli_output(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    raw_text = b'Authorization: Bearer SYNTHETIC_SECRET_729438\nprivate raw transcript 729438'
    reference = write_ref(root, 'evidence/result.txt', raw_text, raw=True)
    manifest['historicalRuns'][0]['evidenceRefs'] = [reference]
    report = report_for(reader, root, manifest)
    result = run_cli(root)
    assert result.returncode == 0, result.stderr
    assert report['status'] == 'ready', report
    serialized = json.dumps(report) + result.stdout + result.stderr
    assert 'SYNTHETIC_SECRET_729438' not in serialized
    assert 'private raw transcript 729438' not in serialized
    assert not contains_text([report, json.loads(result.stdout), result.stderr], str(root))
    assert report['historicalRuns'][0]['evidenceRefs'] == [reference]


def test_registered_variant_can_identify_a_run_but_remains_in_its_source_group(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    variant = sha(b'reencoded source-0')
    manifest['sourceGroups'][0]['variantSha256s'] = [variant]
    manifest['historicalRuns'][0]['sourceSha256'] = variant
    snapshot = metadata('run', **binding())
    snapshot['sourceSha256'] = variant
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(root, 'snapshots/run.json', snapshot)]
    assert report_for(reader, root, manifest)['status'] == 'ready'
    evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
    evaluation['sourceSlots'][12]['source'].update(sourceGroupId='group-0', sha256=variant)
    manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    assert_invalid(report_for(reader, root, manifest))


@pytest.mark.parametrize('damage', ['duplicate-group', 'canonical-reused', 'variant-reused', 'canonical-in-variants'])
def test_duplicate_or_cross_group_hash_declarations_are_invalid(reader, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    first, second = manifest['sourceGroups'][:2]
    if damage == 'duplicate-group':
        manifest['sourceGroups'].append(copy.deepcopy(first))
    elif damage == 'canonical-reused':
        second['canonicalSourceSha256'] = first['canonicalSourceSha256']
    elif damage == 'variant-reused':
        first['variantSha256s'] = [second['canonicalSourceSha256']]
    else:
        first['variantSha256s'] = [first['canonicalSourceSha256']]
    assert_invalid(report_for(reader, root, manifest))


@pytest.mark.parametrize('target', ['group', 'slot'])
def test_development_exposed_group_cannot_occupy_heldout(reader, tmp_path, target):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    if target == 'group':
        manifest['sourceGroups'][12]['developmentExposed'] = True
    else:
        evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
        evaluation['sourceSlots'][12]['source']['developmentExposed'] = True
        manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    assert_invalid(report_for(reader, root, manifest))


@pytest.mark.parametrize('damage', ['slot-count', 'allocation', 'rubric', 'raters', 'split-unit'])
def test_existing_24_source_slot_semantics_are_frozen(reader, tmp_path, damage):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
    if damage == 'slot-count': evaluation['sourceSlots'].pop()
    elif damage == 'allocation': evaluation['sourceSlots'][0]['videoType'] = 'speech'
    elif damage == 'rubric': evaluation['rubricVersion'] = 'different-rubric'
    elif damage == 'raters': evaluation['requiredRaters'] = True
    else: evaluation['splitUnit'] = 'file-hash'
    manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    assert_invalid(report_for(reader, root, manifest))


def test_unregistered_source_placeholder_stays_incomplete(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
    evaluation['sourceSlots'][23]['source'] = None
    manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    report = report_for(reader, root, manifest)
    assert report['status'] == 'incomplete', report
    assert report['sourceAvailability']['registeredSlots'] == 23
    assert report['sourceAvailability']['unregisteredSlotIds'] == [evaluation['sourceSlots'][23]['id']]


@pytest.mark.parametrize('path', ['', '.', '..', '../outside.json', './evaluation-set.json',
    'snapshots/../evaluation-set.json', '/evaluation-set.json', 'C:\\evaluation-set.json',
    'C:evaluation-set.json', '\\\\server\\share\\record.json', '//server/share/record.json', 'x\x00.json'])
def test_reference_paths_must_be_local_and_root_relative(reader, tmp_path, path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['evaluationSetRef']['path'] = path
    assert_invalid(report_for(reader, root, manifest))


@pytest.mark.parametrize('path', ['../manifest.json', '/manifest.json', 'C:manifest.json',
                                '\\\\server\\share\\manifest.json'])
def test_manifest_path_uses_same_root_relative_guards(reader, tmp_path, path):
    root = tmp_path / 'evidence'
    make_inputs(root)
    assert_invalid(reader.build_registry(root, path))


@pytest.mark.parametrize('output', ['../outside.json', 'manifest.json', 'evaluation-set.json',
                                  'C:outside.json', '\\\\server\\share\\outside.json'])
def test_cli_rejects_unsafe_or_input_alias_output_without_changes(tmp_path, output):
    root = tmp_path / 'evidence'
    make_inputs(root)
    before = {p.relative_to(root): p.read_bytes() for p in root.rglob('*') if p.is_file()}
    result = run_cli(root, output=output)
    assert result.returncode == 2, result.stdout + result.stderr
    assert {p.relative_to(root): p.read_bytes() for p in root.rglob('*') if p.is_file()} == before
    assert not (tmp_path / 'outside.json').exists()


@pytest.mark.parametrize('field', ['metadataRefs', 'evidenceRefs'])
def test_duplicate_references_in_one_collection_are_invalid(reader, tmp_path, field):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    reference = manifest['historicalRuns'][0]['metadataRefs'][0]
    manifest['historicalRuns'][0][field] = [reference, copy.deepcopy(reference)]
    assert_invalid(report_for(reader, root, manifest))


@pytest.mark.parametrize('mode,selected', [('omitted', {'startSeconds': 150, 'endSeconds': 200}),
    ('selected', None), ('unknown', {'startSeconds': 150, 'endSeconds': 200}),
    ('selected', {'startSeconds': 200, 'endSeconds': 150}),
    ('selected', {'startSeconds': True, 'endSeconds': 200})])
def test_range_declarations_are_consistent_and_finite(reader, tmp_path, mode, selected):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['historicalRuns'][0].update(rangeMode=mode, requestedRange=selected, metadataRefs=[])
    assert_invalid(report_for(reader, root, manifest))


def test_explicit_omitted_range_is_preserved_without_inferred_full_source_seconds(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    identity = binding()
    identity.update(rangeMode='omitted', requestedRange=None)
    manifest['historicalRuns'][0].update(identity)
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(
        root, 'snapshots/run.json', metadata('run', **identity))]
    report = report_for(reader, root, manifest)
    assert report['status'] == 'ready', report
    assert report['historicalRuns'][0]['identity']['rangeMode'] == 'omitted'
    assert report['historicalRuns'][0]['identity']['requestedRange'] is None


def test_cli_distinguishes_incomplete_and_invalid_and_keeps_small_summary(tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['capturedRuntime'] = None
    save_manifest(root, manifest)
    incomplete = run_cli(root, output='incomplete.json')
    assert incomplete.returncode == 3, incomplete.stderr
    assert json.loads((root / 'incomplete.json').read_bytes())['status'] == 'incomplete'
    summary = json.loads(incomplete.stdout)
    assert summary == {'status': 'incomplete', 'qualityAccepted': False}
    (root / 'manifest.json').write_bytes(b'{"schemaVersion": NaN}')
    invalid = run_cli(root, output='invalid.json')
    assert invalid.returncode == 2, invalid.stderr
    assert json.loads((root / 'invalid.json').read_bytes())['status'] == 'invalid'
    assert not contains_text([json.loads(invalid.stdout), invalid.stderr], str(root))


def create_symlink_or_skip(link, target, *, directory=False):
    try:
        link.symlink_to(target, target_is_directory=directory)
    except (OSError, NotImplementedError):
        pytest.skip('Local symlink creation is unavailable for this account')


def test_file_symlink_input_is_rejected_even_when_target_is_inside_root(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    create_symlink_or_skip(root / 'linked-evaluation.json', root / 'evaluation-set.json')
    manifest['evaluationSetRef']['path'] = 'linked-evaluation.json'
    assert_invalid(report_for(reader, root, manifest))


def test_symlink_directory_input_cannot_escape_root(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    outside = tmp_path / 'outside'
    outside.mkdir()
    (outside / 'evaluation-set.json').write_bytes((root / 'evaluation-set.json').read_bytes())
    create_symlink_or_skip(root / 'linked', outside, directory=True)
    manifest['evaluationSetRef']['path'] = 'linked/evaluation-set.json'
    assert_invalid(report_for(reader, root, manifest))


def test_dangling_output_symlink_is_not_followed_or_replaced(tmp_path):
    root = tmp_path / 'evidence'
    make_inputs(root)
    target = tmp_path / 'outside-report.json'
    create_symlink_or_skip(root / 'report.json', target)
    result = run_cli(root)
    assert result.returncode == 2
    assert (root / 'report.json').is_symlink()
    assert not target.exists()


@pytest.mark.skipif(os.name != 'nt', reason='Windows junction guard')
def test_junction_input_and_output_are_guarded(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    outside = tmp_path / 'outside'
    outside.mkdir()
    (outside / 'evaluation-set.json').write_bytes((root / 'evaluation-set.json').read_bytes())
    linked = root / 'junction'
    created = subprocess.run(['cmd', '/c', 'mklink', '/J', str(linked), str(outside)],
                             capture_output=True, timeout=10)
    if created.returncode != 0:
        pytest.skip('Local junction creation is unavailable for this account')
    manifest['evaluationSetRef']['path'] = 'junction/evaluation-set.json'
    assert_invalid(report_for(reader, root, manifest))
    save_manifest(root, manifest)
    result = run_cli(root, output='junction/report.json')
    assert result.returncode == 2
    assert not (outside / 'report.json').exists()



def test_unchanged_inputs_produce_deterministic_report_and_record_exact_hashes(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    first = report_for(reader, root, manifest)
    second = reader.build_registry(root, 'manifest.json')
    assert first == second
    hashes = json.dumps(first['inputSha256'])
    assert sha((root / 'manifest.json').read_bytes()) in hashes
    for reference in [manifest['evaluationSetRef'], *manifest['historicalRuns'][0]['metadataRefs'],
                      *manifest['latestCode']['metadataRefs'], *manifest['capturedRuntime']['metadataRefs']]:
        assert reference['sha256'] in hashes
    assert not contains_text(first['inputSha256'], str(root))



def test_input_changed_during_read_invalidates_observation(reader, tmp_path, monkeypatch):
    root = tmp_path / 'evidence'
    make_inputs(root)
    target = root / 'snapshots/run.json'
    original_open = Path.open
    changed = False

    class ConcurrentlyChangedStream:
        def __init__(self, stream):
            self.stream = stream

        def __enter__(self):
            self.stream.__enter__()
            return self

        def __exit__(self, *args):
            return self.stream.__exit__(*args)

        def __getattr__(self, name):
            return getattr(self.stream, name)

        def read(self, *args):
            nonlocal changed
            data = self.stream.read(*args)
            if not changed:
                changed = True
                with original_open(target, 'ab') as writer:
                    writer.write(b' ')
            return data

    def changing_open(path, mode='r', *args, **kwargs):
        stream = original_open(path, mode, *args, **kwargs)
        if path == target and mode == 'rb':
            return ConcurrentlyChangedStream(stream)
        return stream

    monkeypatch.setattr(Path, 'open', changing_open)
    report = reader.build_registry(root, 'manifest.json')
    assert changed
    assert_invalid(report)
    assert 'input_changed' in report['errors']



@pytest.mark.parametrize('field', ['codeRevision', 'model', 'policyVersion'])
def test_obvious_credentials_cannot_be_exported_as_metadata(reader, tmp_path, field):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    secret = 'sk-SYNTHETIC_CREDENTIAL_729438'
    snapshot = metadata('run', **binding())
    snapshot[field] = secret
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(root, 'snapshots/run.json', snapshot)]
    report = report_for(reader, root, manifest)
    assert_invalid(report)
    assert not contains_text(report, secret)


@pytest.mark.parametrize('relative', ['.env', 'secrets/config.json', 'credentials', 'private.key'])
def test_sensitive_path_is_rejected_before_opening_its_contents(reader, tmp_path, monkeypatch, relative):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    reference = write_ref(root, relative, b'SYNTHETIC_SECRET_CONTENT_729438', raw=True)
    manifest['historicalRuns'][0]['evidenceRefs'] = [reference]
    save_manifest(root, manifest)
    original_open = Path.open
    def guarded_open(path, *args, **kwargs):
        if path == root / relative:
            pytest.fail('The registry opened a sensitive-path artifact')
        return original_open(path, *args, **kwargs)
    monkeypatch.setattr(Path, 'open', guarded_open)
    report = reader.build_registry(root, 'manifest.json')
    assert_invalid(report)
    assert not contains_text(report, 'SYNTHETIC_SECRET_CONTENT_729438')


@pytest.mark.parametrize('field', ['row-id', 'purpose', 'model', 'group', 'codeRevision'])
def test_absolute_user_path_cannot_be_exported_as_any_identifier(reader, tmp_path, field):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    private_path = 'C:/Users/Fixture/private-project'
    snapshot = metadata('run', **binding())
    if field == 'row-id':
        manifest['historicalRuns'][0]['id'] = private_path
    elif field == 'purpose':
        manifest['historicalRuns'][0]['purposeId'] = private_path
        snapshot['purposeId'] = private_path
    elif field == 'group':
        manifest['sourceGroups'][0]['sourceGroupId'] = private_path
        manifest['historicalRuns'][0]['sourceGroupId'] = private_path
        snapshot['sourceGroupId'] = private_path
        evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
        evaluation['sourceSlots'][0]['source']['sourceGroupId'] = private_path
        manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    else:
        snapshot[field] = private_path
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(root, 'snapshots/run.json', snapshot)]
    report = report_for(reader, root, manifest)
    assert_invalid(report)
    result = run_cli(root)
    assert result.returncode == 2
    saved = json.loads((root / 'report.json').read_bytes())
    assert not contains_text([report, saved, json.loads(result.stdout), result.stderr], private_path)


def test_consistently_development_exposed_group_is_excluded_from_heldout(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['sourceGroups'][12]['developmentExposed'] = True
    evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
    evaluation['sourceSlots'][12]['source']['developmentExposed'] = True
    manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    report = report_for(reader, root, manifest)
    assert_invalid(report)
    assert report['errors'] == ['development_source_in_heldout']



@pytest.mark.parametrize('known_job', [False, True])
def test_unbound_snapshot_duration_cannot_reject_a_bound_request(reader, tmp_path, known_job):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    unbound = metadata('run', durationSeconds=20)
    if known_job:
        unbound['jobId'] = binding()['jobId']
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(root, 'snapshots/run.json', unbound)]
    report = report_for(reader, root, manifest)
    assert report['status'] == 'incomplete', report
    assert report['errors'] == []
    assert report['historicalRuns'][0]['metadata'] == dict.fromkeys(META_FIELDS)
    assert report['historicalRuns'][0]['identity']['requestedRange'] == binding()['requestedRange']


@pytest.mark.parametrize('unbound_first', [False, True])
def test_unbound_duration_cannot_conflict_with_source_bound_duration(reader, tmp_path, unbound_first):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    bound = write_ref(root, 'snapshots/run.json', metadata('run', **binding(), durationSeconds=300))
    unbound = write_ref(root, 'snapshots/unbound.json', metadata('run', durationSeconds=20))
    manifest['historicalRuns'][0]['metadataRefs'] = [unbound, bound] if unbound_first else [bound, unbound]
    report = report_for(reader, root, manifest)
    assert report['status'] == 'ready', report
    assert report['errors'] == []
    assert report['historicalRuns'][0]['metadata']['model'] == 'fixture-model'


@pytest.mark.parametrize('slot_is_variant', [False, True])
def test_group_member_duration_does_not_constrain_a_different_source_sha(reader, tmp_path, slot_is_variant):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    variant = sha(b'known-related-variant')
    canonical = binding()['sourceSha256']
    manifest['sourceGroups'][0]['variantSha256s'] = [variant]
    evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
    evaluation['sourceSlots'][0]['source'].update(
        sha256=variant if slot_is_variant else canonical, durationSeconds=120)
    manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    run_identity = {**binding(), 'sourceSha256': canonical if slot_is_variant else variant}
    manifest['historicalRuns'][0].update(run_identity)
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(
        root, 'snapshots/run.json', metadata('run', **run_identity, durationSeconds=300))]
    report = report_for(reader, root, manifest)
    assert report['status'] == 'ready', report
    assert report['errors'] == []
    assert report['historicalRuns'][0]['identity']['sourceSha256'] == run_identity['sourceSha256']


def test_exact_source_sha_slot_duration_still_rejects_outside_request(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    evaluation = json.loads((root / 'evaluation-set.json').read_bytes())
    evaluation['sourceSlots'][0]['source']['durationSeconds'] = 120
    manifest['evaluationSetRef'] = write_ref(root, 'evaluation-set.json', evaluation)
    report = report_for(reader, root, manifest)
    assert_invalid(report)
    assert report['errors'] == ['range_outside_source']


def test_bound_snapshot_duration_still_rejects_outside_request(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(
        root, 'snapshots/run.json', metadata('run', **binding(), durationSeconds=120))]
    report = report_for(reader, root, manifest)
    assert_invalid(report)
    assert report['errors'] == ['range_outside_source']



def test_source_only_snapshot_duration_remains_unbound_without_its_job(reader, tmp_path):
    root = tmp_path / 'evidence'
    manifest = make_inputs(root)
    manifest['historicalRuns'][0]['metadataRefs'] = [write_ref(root, 'snapshots/run.json',
        metadata('run', sourceSha256=binding()['sourceSha256'], durationSeconds=20))]
    report = report_for(reader, root, manifest)
    assert report['status'] == 'incomplete', report
    assert report['errors'] == []
    assert report['historicalRuns'][0]['metadata'] == dict.fromkeys(META_FIELDS)
