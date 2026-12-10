"""Offline Q02 structural diagnosis from immutable Q01 and cited observations."""
import argparse
import json
import recommendation_quality_registry as q

STAGES = {
    'runtime': ('state', 'failureCode', 'failureCodeEvidenceEnum'),
    'scan': ('windowCount', 'eventCount', 'countScopeEnum'),
    'matching': ('artifactCount', 'selectedCount', 'selectedDistinctEventCount', 'countScopeEnum'),
    'avVerification': ('artifactCount', 'completedCount', 'rejectedCount', 'errorCount',
                       'savedCandidateObjectCount', 'savedNullCandidateCount'),
    'evaluation': ('state', 'assessedCount', 'duplicateSuppressedCount', 'targetLimitedCount',
                   'totalPoolCount', 'unevaluatedCount', 'publishedAssessmentRecordCount', 'countEvidenceEnum'),
    'publication': ('candidateCount', 'ranges')}
ENUMS = {'runtime.failureCodeEvidenceEnum': ('stored_error_null', 'stored_error_code'),
         'scan.countScopeEnum': ('stored_scan_artifacts_and_stored_events',),
         'matching.countScopeEnum': ('stored_match_records_not_attempted_calls',),
         'evaluation.countEvidenceEnum': ('stored_evaluation_coverage_separate_counters',)}
STATES = ('queued', 'pending', 'running', 'partial', 'completed', 'failed', 'cancelled', 'disabled', 'skipped', 'unknown')
AXES = {'coverage': ('full', 'partial', 'unknown'), 'modelFinding': ('found', 'not_found', 'unknown'),
        'independentLabel': ('present', 'absent', 'unjudged')}
OUTCOMES = ('historical_goal_miss_and_false_goal_publication', 'historical_goal_miss_empty_result',
            'previous_local_restoration_pass', 'requested-action-and-following-closeup-inclusion-observed',
            'historical_replay_not_new_live_generation')
BRANCH_FIELDS = ('scopeEnum', 'coarseSeedId', 'sourceFingerprint', 'generationFingerprint', 'localChildCount',
                 'childMatcherSelectedCount', 'ordinaryAdmissionPolicy', 'ordinaryAdmissionMarker',
                 'ordinaryAdmissionSelectedCount', 'actionDecision', 'contextDecision',
                 'wholeJobCountsImplied', 'semanticRootCauseImplied')


def count(value):
    q.require(value is None or type(value) is int and value >= 0, 'invalid_count')


def interval(value, names=('startSeconds', 'endSeconds'), candidate=False):
    q.keys(value, (*names, 'id') if candidate else names, names)
    start, end = (value[name] for name in names)
    q.require(q.number(start) and q.number(end) and 0 <= start < end, 'invalid_interval')
    if candidate and 'id' in value:
        q.require(q.identifier(value['id']), 'invalid_candidate_id')
    return start, end


