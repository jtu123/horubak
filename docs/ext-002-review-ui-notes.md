# EXT-002 독립 UI·store·model 리뷰

리뷰 기준: Agent Skills `code-review-and-quality` 0.6.19와 `tasks/ext-002/plan.md`. 이전 리뷰 결론을 읽지 않고 테스트부터 검토했다.

## 대상과 판정

- HEAD: `d24b8d82149ff8ca42ef9ebe1b15f946a4bc531d`.
- 의도된 미커밋 제품 변경: `frontend/src/pages/ProjectHub.tsx`, `store.tsx`, `styles/editor-v3.css`, `workspace-model.ts`; 새 `clip-search.ts`와 관련 테스트를 포함한다. 깨끗한 PR ref에 대한 검증이 아니다.
- **Request changes: 신규 Required P2 1건, Critical 0건.** 아래 문제 외의 검색 대상 분리, 최신 상태에서의 순서 이동, ID·활성 클립·편집·추천 참조 보존에 신규 결함을 확인하지 못했다.

## Required · P2 — 검색에서 사라진 이름 변경 버튼으로 초점을 복원한다

위치: `frontend/src/pages/ProjectHub.tsx:170`의 제목 필터 결과 렌더링과 `:199`의 이름 변경 완료. 호출부: `frontend/src/components/Modal.tsx:6`.

재현:

1. 저장 클립이 두 개인 프로젝트의 ‘내 클립’에서 `동점골`을 검색한다.
2. 키보드로 `동점골 장면 이름 변경`을 열고 이름을 `검토용 이름`으로 바꾼 뒤 저장한다.
3. 제목이 검색어와 불일치하므로 해당 행과 원래 이름 변경 버튼이 제거된다.

결과: 모달이 닫히고 성공 알림이 표시되지만, 검색어는 유지되고 `표시 0 / 전체 2개` 상태에서 키보드 초점이 `BODY`로 빠진다. `Modal` 정리 함수가 연결 해제된 원래 버튼에 `previous?.focus()`를 호출하며, 새 이동 전용 초점 훅은 이 경로를 처리하지 않는다. 사용자가 검색을 지우거나 다른 결과를 찾으려면 문서 앞부분부터 탐색을 재개하게 된다.

실제 DOM 확인은 root 리뷰 담당자가 로컬 `http://127.0.0.1:5184`에서 CUA로 수행해 전달했다. 관찰값: `rows=[]`, 검색어 `동점골`, `document.activeElement={tag:'BODY',label:null,role:null}`, 접근성 트리 초점은 문서. 이후 검색 해제와 원래 제목 복원 후 두 클립의 순서·구간은 유지됐다. 이 하위 리뷰 담당자는 브라우저를 직접 제어하지 않았다.

제안: 이름 변경 완료 후 원래 트리거가 남아 있으면 현재 모달의 복원을 유지하고, 검색에서 사라졌다면 모달 정리 이후 검색 입력으로 초점을 복원한다. 키보드로 필터된 항목을 검색과 불일치하는 제목으로 변경한 뒤 초점이 검색 입력에 남는 회귀 검사를 추가하면 좋다.

기존 `Modal`은 변경되지 않았다. 기존 삭제로 트리거가 제거되는 경우의 초점 처리 한계는 base에 존재하며 이번 신규 결함 수에 포함하지 않았다. 이번 변경은 제목 검색을 도입하여 **이름 변경 성공만으로 트리거가 사라지는 새 경로**를 만들었다.

## 검토·실행 근거

