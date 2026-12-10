"""Offline fixed-pool pilot reporting. No model, database or network access."""
import argparse
from collections import defaultdict
import hashlib
import json
import math
from pathlib import Path
import re

RUBRIC = 'sfr008-purpose-0-4-v1'
VIDEO_TYPES = ('lecture', 'speech', 'podcast', 'interview', 'meeting', 'sports', 'game',
               'demonstration', 'vlog', 'screen_tutorial', 'music_performance', 'silent_scene')
STRATA = ('speech', 'visual', 'action', 'audio', 'silent')
BASELINES = ('time', 'keyword', 'restricted')
EXIT_CODES = {'invalid': 2, 'incomplete': 3, 'ready': 0, 'pass': 0, 'fail': 4}
CANDIDATE_LABEL_FIELDS = {'raw', 'grade', 'evaluable', 'evidenceCorrect', 'majorEvidenceError', 'strata', 'coreInfoIds'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def text(value):
    return isinstance(value, str) and 0 < len(value.strip()) <= 4096 and '\0' not in value


def sha(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def number(value, integer=False):
    return (type(value) is int if integer else type(value) in (int, float)) and math.isfinite(value) and value >= 0


def artifact(value):
    require(isinstance(value, dict) and set(value) == {'data', 'sha256'}, 'Expected data/sha256 artifact')
    require(sha(value['sha256']) and digest(value['data']) == value['sha256'], 'Artifact hash mismatch')
    return value['data']


def ids(values, allowed, label):
    require(isinstance(values, list) and all(text(value) for value in values), f'Invalid {label}')
    require(len(values) == len(set(values)) and set(values) <= set(allowed), f'Unknown/repeated {label}')
    return set(values)


def pairs(values, allowed):
    require(isinstance(values, list), 'Pairs must be a list')
    result = set()
    for row in values:
        require(isinstance(row, list) and len(row) == 2, 'Invalid pair')
        ids(row, allowed, 'pair IDs')
        require(tuple(row) not in result, 'Repeated directed pair')
        result.add(tuple(row))
    return result


def undirected(pair):
    return tuple(sorted(pair))


def complete_candidate_label(row):
    return CANDIDATE_LABEL_FIELDS <= set(row) and all(row[name] is not None for name in CANDIDATE_LABEL_FIELDS)


def ratio(numerator, denominator):
    return numerator / denominator if denominator else None


def ndcg(ranking, grades):
    ids(ranking, grades, 'ranking')
    require(all(type(grade) is int and 0 <= grade <= 4 for grade in grades.values()), 'Invalid gold grade')
    def dcg(values):
        return sum((2 ** grade - 1) / math.log2(index + 2) for index, grade in enumerate(values[:5]))
    ideal = dcg(sorted(grades.values(), reverse=True))
    return ratio(dcg([grades[identity] for identity in ranking]), ideal)


def validate_registry(registry, missing):
    require(isinstance(registry, dict), 'Registry must be an object')
    frozen = {'schemaVersion': 1, 'requiredGoalsPerSource': 2, 'requiredRaters': 2,
              'minimumHeldOutDuplicatePairs': 30, 'minimumHeldOutProtectedPairs': 30}
    require(all(type(registry.get(key)) is int and registry[key] == value for key, value in frozen.items()),
            'Registry requirements differ from frozen pilot')
    require(registry.get('splitUnit') == 'independent_source_group', 'Invalid source split unit')
    for key, expected in (('rubricVersion', RUBRIC), ('gradeMax', 4)):
        if key not in registry:
            missing.append(key)
        else:
            require(registry[key] == expected and (key != 'gradeMax' or type(registry[key]) is int), 'Wrong rubric')
    slots = registry.get('sourceSlots')
    require(isinstance(slots, list) and len(slots) == 24, 'Registry requires exactly24 source slots')
    result, groups, hashes, allocation = {}, set(), set(), set()
    for slot in slots:
        require(isinstance(slot, dict) and text(slot.get('id')), 'Invalid source slot')
        key = (slot.get('split'), slot.get('videoType'))
        require(key[0] in ('tuning', 'heldout') and key[1] in VIDEO_TYPES and key not in allocation,
                'Invalid/repeated split and video type')
        require(slot['id'] not in result, 'Repeated source slot ID')
        result[slot['id']] = slot
        allocation.add(key)
        source = slot.get('source')
        if source is None:
            missing.append('source:' + slot['id'])
            continue
        require(isinstance(source, dict) and text(source.get('sourceGroupId')) and sha(source.get('sha256'))
                and type(source.get('developmentExposed')) is bool and text(source.get('provenance')),
                'Invalid registered source identity/provenance')
        require(source['sourceGroupId'] not in groups and source['sha256'] not in hashes, 'Source group/hash reused')
        require(not (slot['split'] == 'heldout' and source['developmentExposed']), 'Development source in heldout')
        groups.add(source['sourceGroupId'])
        hashes.add(source['sha256'])
    return result


def decision(value, allowed):
    require(isinstance(value, dict) and type(value.get('protected')) is bool, 'Invalid pair decision')
    directions = pairs(value.get('allowedSuppressions'), allowed)
    require(not value['protected'] or not directions, 'Protected pair permits suppression')
    return (tuple(sorted(directions)), value['protected'])


def validate_labels(labels, registry, slots, missing):
    if labels is None:
        missing.extend(['labels', 'human-raters:2'])
        missing.extend('two-purposes:' + identity for identity, slot in slots.items() if slot['source'] is not None)
        return {}
    require(isinstance(labels, dict) and type(labels.get('schemaVersion')) is int and labels['schemaVersion'] == 1,
            'Invalid labels schema')
    require(labels.get('rubricVersion') == RUBRIC and labels.get('registrySha256') == digest(registry),
            'Labels rubric/registry mismatch')
    raters = labels.get('raters', [])
    require(isinstance(raters, list), 'Invalid raters')
    rater_ids = []
    for rater in raters:
        require(isinstance(rater, dict) and text(rater.get('id')) and rater.get('kind') == 'human'
                and rater.get('blind') is True and text(rater.get('provenance')), 'Invalid human/blind attestation')
        rater_ids.append(rater['id'])
    require(len(rater_ids) == len(set(rater_ids)) and len(rater_ids) <= 2, 'Repeated/excess raters')
    if len(rater_ids) != 2:
        missing.append('human-raters:2')
    require(isinstance(labels.get('cases'), list), 'Invalid label cases')
    indexed, by_source = {}, defaultdict(list)
    for case in labels['cases']:
        require(isinstance(case, dict), 'Invalid label case')
        key = (case.get('sourceSlotId'), case.get('purposeId'))
        require(key[0] in slots and slots[key[0]]['source'] is not None and text(key[1]) and text(case.get('purpose')),
                'Case source/purpose is not registered')
        require(key not in indexed, 'Repeated label case')
        pool = artifact(case.get('pool'))
        require(isinstance(pool, list) and len(pool) <= 600 and all(isinstance(row, dict) and text(row.get('id')) for row in pool),
                'Invalid full candidate pool')
        pool_ids = [row['id'] for row in pool]
        require(len(pool_ids) == len(set(pool_ids)), 'Repeated pool ID')
        if not pool_ids:
            missing.append('empty-pool:' + key[0] + ':' + key[1])
        candidates = case.get('candidateLabels')
        require(isinstance(candidates, dict) and set(candidates) <= set(pool_ids), 'Unknown candidate label')
        for identity in pool_ids:
            row = candidates.get(identity, {})
            require(isinstance(row, dict), 'Invalid candidate label')
            raw = row.get('raw', {})
            require(isinstance(raw, dict), 'Invalid raw human ratings')
            for grade in [row.get('grade')] + [item.get('grade') for item in raw.values() if isinstance(item, dict)]:
                require(grade is None or type(grade) is int and 0 <= grade <= 4, 'Invalid candidate grade')
            if not complete_candidate_label(row):
                missing.append('candidate-label:' + ':'.join(key) + ':' + identity)
                continue
            require(all(type(row[name]) is bool for name in ('evaluable', 'evidenceCorrect', 'majorEvidenceError')),
                    'Invalid consensus flags')
            ids(row['strata'], STRATA, 'evidence strata')
            require(bool(row['strata']), 'Missing evidence strata')
            ids(row['coreInfoIds'], row['coreInfoIds'], 'core information IDs')
            raw = row['raw']
            require(isinstance(raw, dict) and len(raw) == 2, 'Invalid raw human ratings')
            if len(rater_ids) == 2:
                require(set(raw) == set(rater_ids), 'Raw rater identity mismatch')
            for item in raw.values():
                require(isinstance(item, dict) and set(item) == {'grade', 'evaluable', 'evidenceCorrect'}
                        and type(item['grade']) is int and 0 <= item['grade'] <= 4
                        and all(type(item[name]) is bool for name in ('evaluable', 'evidenceCorrect')), 'Invalid raw rating')
            consensus = {name: row[name] for name in ('grade', 'evaluable', 'evidenceCorrect')}
            require(all(item == consensus for item in raw.values()) or text(row.get('adjudication')),
                    'Disagreement lacks adjudication')
        require(isinstance(case.get('pairLabels'), list), 'Missing pair labels')
        pair_keys = set()
        for row in case['pairLabels']:
            require(isinstance(row, dict) and isinstance(row.get('ids'), list) and len(row['ids']) == 2, 'Invalid gold pair')
            ids(row['ids'], pool_ids, 'gold pair IDs')
            pair_key = undirected(row['ids'])
            require(pair_key not in pair_keys, 'Repeated gold pair')
            pair_keys.add(pair_key)
            consensus = decision(row, row['ids'])
            raw = row.get('raw')
            if not isinstance(raw, dict) or len(raw) != 2:
                missing.append('pair-human-labels:' + ':'.join(key))
                continue
            if len(rater_ids) == 2:
                require(set(raw) == set(rater_ids), 'Pair rater identity mismatch')
            require(all(decision(item, row['ids']) == consensus for item in raw.values()) or text(row.get('adjudication')),
                    'Pair disagreement lacks adjudication')
        indexed[key] = case
        by_source[key[0]].append(case)
    for identity, slot in slots.items():
        cases = by_source[identity]
        require(len(cases) <= 2 and len({case['purpose'] for case in cases}) == len(cases), 'Repeated/excess source purposes')
        require(len({case['pool']['sha256'] for case in cases}) <= 1, 'Purpose cases changed fixed candidate pool')
        if slot['source'] is not None and len(cases) != 2:
            missing.append('two-purposes:' + identity)
    return indexed


def validate_usage(usage, missing, key):
    require(isinstance(usage, dict) and text(usage.get('provenance')), 'Invalid usage provenance')
    for name in ('wallSeconds', 'sourceDurationSeconds', 'inputTokens', 'outputTokens', 'countTokensCalls', 'generateContentCalls', 'reservedCostUsd'):
        require(number(usage.get(name), name.endswith('Tokens') or name.endswith('Calls')), 'Invalid measured usage:' + name)
    require(usage['sourceDurationSeconds'] > 0, 'Invalid measured source duration')
    if usage.get('actualCostUsd') is None:
        missing.append('actual-cost:' + key)
    else:
        require(number(usage['actualCostUsd']), 'Invalid actual cost')
        if usage.get('costEvidence') is None:
            missing.append('cost-evidence:' + key)
        else:
            artifact(usage['costEvidence'])


def validate_policy(run, case, source, missing, key):
    required = {'identity', 'state', 'targetCount', 'rankingIds', 'assessments', 'plannedPairs', 'judgments', 'suppressionLinks',
                'retainedIds', 'targetLimitedIds', 'publishedIds', 'mechanicalValidIds', 'usage'}
    require(isinstance(run, dict), 'Invalid policy run')
    if not required <= set(run):
        missing.extend('policy:' + key + ':' + name for name in sorted(required - set(run)))
        return False
    identities = run['identity']
    require(run['state'] in ('completed', 'partial', 'failed', 'cancelled', 'interrupted')
            and type(run['targetCount']) is int and 1 <= run['targetCount'] <= 600, 'Invalid run state/target count')
    if run['state'] != 'completed':
        missing.append('incomplete-run:' + key)
    require(isinstance(identities, dict) and all(text(identities.get(name)) for name in
            ('codeRevision', 'model', 'policyVersion', 'inputFingerprint', 'jobId'))
            and type(identities.get('resultVersion')) is int and identities['resultVersion'] > 0
            and identities.get('sourceSha256') == source['sha256']
            and identities.get('purpose') == case['purpose']
            and identities.get('candidatePoolSha256') == case['pool']['sha256'], 'Unbound run identity/source/purpose/pool')
    pool_ids = {row['id'] for row in case['pool']['data']}
    for name in ('rankingIds', 'retainedIds', 'targetLimitedIds', 'publishedIds', 'mechanicalValidIds'):
        ids(run[name], pool_ids, name)
    require(isinstance(run['assessments'], list), 'Invalid full assessment ledger')
    assessed = [row.get('candidateId') for row in run['assessments'] if isinstance(row, dict)]
    ids(assessed, pool_ids, 'assessment IDs')
    require(len(assessed) == len(run['assessments']) and all(row.get('status') in ('evaluated', 'unevaluated')
            for row in run['assessments']), 'Invalid assessment status')
    planned = pairs(run['plannedPairs'], pool_ids)
    planned_keys = {undirected(pair) for pair in planned}
    require(len(planned_keys) == len(planned), 'Repeated searched pair')
    require(isinstance(run['judgments'], list), 'Invalid judgments')
    seen, positives = set(), set()
    for row in run['judgments']:
        require(isinstance(row, dict) and type(row.get('duplicate')) is bool, 'Invalid judgment')
        pair = (row.get('representativeId'), row.get('candidateId'))
        require(all(text(value) for value in pair) and undirected(pair) in planned_keys
                and undirected(pair) not in seen, 'Unplanned/repeated judgment')
        seen.add(undirected(pair))
        if row['duplicate']:
            positives.add(pair)
    suppressed = pairs(run['suppressionLinks'], pool_ids)
    removed = [pair[1] for pair in suppressed]
    retained, published, limited = map(set, (run['retainedIds'], run['publishedIds'], run['targetLimitedIds']))
    require(suppressed <= positives and len(removed) == len(set(removed))
            and all(pair[0] in retained for pair in suppressed), 'Suppression lacks a retained positive representative')
    require(not set(removed) & retained and set(removed) | retained == pool_ids, 'Pool partition mismatch')
    require(not published & limited and published | limited == retained, 'Target-limit partition mismatch')
    ranked_retained = [identity for identity in run['rankingIds'] if identity in retained]
    require(run['retainedIds'][:len(ranked_retained)] == ranked_retained
            and run['publishedIds'] == run['retainedIds'][:run['targetCount']]
            and run['targetLimitedIds'] == run['retainedIds'][run['targetCount']:], 'Published order/target limit mismatch')
    validate_usage(run['usage'], missing, key)
    return True


def case_metrics(case, run):
    gold = case['candidateLabels']
    grades = {key: row['grade'] for key, row in gold.items()}
    allowed = {tuple(pair) for row in case['pairLabels'] for pair in row['allowedSuppressions']}
    positives = {undirected(pair) for pair in allowed}
    searched = {undirected(pair) for pair in run['plannedPairs']}
    predicted = {(row['representativeId'], row['candidateId']) for row in run['judgments'] if row['duplicate']}
    removed = {tuple(pair) for pair in run['suppressionLinks']}
    true_positive = {undirected(pair) for pair in predicted & allowed}
    evaluated = {row['candidateId'] for row in run['assessments'] if row['status'] == 'evaluated'}
    eligible = {key for key, row in gold.items() if row['evaluable']}
    protected = {undirected(row['ids']) for row in case['pairLabels'] if row['protected']}
    counts = {'goldPositive': len(positives), 'searchedPositive': len(positives & searched),
              'truePositive': len(true_positive), 'positiveJudgments': len(predicted),
              'suppressed': len(removed), 'validSuppressed': len(removed & allowed)}
    annotated = {undirected(row['ids']) for row in case['pairLabels']}
    counts['unlabeledJudgments'] = sum(undirected(pair) not in annotated for pair in predicted)
    counts['unlabeledSuppressions'] = sum(undirected(pair) not in annotated for pair in removed)
    facts = lambda names: {fact for name in names for fact in gold[name]['coreInfoIds']}
    before, retained, published = facts(gold), facts(run['retainedIds']), facts(run['publishedIds'])
    return {'ndcgAt5': ndcg(run['rankingIds'], grades), 'publishedNdcgAt5': ndcg(run['publishedIds'], grades),
            'pairCounts': counts, 'pairSearchRecall': ratio(counts['searchedPositive'], counts['goldPositive']),
            'conditionalDecisionRecall': ratio(counts['truePositive'], counts['searchedPositive']),
            'overallGoldRecall': ratio(counts['truePositive'], counts['goldPositive']),
            'judgmentPrecision': None if counts['unlabeledJudgments'] else ratio(counts['truePositive'], counts['positiveJudgments']),
            'automaticRemovalPrecision': None if counts['unlabeledSuppressions'] else ratio(counts['validSuppressed'], counts['suppressed']),
            'protectedDeletionCount': sum(undirected(pair) in protected for pair in removed),
            'dedupInformationLost': sorted(before - retained) if before else None,
            'targetInformationLost': sorted(retained - published) if before else None,
            'coverageCounts': [len(evaluated & eligible), len(eligible)], 'coverage': ratio(len(evaluated & eligible), len(eligible)),
            'coverageByStratum': {kind: {'numerator': len(evaluated & {key for key in eligible if kind in gold[key]['strata']}),
                'denominator': len({key for key in eligible if kind in gold[key]['strata']}),
                'value': ratio(len(evaluated & {key for key in eligible if kind in gold[key]['strata']}),
                               len({key for key in eligible if kind in gold[key]['strata']}))} for kind in STRATA},
            'mechanicalCounts': [len(run['mechanicalValidIds']), len(gold)],
            'semanticEvidenceCounts': [sum(gold[key]['evidenceCorrect'] for key in run['publishedIds']), len(run['publishedIds'])],
            'majorEvidenceErrors': sum(gold[key]['majorEvidenceError'] for key in run['publishedIds'])}


def validate_runs(runs, registry, labels, cases, slots, missing):
    if runs is None:
        missing.append('runs')
        return {}
    require(isinstance(runs, dict) and type(runs.get('schemaVersion')) is int and runs['schemaVersion'] == 1
            and runs.get('registrySha256') == digest(registry) and runs.get('labelsSha256') == digest(labels), 'Run input binding mismatch')
    require(isinstance(runs.get('cases'), list), 'Invalid run cases')
    indexed, run_identities, targets = {}, set(), {}
    for row in runs['cases']:
        require(isinstance(row, dict), 'Invalid run case')
        key = (row.get('sourceSlotId'), row.get('purposeId'))
        require(key in cases and key not in indexed, 'Unknown/repeated run case')
        case = cases[key]
        require(row.get('candidatePoolSha256') == case['pool']['sha256'], 'Run changed fixed candidate pool')
        systems = row.get('systems')
        require(isinstance(systems, dict) and set(systems) <= set(BASELINES + ('policy',)), 'Invalid systems')
        values = {}
        for name in BASELINES + ('policy',):
            if name not in systems:
                missing.append('system:' + ':'.join(key) + ':' + name)
                continue
            value = artifact(systems[name])
            if name == 'policy':
                if not validate_policy(value, case, slots[key[0]]['source'], missing, ':'.join(key)):
                    continue
                identity = (value['identity']['jobId'], value['identity']['resultVersion'])
                require(identity not in run_identities, 'Published run identity reused across purposes/sources')
                run_identities.add(identity)
                require(targets.get(key[0], value['targetCount']) == value['targetCount'], 'Purpose cases changed target count')
                targets[key[0]] = value['targetCount']
            else:
                require(isinstance(value, dict) and text(value.get('provenance')), 'Invalid baseline provenance')
                ids(value.get('rankingIds'), [item['id'] for item in case['pool']['data']], 'baseline ranking')
            values[name] = value
        indexed[key] = values
    for key in cases:
        if key not in indexed:
            missing.append('run:' + ':'.join(key))
    return indexed


def aggregate(records, cases, slots, missing):
    metrics, scores, case_rows, usage_rows = {}, defaultdict(dict), [], []
    stratum_scores = {kind: defaultdict(dict) for kind in STRATA}
    unscored_cases = []
    for key, systems in records.items():
        case = cases[key]
        if 'policy' not in systems:
            unscored_cases.append(':'.join(key))
            continue
        usage_rows.append(systems['policy']['usage'])
        if (set(case['candidateLabels']) != {row['id'] for row in case['pool']['data']}
                or any(not complete_candidate_label(row) for row in case['candidateLabels'].values())):
            unscored_cases.append(':'.join(key))
            continue
        value = case_metrics(case, systems['policy'])
        value.update(sourceSlotId=key[0], purposeId=key[1], split=slots[key[0]]['split'])
        case_rows.append(value)
        if slots[key[0]]['split'] != 'heldout':
            continue
        grades = {name: row['grade'] for name, row in case['candidateLabels'].items()}
        for name, run in systems.items():
            scores[name][key] = ndcg(run['rankingIds'], grades)
            for kind in STRATA:
                scoped_grades = {identity: grade if kind in case['candidateLabels'][identity]['strata'] else 0
                                 for identity, grade in grades.items()}
                stratum_scores[kind][name][key] = ndcg(run['rankingIds'], scoped_grades)
    heldout = [key for key, slot in slots.items() if slot['split'] == 'heldout']
    def mean_source(values, selected=None):
        averages = []
        for identity in heldout:
            eligible_keys = [key for key in cases if key[0] == identity and (selected is None or key in selected)]
            observed = [values.get(key) for key in eligible_keys]
            if observed and all(value is not None for value in observed):
                averages.append(sum(observed) / len(observed))
        return sum(averages) / len(averages) if averages else None
    ranking = {name: mean_source(scores[name]) for name in BASELINES + ('policy',)}
    strongest = max(BASELINES, key=lambda name: ranking[name] if ranking[name] is not None else -1)
    for name in BASELINES + ('policy',):
        if any(scores[name].get(key) is None for key in cases if slots[key[0]]['split'] == 'heldout'):
            missing.append('informative-heldout-ranking:' + name)
    delta = ranking['policy'] - ranking[strongest] if ranking['policy'] is not None and ranking[strongest] is not None else None
    strata_delta, stratum_counts = {}, {}
    for kind in STRATA:
        selected = {key for key, case in cases.items() if slots[key[0]]['split'] == 'heldout'
                    and any(kind in (row.get('strata') or []) and type(row.get('grade')) is int and row['grade'] > 0
                            for row in case['candidateLabels'].values())}
        measured = {key for key in selected if all(stratum_scores[kind][name].get(key) is not None
                                                  for name in BASELINES + ('policy',))}
        stratum_counts[kind] = {'informativeCases': len(selected), 'measuredCases': len(measured),
                               'measuredSources': len({key[0] for key in measured})}
        if not selected:
            missing.append('informative-evidence-stratum:' + kind)
        elif measured != selected:
            missing.append('evidence-stratum-runs:' + kind)
        new, baseline = mean_source(stratum_scores[kind]['policy'], selected), mean_source(stratum_scores[kind][strongest], selected)
        strata_delta[kind] = new - baseline if new is not None and baseline is not None else None
    rows = [row for row in case_rows if row['split'] == 'heldout']
    counters = {name: sum(row['pairCounts'][name] for row in rows) for name in
                ('goldPositive', 'searchedPositive', 'truePositive', 'positiveJudgments', 'suppressed', 'validSuppressed',
                 'unlabeledJudgments', 'unlabeledSuppressions')}
    for name, numerator, denominator in (('pairSearchRecall', 'searchedPositive', 'goldPositive'),
            ('conditionalDecisionRecall', 'truePositive', 'searchedPositive'), ('overallGoldRecall', 'truePositive', 'goldPositive'),
            ('judgmentPrecision', 'truePositive', 'positiveJudgments'), ('automaticRemovalPrecision', 'validSuppressed', 'suppressed')):
        metrics[name] = ratio(counters[numerator], counters[denominator])
    if counters['unlabeledJudgments']:
        metrics['judgmentPrecision'] = None
        missing.append('human-labels-for-positive-judgments')
    if counters['unlabeledSuppressions']:
        metrics['automaticRemovalPrecision'] = None
    coverage = [sum(row['coverageCounts'][index] for row in rows) for index in (0, 1)]
    mechanical = [sum(row['mechanicalCounts'][index] for row in rows) for index in (0, 1)]
    semantic = [sum(row['semanticEvidenceCounts'][index] for row in rows) for index in (0, 1)]
    usage = {name: sum(row[name] for row in usage_rows) for name in
             ('wallSeconds', 'sourceDurationSeconds', 'inputTokens', 'outputTokens', 'countTokensCalls', 'generateContentCalls', 'reservedCostUsd')}
    known_costs = [row['actualCostUsd'] for row in usage_rows if row.get('actualCostUsd') is not None]
    usage.update(runCount=len(usage_rows), unknownActualCostRuns=len(usage_rows) - len(known_costs),
                 knownActualCostSubtotalUsd=sum(known_costs),
                 actualCostUsd=sum(known_costs) if len(known_costs) == len(usage_rows) and usage_rows else None)
    metrics.update(rankingBySystem=ranking, strongestBaseline=strongest, ndcgImprovement=delta,
                   evidenceStratumDelta=strata_delta, evidenceStratumCounts=stratum_counts,
                   unscoredCaseIds=unscored_cases, pairCounts=counters, coverageCounts=coverage,
                   coverage=ratio(*coverage), mechanicalCounts=mechanical, mechanicalAttribution=ratio(*mechanical),
                   semanticEvidenceCounts=semantic, semanticEvidenceAccuracy=ratio(*semantic), usage=usage, cases=case_rows)
    checks = {'ndcgImprovement': delta >= .05 if delta is not None else None,
              'stratumDecline': False if any(value is not None and value < -.05 for value in strata_delta.values()) else
                               True if all(value is not None for value in strata_delta.values()) else None,
              'automaticRemovalPrecision': metrics['automaticRemovalPrecision'] >= .95 if metrics['automaticRemovalPrecision'] is not None else None,
              'overallGoldRecall': metrics['overallGoldRecall'] >= .70 if metrics['overallGoldRecall'] is not None else None,
              'coverage': metrics['coverage'] >= .90 if metrics['coverage'] is not None else None,
              'mechanicalAttribution': metrics['mechanicalAttribution'] == 1 if metrics['mechanicalAttribution'] is not None else None,
              'protectedDeletion': all(row['protectedDeletionCount'] == 0 for row in rows) if rows else None,
              'majorEvidenceErrors': all(row['majorEvidenceErrors'] == 0 for row in rows) if rows else None,
              'dedupInformationPreserved': all(row['dedupInformationLost'] == [] for row in rows) if rows and all(row['dedupInformationLost'] is not None for row in rows) else None}
    return metrics, checks


def evaluate(registry, labels=None, runs=None, mode='validate'):
    report = {'status': 'invalid', 'scope': 'offline-fixed-pool-pilot', 'qualityAccepted': False,
              'registeredSources': 0, 'missing': [], 'errors': [], 'metrics': {}, 'checks': {}, 'failedChecks': [],
              'limitations': ['Human/blind declarations and provenance are attestations, not independently verified truth.',
                              'Pilot observations do not certify all genres or production release.']}
    missing = report['missing']
    try:
        require(mode in ('validate', 'report'), 'Unknown mode')
        slots = validate_registry(registry, missing)
        report['registeredSources'] = sum(slot['source'] is not None for slot in slots.values())
        cases = validate_labels(labels, registry, slots, missing)
        heldout_pairs = [(key[0], row) for key, case in cases.items() if slots[key[0]]['split'] == 'heldout' for row in case['pairLabels']]
        for kind, count in (('duplicate', len({(source, undirected(row['ids'])) for source, row in heldout_pairs if row['allowedSuppressions']})),
                            ('protected', len({(source, undirected(row['ids'])) for source, row in heldout_pairs if row['protected']}))):
            if count < 30:
                missing.append('heldout-' + kind + '-pairs:30')
        if mode == 'report':
            records = validate_runs(runs, registry, labels, cases, slots, missing)
            report['metrics'], report['checks'] = aggregate(records, cases, slots, missing)
            for key in ('operational', 'longWorkload'):
                if runs is None or runs.get(key) is None:
                    missing.append(key)
                    continue
                value = artifact(runs[key])
                require(isinstance(value, dict), 'Invalid ' + key)
                if key == 'operational':
                    require(text(value.get('environment')) and isinstance(value.get('evidence'), list)
                            and bool(value['evidence']) and all(isinstance(row, dict) and text(row.get('id')) and sha(row.get('sha256')) for row in value['evidence']),
                            'Invalid operational evidence')
                    names = ('v1Compatibility', 'evaluationOffRestore', 'manualClipRestore', 'originalMediaReplay', 'zeroModelRestore')
                    require(isinstance(value.get('checks'), dict) and all(type(value['checks'].get(name)) is bool for name in names), 'Invalid operational checks')
                    report['checks'][key] = all(value['checks'][name] for name in names)
                else:
                    require(type(value.get('accepted')) is bool and text(value.get('provenance')), 'Invalid workload evidence')
                    workload = value.get('workload')
                    require(isinstance(workload, dict), 'Missing workload coverage')
                    if workload.get('kind') == 'max_candidate_pool':
                        values = workload.get('candidateIds')
                        require(isinstance(values, list) and len(values) == 600, 'Maximum workload requires600 candidates')
                        ids(values, values, 'workload candidate IDs')
                    else:
                        require(workload.get('kind') == 'equivalent_workload' and type(workload.get('referenceCandidates')) is int
                                and workload['referenceCandidates'] == 600 and text(workload.get('rationale')), 'Invalid equivalent workload')
                        artifact(workload.get('evidence'))
                    validate_usage(value.get('usage'), missing, 'longWorkload')
                    report['checks'][key] = value['accepted']
            missing.extend('metric:' + name for name, value in report['checks'].items() if value is None)
        report['inputSha256'] = {'registry': digest(registry), 'labels': digest(labels) if labels is not None else None,
                                 'runs': digest(runs) if runs is not None else None}
        report['failedChecks'] = [name for name, passed in report['checks'].items() if passed is False]
        report['missing'] = sorted(set(missing))
        report['status'] = 'incomplete' if missing else 'ready' if mode == 'validate' else 'fail' if report['failedChecks'] else 'pass'
        report['qualityAccepted'] = report['status'] == 'pass'
    except (ValueError, TypeError, KeyError, OverflowError) as error:
        report['errors'] = [str(error)]
    return report


def read_json(path):
    require(not str(path).startswith(('\\\\', '//')), 'Network paths are not supported')
    require(Path(path).is_file(), 'Input must be a regular local file')
    with Path(path).open('rb') as stream:
        data = stream.read(16 * 1024 * 1024 + 1)
    require(len(data) <= 16 * 1024 * 1024, 'JSON input exceeds16MiB')
    def unique(rows):
        result = {}
        for key, value in rows:
            require(key not in result, 'Duplicate JSON object key')
            result[key] = value
        return result
    return json.loads(data.decode('utf-8-sig'), object_pairs_hook=unique,
                      parse_constant=lambda value: (_ for _ in ()).throw(ValueError('Non-finite JSON constant')))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('validate', 'report'))
    parser.add_argument('--registry', required=True)
    parser.add_argument('--labels')
    parser.add_argument('--runs')
    parser.add_argument('--output', required=True)
    args = parser.parse_args(argv)
    try:
        report = evaluate(read_json(args.registry), read_json(args.labels) if args.labels else None,
                          read_json(args.runs) if args.runs else None, args.mode)
    except (OSError, ValueError, UnicodeError) as error:
        report = {'status': 'invalid', 'qualityAccepted': False, 'errors': [str(error)]}
    try:
        output = Path(args.output)
        require(not str(output).startswith(('\\\\', '//')), 'Network output paths are not supported')
        with output.open('x', encoding='utf-8') as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write('\n')
    except (OSError, ValueError) as error:
        print('Cannot create new report: ' + str(error))
        return 2
    print(json.dumps({'status': report['status'], 'qualityAccepted': report['qualityAccepted']}, ensure_ascii=True))
    return EXIT_CODES[report['status']]


if __name__ == '__main__':
    raise SystemExit(main())
