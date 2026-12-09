"""One bounded adjacent relation, composed through the existing scan gateway."""
from decimal import Decimal

from full_tracking_job import digest
from recommendation_config import E4_POLICY_VERSION
from recommendation_diagnostics import record_failure, raw_response
from recommendation_evaluation_media import load_media, preserve_media
from recommendation_model import is_rate_limited
from recommendation_range import analysis_bounds, analysis_windows
from recommendation_refinement import (ACTION_GATE_INSTRUCTION, ActionGateResponse, CONTEXT_INSTRUCTION, ContextResponse, combine_packs, media_proof,
                                       split_interval, target_bounds, validate_media_proof)
from recommendation_relations import (INTENT_INSTRUCTION, RELATION_CONTEXT_INSTRUCTION, QueryScope,
    TemporalIntentResponse, TemporalContextResponse, has_temporal_cue, validate_intent,
    create_reference_proof, validate_reference_proof, relation_bounds, derived_window,
    relation_dependency_digest, validate_relation)
from recommendation_relations import (ReferenceRankingResponse, REFERENCE_RANKING_INSTRUCTION,
                                      REFERENCE_RANKING_WIRE_VERSION, validate_reference_matches)
from tracking_worker import TrackingFailure


REFERENCE_DIRECT_INSTRUCTION = ACTION_GATE_INSTRUCTION + (
    ' 이 요청은 기준 사건의 핵심 동작을 관찰하는 direct 단계다. '
    '요구된 핵심 동작과 그 물리적 성공·실패 결과를 실제 타깃 미디어로 직접 확인한다. '
    '동작 자체의 결과와 구별되는 신원·역할·비교 상태·차례·순위·자격·이력 조건은 다음 context가 확인한다. '
    '그런 넓은 문맥 조건을 이 짧은 단계에서 확정하거나, 그 조건 때문에 관측한 핵심 동작을 부정하지 않는다. '
    '필요한 물리적 결과를 문맥 조건으로 돌려보내지 않는다. 시도·해설·반응만으로 성공을 만들지 않는다. '
    '실제 핵심 동작이나 결과가 반대면 non_match, 실제 결과를 확인하지 못하면 unknown이다. '
    'direct는 전체 목적의 일치 판정이 아니다. 다음 context가 같은 동작의 원문 모든 중요 조건을 확인해야 한다.'
)
REFERENCE_CONTEXT_POLICY_VERSION = 'canonical-context-av-v1'
REFERENCE_SEARCH_POLICY_VERSION = 'complete-reference-backtrack-v1'
REFERENCE_CONTEXT_INSTRUCTION = CONTEXT_INSTRUCTION + (
    ' 기준 사건의 문맥 조건을 확인할 때 evidenceRoles.context에 있는 실제 video- 또는 audio- 근거를 '
    'evidenceIds에 최소1개 인용해야 match다. target 근거만 또는 ASR·텍스트만 인용해서는 문맥 확인이 아니다. '
    '실제 문맥 AV가 같은 행동의 원문 조건을 뒷받침하는지 확인하고 그 근거를 인용한다. '
    '이 확인이나 실제 문맥 AV 인용이 불가능하면 unknown이다. ID를 덧붙이는 것만으로 사실을 만들지 않는다.'
)


class WindowBudget:
    def __init__(self):
        self.ranges = set()

    def visit(self, left, right):
        interval = (left, right)
        if interval not in self.ranges and len(self.ranges) >= 8:
            return False
        self.ranges.add(interval)
        return True


def _select_reference_seeds(engine, plan, ranked):
    """Spend the two reference slots on distinct AV windows, not duplicate hints."""
    selected, windows = [], []
    for seed in ranked:
        if seed['presentation'] != 'continuous':
            continue
        bounds = engine.candidate_bounds(seed['eventStartSeconds'], seed['eventEndSeconds'],
                                         plan['source']['duration'], plan['input'].get('analysisRange'))
        left, right = (Decimal(str(value)) for value in bounds)
        if any(max(Decimal(0), min(right, end) - max(left, start)) * 10
               >= (max(right, end) - min(left, start)) * 9 for start, end in windows):
            continue
        selected.append(seed)
        windows.append((left, right))
        if len(selected) == 2:
            break
    return selected


