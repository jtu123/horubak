"""Q03 local manifest validation and declared cost bounds. No execution path."""
import argparse
from decimal import Decimal, localcontext, ROUND_CEILING
import hashlib
import json
import recommendation_quality_registry as q

SHARED = ('comparisonKind', 'source', 'codeRevision', 'purposeSha256', 'rangeMode', 'requestedRange',
          'candidate', 'modelRoutingScope', 'controls', 'input', 'limits', 'pilot')
CONTROL_FIELDS = ('promptRef', 'policyRef', 'preprocessingRef', 'generationRef', 'requestPolicyRef')
INPUT_FIELDS = ('initialPayloadRef', 'clockMapRef', 'selectionRef', 'selectionKind', 'preRegistered')
LIMIT_FIELDS = ('inputTokensPerGenerate', 'outputTokensPerGenerate', 'thinkingTokensPerGenerate',
                'generateContentCalls', 'countTokensCalls', 'otherHttpCalls', 'allHttpCalls', 'reservationCeilingUsd')
RATE_FIELDS = ('inputUsdPerMillion', 'outputUsdPerMillion', 'thinkingUsdPerMillion', 'countTokensUsdPerCall', 'otherHttpUsdPerCall')
GEN_FIELDS = ('sdkVersion', 'structuredResponseSha256', 'inputKinds', 'temperature', 'topP',
              'maxOutputTokens', 'thinkingMode', 'thinkingBudgetTokens', 'seed')
SUPPORT_FIELDS = ('model', 'sdkVersion', 'verified', 'inputKinds', 'structuredResponse', 'thinkingCompatible')
MONEY_BUDGET_FIELDS = ('maxJobUsd', 'ownerRemainingUsd', 'serviceRemainingUsd', 'dayRemainingUsd')
CALL_BUDGET_FIELDS = ('maxJobCalls', 'ownerRemainingCalls', 'serviceRemainingCalls', 'dayRemainingCalls')
BUDGET_FIELDS = ('capturedAtUtc', *MONEY_BUDGET_FIELDS, *CALL_BUDGET_FIELDS)
POLICY_FIELDS = ('requiresReservationPerCall', 'unreservedAutoCallsDisabled', 'allHttpIncludesRetriesAndFollowups')
ARM_FIELDS = ('armId', 'blindId', 'model', 'exogenousFingerprint', 'modelProfileFingerprint', 'supportRef', 'pricingRef', 'requestLineage')
STAGES = ('scan', 'matching', 'avVerification', 'evaluation', 'dedup')
KINDS = ('text', 'images', 'audio', 'video')


