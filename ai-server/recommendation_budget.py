"""Reserve before requests; unknown responses retain conservative usage across retries."""
from datetime import datetime, timezone
import uuid

from full_tracking_store import Conflict
from tracking_worker import TrackingFailure


def _edit(store, key, initial, mutate):
    for _ in range(30):
        value, version = store.read_json(key)
        value = value or initial()
        result = mutate(value)
        try:
            store.write_json(key, value, expected=version or '0')
            return result
        except Conflict:
            continue
    raise Conflict('Recommendation budget changed concurrently')


def usage(store, job_id):
    value, _ = store.read_json(f'recommendation-jobs/{job_id}/budget.json')
    return {name: (value or {}).get(name, 0) for name in ('calls', 'inputTokens', 'outputTokens', 'reservedUsd')}


def reserve(store, job_id, owner, config, day=None, stage='generation'):
    identity = str(uuid.uuid4())
    cost = (config['maxInputTokens'] * config['inputUsdPerMillion'] + config['maxOutputTokens'] * config['outputUsdPerMillion']) / 1000000
    day = day or datetime.now(timezone.utc).strftime('%Y-%m-%d')

    def job(value):
        evaluation_calls = config.get('evaluation', {}).get('maxCalls', 0)
        used = value.get('evaluationCalls', 0)
        if stage == 'evaluation' and used >= evaluation_calls:
            raise TrackingFailure('BUDGET_EXHAUSTED', '후보 평가의 호출 상한에 도달했습니다.')
        generation_cost_limit = config['maxCostUsd'] - evaluation_calls * cost
        generation_cost = value['reservedUsd'] - value.get('evaluationReservedUsd', 0)
        if stage == 'generation' and (value['calls'] - used >= config['maxCalls'] - evaluation_calls
                                      or generation_cost + cost > generation_cost_limit + 1e-12):
            raise TrackingFailure('GENERATION_BUDGET_EXHAUSTED' if evaluation_calls else 'BUDGET_EXHAUSTED', '후보 생성의 호출 상한에 도달했습니다.')
        if value['calls'] >= config['maxCalls'] or value['reservedUsd'] + cost > config['maxCostUsd'] + 1e-12:
            raise TrackingFailure('BUDGET_EXHAUSTED', '추천 작업의 호출·비용 상한에 도달했습니다.')
        value['calls'] += 1
        if stage == 'evaluation':
            value['evaluationCalls'] = used + 1
            value['evaluationReservedUsd'] = value.get('evaluationReservedUsd', 0) + cost
        value['reservedUsd'] += cost
        value['reservations'][identity] = {'cost': cost, 'status': 'unknown'}
    _edit(store, f'recommendation-jobs/{job_id}/budget.json', lambda: {'calls': 0, 'reservedUsd': 0, 'inputTokens': 0, 'outputTokens': 0, 'reservations': {}}, job)

    def daily(value):
        user = value['owners'].setdefault(owner, {'calls': 0, 'cost': 0})
        if (value['calls'] >= config['serviceDailyCalls'] or user['calls'] >= config['ownerDailyCalls']
                or value['cost'] + cost > config['serviceDailyCostUsd'] + 1e-12
                or user['cost'] + cost > config['ownerDailyCostUsd'] + 1e-12):
            raise TrackingFailure('DAILY_BUDGET_EXHAUSTED', '오늘의 추천 호출·비용 상한에 도달했습니다.')
        value['calls'] += 1
        value['cost'] += cost
        user['calls'] += 1
        user['cost'] += cost
    # The job reservation stays spent even when the global reservation fails:
    # separate CAS objects cannot form an atomic transaction. Never undercharge.
    _edit(store, f'recommendation-budgets/{day}.json', lambda: {'calls': 0, 'cost': 0, 'owners': {}}, daily)
    return identity


def settle(store, job_id, reservation, input_tokens, output_tokens):
    if any(not isinstance(value, int) or isinstance(value, bool) or value < 0 for value in (input_tokens, output_tokens)):
        raise ValueError('Invalid provider token usage')
    def update(value):
        entry = value['reservations'][reservation]
        if entry['status'] == 'settled':
            return
        value['inputTokens'] += input_tokens
        value['outputTokens'] += output_tokens
        entry.update(status='settled', inputTokens=input_tokens, outputTokens=output_tokens)
        # Keep reservedUsd conservative, including daily ledgers. This is an
        # upper accounting bound, not a billed dollar amount.
    _edit(store, f'recommendation-jobs/{job_id}/budget.json', dict, update)
