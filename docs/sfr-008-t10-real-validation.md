# SFR-008 T10 실제 장면 탐지·목적 그룹 복원 검증

2026-12-09 KST의 진행 기록이다. **T10은 검증 미완료다.** 기존 A의 실제 동점골·채택과 B의 다른 유효한 선방은 확인했다. E4 수정은 로컬 회귀·독립 리뷰·간소화를 통과했다. 현재 실제 RUN은 지정 영상·파생 근거를 Google Gemini API로 보내는 구체적 전송 승인에 대한 자동 승인 검토 거부로 대기 중이다. 새 C 생성·모델 호출은 0건이며, 새 C의 실제 완료·게시와 그 이후 A·B·채택 클립 복원 및 복원 중 모델 호출 0건을 확인했다고 표시하지 않는다.

## 리비전과 검증 범위

| 항목 | 값 |
| --- | --- |
| E4 로컬 커밋 | `4cb0368e1b1db14d111ef4169c93e6c71478b91a` |
| 기존 A·B·구 C 실제 실행 소스 | `66fb6d1c8269dc4211aefc2b33cb448fda60454a` |
| 최신 원격 ref 확인 | 2026-12-09 04:08 KST readonly fetch 결과 `origin/kjh`와 `origin/main` 모두 `232080c8cab7519d16d3bd9426e5f1ed4136c907` |
| 지정 원본 | `DeBruyne_RealMadrid_ManCity_UCL_2023_1080p60.mp4` |
| 원본 SHA-256 | `9ebfd63304ea2d80a25dd4af378ed0b07619e0be01601592e89a84617b8ac0bc` |
| 고정 원본 버전 | upload `066aa4a8-43ab-48b4-a9e1-808b865cc08b`, GCS generation `1795753833728207`, CRC32C `ZC9Tsg==` |
| 원본·분석 범위 | 151,254,600 bytes, 1920×1080, 전체 `0–262.757007초` |
| 전사 | `2b67f902-452c-4c56-9d95-0cd217e4ad65`, completed, 133 segments |
| 모델·프로필 | Google Gemini API의 `gemini-3.5-flash-lite`, `t10-real-bounded-v4-20261204` |
| E4 실행 결속 | 제품 Python 소스 44개, 프로필·bootstrap·런타임 manifest 해시 고정 |
| 전달·배포 | E4 로컬 커밋 완료. 원격 푸시·main 병합·푸시·새 배포 없음 |

검증은 인증된 로컬 SPA·BFF·Python worker와 generation을 고정한 GCS 원본 읽기 경로를 사용한다. 원격 스테이징 기능 시험·운영 배포 결과로 표현하지 않는다. 검증을 마친 변경의 전달 대상은 `kjh`뿐이며, Pages·Worker·Cloud Run 배포와 설정 변경은 포함하지 않는다.

기존 A·B의 실제 실행 리비전과 새 E4 실행 예정 리비전은 다르다. 기존 성공을 새 소스에서 다시 생성한 결과로 표시하지 않는다.

## 실패 원인과 E4 수정

구 C에는 서로 다른 문제가 있었다. 국소 관측 응답이 실제 영상 ID를 누락하거나 영상 타일이 덮지 않는 시각을 인용해 엄격한 검증에서 거부됐다. 별도로 248초대의 후반 패스를 178초 골의 직전 빌드업으로 승인하는 의미 오탐이 있었다. 잘못된 응답이 성공 캐시를 오염시켰다는 증거는 없었으며, 공급자 503 재시도나 낮은 점수 조정만으로 두 문제를 해결할 수 없었다.

Agent Skills 계획과 **일반 Council FULL** 검토 후 E4를 구현했다. Karpathy·Ada·Sutskever 심의와 별도 비심의 의장이 `STRUCTURED_BOUND`를 선택했다. 가중 득표는 2.625/3.5, 중대 반대는 0건이었다. 구현·검토에는 Agency AI Engineer·Code Reviewer·Minimal Change Engineer·Evidence Collector 프로필을 사용했다. 이 계획 승인은 실제 영상 수락을 뜻하지 않는다.

