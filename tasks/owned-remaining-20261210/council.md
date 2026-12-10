# 담당 잔여 기능 Council 최종 판정

2026-12-10 KST. 기준 main `af0e32e`, 작업 브랜치 `codex/owned-remaining-20261210`.

검토 대상은 [구현 계획](plan.md), [작업 목록](todo.md), 원본 작업 폴더의 `.cache/owned-remaining-20261210/design.md`와 실제 3개 좌석의 Restatement Gate·Round 1~3·반증 확인 응답이다. 아래 판정은 **조건부 구현 진행 승인**이며, 아직 실행하지 않은 테스트나 실제 모델 품질의 통과 판정이 아니다.

## 1. Selected Panel

- 패널: architecture — Ada Lovelace, Richard Feynman, Aristotle.
- 모드: FULL, 심의 3라운드. Restatement Gate와 반증 확인은 심의 라운드에 합산하지 않았다.
- 분석 전에 고정한 도메인 가중치: Ada 1.5, Feynman 1.0, Aristotle 1.0.
- 역할과 추론 방법은 각각 formal-stepwise-verification, first-principles-reconstruction, taxonomic-decomposition이다. 인물 관점은 분석 프레임이며 실제 인물의 견해를 주장하지 않는다.

## 2. Chairman

별도 비참여 의장 `owned_council_chair`가 3라운드에 참여하지 않은 상태에서 전체 심의 결과를 종합했다. 제공자는 OpenAI/Codex이며 모델은 현 호스트의 상속 모델을 사용했다. 정확한 별도 모델 별칭이나 다른 제공자의 사용을 추정하지 않았다.

선정은 사용 가능한 동일 호스트 모델을 이용한 **단일 제공자 fallback**이다. 패널과 제공자는 겹치지만 의장은 심의 좌석과 독립된 에이전트다. 외부 Gemini·기타 Council API 라우팅은 하지 않았다.

## 3. Acceptable Compromises

1. EXT-004는 기존 SFR-007/008의 추천 입력·작업·결과·예산·중복 처리 코어를 재사용한다. 이번 작업에서 EXT-003의 별도 LLM 검색 해석기나 새 분석 엔진을 만들지 않는다.
2. EXT-008에서 완료할 범위는 원본 확인, 후보 검토, 복수 채택, 순서 저장·복원, 개별 원본 재생·편집, **검증한 합본 계획 내보내기**다. EXT-005 소비 엔진이 연결되지 않은 상태에서는 이를 실제 합본 전달 성공이나 MP4 완성으로 표시하지 않는다.
3. SFR-006은 실제 인식 어절 시각의 저장·검증·조회·시계 소비·자료 출력까지 보완한다. SFR-011의 실제 강조 렌더와 실영상 어절 정확도 수락은 별도이며 완료로 확대하지 않는다.
4. 실제 Gemini·운영/스테이징 기능 시험·배포는 보류한다. 로컬 고정 응답과 실제 매체 재생은 기능 연결 근거이며 실제 사건 탐지 품질의 근거가 아니다.

## 4. Kill Criteria

최초 로컬 수락시험의 계획일은 2026-12-10이다. 시험이 늦어지면 실제 수행일을 검증 기록에 남기며, 아래 실패 조건은 날짜가 바뀌어도 유지한다.

- If 저장 ACK가 끝나지 않은 편집이나 다른 snapshot의 값을 계획에 포함하는 현상이 발견되면 by 2026-12-10 최초 로컬 수락시험, invalidated → E03의 저장 장벽과 계획 생성 경계를 수정한다.
- If B/A로 저장한 선택 순서·클립 ID·원본 버전이 새로고침 후 달라지거나 삭제된 클립을 포함하면 by 2026-12-10 최초 로컬 수락시험, invalidated → 선택 참조의 원자적 갱신·저장 왕복부터 재검증한다.
- If 새 검색의 성공 표시가 이전 job/version/source 결과를 새 결과로 재라벨하면 by 2026-12-10 최초 로컬 수락시험, invalidated → 기존 추천 상태 공유와 결과 identity 표시를 수정한다.
- If 어절이 발화·소유 창·원본 밖으로 나가거나, 전사 목록 페이지 변경으로 같은 재생 시각의 자막이 달라지면 by 2026-12-10 최초 로컬 수락시험, invalidated → canonical 시간 규칙과 페이지 독립 소비를 수정한다. 범위 초과를 epsilon으로 허용하는 완화는 수용하지 않는다.
- If 합본 JSON을 MP4 성공으로 표시하거나, 어절 계약 통과를 강조 렌더·실제 Gemini 품질 통과로 표시하면 by 2026-12-10 최초 로컬 수락시험, invalidated → 완료 명칭과 검증 기록을 바로잡고 해당 수락을 보류한다.

