# SFR-007 r2 수정 완료 — 2026-12-09

최신 승인 범위인 P2 두 건과 사고 토큰 회귀를 로컬에서 완료했다. 게시 전용 복구는 영구 재분석 금지를 유지하면서 SIGTERM/저장 실패·CPU 자원 대기·대기열 포화 뒤 저장 후보를 복원한다. source/config/chunk/cancel/lease guard·v1 참조·기존 결과 버전을 유지하며 공개 API 필드는 늘리지 않았다. 오디오 sample 경계는 Fraction exact 연산, 재배치만 bounded native 잔차로 처리해 source0 밖 샘플 유입을 제거한다. 사고 합산 회귀28개를 SDK MockTransport로 보강했고 제품 모델은 동일하다. 정책은 `container-audio-stt-v5-exact-audio`로 고정해 old v3/v4 실행/캐시를 구분한다.

독립 게시·오디오·usage/policy 리뷰 모두 **Critical 0 / Required 0**, 간소화 NOOP. 최종 전체 **1,001통과·기존 POSIX 1제외 / 250.53초**, Python83개 AST·제품38모듈 오류0, 빌드입력 누락0, 88파일 해시 변경0, diff 검사와 기존 TS 채택 형식8조합 통과다. [최신 수정·검증](sfr007-r2-fixes-20261209.md), 프로젝트 루트 `.cache/sfr007-r2-fixes-20261209-artifacts`의 최종 로그·세 리뷰·지문·`local-result.json` 참조. 아래 미해결/0건/659개는 각 이전 시점의 이력으로 보존했다.

기준 HEAD `5cc8a96e77d74addfeec7c2cb8a78c9cffa3ab62` + 동일 독립 작업 폴더의 미커밋 변경이다. 새 커밋·푸시·main 병합·실제 provider/경기 AI/인증 원격 웹·이미지 빌드·클라우드 변경·배포·기능 활성화는 하지 않았다. 사용자 데이터·기존 예산·로그·롤백 준비를 보존하고 배포 잠금은 없다. 실제 수락과 승인된 커밋/배포는 다음 별도 관문이며 과거 운영 ID를 최신 조회 결과처럼 재사용하지 않는다.

---

# SFR-007 사용자 재리뷰 r2 — 2026-12-09

최신 판정 **Critical 0 / Required P2 2(신규 회귀 1·기존 잔존 1) / Optional 1**로 현재 품질 관문은 Request changes다. 영구 거부 뒤 SIGTERM·결과 기록 중단이 저장 후보의 게시 복구까지 차단하며, 오디오의 작은 양수 시작값에 대한 Decimal 연산은 범위 밖 첫 PCM 샘플을 포함할 수 있다. 오디오 문제는 기준 HEAD에도 존재한다. 사고 토큰 합산은 현재 정상이지만 테스트 보강을 권장한다. 프로젝트 루트 `.cache/sfr007-user-review-20261209-r2/review-summary.md`와 독립 보고서 참조.

직전 검증본의 85개 입력 지문은 그대로이며 이번 요청에서 제품·제품 테스트를 수정하지 않았다. 실제 Gemini·경기 AI·원격 웹 시험·커밋·푸시·병합·배포·활성화는 계속 보류하고 기존 데이터·예산·롤백 준비를 보존한다. 아래의 수정 완료·659개 전체 검사·리뷰 0건은 이전 검증 이력이며 새 반례를 반박하지 않는다. 현재 미해결 두 문제의 후속 수정은 아직 수행하지 않았다.

---

# SFR-007 추가 P2 수정 완료 — 2026-12-09

