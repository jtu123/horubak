# 2026-12-10 lee·kjh 신규 기능 통합

## 기준과 승인

최신 사용자 요청에 따라 lee와 kjh의 신규 기능을 main과 운영 사이트에 반영할 준비를 했다. 커밋 제목은 `자연어편집 + 요구사항 보완`이며, **상세 커밋 본문의 사용자 승인 전에는 새 통합 커밋·main 푸시·배포를 시작하지 않는다.** 이전 main/배포 금지는 이번 요청 범위에서 갱신되었다. 실제 Gemini 시험과 모델 변경은 이 로컬 통합 검증에 포함하지 않았다.

원격 기준: main `af0e32e059237e66aecc122496f65a54d3af3347`, kjh `5ade758a08e5a6cd8b3c68bc5bded2cbe71b2e1f`, lee `cb43b389b6b86b0148cff607d5eb78588e310c43`. 격리 브랜치는 `codex/merge-lee-kjh-20261210`이다. main을 포함하는 kjh로 기존 커밋을 fast-forward한 후 lee를 `--no-commit` 병합했다. main.py와 Editor.tsx 충돌을 양쪽 기능 보존으로 해소했다. 오래된 lee 전체 트리로 최신 main을 덮어쓰지 않았다.

## 변경 범위

- 자연어로 자막 위치·크기, 화면 비율, 30~60초 클립 범위를 편집하는 UI와 인증 BFF/Python 해석 경로를 통합한다. 모든 편집 요청을 지원하는 기능으로 표현하지 않는다.
- 지원 명령 조합·유한 수치·원본 범위와 요청/응답 크기를 검증한다. 부정문·복합 요청을 로컬 대체 해석에서 임의 적용하지 않는다. 현재 편집 상태는 허용된 6개 scalar 필드만 보낸다.
- 요청 중 수동 편집·Undo/Redo·클립/프로젝트/원본/계정 전환 및 언마운트로 오래된 응답을 무효화한다. 변경을 되돌려 같은 값으로 돌아와도 옛 요청은 다시 유효해지지 않는다. 저장 실패를 성공으로 표시하지 않는다.
- Python 자연어 해석의 동시 실행을 별도로 제한하고 기존 인증·CSRF·모델/타임아웃 설정을 유지한다. 해당 호출을 SFR-007 추천 예산 원장에 포함했다고 주장하지 않는다.
- 자연어 모듈의 Docker COPY/Cloud Build 업로드 누락을 보완한다.
- kjh의 SFR-008 일반 탐색·검사 예산 배정, 후보 평가·중복 처리, 목적별 결과 보존, 오프라인 벤치마크 보완을 포함한다. 기존 원본 보관·MP4 출력·전사·로그인 경로를 보존한다.

## 검증과 경계

- 프런트엔드: 최초 345개 통과 뒤 독립 R1 보완을 적용했다. 최종 39 files / 363 tests, TypeScript, Vite build PASS. 기존 500kB 초과 chunk 경고는 남는다.
- 백엔드: 최초 전체 145 tests PASS, skip0, TypeScript PASS. 실제 Python 인터프리터를 지정한 교차 언어 2개와 실제 Worker 소스의 로컬 workerd 검사를 포함한다. R2 수정 후에는 영향 범위 BFF5+Worker1 및 TypeScript를 다시 통과했다. 수정 후 전체 재실행으로 표현하지 않는다.
- AI 서버 전체: 1739 PASS / packaging1 FAIL / POSIX 전용1 SKIP를 먼저 확인했다. Docker/업로드 목록 보완 후 실패한 packaging1을 집중 재검증하여 PASS했다. 최초 전체 실행 기록을 최종 전체 재실행으로 바꾸지 않는다.
- 자연어 Python은 최초32개에서 R2의 정확한 소수·지수·극소 구간 경계10개를 추가해 최종42개 통과했다. 실제 설치된 google-genai SDK의 MockTransport 변환/오류 검증2개를 포함하며 실제 공급자 호출은 아니다.
- 실제 Editor를 사용하는 통제된 저장소/API/미디어 fixture 브라우저는 최초18개 및 R1 반례4개를 더한 최종22항목 PASS. 모델·외부 요청·pageerror0. 실서비스 로그인/원본 재생 성공으로 해석하지 않는다.
- 최종 R1/R2 소스의 실제 Python job/result/STT 읽기와 BFF·빌드된 UI를 새 DB clone에 연결한 로컬 인증 Chrome에서 첫 로그인·새로고침·새 context 재로그인9항목을 통과했다. 저장 A/B의 목적·job/version·순서와 A 전체 채택 객체/편집/근거/실제 원본 재생이 동일하고 기존 C12 completed/v3도 읽었다. 새 추천 생성이 아니다. 복원 중 모델 호출0, SDK990109bytes/SHA0c6099d75a09e65b2e9e53ab8c98bff2331deb3be03b61bb2e82a7c19964558e·JSON673개·원본DB/MP4·제품소스/dist 전후 동일, reader exit0·브라우저/두 서버/clone 종료·두 포트 닫힘을 확인했다. 이전 수정 전 복원 증거6개도 그대로다.
- 통합 과정의 실제 모델 호출·원격 기능 시험·Job 실행·운영 쓰기0. 이전 SFR-008 지정 원본의 실제 골·선방 검증과 이번 로컬 회귀를 구분한다.
- 추가 원본·사람 라벨을 사용하는 T01/T08 다장르 정량 품질평가는 사용자 보류 상태다. 단일 경기의 결과로 전체 장르 정확도를 인증하지 않는다.