def _scoped(request, scope):
    def call(store, plan, pack, schema, instruction, extra, fps, guard):
        if isinstance(scope, QueryScope) and scope.role == 'reference' and schema is ActionGateResponse:
            instruction = REFERENCE_DIRECT_INSTRUCTION
        if isinstance(scope, QueryScope) and scope.role == 'reference' and schema is ContextResponse:
            instruction = REFERENCE_CONTEXT_INSTRUCTION
        return request(store, plan, pack, schema, instruction, extra, fps, guard, query=scope)
    return call


def _reference_ranking(request, scope):
    def call(store, plan, pack, schema, instruction, extra, fps, guard):
        return request(store, plan, pack, ReferenceRankingResponse, REFERENCE_RANKING_INSTRUCTION,
                       extra, fps, guard, query=scope)
    return call


def _reference_anchors(engine, plan, seeds, children, matched, *, allow_fallback):
    """Schedule one original child per observed window; only AV can prove it."""
    selected, used = [], set()
    order = {row['eventId']: index for index, row in enumerate(matched)}
    for seed in seeds[:2]:
        bounds = engine.candidate_bounds(seed['eventStartSeconds'], seed['eventEndSeconds'],
                                         plan['source']['duration'], plan['input'].get('analysisRange'))
        eligible = [row for row in children if row['presentation'] == 'continuous' and row['eventId'] not in used
                    and (allow_fallback or row['eventId'] in order)
                    and any(lineage.get('parentId') == seed['eventId']
                            and lineage.get('parentRange') == [seed['eventStartSeconds'], seed['eventEndSeconds']]
                            and lineage.get('range') == list(bounds) for lineage in row.get('_lineage', []))]
        if not eligible:
            continue
        left, right = (Decimal(str(value)) for value in (seed['eventStartSeconds'], seed['eventEndSeconds']))
        def priority(row):
            start, end = (Decimal(str(value)) for value in (row['eventStartSeconds'], row['eventEndSeconds']))
            return (order.get(row['eventId'], len(order)), -max(Decimal(0), min(right, end) - max(left, start)),
                    max(Decimal(0), left - end, start - right), abs(left + right - start - end), row['eventId'])
        anchor = min(eligible, key=priority)
        selected.append(anchor)
        used.add(anchor['eventId'])
    return selected


def _available_reference_events(engine, store, plan, neutral_fingerprint, current, guard, audio_metadata):
    """Read already observed source windows; absent windows are not negatives."""
    found = {row['eventId']: row for row in current}
    selected = plan['input'].get('analysisRange')
    offset = engine.speech_clock_offset(audio_metadata) if selected is not None and audio_metadata is not engine._UNPREPARED_AUDIO else 0
    for _, start, end in analysis_windows(plan['source'], plan['input']):
        for left, right in engine.scan_spans(start, end, plan['source']['duration'], selected):
            guard()
            identity = digest({'input': neutral_fingerprint, 'range': [left, right]})
            saved = engine._read(store, f'source-events/{neutral_fingerprint}/scan-{identity}.json', identity)
            if saved is None:
                continue
            if saved['range'] != {'start': left, 'end': right}:
                raise ValueError('Reference source observation range changed')
            evidence = [*saved['observations'], *engine._dependency_refs(store, plan, left, right, offset)]
            for raw in saved['events']:
                event = engine._observation(raw, evidence, plan['source']['duration'], selected)
                if not left <= event['eventStartSeconds'] < event['eventEndSeconds'] <= right:
                    raise ValueError('Reference source event exceeds its observed window')
                if engine.event_owned(event['eventStartSeconds'], event['eventEndSeconds'], start, end):
                    found.setdefault('event-' + digest(event), {'eventId': 'event-' + digest(event), **event})
    return list(found.values())