최신 상태는 **로컬 수정·독립 재리뷰·간소화·전체 재검증 완료**다. 같은 anchor의 관측 변형을 모두 전달하고, 후속 영구 거부에서 검증 후보를 부분 게시하며 재개·실행기 재시작의 추가 모델 호출도 차단했다. 실제 영상 발췌는 원본 time base/format origin의 정수 PTS로 잘라 sparse VFR의 1ULP 하한까지 구분한다. 정책은 `fresh-local-v2-observations` / `container-audio-stt-v4-strict-video`이며 기존 v1 읽기와 legacy 범위 생략 동작은 유지한다.

Agent Skills와 Agency AI Engineer·Video Streaming Engineer·독립 Code Reviewer를 적용했다. 최종 AI/Job·미디어 리뷰는 모두 **Critical 0 / Required 0**. 간소화는 소스 변경 없는 NOOP다. 최종 전체 검사 **659 passed / 1 existing POSIX-only skip / 216.83초**, Python 80개 AST·제품 38모듈 구문 오류 0, Docker/cloud 입력 누락 0, 검사 대상 85파일 SHA 변경 0, diff 검사 통과다. 최초 645개 검사 뒤 독립 리뷰가 찾은 VFR 반례를 추가 수정했으며 최초 검사와 Request changes는 과거 증거로 보존한다.

기준 HEAD `5cc8a96e77d74addfeec7c2cb8a78c9cffa3ab62`, 작업 브랜치 `codex/sfr007-full-source-fix-20261204`의 미커밋 변경이다. 새 커밋·푸시·main 병합·이미지 빌드·원격 설정·배포·기능 활성화는 0회다. 실제 Gemini·경기 AI/웹 수락은 계속 보류했고 기존 예산·원본·DB·클립·로그·롤백 준비를 보존한다. 배포 잠금은 없다. 운영 상태를 새로 조회하거나 변경하지 않았으므로 아래 과거 운영 ID를 최신 상태로 재확인한 것으로 취급하지 않는다.

[최신 수정·검증 기록](sfr007-p2-fixes-20261209.md), 프로젝트 루트 `.cache/sfr007-review-p2-fixes-20261209-artifacts`의 `local-result.json`·독립 리뷰·검사 로그·소스 지문을 다음 작업에 전달한다. 아래 2026-12-04의 미해결 3건 표시는 수정 전 이력이며 현재 판정이 아니다. 실영상 수락·승인된 커밋/배포 절차는 별도 남은 관문이다.

---

# 전체 원본 사건 누락 수정 — 2026-12-04

## 최신 사용자 요청 재리뷰 — 필수 P2 3건 미해결

이전 로컬 검증·0건 리뷰 이후 사용자의 추가 `/review` 요청으로 새 부정 사례를 독립 확인했다. 최신 판정은 **Critical0/Required P2 3건, Request changes**다. (1) 같은 child의 후속 확정 관측이 목적 매칭에서 누락, (2) 후속 영구 공급자 거부 때 앞서 검증한 후보가 공개 결과/재개에서 접근 불가, (3) 신규 연속 발췌의 비정렬 마지막 구간에서 선택 끝 밖 프레임 포함이다. 아래 과거 `0건/완료` 기록은 그 당시의 검증 이력이며 현재 품질 관문을 통과했다는 의미가 아니다.

위치·재현·범위·기존 문제 구분은 형제 폴더 `.cache/sfr007-full-source-fix-artifacts-20261204/user-review-summary.md`와 세 `user-review-*.md`에 기록했다. 이번 추가 리뷰는 제품/테스트를 수정하지 않았고 실제 Gemini·지정 경기 AI 시험·커밋·푸시·배포·기능 활성화도 하지 않았다. 기존 예산·롤백 준비와 실제 시험/배포 보류를 유지한다. 다음 구현이 승인되면 위3건을 회귀와 함께 수정·재리뷰해야 한다.

