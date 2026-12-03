import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { adoptionSnapshot, recommendationJob, recommendationResult } from '../src/recommendation-contract.js';

const fixture = JSON.parse(readFileSync(new URL('../../contracts/recommendations-v2.example.json', import.meta.url), 'utf8'));
const job = recommendationJob(fixture.job, fixture.job.id, fixture.job.source);
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

test('v2 상태는 배열이나 객체를 문자열로 강제 변환하지 않고 거부한다', () => {
  for (const state of [['completed'], ['partial'], ['unevaluated'], {}, null, 1]) {
    const value = structuredClone(fixture.v2);
    Object.assign(value.evaluation, { state });
    assert.throws(() => recommendationResult(value, job, 1), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
  for (const status of [['evaluated'], ['unevaluated'], {}, null, 1]) {
    const value = structuredClone(fixture.v2);
    Object.assign(value.evaluation.assessments[0], { status });
    assert.throws(() => recommendationResult(value, job, 1), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
});

test('v1 결과 정규화와 채택 스냅샷의 고정 해시를 재현한다', () => {
  const parsed = recommendationResult(fixture.v1, job, 1);
  assert.deepEqual(parsed, fixture.v1);
  assert.equal(Object.hasOwn(parsed, 'evaluation'), false);
  assert.equal(Object.hasOwn(parsed, 'schemaVersion'), false);
  assert.equal(digest(parsed), '54c2764b6ab9107f67e817c9c8cd2fdeefa04eed928d058f3f374ea98e8e7aa7');
  const snapshot = adoptionSnapshot(parsed.candidates[0]!);
  assert.equal(snapshot.score, null);
  assert.equal(digest(snapshot), 'e04beb9d6e39ecfc349fce1258113e7f97b194a265bfff7fa1a313c69e5ed977');
});

test('v2 공용 fixture는 평가를 보존하고 기존 채택 형태를 유지한다', () => {
  const parsed = recommendationResult(fixture.v2, job, 1);
  assert.deepEqual(parsed, fixture.v2);
  assert.equal(parsed.evaluation!.assessments[0]!.score, 90);
  assert.deepEqual(adoptionSnapshot(parsed.candidates[0]!), adoptionSnapshot(fixture.v1.candidates[0]));
});

test('평가 일부의 전역 순위와 미평가 후보를 구별한다', () => {
  const value = structuredClone(fixture.v2);
  Object.assign(value.evaluation, { state: 'partial' });
  Object.assign(value.evaluation.coverage, { total: 4, evaluated: 3, unevaluated: 1, duplicates: 1, targetLimited: 2 });
  value.evaluation.assessments[0].rank = 3;
  assert.equal(recommendationResult(value, job, 1).evaluation!.assessments[0]!.rank, 3);
  Object.assign(value.evaluation, { state: 'unevaluated' });
  Object.assign(value.evaluation.coverage, { evaluated: 0, unevaluated: 4, duplicates: 0, targetLimited: 3 });
  Object.assign(value.evaluation.assessments[0], { status: 'unevaluated', score: null, rank: null, ratings: null, evidenceIds: [], reason: '근거 부족' });
  assert.equal(recommendationResult(value, job, 1).evaluation!.assessments[0]!.status, 'unevaluated');
});

test('잘못된 평가 버전·범위·근거·등급과 숨겨진 필드를 거부한다', () => {
  const mutations: ((value: any) => void)[] = [
    value => { value.schemaVersion = 1; },
    value => { delete value.schemaVersion; },
    value => { delete value.evaluation; },
    value => { value.evaluation.policyVersion = 'unknown'; },
    value => { value.evaluation.purpose = '다른 목적'; },
    value => { value.evaluation.inputHash = 'bad'; },
    value => { value.evaluation.coverage.total = 2; },
    value => { value.evaluation.coverage.total = 601; },
    value => { value.evaluation.coverage.pairsConsidered = 1; },
    value => { value.evaluation.coverage.pairsEvaluated = 1; },
    value => { value.evaluation.coverage.truncatedPairs = true; },
    value => { value.evaluation.assessments = []; },
    value => { value.evaluation.assessments[0].candidateId = 'private-candidate'; },
    value => { value.evaluation.assessments[0].evidenceIds = ['unknown-evidence']; },
    value => { value.evaluation.assessments[0].evidenceIds = ['frame-fixture', 'frame-fixture']; },
    value => { value.evaluation.assessments[0].evidenceIds = []; },
    value => { value.evaluation.assessments[0].ratings.purpose = 4.5; },
    value => { value.evaluation.assessments[0].score = 100; },
    value => { value.evaluation.assessments[0].score = NaN; },
    value => { value.evaluation.assessments[0].rank = 2; },
    value => { value.evaluation.assessments[0].reason = '\u0000'; },
    value => { value.evaluation.assessments[0].reason = '근거\u007f'; },
    value => { value.evaluation.assessments[0].reason = '\ufeff'; },
    value => { value.evaluation.assessments[0].internalPair = {}; },
    value => { value.evaluation.internalLedger = []; },
  ];
  for (const mutate of mutations) {
    const value = structuredClone(fixture.v2); mutate(value);
    assert.throws(() => recommendationResult(value, job, 1), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
});
