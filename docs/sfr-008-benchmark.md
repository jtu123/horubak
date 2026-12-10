# SFR-008 오프라인 품질 검증 도구

`scripts/sfr008_benchmark.py`는 로컬 JSON을 읽고 새 보고서 하나를 쓰는 도구다. 모델·네트워크·DB·미디어 디코더를 호출하지 않는다. 실제 원본24개와 블라인드 사람 평가2인이 없는 현재 데이터는 `incomplete`이며 도구 시험 통과로 T01/T08을 완료하지 않는다.

## 고정 계약

사람 목적 등급은 기존 제품 계약·등급표와 같은0–4, `rubricVersion: sfr008-purpose-0-4-v1`, `gradeMax: 4`다. 기존60/25/15 가중치와 품질 합격선은 바꾸지 않는다. 원본 단위 tuning12/heldout12 및 계획된12유형을 유지한다. 원본군(`sourceGroupId`)과 원본 SHA는 중복될 수 없고 개발에 노출된 원본은 heldout에 들어갈 수 없다. 다른 SHA만으로 독립 원본임을 증명할 수 없으며 provenance를 검수해야 한다.

등록표는 기존 `contracts/sfr-008-evaluation-set.json`을 사용한다. 등록된 `source`에는 `sourceGroupId`, `sha256`, `developmentExposed`(bool), `provenance`(비어 있지 않은 문자열)를 넣는다. 파일명·길이·해상도 등 추가 메타데이터는 허용한다. `source: null`은 확보 대기다.

세 입력의 연결은 정렬한 UTF-8 JSON(`ensure_ascii=False`, 구분자`,`/`:`, NaN 금지)의 SHA256으로 고정한다. `artifact`는 정확히 `{data: ..., sha256: ...}`이며 내장 data의 해시를 확인한다. 외부 파일 경로를 따라가거나 공급자 결과를 다시 생성하지 않는다. 해시는 전달된 자료의 일관성을 검증하며 사람의 진실성·원본 독립성·의미 정확성을 증명하지 않는다.

### labels

상위 필드: `schemaVersion:1`, `rubricVersion`, `registrySha256`, `raters`, `cases`. raters는 고유ID의 두 객체 `{id, kind:"human", blind:true, provenance}`다. 이는 사람/블라인드 검수의 선언이며 에이전트 라벨을 사람으로 바꿔 기록해서는 안 된다.

각 case는 `sourceSlotId`, `purposeId`, `purpose`, `pool` artifact, `candidateLabels`, `pairLabels`를 갖는다. pool data는 고유 `id`가 있는 전체 후보 배열이며 후보별 원본·근거 등 추가 필드는 그대로 보관한다. 같은 원본의 두 목적은 서로 다른 목적ID/문구와 **동일 전체 pool SHA**를 사용한다. 목적마다 새로 생성한 T10 A/B/C는 이 고정 후보 비교를 대신하지 않는다.

candidateLabels는 후보ID별 `{raw, grade, evaluable, evidenceCorrect, majorEvidenceError, strata, coreInfoIds, adjudication?}`다. raw는 두 평가자ID별 `{grade, evaluable, evidenceCorrect}`이며 grade는0–4 정수, 나머지는bool이다. strata는 speech/visual/action/audio/silent 중 하나 이상이며 겹칠 수 있다. coreInfoIds는 사람이 판정한 핵심 정보ID 배열이다. 두 raw 판정이 다르면 비어 있지 않은 adjudication이 필요하다. 일치 판정과 다른 합의값도 사유 없이 허용하지 않는다. 합의 필드 누락·null은 incomplete이며 임의 평균·모델 출력으로 보충하지 않는다. 그 사례는 unscoredCaseIds에 남기고 다른 완전한 사례의 측정값과 모든 유효한 실행의 실측 usage를 보존한다.

pairLabels는 `{ids:[a,b], raw:{평가자ID:{allowedSuppressions:[[대표,제외]],protected:bool}}, allowedSuppressions, protected, adjudication?}` 배열이다. 같은 무방향 쌍은 한 번만 라벨링한다. 방향은 핵심 정보가 모두 대표에 포함되는 방향이다. protected=true이면 허용 억제는 비어 있어야 한다. heldout에서 중복 양성과 보호 쌍을 각각30개 이상 확보한다. 최소 표본 수는 원본+무방향 쌍 기준으로 세며, 같은 쌍을 두 목적에서 반복해도 두 배로 늘리지 않는다. 목적별 지표의 관측 분모와 이 최소 표본 수는 구분한다.