기준 main `5cc8a96`, 독립 작업 브랜치 `codex/sfr007-full-source-fix-20261204`. Agent Skills debugging/planning → Council quick → Agency AI Engineer/미디어 worker 구현 → 독립 code-review-and-quality 수정·재검토 → code-simplification 절차를 진행했다. 다른 채팅의 SFR-008/Opus UI 작업은 변경하지 않았다. 현재 구현은 미커밋이며 실제 공급자·지정 경기 AI 시험·이미지 빌드·원격 변경·배포는 수행하지 않았다.

현재 운영 롤백의 새 기준은 Pages `d0e58867`, Worker `faaadfed`, 분석 리비전 `horubak-analysis-range-d24b8d8`와 추적 Job generation10이다. 기존 EXT-002 복구의 대상 `000d4940`을 새 릴리스의 직전 기준으로 착각하지 않는다.

## 최신 사용자 결정

기존 작업 US$0.25·일간 US$0.50 한도를 유지하고 실제 시험을 보류했다. named staging의 임시 공개는 승인했으나 시험이 보류되어 적용하지 않았다. 공개 IAM/ingress·Secret·클라우드 예산을 변경하지 않았고, 운영 분석 범위 선택은 OFF를 유지한다. 로컬 테스트를 실제 골 탐지 수락으로 처리하지 않는다. 커밋 제목·본문 사전 승인도 아직 받지 않았으므로 Git 기록·원격 브랜치는 변경하지 않았다.

## 구현

- 실패는 원본 중앙20초만 연속 관찰하고 실제 사건의 의미를 독립 확인하지 않은 데서 발생했다. SFR-008 불변 `3594da7`에서 생성 코어만 선별 재사용했다. 평가·점수·중복·목적 그룹·UI·v2 결과 저장은 제외했다.
- 명시적 `RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED=true`인 새 작업은 전체 시간축의20초 영상/15초 stride 중립 관찰→목적과 사건ID 대조→새 국소 관찰→실제 target/context AV 검증을 사용한다. `RECOMMENDATION_REFINEMENT_ENABLED`도 별도 opt-in이다. 기본값은 OFF다.
- 실제 AV byte proof, 사건·원본·범위·캐시 지문과 분석 정책을 고정한다. 파일명·선수명·정답 시각은 제품 코드에 넣지 않았다. 생성 후보의 기존 공개 v1 형식·30~60초·원본 타임코드와 과거 결과/채택 읽기를 유지한다.
- 신규 전체 원본 정책에도 컨테이너 오디오/STT 시계를 적용했다. 원래 범위 생략 요청의 의미와 legacy 수집 경로는 보존했다. 새 `media_time.py`를 Docker/cloud 빌드 입력에 포함했다.
- 독립 리뷰 R1: 지정 범위에서 유효 후보를 게시한 뒤 예산 중단되면 failed 대신 partial로 보존한다. 완료 청크/분석 성공 범위는 올리지 않는다.
- 독립 리뷰 S1: 후속 검증 INPUT_TOKEN_LIMIT에서도 앞서 검증한 후보와 stopReason을 반환한다. 초기 조사·목적 대조의 입력 상한은 즉시 중단한다.

## 로컬 검증 근거

원시 로그·리뷰·소스 지문은 형제 폴더 `.cache/sfr007-full-source-fix-artifacts-20261204`에 있다. 실제 지정 경기의 모델 입력·득점·리플레이·웹 채택/복원은 검증하지 않았다. 네이티브 검사는 FFmpeg/FFprobe가 실제 처리한 **합성 미디어**이고 SDK/생성 응답은 고정/모의 전송이다.