def _pack_record(store, plan, source_sha, pack, guard):
    return {**{name: pack[name] for name in ('evidence', 'observations', 'evidenceRoles', 'mediaProof')},
            'media': preserve_media(store, plan, source_sha, pack, [{'evidence': pack['evidence']}], guard)}


def _restore_pack(store, plan, source_sha, saved, guard):
    pack = {name: saved[name] for name in ('evidence', 'observations', 'evidenceRoles', 'mediaProof')}
    pack['parts'] = [{'id': row['id'], 'mimeType': row['mimeType'], 'data': load_media(store, plan, source_sha, row, guard)}
                     for row in saved['media']]
    if media_proof(pack) != pack['mediaProof']:
        raise ValueError('Temporal occurrence retained media changed')
    return pack


def _require_reference_context_av(plan, event, pack, clip):
    actual = validate_media_proof(plan['source'], pack['evidence'], pack['mediaProof'], *clip)
    tiles = set(split_interval(*clip))
    context_av = {row['id'] for row in pack['mediaProof'] if row['id'] in actual
                  and row['mimeType'] in {'video/mp4', 'audio/wav'} and (row['start'], row['end']) in tiles}
    if not set(event['evidenceIds']) & set(pack['evidenceRoles']['context']) & context_av:
        raise ValueError('Reference conditions require cited actual canonical context AV')


def _verified_occurrence(engine, store, plan, source_sha, index, anchor, scope, fingerprint,
                         guard, acquire, release, request, audio_metadata, role):
    if anchor['presentation'] != 'continuous':
        return None
    clip = engine.candidate_bounds(anchor['eventStartSeconds'], anchor['eventEndSeconds'],
                                   plan['source']['duration'], plan['input'].get('analysisRange'))
    target = target_bounds(anchor, clip, 1)
    identity = digest({'input': fingerprint, 'scope': {'role': scope.role, 'clause': scope.clause,
                      'intent': scope.intentDigest}, 'anchor': anchor, 'candidate': clip, 'target': target, 'role': role})
    path = engine._cache_path(plan, index, 'temporal-occurrence', identity)
    action_path = engine._cache_path(plan, index, 'temporal-direct', identity)
    scoped = _scoped(request, scope)
    saved = engine._read(store, path, identity) if role == 'reference' else None
    if saved is not None:
        # A retained occurrence cannot repair a missing/invalid direct dependency by calling a model.
        gate = engine._read(store, action_path, identity)
        if gate is None or gate.get('action') is None:
            raise ValueError('Cached reference lost its verified direct action')
        target_pack = engine._validate_action_cache(store, plan, source_sha, anchor, gate, target, guard)
    else:
        gate, target_pack = engine._direct_action(store, plan, source_sha, anchor, target, action_path, identity,
                                                 guard, acquire, release, scoped, audio_metadata)
    if gate['action'] is None:
        return None
    if role != 'reference':
        saved = engine._read(store, path, identity)
    if saved is None:
        context = engine._collect(store, plan, split_interval(*clip), guard, acquire, release, audio_metadata)
        pack = combine_packs(plan['source'], target_pack, context, target, clip)
        response = scoped(store, plan, pack, ContextResponse, CONTEXT_INSTRUCTION,
            {'candidateRange': {'start': clip[0], 'end': clip[1]}, 'actionId': gate['actionId'],
             'actionRange': {'start': gate['action']['eventStartSeconds'], 'end': gate['action']['eventEndSeconds']},
             'evidenceRoles': pack['evidenceRoles']}, 3, guard)
        event = engine._context_event(plan, response, gate, pack)
        if event is not None and role == 'reference':
            _require_reference_context_av(plan, event, pack, clip)
        proof = create_reference_proof(plan, source_sha, gate['actionId'], event, pack,
            digest(gate['action']), digest(response.model_dump()), E4_POLICY_VERSION,
            presentation=anchor['presentation'], role=role) if event else None
        saved = {'anchor': anchor, 'response': response.model_dump(), 'event': event,
                 'proof': proof.model_dump(mode='json') if proof else None,
                 'pack': _pack_record(store, plan, source_sha, pack, guard)}
        engine._save(store, path, identity, saved, guard)
    if saved['anchor'] != anchor:
        raise ValueError('Temporal occurrence anchor changed')
    pack = _restore_pack(store, plan, source_sha, saved['pack'], guard)
    by_id = {ref['id']: ref for ref in pack['evidence']}
    if set(pack['evidenceRoles']['target']) != {ref['id'] for ref in target_pack['evidence']}:
        raise ValueError('Temporal occurrence target roles changed')
    actual = {part['id']: part['data'] for part in pack['parts']}
    for part, ref in zip(target_pack['parts'], target_pack['evidence']):
        if by_id.get(ref['id']) != ref or actual.get(part['id']) != part['data']:
            raise ValueError('Temporal occurrence differs from its verified action bytes')
    response = ContextResponse.model_validate(saved['response'])
    event = engine._context_event(plan, response, gate, pack)
    if event is not None and role == 'reference':
        _require_reference_context_av(plan, event, pack, clip)
    if event != saved['event']:
        raise ValueError('Temporal occurrence retimed its direct action')
    if event is None:
        if saved['proof'] is not None:
            raise ValueError('Negative temporal occurrence contains a positive proof')
        return None
    proof = validate_reference_proof(saved['proof'], plan, source_sha, E4_POLICY_VERSION, role=role,
        event=event, pack=pack, action_digest=digest(gate['action']), context_digest=digest(response.model_dump()))
    return {'proof': proof, 'event': event, 'targetPack': target_pack, 'contextPack': pack,
            'anchor': anchor, 'candidateRange': clip}