def fingerprint(value):
    def portable(item):
        if isinstance(item, dict):
            return item['sha256'] if set(item) == {'path', 'sha256'} else {key: portable(val) for key, val in item.items()}
        return [portable(val) for val in item] if isinstance(item, list) else item
    return hashlib.sha256(json.dumps(portable(value), sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def exogenous_fingerprint(manifest):
    shared = {name: manifest.get(name) for name in SHARED}
    pilot = shared.get('pilot')
    if isinstance(pilot, dict):
        shared['pilot'] = dict(pilot)
        positions = {arm['armId']: index for index, arm in enumerate(manifest.get('arms', []))}
        if isinstance(pilot.get('order'), list):
            shared['pilot']['order'] = [[positions.get(label, label) for label in order]
                                       if isinstance(order, list) else order for order in pilot['order']]
    return fingerprint(shared)


def model_profile_fingerprint(arm, exogenous):
    return fingerprint(dict(model=arm.get('model'), support=arm.get('supportRef'),
                            pricing=arm.get('pricingRef'), exogenousFingerprint=exogenous))


def money(value):
    q.require(value is None or q.number(value) and value >= 0, 'invalid_money')
    return None if value is None else Decimal(str(value))


def integer(value):
    q.require(value is None or type(value) is int and 0 <= value <= 10**12, 'invalid_bound')


def modalities(value):
    q.require(value is None or isinstance(value, list) and len(value) == len(set(value)) and set(value) <= set(KINDS),
              'invalid_input_kinds')


def proof(reader, ref, fields, label, blockers):
    if ref is None:
        blockers.append(label + ':missing_proof')
        return None
    value, _ = reader.ref(ref, parse=True)
    q.keys(value, ('schemaVersion', *fields), ('schemaVersion',))
    q.require(type(value['schemaVersion']) is int and value['schemaVersion'] == 1, 'invalid_proof_version')
    result = {name: value.get(name) for name in fields}
    blockers.extend(label + '.' + name + ':unknown' for name, item in result.items() if item is None)
    return result


def reference(reader, ref, label, blockers):
    if ref is None:
        blockers.append(label + ':missing_proof')
    else:
        reader.ref(ref)


def check_generation(value, limits, seed_control, blockers):
    if value is None:
        return
    for field in ('sdkVersion', 'structuredResponseSha256'):
        item = value[field]
        q.require(item is None or (q.sha256(item) if field.endswith('Sha256') else q.identifier(item)), 'invalid_generation')
    modalities(value['inputKinds'])
    q.require(value['inputKinds'] is None or bool(value['inputKinds']), 'invalid_input_kinds')
    for field, low, high in (('temperature', 0, 2), ('topP', 0, 1)):
        item = value[field]
        q.require(item is None or q.number(item) and low <= item <= high, 'invalid_generation')
    for field in ('maxOutputTokens', 'thinkingBudgetTokens', 'seed'):
        integer(value[field])
    mode, budget = value['thinkingMode'], value['thinkingBudgetTokens']
    q.require(mode in (None, 'disabled', 'budgeted', 'provider_default', 'unknown'), 'invalid_thinking_mode')
    if mode in (None, 'provider_default', 'unknown') or budget is None:
        blockers.append('generation:unbounded_thinking')
    if mode == 'disabled':
        q.require(budget in (None, 0) and limits['thinkingTokensPerGenerate'] in (None, 0), 'thinking_control_conflict')
    for cap, actual in ((limits['outputTokensPerGenerate'], value['maxOutputTokens']),
                        (limits['thinkingTokensPerGenerate'], budget)):
        q.require(cap is None or actual is None or cap >= actual, 'uncovered_generation_bound')
    q.require(value['maxOutputTokens'] is None or value['maxOutputTokens'] > 0, 'invalid_output_bound')
    if seed_control == 'fixed' and value['seed'] is None:
        blockers.append('pilot.seed:unknown')
    q.require(seed_control != 'unsupported' or value['seed'] is None, 'seed_control_conflict')
    if value['seed'] is None and seed_control == 'unsupported':
        while 'generation.seed:unknown' in blockers:
            blockers.remove('generation.seed:unknown')


def check_lineage(reader, rows, manifest, lower, upper, blockers):
    q.require(isinstance(rows, list) and len(rows) <= 1024, 'invalid_lineage')
    q.require(manifest['comparisonKind'] != 'D_FIXED' or not rows, 'fixed_packet_lineage_drift')
    seen = set()
    for index, row in enumerate(rows):
        fields = ('requestId', 'parentId', 'sourceSha256', 'inputRef', 'startSeconds', 'endSeconds', 'reason')
        q.keys(row, fields, fields)
        q.require(q.identifier(row['requestId']) and row['requestId'] not in seen
                  and row['sourceSha256'] == manifest['source']['sourceSha256'], 'invalid_lineage_identity')
        if index == 0:
            q.require(row['parentId'] is None and row['reason'] == 'initial', 'invalid_lineage_root')
            initial = manifest['input'].get('initialPayloadRef')
            q.require(initial is not None and row['inputRef'].get('sha256') == initial.get('sha256'), 'initial_payload_drift')
        else:
            q.require(row['parentId'] in seen and row['reason'] in ('model_selected_followup', 'verification_followup'),
                      'invalid_lineage_parent')
        start, end = row['startSeconds'], row['endSeconds']
        q.require(q.number(start) and q.number(end) and 0 <= start < end, 'invalid_lineage_range')
        q.require(lower is None or start >= lower, 'lineage_outside_scope')
        q.require(upper is None or end <= upper, 'lineage_outside_scope')
        reference(reader, row['inputRef'], 'lineage.inputRef', blockers)
        seen.add(row['requestId'])
    cap = manifest['limits'].get('generateContentCalls')
    q.require(cap is None or len(rows) <= cap, 'lineage_call_cap_exceeded')

def usd(value):
    text = format(value, 'f')
    return text.rstrip('0').rstrip('.') if '.' in text else text


def cost_bound(limits, rates):
    with localcontext() as context:
        context.prec, context.rounding = 80, ROUND_CEILING
        tokens = sum(Decimal(limits[name]) * money(rates[rate]) for name, rate in
                     zip(LIMIT_FIELDS[:3], RATE_FIELDS[:3]))
        return (Decimal(limits['generateContentCalls']) * tokens / Decimal(1000000)
                + Decimal(limits['countTokensCalls']) * money(rates['countTokensUsdPerCall'])
                + Decimal(limits['otherHttpCalls']) * money(rates['otherHttpUsdPerCall']))


def build_comparison(root, manifest_path):
    report = dict(schemaVersion=1, status='invalid', localManifestReady=False, executionAllowed=False,
                  qualityAccepted=False, providerCalls=0, actualEffectEstablished=False, generalizationClaimAllowed=False,
                  comparisonKind=None, permittedFutureInterpretation=None, packetSelectionClass=None,
                  exogenousFingerprint=None, arms=[], pairWorstCaseCostUsd=None, pairWorstCaseCalls=None, blockers=[], errors=[], inputSha256={},
                  allowedDifferencePaths=['armId', 'blindId', 'model', 'modelProfileFingerprint', 'supportRef', 'pricingRef'],
                  limitations=['Local metadata/proof hashes are attestations, not capability, price or runtime certification.',
                               'Cost is a conservative declared upper bound, not an actual bill or live ledger reservation.',
                               'No actual effects, independent stage effects from E_ADAPTIVE, or generalization are established.'])
    blockers = report['blockers']
    try:
        reader = q.Reader(root)
        data, manifest_sha = reader.read(manifest_path)
        manifest = q.parse_json(data)
        fields = ('schemaVersion', 'registryRef', 'diagnosisRef', *SHARED, 'arms', 'budgetRef')
        q.keys(manifest, fields, fields)
        q.require(type(manifest['schemaVersion']) is int and manifest['schemaVersion'] == 1, 'invalid_manifest_version')
        kind = manifest['comparisonKind']
        q.require(kind in ('D_FIXED', 'E_ADAPTIVE'), 'invalid_comparison_kind')
        registry, registry_ref = reader.ref(manifest['registryRef'], parse=True)
        diagnosis, diagnosis_ref = reader.ref(manifest['diagnosisRef'], parse=True)
        for prior in (registry, diagnosis):
            q.require(isinstance(prior, dict) and type(prior.get('schemaVersion')) is int and prior['schemaVersion'] == 1
                      and prior.get('status') in ('ready', 'incomplete') and prior.get('qualityAccepted') is False
                      and prior.get('errors') == [], 'invalid_prior_report')
        q.require(diagnosis.get('registryRef', {}).get('sha256') == registry_ref['sha256']
                  and diagnosis.get('freshSemanticValidation') is False
                  and diagnosis.get('causalConclusion') == 'not_established', 'diagnosis_registry_drift')
        source = manifest['source']
        q.keys(source, ('sourceGroupId', 'sourceSha256', 'durationSeconds', 'proofRef'),
               ('sourceGroupId', 'sourceSha256', 'durationSeconds', 'proofRef'))
        q.require(q.identifier(source['sourceGroupId']) and q.sha256(source['sourceSha256']), 'invalid_source')
        group = next((row for row in registry.get('sourceGroups', []) if row.get('sourceGroupId') == source['sourceGroupId']), None)
        q.require(group is not None and source['sourceSha256'] in
                  [group.get('canonicalSourceSha256'), *group.get('variantSha256s', [])], 'source_group_mismatch')
        q.require(any(row.get('identity', {}).get('sourceSha256') == source['sourceSha256']
                      for row in diagnosis.get('rows', [])), 'diagnosis_source_mismatch')
        duration = source['durationSeconds']
        q.require(duration is None or q.number(duration) and duration >= 30, 'invalid_source_duration')
        if duration is None:
            blockers.append('source.durationSeconds:unknown')
        source_proof = proof(reader, source['proofRef'], ('sourceGroupId', 'sourceSha256', 'durationSeconds'), 'source', blockers)
        if source_proof:
            q.require(source_proof['sourceGroupId'] is None or q.identifier(source_proof['sourceGroupId']), 'invalid_source_proof')
            q.require(source_proof['sourceSha256'] is None or q.sha256(source_proof['sourceSha256']), 'invalid_source_proof')
            q.require(source_proof['durationSeconds'] is None or q.number(source_proof['durationSeconds'])
                      and source_proof['durationSeconds'] > 0, 'invalid_source_proof')
            for name in ('sourceGroupId', 'sourceSha256', 'durationSeconds'):
                q.require(source_proof[name] is None or source[name] is None or source_proof[name] == source[name],
                          'source_proof_mismatch')
        revision = manifest['codeRevision']
        q.require(revision is None or q.identifier(revision), 'invalid_code_revision')
        latest = (registry.get('latestCode') or {}).get('metadata', {}).get('codeRevision')
        if revision is None or latest is None:
            blockers.append('codeRevision:unestablished')
        else:
            q.require(revision == latest, 'code_revision_drift')
        purpose = manifest['purposeSha256']
        q.require(purpose is None or q.sha256(purpose), 'invalid_purpose_fingerprint')
        if purpose is None:
            blockers.append('purposeSha256:unknown')
        mode, selected = q.range_identity(manifest)
        lower, upper = (selected['startSeconds'], selected['endSeconds']) if mode == 'selected' else (0, duration) if mode == 'omitted' else (None, None)
        if mode == 'unknown':
            blockers.append('rangeMode:unknown')
        if upper is not None:
            q.require(upper - lower >= 30 and (duration is None or upper <= duration), 'invalid_analysis_range')
        candidate = manifest['candidate']
        q.keys(candidate, ('minSeconds', 'maxSeconds', 'maxCount'), ('minSeconds', 'maxSeconds', 'maxCount'))
        q.require(q.number(candidate['minSeconds']) and q.number(candidate['maxSeconds'])
                  and 30 <= candidate['minSeconds'] <= candidate['maxSeconds'] <= 60
                  and type(candidate['maxCount']) is int and 0 < candidate['maxCount'] <= 600, 'invalid_candidate_limits')
        q.require((upper is None or candidate['maxSeconds'] <= upper - lower)
                  and (duration is None or candidate['maxSeconds'] <= duration), 'candidate_outside_analysis_duration')
        routing = manifest['modelRoutingScope']
        q.require(isinstance(routing, list) and routing and len(routing) == len(set(routing))
                  and set(routing) <= set(STAGES) and (kind != 'D_FIXED' or len(routing) == 1), 'invalid_routing_scope')
        controls, inputs, limits, pilot = (manifest[name] for name in ('controls', 'input', 'limits', 'pilot'))
        for obj, names in ((controls, CONTROL_FIELDS), (inputs, INPUT_FIELDS), (limits, LIMIT_FIELDS)):
            q.keys(obj, names, names)
        for name in ('promptRef', 'policyRef', 'preprocessingRef'):
            reference(reader, controls[name], 'controls.' + name, blockers)
        for name in INPUT_FIELDS[:3]:
            reference(reader, inputs[name], 'input.' + name, blockers)
        q.require(inputs['selectionKind'] in ('neutral_preregistered', 'known_regression', 'unknown')
                  and (inputs['preRegistered'] is None or type(inputs['preRegistered']) is bool), 'invalid_selection')
        if inputs['selectionKind'] == 'unknown' or inputs['preRegistered'] is not True:
            blockers.append('input:unsealed_selection')
        for name in LIMIT_FIELDS[:-1]:
            integer(limits[name])
            if limits[name] is None:
                blockers.append('limits.' + name + ':unknown')
        q.require(limits['generateContentCalls'] is None or limits['generateContentCalls'] > 0, 'invalid_generate_cap')
        http = [limits[name] for name in ('generateContentCalls', 'countTokensCalls', 'otherHttpCalls', 'allHttpCalls')]
        q.require(None in http or sum(http[:3]) == http[3], 'http_call_total_conflict')
        reservation = money(limits['reservationCeilingUsd'])
        if reservation is None:
            blockers.append('limits.reservationCeilingUsd:unknown')
        q.keys(pilot, ('repeats', 'order', 'blind', 'seedControl'), ('repeats', 'order', 'blind', 'seedControl'))
        q.require(type(pilot['repeats']) is int and 0 < pilot['repeats'] <= 100 and pilot['blind'] is True
                  and pilot['seedControl'] in ('fixed', 'unsupported', 'unknown'), 'invalid_pilot')
        if pilot['seedControl'] == 'unknown':
            blockers.append('pilot.seedControl:unknown')
        generation = proof(reader, controls['generationRef'], GEN_FIELDS, 'generation', blockers)
        check_generation(generation, limits, pilot['seedControl'], blockers)
        policy = proof(reader, controls['requestPolicyRef'], POLICY_FIELDS, 'requestPolicy', blockers)
        if policy:
            q.require(all(value is None or value is True for value in policy.values()), 'unsafe_request_policy')
        budget = proof(reader, manifest['budgetRef'], BUDGET_FIELDS, 'budget', blockers)
        if budget:
            for name in MONEY_BUDGET_FIELDS:
                money(budget[name])
            for name in CALL_BUDGET_FIELDS:
                integer(budget[name])
            if budget['capturedAtUtc'] is not None:
                try:
                    captured = q.datetime.fromisoformat(budget['capturedAtUtc'].replace('Z', '+00:00'))
                    q.require(captured.tzinfo is not None and captured.utcoffset() == q.timezone.utc.utcoffset(captured),
                              'invalid_budget_capture')
                except (ValueError, AttributeError):
                    raise q.RegistryError('invalid_budget_capture') from None
        arms = manifest['arms']
        q.require(isinstance(arms, list) and len(arms) == 2, 'requires_two_arms')
        exogenous, arm_ids, blind_ids, models, costs = exogenous_fingerprint(manifest), set(), set(), [], []
        for arm in arms:
            q.keys(arm, ARM_FIELDS, ARM_FIELDS)
            q.require(q.identifier(arm['armId']) and arm['armId'] not in arm_ids and q.identifier(arm['blindId'])
                      and arm['blindId'] not in blind_ids, 'invalid_arm_ids')
            arm_ids.add(arm['armId']); blind_ids.add(arm['blindId'])
            label = 'arms.' + arm['armId']
            model = arm['model']
            q.require(model is None or q.identifier(model), 'invalid_model')
            models.append(model)
            if model is None:
                blockers.append(label + '.model:unknown')
            for field in ('exogenousFingerprint', 'modelProfileFingerprint'):
                q.require(arm[field] is None or q.sha256(arm[field]), 'invalid_arm_fingerprint')
                if arm[field] is None:
                    blockers.append(label + '.' + field + ':unknown')
            q.require(arm['exogenousFingerprint'] is None or arm['exogenousFingerprint'] == exogenous, 'exogenous_drift')
            expected_profile = model_profile_fingerprint(arm, exogenous)
            if all(arm[field] is not None for field in ('model', 'supportRef', 'pricingRef')):
                q.require(arm['modelProfileFingerprint'] is None or arm['modelProfileFingerprint'] == expected_profile, 'profile_drift')
            support = proof(reader, arm['supportRef'], SUPPORT_FIELDS, label + '.support', blockers)
            pricing = proof(reader, arm['pricingRef'], ('model', 'verified', *RATE_FIELDS), label + '.pricing', blockers)
            for snapshot in (support, pricing):
                if snapshot:
                    q.require(snapshot['model'] is None or q.identifier(snapshot['model']), 'invalid_proof_model')
                    q.require(model is None or snapshot['model'] is None or snapshot['model'] == model, 'proof_model_drift')
                    q.require(snapshot['verified'] is None or type(snapshot['verified']) is bool, 'invalid_verification')
                    if snapshot['verified'] is not True:
                        blockers.append(label + ':unverified_proof')
            if support:
                modalities(support['inputKinds'])
                q.require(support['sdkVersion'] is None or q.identifier(support['sdkVersion']), 'invalid_support_sdk')
                for field in ('structuredResponse', 'thinkingCompatible'):
                    q.require(support[field] is None or support[field] is True, 'incompatible_support')
                if generation:
                    q.require(support['sdkVersion'] is None or generation['sdkVersion'] is None or
                              support['sdkVersion'] == generation['sdkVersion'], 'sdk_control_drift')
                    q.require(support['inputKinds'] is None or generation['inputKinds'] is None or
                              set(generation['inputKinds']) <= set(support['inputKinds']), 'incompatible_input_support')
            if pricing:
                for rate in RATE_FIELDS:
                    money(pricing[rate])
            check_lineage(reader, arm['requestLineage'], manifest, lower, upper, blockers)
            cost = cost_bound(limits, pricing) if model is not None and pricing is not None and all(
                limits[name] is not None for name in LIMIT_FIELDS[:-1]) and all(pricing[name] is not None for name in RATE_FIELDS) else None
            costs.append(cost)
            if cost is not None:
                for name, ceiling in (('reservationCeilingUsd', reservation), ('maxJobUsd', money(budget['maxJobUsd']) if budget else None)):
                    if ceiling is not None and cost > ceiling:
                        blockers.append(label + '.' + name + ':insufficient')
            if budget and limits['allHttpCalls'] is not None and budget['maxJobCalls'] is not None:
                if limits['allHttpCalls'] > budget['maxJobCalls']:
                    blockers.append(label + '.maxJobCalls:insufficient')
            report['arms'].append(dict(armId=arm['armId'], blindId=arm['blindId'], model=model,
                                      worstCaseCalls=limits['allHttpCalls'],
                                      exogenousFingerprint=arm['exogenousFingerprint'], modelProfileFingerprint=arm['modelProfileFingerprint'],
                                      worstCaseCostUsd=usd(cost) if cost is not None else None))
        q.require(None in models or models[0] != models[1], 'models_do_not_differ')
        q.require(isinstance(pilot['order'], list) and len(pilot['order']) == pilot['repeats']
                  and all(isinstance(order, list) and len(order) == 2 and set(order) == arm_ids for order in pilot['order']),
                  'invalid_pilot_order')
        if all(cost is not None for cost in costs):
            with localcontext() as context:
                context.prec, context.rounding = 80, ROUND_CEILING
                paired = sum(costs) * pilot['repeats']
            report['pairWorstCaseCostUsd'] = usd(paired)
            if budget:
                for name in ('ownerRemainingUsd', 'serviceRemainingUsd', 'dayRemainingUsd'):
                    if budget[name] is not None and paired > money(budget[name]):
                        blockers.append('pairedBudget.' + name + ':insufficient')
        if limits['allHttpCalls'] is not None:
            paired_calls = limits['allHttpCalls'] * 2 * pilot['repeats']
            report['pairWorstCaseCalls'] = paired_calls
            if budget:
                for name in CALL_BUDGET_FIELDS[1:]:
                    if budget[name] is not None and paired_calls > budget[name]:
                        blockers.append('pairedBudget.' + name + ':insufficient')
        reader.recheck()
        report.update(registryRef=registry_ref, diagnosisRef=diagnosis_ref, comparisonKind=kind,
                      permittedFutureInterpretation='stage_response_difference' if kind == 'D_FIXED' else 'routing_regime_total_effect',
                      packetSelectionClass=inputs['selectionKind'], exogenousFingerprint=exogenous,
                      inputSha256=dict(manifest=manifest_sha, evidence=[dict(path=path, sha256=digest)
                                       for path, digest in sorted(reader.observed.items())]))
        if kind == 'E_ADAPTIVE':
            report['allowedDifferencePaths'].append('requestLineage')
        report['blockers'] = sorted(set(blockers))
        report['status'] = 'incomplete' if blockers else 'ready'
        report['localManifestReady'] = report['status'] == 'ready'
    except q.RegistryError as error:
        report['errors'] = [str(error)]
    except (OSError, ValueError, TypeError, KeyError, OverflowError, AttributeError, RecursionError):
        report['errors'] = ['invalid_local_input']
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('root', 'manifest', 'output'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args(argv)
    report = build_comparison(args.root, args.manifest)
    try:
        output, _ = q.Reader(args.root).path(args.output, output=True)
        with output.open('x', encoding='utf-8') as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write('\n')
    except (OSError, ValueError, TypeError):
        print(json.dumps(dict(status='invalid', executionAllowed=False, errors=['output_not_created'])))
        return 2
    print(json.dumps(dict(status=report['status'], executionAllowed=False, providerCalls=0)))
    return q.EXIT_CODES[report['status']]


if __name__ == '__main__':
    raise SystemExit(main())