### runs

상위 필드: `schemaVersion:1`, `registrySha256`, `labelsSha256`, `cases`, `operational`, `longWorkload`. case는 labels와 같은 `sourceSlotId`, `purposeId`, `candidatePoolSha256` 및 `systems`를 갖는다. systems의 고정 키는 `time`, `keyword`, `restricted`, `policy`이며 각 값은 artifact다. 세 기준선 data는 `rankingIds`와 비어 있지 않은 `provenance`를 갖는다. 공개 결과만 제공하면 충분하지 않다.

policy data의 필수 필드는 다음과 같다.

- `identity`: 비어 있지 않은 codeRevision/model/policyVersion/inputFingerprint/jobId 및 양의 정수 resultVersion, 해당 등록 sourceSha256, case와 같은 purpose/candidatePoolSha256. 같은 jobId/resultVersion을 다른 목적·원본에 재사용할 수 없다.
- `state`: completed/partial/failed/cancelled/interrupted. completed 외의 실행도 지표에서 빼지 않고 incomplete로 남긴다. `targetCount`는1–600 정수이며 같은 원본의 두 목적에서 고정한다.
- `rankingIds`: 중복 없는 후보 순위. 출력하지 않은 위치는0기여로 계산하며 전체 gold pool을 IDCG 분모로 쓴다.
- `assessments`: `{candidateId,status:"evaluated"|"unevaluated"}` 배열. 빠진 후보도 미평가로 남는다.
- `plannedPairs`, `judgments`: 검색 쌍 `[a,b]`와 `{representativeId,candidateId,duplicate:bool}`. 판단은 계획된 쌍에만 허용된다.
- `suppressionLinks`, `retainedIds`, `targetLimitedIds`, `publishedIds`: 실제 대표→제외 연결과 중복 억제 후/개수 제한 후 목록. 억제 후보와 retained는 전체 pool의 정확한 분할이며 published와 targetLimited는 retained의 정확한 분할이다. 실제 억제는 양성 판단과 연결되고 대표는 retained에 남아야 한다. retained의 평가된 순서는 ranking을 따르고, published는 그 앞 targetCount개, targetLimited는 나머지 순서와 정확히 일치해야 한다.
- `mechanicalValidIds`: 원본 ID/범위/바이트 검증을 통과한 후보ID. 의미 정확성은 별도 사람 판정이다.
- `usage`: 비음수 wallSeconds/sourceDurationSeconds/inputTokens/outputTokens/countTokensCalls/generateContentCalls/reservedCostUsd, `actualCostUsd`(미확인이면null), `costEvidence` artifact(실비가 확인됐을 때), 비어 있지 않은 `provenance`.

operational artifact data는 `environment`, `evidence`(참조ID와sha256의 비어 있지 않은 배열), `checks`를 갖는다. 필수 checks는 v1Compatibility/evaluationOffRestore/manualClipRestore/originalMediaReplay/zeroModelRestore이며 각각bool이다. longWorkload artifact data는 `workload`, 같은 usage 구조와 `accepted:true|false`, 비어 있지 않은 provenance를 갖는다. workload는 `{kind:"max_candidate_pool", candidateIds:고유600개}` 또는 `{kind:"equivalent_workload", referenceCandidates:600, rationale:설명, evidence:artifact}`다. 기존 계획의 최대 후보 풀 또는 동등한 부하 기준이며,10시간 원본 자체를 새 필수 조건으로 만들지 않는다. 실제 시간·비용·보정 근거를 검수해야 하며, 가짜 공급자600개 알고리즘 측정만으로 실제 모델 비용 수락을 주장할 수 없다. 선언만으로 실제 실행이 증명되는 것은 아니므로 외부 근거의 독립 검토를 함께 수행해야 한다.

## 지표와 상태

nDCG@5는 `(2^grade-1)/log2(rank+1)`, IDCG=0이면null이다. 두 목적 평균을 낸 뒤 독립 heldout 원본12개의 동등 가중 평균을 사용한다. 최강 기준선은 세 사전 고정 계열의 전체 평균 중 최대값이며 사례마다 유리한 기준선을 고르지 않는다.

