# EXT-002 독립 계약·테스트 리뷰 — 2026-12-04

적용 Skill: `code-review-and-quality` 0.6.19. 먼저 계획과 새 테스트를 읽고, 현재 구현·호출자·저장 guard를 검토했다. 앞선 리뷰 문서의 판정은 근거로 재사용하지 않았다.

## 검토 대상과 판정

- HEAD: `d24b8d82149ff8ca42ef9ebe1b15f946a4bc531d`, 검토 시작·종료 동일.
- clean PR 검토가 아니다. tracked 변경은 `ProjectHub.tsx`, `store.tsx`, `editor-v3.css`, `workspace-model.ts`, `workspace-model.test.ts` 5개이며, 새 `clip-search.ts`·검색 테스트·`backend/test/clip-persistence.test.ts` 및 EXT-002 문서/계획이 untracked인 작업 사본을 검토했다.
- **Critical 0 / Required 0**. 검색·재배열과 기존 저장 계약 연결에서 수정이 필요한 결함을 발견하지 못했다. 제품 파일은 수정하지 않았다.
- 이 판정은 계약·테스트·관련 보안 경계 검토다. 브라우저 포커스/시각 검수, 전체 빌드, 실제 영상 재생을 이 검토에서 재수행했다고 주장하지 않는다.

## 계약 확인

- `clip-search.ts:4`는 제목만 정규화해서 필터링한다. 기존 배열 순서와 객체 ID·편집값·추천 참조를 유지한다. 빈 검색은 전부 반환하며 검색 결과를 저장 배열로 쓰지 않는다.
- `workspace-model.ts:186`은 없는 ID와 경계 이동을 no-op으로 처리하고, 새 배열에서 두 항목을 교환한다. 클립 객체·활성 ID·활성 edit mirror·원본을 변경하지 않는다.
- `store.tsx:387`은 `editProject`가 읽는 최신 `currentProjects`에 ID로 재배열을 적용한다. 기존 세션 변경 guard·저장 한도·버전 save queue 경로를 사용한다.
- `ProjectHub.tsx:99`의 열기는 제목/목록 index가 아니라 clip ID 선택 및 URL을 사용한다. 제목 변경은 기존 저장 모델을 사용한다. 검색 중 순서 이동은 UI에서 비활성화된다.
- backend 제품 코드와 DB schema는 diff에서 변경되지 않았다. 기존 `/api/workspace/session`은 인증 사용자 owner 일치·낙관적 버전·추천 adoption 참조 무결성 검사를 유지한다. SQL은 기존 매개변수 쿼리이며 새 입력은 React 텍스트로 렌더된다. 새 외부 호출·의존성·권한 경로가 없다.

## 직접 실행한 검증

1. frontend `node node_modules/vitest/vitest.mjs run src/clip-search.test.ts src/workspace-model.test.ts --globals --reporter=dot`: **2파일 21개 통과**.
2. backend `node --import tsx --test test/clip-persistence.test.ts`: 일반 격리 실행은 localhost 연결 `EACCES`로 실패. `127.0.0.1` 임의 포트와 메모리 SQLite만 사용하는 동일 명령을 한정 승인으로 재실행해 **4개 통과·실패/건너뜀 0개**.
3. mutation: 제품 소스를 건드리지 않고 `frontend/.review-mutation-ext002-contracts/`에 검색 모듈/테스트 사본을 만들었다. import 경로만 제품 모듈에 맞춰 연결했다. 사본 원본 테스트 **3개 통과** → `includes(query)`를 `!includes(query)`로 역전하자 **3개 모두 실패** → 사본을 원복해 **3개 통과**. 정해진 절대경로를 확인한 뒤 임시 사본 2개와 빈 폴더를 삭제했다.
4. `git diff --check` 통과. 아래 8개 제품/테스트 파일 hash는 검토·실행 전후 동일하다.

| 파일 | SHA-256 |
|---|---|
| `backend/test/clip-persistence.test.ts` | `31b5e67e81169c363d05c02e602462aa39963ea7825a404f9af6644fbdd64c16` |
| `frontend/src/clip-search.ts` | `e40963b0c0c7e41e11a5c59922b3d92f14470254d3167fb25456319ea126e7c7` |
| `frontend/src/clip-search.test.ts` | `3b74f77c8b8dc8dacf960322c743499c30ea4ea5c5983280f679baa91779a745` |
| `frontend/src/workspace-model.ts` | `18665246aa2edcea72c75ab470d5b5b20d2c0f190cf4ecc549032f3d152d0d5e` |
| `frontend/src/workspace-model.test.ts` | `1131ccb1a1e296ce023d8d685587f77902f9d1a4167b3157cc0cc8b30721ab98` |
| `frontend/src/store.tsx` | `2b70428d1281c51c549e606afdad3abba18366c331640d0c27e19c4f0f61711d` |
| `frontend/src/pages/ProjectHub.tsx` | `ceea9793e154fa520ba0786a03f08eb66d1b7342fee352d36945606a7d66aa54` |
| `frontend/src/styles/editor-v3.css` | `ac1185a87bc54d72126ad41ee2aa47f9e3891c81c4f08ef0ce265412c7c231dd` |

## 증거 강도와 남은 경계

새 API 검사는 실제 HTTP 인증·CSRF·서버 저장·다른 클라이언트의 새 로그인 후 조회로, 같은 프로젝트 안 두 clip ID·독립 편집값·변경된 이름/배열 순서·active mirror·추천 snapshot/ref의 문서 보존을 입증한다. 다른 사용자 owner로 덮어쓰기와 오래된 version 저장이 409로 차단되고 타 사용자 조회가 404임을 확인한다.

추천 작업/adoption 행은 고정 입력으로 DB에 시드한다. 따라서 추천 생성·채택 API나 실제 공급자·영상 의미 판단을 입증하지 않는다. 제목 검색·클립별 열기는 frontend 모델 테스트로 검증하고, 실제 UI 조작·새로고침·파일 재연결 결과는 별도 브라우저 기록이다. backend의 새 로그인 조회를 브라우저 reload 또는 디스크 DB 재시작 지속성 검증으로 해석하면 안 된다. 현재 검증 문서는 이 경계를 구분하고 있다.

기존 auth/CSRF 전체 보안 회귀·전체 suite/build는 담당 주 검증 결과와 합산해야 한다. 이 집중 검사를 전 endpoint 보안/성능 인증이나 p95 SLA 검사로 보고하지 않는다. 원격 환경·운영 데이터·공급자·git mutation·커밋·푸시·배포는 수행하지 않았다.