- Job/config 독립 재리뷰 Critical0/Required0. 39개 및16가지 후보·범위·중단 조합을 확인했고, R1 조건을 되돌린 메모리 변이가 회귀에서 실패했다.
- AI 코어 독립 재리뷰 Critical0/Required0. 고정 응답/SDK166개 및 합성 AV2개, clock·INPUT 한도 보존 변이5개 탐지.
- 미디어 독립 리뷰 Critical0/Required0. 네이티브/계약22개 및 엄격한 범위·44100Hz sample 경계 변이 탐지 후 복원8개 확인.
- 작성자 media 회귀142개·두 구간/사전 거부11개·전체 clock6개·범위56개 통과. 이 수치는 중복된 시험을 포함하므로 전체 고유 건수에 합산하지 않는다.
- 최초 전체 검사 6실패/567통과/1skip. 실패6개는 옛 고정 probe가 duration만 반환해 새 명시적 컨테이너 메타데이터 계약에 맞지 않은 시험 fixture였다. origin/videoOrigin/audioStart/audioEnd/clock/sampleRate를 같은0초 합성 원본에 맞춰 제공했고 원래1ps 실제 초과 거부 검사는 유지했다. 후속 Job/시간 회귀47개 통과.
- 최종 전체 검사 `final-full-local-python.log`: **582 passed, 1 skipped / 284.51초**. 제외한1개는 Windows에서 실행할 수 없는 기존 실제 POSIX process group/signal 검사이며 FFmpeg 도구 누락으로 건너뛴 항목은 없다. `local-source-manifest.json`의80개 Python/테스트/빌드 입력은 최종 검사 후 변경0개다. 최종 수치는 `local-result.json`과 `source-freeze-check.json`에 기록했다.
- 상위 Python 모듈38개 AST 구문 오류0, Docker/cloud 입력에 새 모듈 포함 확인. 실제 Docker/Cloud 이미지는 빌드하지 않았다.
- 간소화 검토는 NOOP이며 제품 코드를 더 변경하지 않았다. 기존 JS 번들 경고나 UI는 이번 범위가 아니다.
- 실제 기준 main `5cc8a96`의 기존 Job/config/range 코드를 읽어 별도 메모리 실행기에 연결한 추가 probe에서도 새 전체/선택 정책을 미디어 수집·예약 전에 거부하는2개를 확인했다. 결과는 `frozen-legacy-runtime-probe.json`이며 원격 구버전 주입 시험으로 표시하지 않는다.

**로컬 수정·독립 리뷰·간소화·재검증은 완료됐다.** 실제 경기/Gemini 웹 수락은 사용자 결정으로 보류되어 검증 미완료다. 미커밋 변경은 이 별도 작업 폴더에 보존했고 새 커밋·푸시·main 병합·배포·운영 활성화는0회다. 기존 원본·프로젝트·클립·예산 장부·로그·롤백 자료를 보존했으며 배포 잠금을 보유하지 않는다.

## 예산과 다음 실행

기존 스테이징 요청당 보수적 예약은 US$0.018이다. 전체 원본 탐색18창의36요청만으로US$0.648이 필요해 기존12회/US$0.25로는 완료할 수 없다. 국소/목적 대조/검증까지 최대90회·예약US$1.62, 지정50초는최대50회·US$0.90이며 실제 청구액과는 다르다. 이 계산에 근거한 US$2/일US$4 제안은 사용자가 승인하지 않았다. 자동 상향·과거 장부 초기화·새 공급자 호출을 하지 않는다.

향후 실제 시험을 다시 요청받으면 확정 예산·시점의 원본/정책·소스·리소스를 재확인한다. 기존 원본 SHA·262.757007초 전체와150~200초(분모50초)를 각각 검증하고 실제 득점178~180초가 후보에 포함되는지, 리플레이/세리머니를 오표시하지 않는지, 실제 공급자 경계·원본 재생·채택·재접속 복원이 유지되는지를 확인한다. 수락 실패나 공급자 장애이면 OFF를 유지한다. source freeze와 생성 정책, 단계별 입력 경계·요청 수·작업/결과 버전·원본/후보 ID를 함께 남긴다.

운영 직전의 기준을 새로 캡처하고 기존 원본/DB/결과를 보존하는 구성요소별 롤백을 준비한다. 아직 새 병합·배포 단계나 배포 잠금은 시작하지 않았다.
