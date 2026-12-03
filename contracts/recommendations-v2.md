# SFR-008 평가 결과 계약 v2

2026-12-04 KST. 기존 `/api/recommendations/projects/:projectId/jobs/:jobId/result?version=` 응답에 적용한다. `resultVersion`은 같은 작업의 불변 게시 버전이며 `schemaVersion`은 응답 형식이다. 작업의 원본·입력·소유자 및 게시 버전 검사는 v1과 같은 경로에서 수행한다.

## 버전과 저장 호환

v1 응답은 `schemaVersion`과 `evaluation` 필드가 없는 기존 형태로 정규화한다. 저장된 v1 응답에 기본 평가 필드를 추가하지 않는다. `schemaVersion`이 있으면 값은 2이고 `evaluation`이 필수다. 알 수 없는 버전, 버전 없는 평가, 허용되지 않은 평가 필드는 잘못된 공급자 응답으로 거부한다.

후보 데이터와 채택 스냅샷은 기존 필드와 `score: null`을 유지한다. 평가 점수와 순위는 v2 응답의 평가 영역에서 읽는다. Python 객체 저장 digest와 백엔드의 정규화 후 고정 해시는 각 레이어의 기존 canonical 규칙을 사용한다. v2 해시에 평가와 후보 순서가 포함되므로 같은 버전의 평가 변경은 결과 변조로 거부된다.

## 평가 영역

```ts
{
  schemaVersion: 2,
  // v1의 jobId, inputHash, sourceSha256, resultVersion, candidates, emptyReason
  evaluation: {
    policyVersion: 'purpose-evidence-v1',
    inputHash: string, // 원본·목적·후보 풀·근거·쌍 계획·모델·정책의 SHA-256
    purpose: string, // 고정된 job.input.purpose, 1~1000자
    state: 'completed' | 'partial' | 'unevaluated',
    coverage: {
      total: number, evaluated: number, unevaluated: number,
      duplicates: number, targetLimited: number,
      pairsConsidered: number, pairsEvaluated: number, truncatedPairs: boolean
    },
    assessments: [{
      candidateId: string,
      status: 'evaluated' | 'unevaluated',
      score: number | null, rank: number | null,
      ratings: { purpose: number, evidence: number, clarity: number } | null,
      reason: string, evidenceIds: string[]
    }]
  }
}
```

`total`은 후보 ID 통합 뒤 원시 후보 수이며 최대 600이다. `evaluated + unevaluated = total`, `duplicates + targetLimited + candidates.length = total`이다. 쌍 집계는 비음수 정수이며 `pairsEvaluated <= pairsConsidered <= total × (total - 1) / 2`이고 최대 179,700이다. `truncatedPairs`는 비교 쌍 한도로 생략된 비교가 있다는 뜻이다. 중복 제외와 목표 개수 제한은 별도로 센다.

`assessments`는 공개 후보마다 정확히 한 행을 가진다. 내부 제외 원장과 공개하지 않은 대표 ID는 응답에 포함하지 않는다. 각 행의 근거 ID는 해당 후보의 근거 부분집합이며 중복 ID는 허용하지 않는다. 이유는 1~2000자다.

평가 완료 행의 세 등급은 0~4 정수다. 점수는 `round(25 × (0.6 × purpose + 0.25 × evidence + 0.15 × clarity), 2)`이며 0~100의 유한수다. 근거 ID를 하나 이상 가져야 한다. 순위는 전체 평가 완료 후보의 정렬에서 정해지며 1 이상 `coverage.evaluated` 이하다. 공개 목록에서 순위 중복은 허용하지 않는다. 필터와 시간 정렬에서 이 순위를 다시 계산하지 않는다.

미평가 행은 `score`, `rank`, `ratings`가 모두 null이고 `evidenceIds`는 빈 배열이며 이유에 근거 부족·평가 미완료 사유를 기록한다. `completed`는 후보 전수 평가와 계획된 쌍 판정이 끝나고 비교 한도 생략이 없을 때만 허용한다. `unevaluated`는 평가 완료 후보가 0개일 때 사용한다. 후보 0개의 정상 빈 결과는 `completed`로 표시할 수 있다.

## 공용 예시와 검증

[공용 fixture](recommendations-v2.example.json)는 고정 job, 기존 v1, 새 v2 예시를 담는다. 가상의 계약 예시이며 품질 측정값으로 해석하지 않는다. 백엔드 테스트는 v1 정규화 및 채택 SHA-256을 고정값과 비교하고 v2의 잘못된 버전, 목적, 후보·근거, 점수, 순위, 처리 범위를 거부한다. 기존 인증된 HTTP 테스트는 v2 조회·해시 변조 거부와 채택 저장·복원 경로를 수행한다.

## 목적별 그룹 비교

같은 프로젝트와 원본에서 게시한 두 결과를 작업 ID와 게시 버전으로 고정한다. 비교 저장은 클립 편집 문서와 별도 테이블에 보관한다. 그룹의 목적은 해당 작업의 고정 입력에서 읽고 점수·순위·중복 결과는 각 결과 버전을 그대로 사용한다.

| 경로 | 계약 |
|---|---|
| `GET /api/recommendations/projects/:id/jobs/history` | `{jobs: RecommendationJob[]}`. 현재 원본에서 게시 버전이 있는 작업을 최신순 최대 100개 반환한다. DB에 저장된 상태만 읽는다. |
| `GET /api/recommendations/projects/:id/comparison` | `{sourceUploadId: string|null, version: number, groups: GroupRef[]}`. 비교가 없으면 version 0, groups 빈 배열이다. 원본도 없으면 sourceUploadId는 null이다. |
| `PUT /api/recommendations/projects/:id/comparison` | `{sourceUploadId: string, version: number, groups: GroupRef[]}`. GroupRef는 `{jobId:string,resultVersion:number}`이며 최대 두 개다. 저장 후 같은 형태의 응답과 새 version을 반환한다. |

PUT에는 기존 로그인·소유자·CSRF·JSON 크기 검증을 적용한다. 각 참조는 현재 원본에 속한 실제 게시 결과를 조회해 검증하고 기존 결과·채택 해시 고정을 수행한다. 저장 대기 중 원본이나 프로젝트가 바뀌면 409로 거부한다. 같은 작업의 같은 버전은 중복 선택할 수 없다. 비어 있는 그룹 배열을 저장하면 비교 선택을 비운다.

version은 비교 조합의 낙관적 저장 버전이다. 같은 원본의 현재 버전과 다르면 `COMPARISON_CHANGED` 409다. 직전 저장 요청의 응답 유실로 동일한 이전 version과 동일 groups를 한 번 재전송하면 이미 저장된 현재 값을 반환한다. 같은 내용의 정상 재저장은 버전을 올리지 않는다.

저장한 조합과 현재 원본이 다르면 GET은 `SOURCE_CHANGED` 409를 반환한다. 사용자가 새 원본에서 새 조합을 저장하려면 현재 sourceUploadId, version 0과 새 원본의 참조를 보낸다. 이전 원본의 결과·채택 클립을 자동으로 새 원본에 연결하지 않는다.

GET 이력·비교 복원은 공급자를 호출하지 않는다. 그룹별 목적·상태와 결과는 기존 작업·결과 GET으로 읽는다. 조회는 새 작업 create, dispatch, resume를 실행하지 않는다. C 생성·게시와 B 실패·취소는 저장된 A·B 조합이나 이미 채택한 A의 클립을 변경하지 않는다.