| 변경 | 동작과 제한 |
| --- | --- |
| [영상 인용 회복](../ai-server/recommendation_recovery.py) | 목적·정답·이전 사건 주장을 넣지 않고 같은 AV로 영상 인용을 최대 1회 보정한다. job·원본·창·정책에 결속된 영속 CAS claim으로 재개·동시 실행·프로세스 종료 뒤 중복 호출을 막는다. 원래 엄격한 영상 커버리지 검증은 유지한다. |
| [관계 계약](../ai-server/recommendation_relations.py) | 원래 요청의 타깃 동작·기준 사건·전후 조건을 구조화한다. 실제 원본 AV로 검증한 두 사건, 같은 시퀀스와 인과 연결, 결정적인 시간 순서가 모두 있어야 관계를 승인한다. 리플레이·다른 원본·불확실한 연결은 승인하지 않는다. |
| [제한된 탐색 통합](../ai-server/recommendation_temporal.py) | 기준 후보 최대 2개·확인한 기준 1개·추가 인접 창 최대 1개를 탐색한다. 기준·일반·파생 창이 국소 창 8개 상한을 공유하며, 30초·8MiB·최종 검증 8개와 기존 호출·비용·시간 제한을 유지한다. |
| 버전·기존 결과 보존 | `RECOMMENDATION_REFINEMENT_ENABLED=true`와 별도의 `RECOMMENDATION_E4_ENABLED=true`에서만 `fresh-local-v3`를 사용한다. 기존 refinement 플래그만 사용하면 v2가 유지된다. 구버전 게시 조회·채택은 보존하고, 구정책 미완료 작업을 새 정책으로 재해석하지 않는다. |

모든 새 모델 단계는 기존 중앙 SDK·예산·취소·deadline 경로를 사용한다. unknown·invalid·미관찰 구간은 빈 정상 결과나 완료로 바꾸지 않는다. 특정 경기·선수·정답 시각 분기는 추가하지 않았다. QA의 원본 시각 확인은 결과 검수이며, 사용자가 생성 전에 정답을 입력해야 하는 서비스 단계가 아니다.

## 실제 장면·저장 결과

다음 A·B와 구 C는 소스 `66fb6d1…`의 보존된 실제 실행이다.

| 시나리오 | 작업 ID / 버전 | 관측·판정 |
| --- | --- | --- |
| A `데 브라위너 동점골` | `dcabb88d-1acb-4312-9dec-fc9e04ff3844` / v1 | completed. 최종 후보 1/1이 실제 골을 포함한다. 행동 `178–180초(02:58–03:00)`, target `177–180초`, 클립 `163.5–193.5초`, 100점·1위. **통과** |
| A 채택·재생·새로고침 | clip `790a90bc-821b-401b-872a-af9f690427d6` | 채택 전체 객체·원본·범위·근거 유지. 원본 178.5초 재생·새로고침 및 해당 읽기 구간의 모델·예산 변화 0을 확인했다. **통과**. C 이후 복원 증거와는 별도다. |
| B 통제된 로컬 503 | `3528f065-8af8-4cf8-8c08-e277ef82ecbc` / 게시 없음 | BFF `JOB_CREATE_FAILED`, Python·공급자 호출 0. A/v1과 채택 보존. **통과**. 공급자 장애로 세지 않는다. |
| B 실제 UI 취소 | `471b2eb3-db8e-447d-87e9-9ca501697f7e` / 게시 없음 | cancelled, 모델 사용 0, A/v1과 채택 보존. **통과** |
| 첫 실제 B | `2f0549ca-902f-4cb9-950a-3ed81a1fcb09` / v0 | 8 SDK 호출 후 전송 오류, 최종 failed/`RECOMMENDATION_FAILED`, 후보 없음. 실패·예산 이력 보존. |
| 성공 B `쿠르투아 선방` | `742899d9-5e04-4d31-ad6b-e1637ada45fe` / v1 | completed. 클립 `89.16–119.16초`, target `96.75–111.57초`, 100점·1위. 앞부분 `97–100초`의 실제 선방·공 확보와 같은 선방의 리플레이를 포함한다. **일반 목적 통과** |
| 구 C `동점골 직전 빌드업` | `59fdd4a9-5c57-4bc8-9b3b-48c4767ddaca` / v2 | **partial, 목적 불일치**. 완료 청크 0/1·성공 분석 구간 없음. 후보 `232.757007–262.757007초`, 직접 행동 `248.257007–257.757007초`, 목적 등급 1/4·35점. 수락하지 않는다. |
| E4 새 C | 아직 작업 ID 없음 | 새 C 생성·모델 호출 **0건**. 전송 승인에 대한 자동 검토 거부로 RUN 대기. 실제 완료·게시·장면 일치는 **검증 미완료**다. |
| 새 C 이후 재접속 복원 | 기존 A/v1 + B/v1 + A 채택 | 목적·작업 ID·결과 버전·후보 순서·점수·근거·채택 전체 객체와 실제 재생의 재확인은 **검증 미완료**다. |
| 복원 중 모델 호출 0건 | 전후 SDK·예산·예약 대조 대기 | **검증 미완료**. 기존 A/B 읽기 성공이나 빈 SDK 파일로 대체하지 않는다. |