## 5. Concrete Next Step

**E01의 사건 선택·합본 계획 계약과 공유 fixture를 작성한다.** 확인한 원본 참조, ordered clipIds, 최신 편집 snapshot, 원본 구간·누적 상대 구간, 수신자의 재검증 책임과 실패 사례를 함께 고정한다.

## 6. Unresolved Questions

- EXT-005 실제 소비자와 SFR-011 강조 렌더 capability는 이번 담당 범위 밖이다. 실제 소비 통합·강조 MP4 완료 수락은 남겨 둔다.
- 실제 Gemini 사건 탐지 품질과 실제 영상의 어절 정확도는 이번 로컬 계약 시험으로 결정할 수 없다. 기존 보류 상태를 유지한다.
- 어절 canonical 시간 규칙의 구체 구현은 E01 이후 W01에서 생산자·저장 검증자·소비자 간에 고정해야 한다. 실제 원본 범위 밖을 허용하지 않고 구형 창을 재작성하지 않는 것이 필수 조건이다.

위 사항은 제한된 구현 착수의 차단 사유가 아니다. 지원되지 않는 소비 기능을 활성화하거나 새 권한을 요청한 것으로 해석해서는 안 된다.

## 7. Key Agreements

- 기존 추천 코어·useRecommendations·RecommendationPanel을 보존하고, 새 검색 동선도 같은 활성 작업·취소·이전 결과 상태를 공유한다.
- 후보 동일성은 candidateId 문자열만으로 정하지 않는다. 추천 job/version/input/source와 결속하며 다른 결과의 참조를 재라벨하지 않는다.
- 선택은 원본 식별자와 순서 있는 클립 ID로 저장한다. 삭제·원본 교체·클립 편집·상한과 오류를 같은 상태 변경에서 다루고 frontend 정규화와 backend 허용 필드를 함께 검증한다.
- UI의 `syncStatus === saved`만으로 계획을 내보내지 않는다. store의 동기 전용 action이 현재 세션·현재 프로젝트·저장 queue 상태를 검사하고, **검사한 동일 snapshot의 사본에서 계획을 만들어 반환**한다. UI는 중간 await나 이전 closure의 프로젝트로 재계산하지 않고 반환된 계획만 내려받는다.
- source 참조와 계획 JSON은 접근 권한이 아니다. 실제 수신 서버가 사용자·프로젝트·현재 원본 버전을 독립 확인해야 한다.
- 실제 인식 어절만 optional words에 보존한다. 구형 자료에 어절 시각을 추정하지 않고 기존 불변 창·해시를 유지한다. 무음·수동 문구·300초 경계·소수 시각·100행 페이지·클립 상대 시각을 시험한다.

## 8. Key Disagreements

최종 방향에 대한 반대 투표는 없었다. 그러나 초기 초안에 대한 다음 이견은 수락 조건과 보류 범위로 남긴다.

1. **정확한 저장 snapshot:** Ada는 이전 UI closure A를 가진 handler가 대기하는 동안 편집 B가 저장되면 `needsSave(currentProjects) === false`여도 A를 출력할 수 있다는 반례를 제시했다. 단순 저장 상태 검사로 끝내는 안은 채택하지 않았다. 동기 store action이 검사한 snapshot 자체로 계획을 만드는 보완이 승인 조건이다.
2. **실제 소비 통합의 범위:** Aristotle은 소비자 계약 시험 없이 JSON을 실제 합본 연결 완료로 부를 수 없다고 지적했다. Feynman은 실제 EXT-005 소비 시험을 이번 통과 조건으로 강제하면 타인 엔진 구현까지 범위가 커진다고 반대했다. 최종적으로 현재 수락을 **계약 검증·계획 내보내기**로 한정하고 실제 소비 통합은 미연결로 기록하기로 했다. Feynman은 자신의 초기 '계획 전달' 표현도 이 근거에 따라 좁혔다.
3. **어절과 강조 렌더:** 어절 자료의 존재를 강조 효과의 완성으로 취급하는 해석은 수용하지 않았다. 기본 SRT·MP4 보존과 어절 계약/시계 수락, 실제 강조 렌더 수락을 따로 기록한다.

이견을 합의가 처음부터 있었던 것처럼 지우거나 실제 시험으로 해결됐다고 표시하지 않는다.

## 9. Vote Tally

confidence 가중치 high=1.0, med=0.75, low=0.5를 적용한다. 최종 3개 좌석 모두 high이며 DEALBREAKER는 no다.

