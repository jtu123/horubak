# 장편 전체 자료 분석 · Council 설계 검토

Architecture QUICK, Ada(전문 가중치1.5)·Feynman(1)·Aristotle(1), 두 실제 라운드 및 토론하지 않은 별도 Codex 의장을 사용했다. 단일 OpenAI 호스트로 정확한 모델 ID는 조회하지 않았고 외부 모델은 호출하지 않았다. Round2에서 MemberA/B/C로 익명화하고 anti-conformity 지침을 전달했다.

## 판정

**A안 조건부 채택, 최종3.5/3.5.** 각 좌석은 A/high/DEALBREAKER:no. 합의 문턱2.333을 넘었다. 최초 의장 응답 시 Feynman 최종 의견이 미수신이었지만 도착한 실제 STANCE로 의장을 다시 호출해 최종 판정을 정정했다. 미수신을 동의로 대체하지 않았다.

| 좌석 | 독립 검토·최종 근거 |
|---|---|
| Ada | 완료 창은 source/policy/digest와 exactcoverage에 묶인 불변 자료다. 연속 완료 prefix만 진행률로 표시한다. cancel/attempt/lease/queue 확인 뒤 CAS로 게시하고 고아 창을 조회하지 않는다. 기존 HTTP 클립도 분산 임대를 사용하며 짧은 꼬리 창의 파서를 구분한다. |
| Feynman | 실제125초3창과5초꼬리, 두 번째 창 종료 뒤 첫 창 미재처리, 파일/manifest 사이 중단, 임대 탈취,14.001초클립 fallback, 원본 변경 직후 늦은 응답으로 불변식을 반증한다. 플랫폼 실행 제한은 완료가 아닌 interrupted/체크포인트다. |
| Aristotle | 작업상태/관측근거/클립편집을 별개로 관리한다. 임대 대기는 실패·완료가 아니며 취소 요청과 실제 네이티브 회수도 다르다. 재개는 새 시도로 과거 실행을 격리한다. |

## 의장이 확정한 조건

완료 manifest·진행률·작업 상태·attempt를 **동일 CAS 문서**에서 확정한다. 취소와 게시 중 취소가 먼저 확정되면 과거 실행은 결과를 추가하지 못한다. 창 파일만 쓴 고아 결과는 미공개다. HTTP 캐시 조회와 실제 자원 임대를 분리하며 자원 대기 중에도 runner 소유권과 취소를 확인한다.

2026-12-11 로컬 수락에서 부분/고아 창이 완료로 노출되거나, 취소·임대 상실 뒤 과거 실행이 게시하거나, 다른 원본 근거가 표시되면 A안 수락은 무효이며 게시/클립 적용을 막고 수정한다. 다음 산출물은 이 경계를 재현하는 `test_information_job.py`다.

전역0.5초 격자에 맞지 않는 클립은 기존 클립 분석을 사용하는 절충을 허용한다. 실제10시간 성능·현장 인식 정확도·Cloud Run command/args와 실행 제한은 이번 로컬 기능 수락과 구분한다. 기존 클립만 유지하는 안은 사용자 목표에 부족하고 공통 큐 전체 재작성은 불필요한 회귀 범위다. 별도 정보 작업을 기존 저장소·임대 패턴에 더하는 A안을 진행한다.

```yaml
schema_version: 1
mode: quick
panel_size: 3
rounds_run: 2
enforcement_calls: 1
enforcement_breakdown: {missing_stance: 1}
provider_count: 1
fallbacks_triggered: [single-provider-chair]
live_seats: 3
degraded_seats: 0
offline_seats: 0
final_stance_pending: []
vote_tally: {A: 3.5}
consensus_threshold: 2.3333333333
input_tokens_estimate: unknown
output_tokens_estimate: unknown
duration_seconds: unknown
```
