# lee → main 통합 검증 — 2026-12-12 KST

## 범위와 기준 커밋

사용자의 최신 지시는 lee 신규 커밋을 main에 통합하고 충돌 및 기존 기능의 회귀를 검증하는 것이다. 원래 작업 폴더의 미커밋 파일을 보존하기 위해 별도 `codex/merge-lee-main-20261212` worktree를 사용했다.

- 원격 main 기준: `132e26e6f028458c4c90e5e0649700ff20f1cce5`
- 원격 lee 통합 대상: `8acc4bf48ebc0e67bc09131566686176da4776c1`
- 원격 kjh 확인 지점: `944b4ccdda6079faf335f19663f18a491845a005`
- 검증한 코드 커밋: `b52dd9d0a039b7d5bc536f6dc8962d526f5310be`

main은 lee보다 2개 커밋 뒤였으며 fast-forward로 충돌 없이 통합했다. lee와 kjh의 위 커밋은 모두 검증한 코드의 조상이다. lee와 kjh 브랜치 자체는 변경하지 않는다.

| lee 커밋 | 포함한 기능 |
| --- | --- |
| `86df5d6` | 보관 기간 이후 삭제 프로젝트의 원본·출력·작업 기록 정리, 관리자/대시보드 안내 |
| `8acc4bf` | 프로젝트별 revision을 사용하는 변경분 저장·충돌 판단, 브랜드 키트 계정 저장 |

대시보드·등록 화면 UI 개선 `157bde3`과 결과 화면 이력 보완 `c361ae8`은 기준 main에 이미 포함돼 있었다.

## 리뷰에서 수정한 문제

1. **통합 대상의 삭제·복원 경합:** 외부 원본 삭제 도중 관리자가 프로젝트를 복원하면 마지막 DB 확인만으로 원본 삭제를 막을 수 없었다. `dbee917`에서 외부 I/O 전에 DB에 `purge_started_at`을 기록하고 복원·보관 변경을 409 `PROJECT_PURGING`으로 차단했다. 부분 실패 후에는 정리 기록을 보존해 재시도하며, 서버 재시작 후에도 삭제된 원본을 복원 가능한 것처럼 취급하지 않는다. 아직 보관 기간 안에 있는 프로젝트의 복원은 유지한다.
2. **로컬 파일 삭제 실패 누락:** 파일 삭제 오류를 무시한 채 DB 메타데이터를 먼저 지우던 처리를 수정했다. 삭제 실패 시 `LOCAL_PURGE_FAILED`로 기록하고 파일 이름과 정리 상태를 보존한 뒤 다음 실행에서 재시도한다. 첫 번째 수정과 같은 커밋이다.
3. **기존 main의 패키징 누락:** Docker가 복사하는 `information*.py`가 Cloud Build 업로드 허용 목록에서 제외돼 있었다. `b52dd9d`에서 해당 파일 패턴을 포함했다. 실제 클라우드 빌드나 배포를 실행한 것은 아니다.

Agent Skills `git-workflow-and-versioning`, `code-review-and-quality`의 정확성·구조·보안·성능 기준으로 검토했다. 삭제 경합 보호 조건을 잠시 제거하는 변이 검증에서 동시 복원 회귀 테스트가 실제 실패했고, 원복한 뒤 다시 통과했다. 수정 후 자체 코드 리뷰에서 미해결 Critical/Required는 0건이다. `code-simplification` 검토에서는 수정 범위에 별도 추상화나 중복 제거가 필요하지 않아 추가 리팩터링을 하지 않았다. 최종 코드 검사와 테스트는 미커밋 변경이 없는 `b52dd9d` 기준이다.

## 검증 근거

| 검증 | 결과 |
| --- | --- |
| 프런트엔드 전체 Vitest | 70개 파일, 610개 통과 |
| 백엔드 전체 Node 테스트 | 220개 통과, 실패 0, 건너뜀 0 |
| 양쪽 TypeScript / 프런트엔드 Vite 빌드 | 통과 |
| 삭제·DB 이전·저장 충돌 집중 재검증 | 13개 통과; 전체 테스트에 포함되므로 중복 합산하지 않음 |
| AI 서버 업로드/정리·클라우드 어댑터 집중 검사 | 12개 통과 |
| native 정보 분석·출력 / 패키징 재검사 | 5개 통과 |
| AI 서버 전체 최종 재검증 | 2,021개 통과, 실패 0, 조건부 건너뜀 142개 — 아래 별도 보완 실행 참조 |
| AI 서버 native 보완 1차 | 75개 통과, 실패·건너뜀 0 |
| AI 서버 타임코드 경계 보완 | 127개 통과, 실패·건너뜀 0 |
| 로컬 Chrome 실제 인증 화면 | 아래 7개 항목 통과, 런타임 오류 0 |
| Git 검증 | `git diff --check` 통과, lee·kjh 조상 포함 확인 |