- `bounded_contract_first` — **3.5 / 3.5**: Ada **1.5× 도메인 좌석**, Feynman 1.0, Aristotle 1.0.
- 기준: 기본 가중치 총합 3.5의 2/3인 **2.333333…** 이상. 3.5로 기준을 충족했다.
- 기권·반대·중대 반대: 0. 다른 선택지에 투표한 것으로 추정하지 않았다.

최종 입장 원문:

```text
Ada: STANCE: bounded_contract_first | CONFIDENCE: high | DEALBREAKER: no
Feynman: STANCE: bounded_contract_first | CONFIDENCE: high | DEALBREAKER: no
Aristotle: STANCE: bounded_contract_first | CONFIDENCE: high | DEALBREAKER: no
```

## 10. Decision Options

| 선택 | 장점 | 비용·제약 | 판정 |
|---|---|---|---|
| bounded_contract_first | 현재 담당의 검색·선택·저장·어절 전달을 기존 코어로 완성할 수 있음 | 실제 합본·강조 렌더와 모델 품질 수락은 남음 | 조건부 채택 |
| event_workflow_only | 검색·선택 저장의 세로 흐름에 먼저 집중 | SFR-006 어절 보존은 뒤로 밀림 | 대안, 최종 지지표 없음 |
| wait_for_consumers | 실제 합본·강조 소비자와 함께 통합 수락 가능 | 현재 독립적으로 가능한 선택·어절 보완도 대기하게 됨 | 이번 착수에는 불필요, 최종 지지표 없음 |

## 11. Recommended Next Steps

1. E01 계약/fixture를 고정하고 E02·E03의 선택 정합성·서버 왕복·정확한 저장 snapshot을 검증한다.
2. E04·E05에서 기존 작업 상태를 공유하는 검색과 순서 검토 UI를 연결한다. E06에서 두 장면의 B/A 재정렬·저장·새로고침·원본 재생·편집을 로컬로 확인한다.
3. W01~W04에서 optional 어절 계약→생산/저장→프런트 전달→페이지 독립 시계와 자료 출력 순서로 보완한다. 구형 자료와 기본 SRT·MP4를 보존한다.
4. Agent Skills 독립 code-review-and-quality에서 Required/Critical 0까지 수정하고 code-simplification 후 관련 회귀·타입·빌드·브라우저 검증을 수행한다.
5. 실제 매체와 고정 응답, 실제 모델 품질, 팀원 엔진 미연결 항목을 분리해 보고한다. 커밋 제목·본문을 승인받기 전 commit/push를 하지 않고, 이번 요청으로 main·운영 배포나 Gemini 시험 권한을 확대하지 않는다.

## 12. Confidence

**계획의 제한된 구현 방향: high.** 세 좌석이 서로 다른 추론 방법으로 source·선택·ACK snapshot·어절 시계의 경계를 검토했고, 합의 반증에서 나온 경쟁 사례를 구체 설계 조건으로 반영했다.

**구현 완료·실제 품질: 아직 판정하지 않음.** 이 Council은 제품 코드를 구현하거나 테스트를 실행하지 않았다. 명세와 계획의 수락 조건은 실행 증거를 대신하지 않는다.

## 13. Execution Reliability

- live 3, degraded 0, offline 0. Restatement Gate와 FULL 3라운드를 같은 좌석으로 진행했다.
- retry·timeout·missing stance 0. Round 2는 Member A/B/C로 동료 정체성을 마스킹하고 anti-conformity directive를 포함했다.
- 합의율 70% 초과에 따른 반증 확인 1회를 수행했다. 추가 심의 라운드로 계산하지 않았다.
- 단일 제공자 fallback만 사용했다. 별도 의장은 패널과 같은 제공자의 상속 모델이지만 심의 좌석은 아니다.
- 의장 수행 범위는 로컬 문서 읽기와 이 판정 파일 작성뿐이다. 제품 코드·Git·원격 설정 변경, Gemini·외부 모델 API, 실제 서비스 시험은 수행하지 않았다.

---
## Session Metadata

```yaml
schema_version: 1
mode: full
panel_size: 3
rounds_run: 3
enforcement_calls: 1
enforcement_breakdown:
  dissent_quota: 0
  novelty_gate: 0
  agreement_check: 1
  anti_recursion: 0
  missing_stance: 0
tools_used:
  - local_file_read
  - collaboration.spawn_agent
  - collaboration.followup_task
  - local_document_write
provider_count: 1
fallbacks_triggered:
  - single_provider_chairman_overlap
live_seats: 3
degraded_seats: 0
offline_seats: 0
retry_count: 0
timeout_count: 0
input_tokens_estimate: ~unknown
output_tokens_estimate: ~unknown
duration_seconds: ~unknown
```
---