근거 유형별 순위는 **후보 단위의 gain**으로 측정한다. 해당 유형에 속하지 않는 후보의 grade만0으로 마스킹하고 원래 전체 ranking의 위치·빈칸·상위5개 경계를 그대로 유지한다. 유형 후보만 걸러 순위를 재압축하지 않으며, 그 사례의 전체 nDCG를 유형별 수치로 복사하지 않는다. IDCG도 같은 마스킹된 gold에서 구한다. 유형별 gold gain이 양수인 목적 사례를 원본 안에서 평균한 뒤, 해당 유형의 정보가 있는 독립 원본들을 동등 가중 평균한다. 비교 기준선은 전체 순위에서 사전 선택한 최강 기준선과 같으며 유형마다 유리한 기준선을 다시 고르지 않는다. informativeCases/measuredCases/measuredSources를 evidenceStratumCounts에 함께 보고한다.

유형별 정보가 없으면 delta=null/incomplete, 필요한 실행이 빠져도 incomplete다. 다른 유형에서 이미 관측된 하락은 failedChecks에 계속 남긴다. 이 측정은 고정 후보군에서 각 근거 유형의 관련 후보가 받은 원래 순위 노출을 나타내며, 별도 장르별 모집단 정확도 추정을 뜻하지 않는다. 실제 사람 라벨 기반 다장르 정량 평가는 사용자의 지시로 보류돼 있으며 도구 시험으로 대체하지 않는다.

중복 검색 재현율은 검색된 gold양성/전체gold양성, 조건부 판정 재현율은 올바른 양성판정/검색된gold양성, 전체gold재현율은 올바른 양성판정/전체gold양성이다. 판정 정밀도와 실제 자동 제거 정밀도는 별도다. 잘못된 방향은 오판이다. 실제 양성·억제 쌍에 사람 판정이 없으면 해당 정밀도는null/incomplete이며 오답으로 단정하지 않는다. 보호 정보 손실 및 중복 억제로 인한 정보 손실과 정상 목표 개수 제한으로 생긴 손실을 나눈다. 0분모는null이며 오류·미평가·검색 누락을 분모에서 빼지 않는다. 원본 기계 귀속과 공개 후보의 사람 의미 판정 정확도를 따로 보고하며, 중대한 근거 오류 관문은 공개 후보에 적용한다.

usage 합계는 실행 단위이며 같은 원본을 목적별로 실행한 시간·호출도 각각 포함한다. 실제 비용이 하나라도 미확인이면 총 actualCostUsd는null이고, 확인된 부분합·미확인 실행 수와 예약액을 따로 표시한다. 공개 결과 순위의 nDCG도 별도 이름으로 기록하며, 품질의 주 순위 지표는 중복·목표 제한 전 순위다.

기존 파일럿 관문은 nDCG 개선≥0.05, 근거구성별 하락≤0.05, 실제 제거 정밀도≥95%, 전체 gold재현율≥70%, 보호/중대한근거/핵심정보오삭제0, 원본기계귀속100%, 평가coverage≥90%다. 실제 비용은 예약액·무료모델 추정과 구분한다. 표본 관측을 전체 서비스·모든 장르의 정확도 보장으로 확대하지 않는다.

| 상태 | exit | 의미 |
|---|---:|---|
| invalid |2|스키마·해시·ID·분할·등급·집계가 모순됨|
| incomplete |3|필수 원본·라벨·실행·실비·운영 근거가 부족함. 관측된 실패도 숨기지 않음|
| ready |0|validate 모드의 자료 준비 완료. **품질 통과가 아님**|
| pass / fail |0 /4|report 모드에서 모든 근거가 갖춰진 뒤 고정 관문 판정|

```powershell
python scripts/sfr008_benchmark.py validate --registry contracts/sfr-008-evaluation-set.json --output readiness.json
python scripts/sfr008_benchmark.py report --registry contracts/sfr-008-evaluation-set.json --labels labels.json --runs runs.json --output acceptance.json
```

입력은각16MiB 이하 로컬 JSON이며 중복 객체키·NaN·Infinity를 거부한다. output은 새 파일이어야 하며 기존 입력/보고서를 덮어쓰지 않는다. CLI가 ready일 때도 exit0이므로 자동화는 `status == "pass"`를 확인해야 한다. 단위 시험의 합성 원본·가상 평가자·실비 값은 도구 논리 시험용이며 실제 품질 근거가 아니다. 실제 통과용 자료를 생성하는 명령은 없다.