A 최종 후보는 `candidate-9d41ed194de3a67bb5a62a6333b69b1c89e501053455dfb4c625fe46f3f8e5ad`다. 평가 3/3·중복 비교 3/3 뒤 중복 2개를 제거했다. 중간 세리머니 오판이 최종 결과에서 제거됐다는 사실과 내부 판정 전체의 정확성은 구분한다.

B 후보는 `candidate-408d2668c268528b3232b656e40e9eb8da79852a2ff59f312290d8bda2df2538`다. 직접 앵커 `106.417–107.417초`는 **리플레이**이며 라이브 시각으로 표시하지 않는다. 사전 QA의 별도 라이브 선방 `57–59.75초`는 B의 clip·target·directAction 어느 범위에도 없으므로 **미탐지(unmet)**로 유지한다. 다른 유효 선방의 일반 목적 통과로 이 미탐지를 해소했다고 주장하지 않는다.

## 실제 호출·회계와 실행 상태

A는 `count_tokens 16 + generate_content 16 = 32` SDK 호출, 성공 B는 `13 + 13 = 26` SDK 호출이 모두 성공했다. 구 C는 36 SDK 호출로, 토큰 계산 성공 18·생성 성공 14·실제 공급자 503 오류 4건이다. 구 C의 평가 완료나 전체 길이의 `processedSeconds`는 생성 완료·목적 충족의 증거가 아니다.

E4 변경 전 감사는 SDK 시작·종료 **211쌍**, in-flight 0, 예산 파일 **12개**였다. 첫 E4 API 기동은 모델 호출 없이 hook 한 행만 추가했고, 종료 시 **308898 bytes / 455 rows / 211 begin / 211 terminal**이었다. v2 정상 기동 뒤 RUN 직전 baseline은 **315794 bytes / 456 rows / 211 begin / 211 terminal**, 예산 파일 **12개**다. 새 행은 API hook이며 실제 새 모델 호출·새 C 작업은 모두 0건이다. 기존 SDK prefix·작업·채택·비교·원본·전사·실패와 예산을 보존했다. A 0.576 USD·성공 B 0.468 USD·구 C 0.648 USD는 **예약액**이며 실제 청구 비용이 아니다. 새 날짜의 일간 ledger 생성과 예산 초기화도 구분한다.

첫 컨트롤러 기동은 자동 승인 검토에서 특정 공급자로의 영상 전송 승인이 명확하지 않다는 이유로 거부됐다. 읽기 전용 코드 검사로 대기 기동과 로컬 START에는 영상 전송·모델 실행이 없음을 확인한 뒤 두 단계는 허용됐다.

최초 START는 `ConvertFrom-Json`이 ISO 시각을 `System.DateTime`으로 읽어 문자열 비교가 실패했다. 실제 UTC ticks와 부모·자식 프로세스 관계는 일치했다. 정확한 생성 시각으로 소유를 확인한 launcher PID17656·API PID8432만 종료하고 컨트롤러를 정상 EXIT했다. 실행 파일·계획·로그 8개를 별도 보존하고 원래 컨트롤러는 변경하지 않았다.

`controller-v2.ps1`은 정확한 UTC ticks 비교·새 identity 파일·이전 mailbox 재실행 방지를 독립 재검토해 **Critical 0 / Required 0**으로 통과했다. 날짜 타입·정확 birth 경계 12건과 mailbox 2건도 통과했다. v2 컨트롤러25936·API launcher18900·API7836·BFF9236이 정상 기동했고, 제품 `4cb0368…`·소스 44개·프로필 일치와 합성 QA 비밀번호 CAS의 보호 행 불변을 확인했다.

실제 RUN 명령 발행은 자동 승인 검토가 다시 거부했다. 검토기는 지정 영상과 파생 근거를 Google Gemini의 `generativelanguage.googleapis.com`으로 보내는 민감한 payload 승인이 구체적이지 않다고 분류했다. 이는 검토기의 분류이며 원본은 위 지정 축구 경기 영상이다. 실행 도구 자체가 거부돼 새 command·attempt·claim·job·모델 호출은 발생하지 않았다. 우회하지 않고 해당 전송 대상·payload의 명시 승인을 요청한 상태다. 이 대기로 실제 C와 전체 T10을 완료 처리하지 않는다.

## 품질 검사와 남은 수락 항목

E4 5개 제품 소스·4개 테스트의 동결 바이트를 검토한 뒤 위 로컬 커밋으로 고정했다.