## 배포 준비와 보존

Agent Skills 계획·Git/출시 절차와 일반 Council 2인 검토, Agency Frontend/API/DevOps 역할을 적용했다. 독립 code-review-and-quality에서 부정/후속 복합 표현과 정확한 30/60초 소수 구간 경계2건을 수정한 뒤 Critical0/Required0으로 재리뷰를 통과했다. 별도 Agency Minimal Change Engineer의 code-simplification은 필요한 검증·취소·오류 분기를 유지하는 No-op/Critical0/Required0으로 종료했고 7개 제품 파일의 SHA가 동일하다. 최종 복원9개도 통과했다. 배포 도구/패키지는 별도 검증 기록을 추가하며 제품 리뷰와 혼동하지 않는다. 상세 근거는 공유 작업 폴더 `.cache/merge-lee-kjh-20261210/`에 보존한다.

직접 조회한 운영 기준은 API `horubak-analysis-sfr008-6c2aa10-1210`와 immutable image9075, Job generation14, Worker `0df66f38-981a-4a34-b8de-de268b385be9`, Pages production main/자동 배포 ON 및 canonical `ff782f75-851b-4ef9-8019-a2af6e23a680`이다. 배포 직전에 다시 확인한다. 기존 Secret 참조·IAM·원본/프로젝트/채택 클립/결과/DB/예산 원장·MP4 flag·Pages Functions/바인딩을 보존한다.

이미지 변경만으로 비활성 SFR-008 평가가 켜지지 않으므로, 승인 본문에 아래4개를 API/Job에 동일 적용하는 제안을 명시한다. 아직 운영에 적용하지 않았다.

```text
RECOMMENDATION_REFINEMENT_ENABLED=true
RECOMMENDATION_E4_ENABLED=true
RECOMMENDATION_EVALUATION_ENABLED=true
RECOMMENDATION_EVALUATION_MAX_CALLS=30
```

기존 모델·작업/소유자/서비스 예산 한도는 유지하고 분석 범위 flag는 켜지 않는다. 현재 일자 지출과 활성 Job/queue를 배포 직전에 읽으며 기존 지출을 초기화하지 않는다. 위4개를 제외한 설정과 데이터는 그대로 보존한다.

현재 새 커밋·main 푸시·운영 배포·배포 잠금 취득0. 승인 후 최신 원격/다른 배포를 재확인하고 단독 잠금을 가진 상태에서 API no-traffic 검사→Job 동기화→API traffic→Worker→main 정상 푸시/Pages 자동 배포 순서로 진행한다. 구성요소별 실제 source/revision/image/asset을 확인하며 실패하면 해당 릴리스 변경만 기존 기준으로 되돌린다. 기존 데이터 삭제·DB 초기화·예산 초기화·강제 푸시는 하지 않는다.