def diagnose_row(reader, row, registered):
    fields = ('recordId', 'jobId', 'resultVersion', 'sourceSha256', 'request', 'stages', 'axes',
              'recordedOutcome', 'provenance', 'scopedBranchObservations')
    q.keys(row, fields, ('recordId', 'jobId', 'resultVersion', 'sourceSha256', 'provenance'))
    record_id = row['recordId']
    q.require(q.identifier(record_id) and record_id in registered, 'unknown_record_id')
    identity = registered[record_id]
    q.require(q.identifier(row['jobId']) and type(row['resultVersion']) is int and row['resultVersion'] > 0
              and q.sha256(row['sourceSha256']) and all(row[key] == identity.get(key)
              for key in ('jobId', 'resultVersion', 'sourceSha256')), 'run_binding_mismatch')
    provenance, cited = [], set()
    q.require(isinstance(row['provenance'], list) and len(row['provenance']) <= 512, 'invalid_provenance')
    allowed_stages = {*STAGES, *AXES, 'request', 'recordedOutcome', 'scopedBranchObservations'}
    for source in row['provenance']:
        q.keys(source, ('stage', 'artifactId', 'ref'), ('stage', 'artifactId', 'ref'))
        q.require(source['stage'] in allowed_stages and q.identifier(source['artifactId']), 'invalid_provenance')
        _, ref = reader.ref(source['ref'])
        provenance.append(dict(stage=source['stage'], artifactId=source['artifactId'], ref=ref))
        cited.add(source['stage'])
    def citation(stage, known):
        q.require(not known or stage in cited, 'uncited_observation')
    missing, stage_facts = {}, {}
    supplied = row.get('stages', {})
    q.keys(supplied, STAGES)
    for stage, fields in STAGES.items():
        value = supplied.get(stage, {})
        q.keys(value, fields)
        normalized = {name: value.get(name) for name in fields}
        citation(stage, any(item is not None for item in normalized.values()))
        for name, item in normalized.items():
            key = stage + '.' + name
            if name.endswith('Count'):
                count(item)
            elif name == 'ranges':
                q.require(item is None or isinstance(item, list) and len(item) <= 600, 'invalid_publication_ranges')
                for published in item or []:
                    interval(published, candidate=True)
            elif item is not None:
                q.require(item in STATES if name == 'state' else q.identifier(item) if name == 'failureCode'
                          else item in ENUMS[key], 'invalid_stage_enum')
            if item is None and not (key == 'runtime.failureCode' and normalized['failureCodeEvidenceEnum'] == 'stored_error_null'):
                missing[key] = 'not_recorded'
        stage_facts[stage] = normalized
    runtime = stage_facts['runtime']
    q.require(runtime['failureCodeEvidenceEnum'] != 'stored_error_null' or runtime['failureCode'] is None,
              'failure_code_conflict')
    matching, evaluation = stage_facts['matching'], stage_facts['evaluation']
    def subset(part, total):
        q.require(part is None or total is None or part <= total, 'inconsistent_counts')
    subset(matching['selectedDistinctEventCount'], matching['selectedCount'])
    for field in ('assessedCount', 'unevaluatedCount', 'duplicateSuppressedCount', 'targetLimitedCount'):
        subset(evaluation[field], evaluation['totalPoolCount'])
    subset(evaluation['publishedAssessmentRecordCount'], evaluation['assessedCount'])
    subset(evaluation['publishedAssessmentRecordCount'], stage_facts['publication']['candidateCount'])
    verification = stage_facts['avVerification']
    for parts, total in (
            ((evaluation['assessedCount'], evaluation['unevaluatedCount']), evaluation['totalPoolCount']),
            ((evaluation['duplicateSuppressedCount'], evaluation['targetLimitedCount'],
              stage_facts['publication']['candidateCount']), evaluation['totalPoolCount']),
            ((verification['savedCandidateObjectCount'], verification['savedNullCandidateCount']),
             verification['artifactCount'])):
        subset(sum(item for item in parts if item is not None), total)
    if stage_facts['publication']['ranges'] is not None:
        subset(len(stage_facts['publication']['ranges']), stage_facts['publication']['candidateCount'])
    request = row.get('request', {})
    request_fields = ('rangeMode', 'requestedRange', 'expectedAnalysisRange', 'effectiveAnalysisRanges', 'effectiveRangeEvidenceEnum')
    q.keys(request, request_fields)
    mode, requested = q.range_identity(request)
    request = {name: request.get(name) for name in request_fields}
    request.update(rangeMode=mode, requestedRange=requested)
    q.require(identity['rangeMode'] == 'unknown' or mode == 'unknown'
              or (mode == identity['rangeMode'] and requested == identity['requestedRange']), 'request_binding_mismatch')
    scope = requested if mode == 'selected' else identity['requestedRange'] if identity['rangeMode'] == 'selected' else None
    effective = request['effectiveAnalysisRanges']
    q.require(effective is None or isinstance(effective, list) and len(effective) <= 600, 'invalid_effective_ranges')
    intervals = [interval(item, ('start', 'end')) for item in effective or []]
    expected = request['expectedAnalysisRange']
    q.require(expected is None or isinstance(expected, list) and len(expected) == 2, 'invalid_expected_range')
    if expected is not None:
        interval(dict(zip(('startSeconds', 'endSeconds'), expected)))
        intervals.append(tuple(expected))
    for published in stage_facts['publication']['ranges'] or []:
        intervals.append(interval(published, candidate=True))
    if scope:
        q.require(all(scope['startSeconds'] <= start < end <= scope['endSeconds'] for start, end in intervals),
                  'interval_outside_selected_scope')
    q.require(request['effectiveRangeEvidenceEnum'] in (None, 'declared_cached_scope_not_completed_coverage_or_actual_payload_proof',
                                                       'stored_job_analyzed_ranges'), 'invalid_range_evidence')
    citation('request', mode != 'unknown' or any(value is not None for name, value in request.items() if name != 'rangeMode'))
    for name, value in request.items():
        if (value is None and name != 'requestedRange') or (name == 'rangeMode' and value == 'unknown'):
            missing['request.' + name] = 'not_recorded'
    axes = row.get('axes', {})
    q.keys(axes, AXES)
    axes = {name: axes.get(name, choices[-1]) for name, choices in AXES.items()}
    for name, choices in AXES.items():
        q.require(axes[name] in choices, 'invalid_axis')
        citation(name, axes[name] != choices[-1])
        if axes[name] == choices[-1]:
            missing[name] = 'not_independently_recorded'
    outcome = row.get('recordedOutcome')
    if outcome is not None:
        q.keys(outcome, ('label', 'evidenceType', 'freshSemanticValidation'), ('label', 'evidenceType', 'freshSemanticValidation'))
        q.require(outcome['label'] in OUTCOMES and outcome['evidenceType'] in
                  ('documented_claim', 'previous_browser_assertions', 'previous_independent_observation_claim')
                  and outcome['freshSemanticValidation'] is False, 'invalid_recorded_outcome')
        citation('recordedOutcome', True)
    else:
        missing['recordedOutcome'] = 'not_recorded'
    branches = row.get('scopedBranchObservations')
    q.require(branches is None or isinstance(branches, list) and len(branches) <= 64, 'invalid_branches')
    citation('scopedBranchObservations', branches is not None)
    for branch in branches or []:
        q.keys(branch, BRANCH_FIELDS, ('scopeEnum', 'wholeJobCountsImplied', 'semanticRootCauseImplied'))
        q.require(branch['scopeEnum'] == 'one_saved_coarse_seed_lineage_not_whole_job'
                  and branch['wholeJobCountsImplied'] is False and branch['semanticRootCauseImplied'] is False,
                  'branch_scope_overclaim')
        for name, value in branch.items():
            if value is None or name in ('scopeEnum', 'wholeJobCountsImplied', 'semanticRootCauseImplied'):
                continue
            if name.endswith('Count'):
                count(value)
            elif name.endswith('Fingerprint'):
                q.require(q.sha256(value), 'invalid_branch_fingerprint')
            else:
                choices = {'actionDecision': ('direct', 'no_action', 'uncertain'), 'contextDecision': ('match', 'mismatch', 'uncertain')}
                q.require(value in choices[name] if name in choices else q.identifier(value), 'invalid_branch_value')
    flow_counters = {'eventsStored': ('scan', 'eventCount'), 'matchingSelected': ('matching', 'selectedCount'),
                     'avRejectionRecorded': ('avVerification', 'rejectedCount'),
                     'evaluationSuppressionRecorded': ('evaluation', 'duplicateSuppressedCount'),
                     'targetLimitRecorded': ('evaluation', 'targetLimitedCount'), 'publicationRecorded': ('publication', 'candidateCount')}
    flow = {name: None if stage_facts[stage][field] is None else stage_facts[stage][field] > 0
            for name, (stage, field) in flow_counters.items()}
    return dict(recordId=record_id, identity=identity, request=request, stageFacts=stage_facts, observedFlow=flow,
                axes=axes, recordedOutcome=outcome, scopedBranchObservations=branches, missingReasons=missing, provenance=provenance)

