"""Deterministic pair discovery and direct, information-preserving suppression."""
import re


def speech_evidence(candidate):
    return [item for item in candidate['evidence']
            if item['kind'] == 'speech' and candidate['startSeconds'] <= item['start'] < item['end'] <= candidate['endSeconds']
            and item['description'].strip() and not item['description'].endswith(' … (표시용 발췌)')]


def grounded_evidence(candidate):
    media = {item['id'] for item in candidate.get('_evaluationMedia', [])}
    speech_ids = {item['id'] for item in speech_evidence(candidate)}
    return [item for item in candidate['evidence'] if item['id'] in speech_ids or
            (item['id'] in media and candidate['startSeconds'] <= item['start'] < item['end'] <= candidate['endSeconds'])]


def discover_pairs(candidates, maximum):
    """Time overlap and content tokens propose comparisons, never prove duplicates."""
    eligible = [(item, set(re.findall(r'[\w가-힣]+', ' '.join(ref['description'] for ref in speech_evidence(item)).lower())))
                for item in sorted(candidates, key=lambda item: item['id']) if grounded_evidence(item)]
    pairs = []
    count = 0
    for index, (left, left_tokens) in enumerate(eligible):
        for right, right_tokens in eligible[index + 1:]:
            overlap = min(left['endSeconds'], right['endSeconds']) > max(left['startSeconds'], right['startSeconds'])
            audiovisual = not left_tokens or not right_tokens
            if overlap or audiovisual or left_tokens.intersection(right_tokens):
                count += 1
                if len(pairs) < maximum:
                    pairs.append([left['id'], right['id']])
    return pairs, count > maximum


def protected_difference(left, right):
    texts = [' '.join(ref['description'] for ref in speech_evidence(item)) for item in (left, right)]
    numbers = [set(re.findall(r'\d+(?:[.,]\d+)*', text)) for text in texts]
    negated = [bool(re.search(r'않|아니|못|없|금지|제외|불가|never|\bnot\b|\bno\b', text, re.IGNORECASE)) for text in texts]
    return numbers[0] != numbers[1] or negated[0] != negated[1]


def candidate_order(candidate, assessment):
    return (assessment['status'] != 'evaluated', -(assessment['score'] or 0),
            -((assessment['ratings'] or {}).get('evidence', 0)), candidate['startSeconds'], candidate['id'])


def orient_pair(pair, candidates, assessments):
    by_candidate = {item['id']: item for item in candidates}
    by_rating = {item['candidateId']: item for item in assessments}
    if not all(identity in by_rating for identity in pair):
        return None
    return sorted(pair, key=lambda identity: candidate_order(by_candidate[identity], by_rating[identity]))


def select_representatives(candidates, assessments, judgments, target):
    by_id = {item['candidateId']: item for item in assessments}
    ordered = sorted(candidates, key=lambda item: candidate_order(item, by_id[item['id']]))
    # A model judgment names the direction in which all core information is retained.
    source = {item['id']: item for item in candidates}
    duplicates = {(row['candidateId'], row['representativeId']) for row in judgments if row['duplicate']
                  and not protected_difference(source[row['candidateId']], source[row['representativeId']])
                  and all(by_id[identity]['status'] == 'evaluated' for identity in (row['candidateId'], row['representativeId']))}
    retained = []
    ledger = []
    for candidate in ordered:
        representative = next((item for item in retained if (candidate['id'], item['id']) in duplicates), None)
        if representative:
            ledger.append({'candidateId': candidate['id'], 'representativeId': representative['id']})
        else:
            retained.append(candidate)
    selected = retained[:target]
    ranks = {item['id']: index + 1 for index, item in enumerate(retained) if by_id[item['id']]['status'] == 'evaluated'}
    public = [{**by_id[item['id']], 'rank': ranks.get(item['id'])} for item in selected]
    return selected, public, ledger, len(retained) - len(selected)