- 테스트를 먼저 읽은 뒤 UI → `moveClip` → `editProject` → `editProjects` → `currentProjects.current` 경로와 편집 화면의 클립 ID 라우팅을 확인했다.
- 제목 검색은 `Clip.title`만 정규화하여 원래 배열 순서로 반환한다. 프로젝트 검색과 후보 검색의 상태·대상은 각각 독립적이다.
- 순서 이동은 렌더 당시 배열을 전달하지 않고 최신 프로젝트에서 ID를 찾는다. 없는 ID·양 끝 이동은 동일 객체를 반환하여 저장을 유발하지 않는다. 정상 이동은 배열과 프로젝트 수정일만 바꾸며 클립 객체·편집·활성 ID·추천 참조를 유지한다.
- 정규화된 저장 목록, legacy 단일 편집의 클립 변환, 동일 제목, 이름 변경·삭제 후 필터 결과, 검색 중 이동 제한, 이동 경계의 초점 대체 경로를 호출부와 함께 점검했다.
- 검색은 선형 목록 필터이며 서버 계정은 기존 프로젝트당 200개 한도를 사용한다. 새 네트워크 호출·의존성·HTML 삽입 경로가 없다.

직접 실행한 로컬 검사:

```text
node node_modules/vitest/vitest.mjs run --globals src/clip-search.test.ts src/workspace-model.test.ts src/project-search.test.ts src/candidate-explorer.test.ts src/workspace-save-queue.test.ts
Test Files: 5 passed; Tests: 37 passed
```

변이 검사는 허용된 `frontend/.cache/ext002-user-review-ui/` 복사본에서만 수행했다. 검색 predicate에 `!`를 추가해 일치 조건을 반전하자 복사된 검색 테스트 3건이 모두 실패했다. 복사본을 백업에서 복원한 뒤 3/3 통과했고 복사본·백업 SHA-256은 `BD8D9F82411C5934B919EB1D44B71E35E234ED3F0A034847E6E31F80C28919B4`로 같았다.

최초 `pnpm exec vitest`는 pnpm의 의존성 상태 확인·설치 계층에서 sandbox symlink `EPERM`으로 중단되어 테스트가 시작되지 않았다. 이후 기존 설치된 실행기를 직접 사용했다. 이는 제품 결함에 집계하지 않았다. `package.json`·lockfile의 diff는 없다.

## 파일 고정과 검증 한계

아래 SHA-256은 검사 전후 동일했고 HEAD도 유지됐다. 이 리뷰에서 수정한 추적 대상은 이 문서뿐이다.

| 파일 | SHA-256 |
| --- | --- |
| frontend/src/pages/ProjectHub.tsx | CEEA9793E154FA520BA0786A03F08EB66D1B7342FEE352D36945606A7D66AA54 |
| frontend/src/store.tsx | 2B70428D1281C51C549E606AFDAD3ABBA18366C331640D0C27E19C4F0F61711D |
| frontend/src/styles/editor-v3.css | AC1185A87BC54D72126AD41EE2AA47F9E3891C81C4F08EF0CE265412C7C231DD |
| frontend/src/workspace-model.ts | 18665246AA2EDCEA72C75AB470D5B5B20D2C0F190CF4ECC549032F3D152D0D5E |
| frontend/src/workspace-model.test.ts | 1131CCB1A1E296CE023D8D685587F77902F9D1A4167B3157CC0CC8B30721AB98 |
| frontend/src/clip-search.ts | E40963B0C0C7E41E11A5C59922B3D92F14470254D3167FB25456319EA126E7C7 |
| frontend/src/clip-search.test.ts | 3B74F77C8B8DC8DACF960322C743499C30EA4EA5C5983280F679BAA91779A745 |
| backend/test/clip-persistence.test.ts | 31B5E67E81169C363D05C02E602462AA39963EA7825A404F9AF6644FBDD64C16 |

이 하위 리뷰는 API 테스트·타입 검사·빌드·실영상 재생·원격 환경을 실행하지 않았다. 순서 이동 경계의 실제 키보드 초점, 검색 해제 초점, 빠른 UI 연속 이동은 정적 호출부 검토 범위이며 자동 DOM 검사에는 포함되지 않았다. 실제 파일·AI 품질·서버 저장 수락을 단위 검사 통과로 대체하지 않는다. root가 전달한 위 이름 변경 DOM 재현만 실제 로컬 브라우저 근거로 구분했다.