def _relation_pack(target, reference, context):
    refs, parts, observations = {}, {}, {}
    for pack in (context, reference, target):
        for ref in pack['evidence']:
            # Dependency refs are not action proofs; retain the actual joint
            # context projection while media identities must remain exact.
            if ref['id'].startswith(('video-', 'audio-')) and ref['id'] in refs and refs[ref['id']] != ref:
                raise ValueError('Relation actual media identity changed')
            refs.setdefault(ref['id'], ref)
        for part in pack['parts']:
            if part['id'] in parts and parts[part['id']] != part:
                raise ValueError('Relation actual media bytes changed')
            parts.setdefault(part['id'], part)
        for ref in pack['observations']:
            observations.setdefault(ref['id'], ref)
    if sum(len(part['data']) for part in parts.values()) > 8 * 1024 * 1024:
        raise TrackingFailure('RESULT_LIMIT', '관계 검증의 실제 원본 입력 상한을 초과했습니다.')
    pack = {'parts': list(parts.values()), 'evidence': list(refs.values()), 'observations': list(observations.values()),
            'evidenceRoles': {'target': [ref['id'] for ref in target['evidence']],
                              'reference': [ref['id'] for ref in reference['evidence']],
                              'context': [ref['id'] for ref in context['evidence']]}}
    pack['mediaProof'] = media_proof(pack)
    return pack


def _check_search_errors(errors):
    """A failed helper is incomplete, never permission to try another reference."""
    for error in errors:
        if isinstance(error, BaseException):
            raise error
    if errors:
        raise TrackingFailure(errors[0], '제한된 사건 탐색을 완료하지 못했습니다.')


