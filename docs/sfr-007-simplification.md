# SFR-007 코드 정리

2026-12-04 (Asia/Seoul). Agent Skills `code-simplification`으로 SFR-007의 입력·출력·오류·처리 순서를 보존하면서 중복과 불필요한 간접 호출을 정리했다. 기능 추가와 오류 정책 변경은 포함하지 않았다.

## 변경 내용

| 파일 | 정리한 부분 | 보존 근거 |
|---|---|---|
| `ai-server/recommendation_job.py` | 완료 체크포인트를 건너뛰는 중첩 조건과 중간 변수 제거 | 같은 검증 청크·단락 평가·재시도 조건을 사용 |
| `ai-server/recommendation_media.py` | 유효 후보 반환 → 정상 비포함 → 명시적 오류 순으로 반환 분기 평탄화 | 유효 후보 우선순위, 불량 기간 처리, `None`과 오류 구분 동일 |
| `backend/src/recommendations.ts` | 동일 작업 조회 SQL·404 검사를 기존 `liveRow`로 통합, 불필요한 `as JobRow` 제거 | 같은 SQL·인자·조회 횟수·소유자/원본 검증 순서 유지 |
| `backend/src/recommendation-contract.ts` | 호출되지 않는 비공개 `empty` 옵션 제거 | 모든 호출은 기존에도 두 인자이며 빈 문자열 검증 동일 |
| `frontend/src/components/RecommendationPanel.tsx` | 한 번만 호출되는 `input()` 래퍼를 생성 처리 안으로 이동 | 입력 생성 → `onInput` → 분석 호출 순서와 DOM·문구 유지 |
| `frontend/src/recommendation-model.ts` | 키 배열을 const tuple로 선언해 반복 타입 단언 제거 | 기준본과 컴파일 결과 JavaScript 바이트 동일 |
| `frontend/src/services/useRecommendations.ts` | 같은 렌더의 진입 가드가 보장하는 `remote.key` 삼항 제거 | 비동기 updater의 `current.key`와 실행 버전·취소 검사는 유지 |

제품 파일 7개를 수정했고, 단일 호출 래퍼 함수 1개를 제거했다. Python의 분석·입력 근거·자원 관리 함수와 CLI/워커 진입점은 실제 호출에 사용되므로 유지했다. 프런트·서버의 검증 경계도 독립적으로 유지했다.

각 단계에서 기존 집중 검사를 실행했다. Python 작업 23개·관련 미디어 31개, 서버 추천 16개, 프런트 추천 14개가 통과했다. 프런트는 기준 검사와 세 단계별 검사를 기록했다. 모든 기존 테스트 파일은 수정하지 않았다.

## 최종 검증

| 검사 | 결과 |
|---|---:|
| Python 전체 | **268 통과·1 건너뜀**, 97.98초 |
| 백엔드 전체 | **89 통과·0 건너뜀** — Python→TS 교차 계약 포함 |
| 프런트엔드 전체 | **168 통과** |
| 합계 | **525 통과·1 건너뜀** |
| 서버 TypeScript 빌드 | 종료 코드 0 |
| 프런트 TypeScript·Vite 프로덕션 빌드 | 종료 코드 0 |
| Python 분기 차등 비교 | 패킷 12개·체크포인트 15개, 총 **27개 사례 동일** |
| 독립 코드 검토 | 새 P1/P2 또는 관찰 가능한 동작 변화 발견 없음 |

집중·반복 검사는 합계에 중복 계산하지 않았다. 건너뛴 1개는 Windows에서 실행하지 못하는 기존 POSIX 전용 검사다. 프로젝트에 별도 lint 스크립트는 없으며 타입·빌드와 기준본 대비 공백 검사를 확인했다. Vite의 기존 500kB 번들 경고는 남아 있고 새로운 경고는 없었다.

차등 비교는 실제 기준본·수정본의 Python AST 분기를 분리해 수행했으며 누락 키의 예외도 비교했다. 메모리에서 조건을 일부러 바꿨을 때 차이를 검출하는 것도 확인했다. 제품 코드에 변형을 가하지 않았다.

로그·해시·단계별 결과는 구현 폴더의 `.cache/simplify007/`에 있다: `python_job.log`, `python_media.log`, `python_full.log`, `backend_*.log`, `backend_build_result.json`, `frontend_*.log`, `frontend_build_result.json`, `frontend_model_emission.log`, 각 작업의 scope/summary JSON. 기준은 `../sfr007-bframe-review-20261204/review-snapshot.json`의 고정된 448개 파일이며 해당 기준본의 무결성도 확인했다.

## 현재 상태

기존 B-frame 표본 보존·EOF 부분 완료 제약·오류 코드/문구·예산·취소/재개·원본 SHA·불변 결과/채택 버전·웹 화면 동작을 유지했다. 실제 Gemini·클라우드·브라우저 전체 흐름·10시간 성능 검증을 새로 수행하지 않았으며, 기능 기본 OFF와 기존 롤백 준비를 유지했다.

작업 브랜치는 `codex/sfr007-implementation-20261203`, HEAD는 `2733b4b3840f72ab7e6ff535fcd88f066c7c34a4` 그대로다. README·테스트·패키지·공통 추적/STT·공개 연결 명세는 수정하지 않았다. **커밋·푸시·main 병합·배포는 하지 않았다.**