백엔드의 첫 실행에서 Python 실행기를 지정하지 않아 3개가 건너뛰어졌으나, `HORUBAK_RENDER_PYTHON`과 `RECOMMENDATION_CONTRACT_PYTHON`을 지정한 전체 재실행에서는 220개 모두 통과했다. AI 서버 첫 전체 실행의 실패 4개 중 3개는 `TEST_FFMPEG_BINARY`/`TEST_FFPROBE_BINARY` 환경 미지정이었고, 1개는 위 패키징 문제였다. 실행 경로를 지정하고 패키징을 수정한 집중 재검사는 통과했다.

AI 서버 전체 최종 실행에서 제외된 142개 중 138개는 `FFMPEG_BINARY`/`FFPROBE_BINARY`도 별도로 요구하는 native 미디어 검사다. 해당 도구를 사용하는 8개 테스트 파일을 두 묶음으로 재실행해 각각 75개·127개를 실패·건너뜀 없이 통과했다. 일부 이미 통과한 사례도 이 묶음에 포함되므로 위 표의 실행 수를 단순 합산하지 않는다. 미실행으로 남은 것은 POSIX 프로세스 그룹/시그널 1개와 현재 Windows 계정에서 만들 수 없는 심볼릭 링크 검증 3개다. 운영체제·계정 권한을 변경하거나 이 4개를 통과로 표시하지 않았다.

로컬 Chrome 검사는 임시 가입 계정, 메모리 SQLite, 격리된 브라우저 컨텍스트를 사용했다.

1. 실제 인증 API 가입.
2. 대시보드에 저장한 A·B 프로젝트 표시.
3. UI에서 A 이름 변경 후 API 저장, B 유지 및 새로고침.
4. 삭제 확인창의 7일 안내와 취소.
5. 브랜드 키트 계정 API 저장 및 저장 완료 상태.
6. 새 브라우저 세션에서 재로그인한 뒤 브랜드 키트 복원.
7. 브라우저 런타임 오류 0건.

로컬 증거는 worktree의 `frontend/frontend-tests.log`, `backend/backend-committed-tests.log`, `backend/committed-review-tests.log`, `backend/purge-mutation.log`, `ai-server/python-final-tests.log`, `ai-server/python-native-recheck.log`, `ai-server/python-native-clock-tests.log`, `.cache/integration-browser/summary.json`과 같은 폴더의 화면 캡처에 있다. 임시 브라우저 스크립트는 `.cache/verify-lee-integration.mjs`에 보존하며 사용자 원본이나 운영 DB를 사용하지 않았다.

## 한계와 반영 방식

이 결과는 로컬 회귀 검사와 로컬 브라우저 검증이다. 실제 Gemini 탐지 정확도, 다장르 품질 평가, 운영 환경의 인증 제공업체 로그인이나 Linux/Cloud Run 동작을 새로 검증했다고 주장하지 않는다. Vite의 500kB 청크 권고 경고는 남아 있으나 빌드는 성공했다.

원격 main 반영 직전 실제 원격 참조를 다시 확인하고, 검증한 main 기준에서 이어지는 일반 fast-forward push만 사용한다. 강제 push, 원래 작업 폴더 초기화, 다른 브랜치 갱신은 사용하지 않는다. 이 요청의 범위는 코드 통합과 검증이며 별도 서비스 배포는 실행하지 않는다. 문서 커밋에는 `[CF-Pages-Skip]`을 사용해 프런트엔드만 먼저 자동 배포돼 API 버전이 어긋나는 것을 방지한다. 향후 사이트 반영 시 프런트엔드와 Worker의 저장 API 변경을 함께 배포해야 한다.

자동 빌드 생략 표기는 [Cloudflare Pages GitHub 연동 문서](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/)의 커밋 접두어 규칙에 따른다.