def generate_relative(store, plan, source_sha, index, all_events, observations, fingerprint, neutral_fingerprint,
                      guard, acquire, release, request, audio_metadata):
    """Return None for ordinary purposes; unknown/unvisited remain incomplete."""
    if not has_temporal_cue(plan['input']['purpose']):
        return None
    import recommendation_scan as engine
    candidates, media, failures = [], [], []
    stop_reason = None
    rate_limited = False
    windows = WindowBudget()
    verification_count = 0
    policy = plan['configuration']['refinementPolicy']
    try:
        intent_key = digest({'input': plan['inputHash'], 'source': source_sha, 'policy': policy,
                             'instruction': INTENT_INSTRUCTION, 'schema': TemporalIntentResponse.model_json_schema()})
        intent_path = f'recommendation-jobs/{plan["id"]}/temporal-intent-{intent_key}.json'
        saved_intent = engine._read(store, intent_path, intent_key)
        if saved_intent is None:
            response = request(store, plan, {'parts': [], 'evidence': []}, TemporalIntentResponse,
                               INTENT_INSTRUCTION, {}, 0, guard)
            intent = validate_intent(plan['input']['purpose'], response)
            if intent.status == 'unknown':
                error = TrackingFailure('MODEL_RESPONSE_INVALID', '목적의 상대 시각 조건을 확정하지 못했습니다.')
                record_failure(store, plan, 'temporal.intent', error, raw_response=raw_response(response),
                               context={'parsedStatus': response.status, 'validatedReason': intent.reason})
                raise error
            saved_intent = intent.model_dump()
            engine._save(store, intent_path, intent_key, saved_intent, guard)
        intent = validate_intent(plan['input']['purpose'], TemporalIntentResponse.model_validate(saved_intent))
        if intent.status == 'ordinary':
            return None
        if intent.status != 'relational' or policy.get('relationVersion') != 'structured-bound-v1':
            raise TrackingFailure('MODEL_RESPONSE_INVALID', '단일 인접 관계만 실제 근거로 확인할 수 있습니다.')
        scope_ref = QueryScope.from_intent(plan['input']['purpose'], intent, 'reference')
        scope_action = QueryScope.from_intent(plan['input']['purpose'], intent, 'action')
        base = digest({'fingerprint': fingerprint, 'intent': intent.model_dump(), 'policy': policy,
                       'searchVersion': REFERENCE_SEARCH_POLICY_VERSION})
        reference_base = digest({'intent': intent_key, 'source': source_sha, 'policy': policy,
            'rankingInstruction': REFERENCE_RANKING_INSTRUCTION, 'rankingSchema': ReferenceRankingResponse.model_json_schema(),
            'rankingWireVersion': REFERENCE_RANKING_WIRE_VERSION,
            'actionInstruction': REFERENCE_DIRECT_INSTRUCTION, 'actionSchema': engine.ActionGateResponse.model_json_schema(),
            'contextInstruction': REFERENCE_CONTEXT_INSTRUCTION, 'contextSchema': ContextResponse.model_json_schema(),
            'contextCitationVersion': REFERENCE_CONTEXT_POLICY_VERSION,
            'searchVersion': REFERENCE_SEARCH_POLICY_VERSION})
        reference_path = f'recommendation-jobs/{plan["id"]}/temporal-reference-{reference_base}.json'
        pointer = engine._read(store, reference_path, reference_base)
        if pointer is None:
            reference_pool = _available_reference_events(engine, store, plan, neutral_fingerprint, all_events, guard, audio_metadata)
            ref_seeds, errors = engine._match_events(store, plan, index, reference_pool, digest({'base': reference_base, 'role': 'reference'}),
                                                    guard, _reference_ranking(request, scope_ref),
                                                    validate_matches=validate_reference_matches)
            _check_search_errors(errors)
            ref_seeds = _select_reference_seeds(engine, plan, ref_seeds)
        else:
            ref_seeds = pointer['seeds']
        ref_children, errors = engine._fresh_anchors(store, plan, source_sha, index, ref_seeds, neutral_fingerprint,
            guard, acquire, release, request, audio_metadata, window_budget=windows)
        _check_search_errors(errors)
        if pointer is None:
            ref_matches, errors = engine._match_events(store, plan, index, ref_children, digest({'base': reference_base, 'role': 'reference_children'}),
                                                      guard, _scoped(request, scope_ref))
            _check_search_errors(errors)
            ref_matches = _reference_anchors(engine, plan, ref_seeds, ref_children, ref_matches,
                                             allow_fallback=not errors)
        else:
            ref_matches = [pointer['anchor']]
        reference_found = False
        for anchor in [row for row in ref_matches if row['presentation'] == 'continuous'][:2]:
            if verification_count >= 8:
                failures.append('MODEL_RESPONSE_INVALID'); break
            guard(); verification_count += 1
            reference = _verified_occurrence(engine, store, plan, source_sha, 'reference', anchor, scope_ref, reference_base,
                guard, acquire, release, request, audio_metadata, 'reference')
            if reference is None:
                continue
            reference_found = True
            if pointer is not None and pointer.get('referenceProofDigest') != reference['proof'].proofDigest:
                raise ValueError('Selected reference proof changed')
            source_scope = analysis_bounds(plan['source'], plan['input'])
            def rank_targets(values):
                values = list({row['eventId']: row for row in values}.values())
                values = [row for row in values if row['presentation'] == 'continuous'
                          and (row['eventEndSeconds'] <= reference['proof'].eventStartSeconds if intent.relation == 'before'
                               else row['eventStartSeconds'] >= reference['proof'].eventEndSeconds)]
                return engine._match_events(store, plan, index, values,
                    digest({'base': base, 'reference': reference['proof'].proofDigest, 'role': 'target'}), guard, _scoped(request, scope_action))
            ranked, errors = rank_targets(ref_children)
            _check_search_errors(errors)
            pending, visited_targets, derived_attempted = list(ranked), set(), False
            while pending or not derived_attempted:
                if not pending and candidates:
                    break
                if verification_count >= 8:
                    failures.append('MODEL_RESPONSE_INVALID'); break
                if not pending:
                    derived_attempted = True
                    derived = derived_window(reference['proof'], intent.relation, source_scope)
                    if derived is None:
                        failures.append('MODEL_RESPONSE_INVALID'); break
                    seed = {'eventId': 'derived-' + digest({'reference': reference['proof'].proofDigest, 'relation': intent.relation}),
                            'eventStartSeconds': reference['event']['eventStartSeconds'], 'eventEndSeconds': reference['event']['eventEndSeconds']}
                    added, errors = engine._fresh_anchors(store, plan, source_sha, index, [seed], neutral_fingerprint,
                        guard, acquire, release, request, audio_metadata, window_budget=windows, windows={seed['eventId']: derived})
                    _check_search_errors(errors)
                    ranked, errors = rank_targets([*ref_children, *added])
                    _check_search_errors(errors)
                    pending = [row for row in ranked if row['eventId'] not in visited_targets]
                    if not pending:
                        # An observed adjacent window with only verified negatives
                        # permits the next bounded reference; failed windows do not.
                        break
                target_anchor = pending.pop(0)
                if target_anchor['eventId'] in visited_targets:
                    continue
                visited_targets.add(target_anchor['eventId'])
                guard(); verification_count += 1
                target = _verified_occurrence(engine, store, plan, source_sha, index, target_anchor, scope_action,
                    digest({'base': base, 'reference': reference['proof'].proofDigest}), guard, acquire, release, request, audio_metadata, 'target')
                if target is None:
                    continue
                bounds = relation_bounds(target['proof'], reference['proof'], source_scope)
                if bounds is None:
                    failures.append('MODEL_RESPONSE_INVALID'); continue
                context = engine._collect(store, plan, split_interval(*bounds), guard, acquire, release, audio_metadata)
                pack = _relation_pack(target['targetPack'], reference['targetPack'], context)
                dependency = relation_dependency_digest(plan, source_sha, intent, reference['proof'], target['proof'], pack, E4_POLICY_VERSION)
                identity = digest({'base': base, 'dependency': dependency})
                path = engine._cache_path(plan, index, 'temporal-relation', identity)
                saved = engine._read(store, path, identity)
                if saved is None:
                    ref_video_ids = [ref['id'] for ref in reference['targetPack']['evidence'] if ref['id'].startswith('video-')]
                    response = request(store, plan, pack, TemporalContextResponse, RELATION_CONTEXT_INSTRUCTION,
                        {'candidateRange': {'start': bounds[0], 'end': bounds[1]},
                         'actionId': target['proof'].referenceId,
                         'actionRange': {'start': target['proof'].eventStartSeconds, 'end': target['proof'].eventEndSeconds},
                         'reference': {'id': reference['proof'].referenceId, 'start': reference['proof'].eventStartSeconds,
                                       'end': reference['proof'].eventEndSeconds, 'evidenceIds': ref_video_ids},
                         'relation': intent.relation, 'intentDigest': scope_action.intentDigest, 'evidenceRoles': pack['evidenceRoles']}, 3, guard)
                    verdict = validate_relation(plan, source_sha, intent, reference['proof'], target['proof'], response, pack,
                                               policy_version=E4_POLICY_VERSION, expected_dependency_digest=dependency)
                    if verdict.status not in {'match', 'non_match'}:
                        raise TrackingFailure('MODEL_RESPONSE_INVALID', '두 실제 사건의 동일 시퀀스 연결을 확정하지 못했습니다.')
                    saved = {'dependency': dependency, 'response': response.model_dump()}
                    engine._save(store, path, identity, saved, guard)
                response = TemporalContextResponse.model_validate(saved['response'])
                if saved['dependency'] != dependency:
                    raise ValueError('Temporal relation dependencies changed')
                verdict = validate_relation(plan, source_sha, intent, reference['proof'], target['proof'], response, pack,
                                           policy_version=E4_POLICY_VERSION, expected_dependency_digest=dependency)
                if verdict.status == 'non_match':
                    continue
                if verdict.status != 'match':
                    raise ValueError('Unknown relation cannot be a completed cache')
                ids = set(response.evidenceIds) | set(response.referenceEvidenceIds) | set(target['event']['evidenceIds'])
                ids.update(ref['id'] for ref in pack['evidence'] if ref['id'].startswith(('video-', 'audio-')))
                refs = [ref for ref in pack['evidence'] if ref['id'] in ids]
                if len(refs) > 20:
                    raise ValueError('Temporal public evidence limit exceeded')
                candidate = {'id': 'candidate-' + digest({'jobId': plan['id'], 'start': bounds[0], 'end': bounds[1], 'dependency': dependency}),
                    'startSeconds': bounds[0], 'endSeconds': bounds[1], 'title': engine._text(response.title, 150),
                    'summary': engine._text(target['event']['observation'], 1000), 'reason': engine._text(response.reason, 1000),
                    'evidence': refs, 'warnings': ['실제 기준 사건과 같은 시퀀스의 연결을 확인했습니다. 원본에서 최종 의미를 확인해 주세요.']}
                if candidate['id'] not in {row['id'] for row in candidates} and len(candidates) < 5:
                    retained = (preserve_media(store, plan, source_sha, pack, [candidate], guard)
                                if plan['configuration'].get('evaluation') else [])
                    if pointer is None:
                        pointer = engine._save_source(store, reference_path, reference_base,
                            {'seeds': ref_seeds, 'anchor': anchor, 'referenceProofDigest': reference['proof'].proofDigest}, guard)
                    if pointer['anchor'] != anchor or pointer.get('referenceProofDigest') != reference['proof'].proofDigest:
                        raise ValueError('Concurrent selection chose a different complete reference')
                    candidates.append(candidate)
                    media.extend(retained)
            if candidates:
                break
            if failures:
                break
        if not reference_found:
            raise TrackingFailure('MODEL_RESPONSE_INVALID', '실제 원본의 기준 사건을 확인하지 못했습니다.')
    except TrackingFailure as error:
        record_failure(store, plan, 'temporal.request', error)
        if is_rate_limited(error):
            stop_reason, rate_limited = error.code, True
        elif (error.code in engine.BUDGET_STOP_CODES
                or candidates and error.code in {'INPUT_TOKEN_LIMIT', 'PROVIDER_REJECTED'}):
            stop_reason = error.code
        elif error.code in {'CONFIG_CHANGED', 'PROVIDER_REJECTED', 'INPUT_TOKEN_LIMIT'}:
            raise
        failures.append(error.code)
    except (ValueError, KeyError, TypeError) as error:
        record_failure(store, plan, 'temporal.grounding', error)
        failures.append('MODEL_RESPONSE_INVALID')
    return {'candidates': candidates, 'observations': observations, 'evaluationMedia': media,
            'stopReason': stop_reason, 'errorCode': stop_reason or (failures[0] if failures else None),
            **({'rateLimited': True} if rate_limited else {})}