def build_diagnosis(root, manifest_path):
    report = dict(schemaVersion=1, status='invalid', qualityAccepted=False, freshSemanticValidation=False,
                  causalConclusion='not_established', registryRef=None, observationsRef=None, inputSha256={},
                  rows=[], missing=[], errors=[], limitations=[
                      'Stored artifacts and counts do not establish request attempts, semantic accuracy or root causes.',
                      'Prior success/failure/replay labels and independent labels are cited historical claims, not fresh validation.',
                      'Runtime state, coverage, model findings and independent labels remain separate; readiness is structural only.'])
    try:
        reader = q.Reader(root)
        data, manifest_sha = reader.read(manifest_path)
        manifest = q.parse_json(data)
        q.keys(manifest, ('schemaVersion', 'registryRef', 'observationsRef'), ('schemaVersion', 'registryRef', 'observationsRef'))
        q.require(type(manifest['schemaVersion']) is int and manifest['schemaVersion'] == 1, 'invalid_manifest_version')
        registry, registry_ref = reader.ref(manifest['registryRef'], parse=True)
        q.keys(registry, q.empty_report(), ('schemaVersion', 'status', 'qualityAccepted', 'errors', 'historicalRuns'))
        q.require(type(registry['schemaVersion']) is int and registry['schemaVersion'] == 1
                  and registry['status'] in ('ready', 'incomplete') and registry['qualityAccepted'] is False
                  and registry['errors'] == [], 'invalid_registry')
        q.require(isinstance(registry['historicalRuns'], list) and len(registry['historicalRuns']) <= 1024,
                  'invalid_registry_rows')
        registered = {}
        for item in registry['historicalRuns']:
            q.keys(item, ('id', 'identity', 'identityProvenance', 'metadata', 'missingReasons', 'provenance',
                          'metadataRefs', 'evidenceRefs'), ('id', 'identity'))
            q.require(q.identifier(item['id']) and item['id'] not in registered, 'invalid_registry_record_id')
            q.keys(item['identity'], q.IDENTITY_FIELDS)
            registered[item['id']] = q.identity(item['identity'])
        packet, packet_ref = reader.ref(manifest['observationsRef'], parse=True)
        q.keys(packet, ('schemaVersion', 'scope', 'registrySha256', 'rows'), ('schemaVersion', 'scope', 'registrySha256', 'rows'))
        q.require(type(packet['schemaVersion']) is int and packet['schemaVersion'] == 1
                  and packet['scope'] == 'curated_stage_observations'
                  and packet['registrySha256'] == registry_ref['sha256'], 'invalid_observation_binding')
        q.require(isinstance(packet['rows'], list) and 0 < len(packet['rows']) <= 1024, 'invalid_observation_rows')
        seen = set()
        for row in packet['rows']:
            result = diagnose_row(reader, row, registered)
            q.require(result['recordId'] not in seen, 'duplicate_observation_record')
            seen.add(result['recordId'])
            report['rows'].append(result)
            report['missing'] += [result['recordId'] + '.' + key + ':' + reason for key, reason in result['missingReasons'].items()]
        reader.recheck()
        report.update(registryRef=registry_ref, observationsRef=packet_ref,
                      inputSha256=dict(manifest=manifest_sha, registry=registry_ref['sha256'], observations=packet_ref['sha256'],
                                       evidence=[dict(path=path, sha256=digest) for path, digest in sorted(reader.observed.items())]))
        report['missing'] = sorted(set(report['missing']))
        report['status'] = 'incomplete' if report['missing'] else 'ready'
    except q.RegistryError as error:
        report['errors'] = [str(error)]
    except (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError):
        report['errors'] = ['invalid_local_input']
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('root', 'manifest', 'output'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args(argv)
    report = build_diagnosis(args.root, args.manifest)
    try:
        output, _ = q.Reader(args.root).path(args.output, output=True)
        with output.open('x', encoding='utf-8') as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write('\n')
    except (OSError, ValueError, TypeError):
        print(json.dumps(dict(status='invalid', qualityAccepted=False, errors=['output_not_created'])))
        return 2
    print(json.dumps(dict(status=report['status'], qualityAccepted=False)))
    return q.EXIT_CODES[report['status']]


if __name__ == '__main__':
    raise SystemExit(main())