| 검사 | 결과 |
| --- | --- |
| 독립 제품 코드 리뷰 | **Critical 0 / Required 0 / Optional 0**. 인접 미관찰 창 누락, 한국어 전후 표현 우회, 입력 토큰 상한 전파 누락 등 최초 Required 3건 수정·재검증 |
| 동작 보존 간소화 | **NOOP**, 추가 소스·테스트 수정 0. 동결 9개 파일 해시 일치 |
| AI 서버 native 전체 | **868 passed / 기존 POSIX 전용 1 skipped**, 164.66초 |
| 프런트엔드 | **248 passed / 32 files**, TypeScript·Vite build 통과 |
| 백엔드 | **116 passed / 0 skipped**, Python 공개 결과·선택 범위 계약 및 TypeScript 검사 포함 |
| E4 하네스 | 독립 **Critical 0 / Required 0**, 로컬 회귀 19개 및 SDK·native birth·취소 범위 검사 통과. 실제 날짜 타입 오류 수정은 별도 v2 리뷰·경계 회귀로 재확인 |

실제 새 C의 기준 골·직전 빌드업과 같은 시퀀스 연결을 원본 AV로 검수해야 한다. 완료·게시·평가·비어 있지 않은 후보를 모두 확인한 뒤 작업자 종료·큐 비어 있음·SDK in-flight 0을 확인하고 새 로그인으로 저장 A/B와 A 채택을 복원해야 한다. 복원 전후 전체 raw SDK 및 모든 예산·예약 파일의 목록·bytes·SHA-256이 같아야 모델 0호출을 수락한다.

C 생성이 미완료여도 안전한 idle 이후 복원 증거는 별도로 수집할 수 있다. 이때 복원 성공만 통과시키고 C 생성과 전체 T10은 미완료로 유지한다. 공급자 오류로 끝내지 못한 항목도 `검증 미완료`로 기록한다.

## 로컬 증거 식별자

증거 루트는 작업공간의 `.cache/sfr008-t10-real-validation-20261204/`다. 아래는 로컬 보존물 식별자이며 저장소에 함께 배포되는 파일이라는 뜻은 아니다.

| 보존물 | SHA-256 또는 내용 |
| --- | --- |
| `continuation-a-snapshot.json` | `a1e84e0e30f6997ca1a0189fdbad2fce1611ed124218882a7e07e4a18c7ad3ce` |
| `completed-b-snapshot.json` | `1ccf4bc86f27d4aa1e3785af4b4a201cab0b14d3c029487da344ce7f4b862b30` |
| `e4-accounting-baseline.json` | `e8b35f9befffce2434706edd7fd51fcfec57d0f73ba61ac206e098633d93b103` |
| `e4/runtime_manifest.json` | `19291bc61fbc6fc42ed4e98a3e12ab1b3e1d41f949cbecbd0c3a6ae59eb7a990` |
| `e4-source66-preserved/` | 기존 실행 Python 소스 ZIP·SQLite backup·런타임 보존물 |
| `c-partial-root-cause.md`, `e4-council-verdict.md` | 구 C의 실제 인용·관계 오류 분석과 일반 Council 최종 계획 판정 |
| `e4-product-independent-review.md`, `e4-product-simplification.md` | 동결 9개 파일의 독립 리뷰·간소화 근거 |
| `e4/startup01-preserved/manifest.json` | 첫 E4 기동 실패·원래 계획·8개 파일·0개 새 모델 호출·소유 프로세스 종료 기록 |
| `e4/harness-v2-review.md` | 날짜 타입·생성 시각·mailbox 경계 수정의 별도 독립 리뷰 |
| `e4/run-auto-review-rejection.json` | RUN 도구 거부와 새 command·attempt·claim·job·호출 0, SDK·예산 불변 확인 |

2026-12-09 04:15 KST 전용 웹·API·컨트롤러를 정상 STOP·EXIT했고, 정확한 PID·생성 시각으로 남은 소유 프로세스 0·검증 포트 0·절전 방지 해제를 확인했다. 종료 뒤에도 SDK 315794B/456행/211쌍과 예산·예약 12파일의 전체 목록·바이트·해시가 RUN 직전과 같다. `e4/cleanup-native.json`과 `e4/stopped-accounting-evidence.json`에 보존했다. 이것은 미실행 C 이후 복원 수락을 의미하지 않는다.

문서 전달 커밋은 위 종료 뒤에 만든다. 실제 실행 소스는 `4cb0368…`로 구분한다. 이후 구체적 전송 승인을 받아 실제 검증을 이어갈 때는 새 고정 소스와 실행 버전을 결속하고 기존 실행물을 보존한다. 실제 새 C·복원 결과는 관측 후 갱신한다. T10 완료 표시와 main·배포 단계는 진행하지 않는다.
