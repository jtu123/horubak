# EXT-002 검색 후 이름 변경 초점 수정 독립 재리뷰

## 판정과 범위

**Approve — Critical 0건, Required 0건.** 앞선 `ext-002-review-ui-notes.md`의 P2는 수정 코드, 회귀 검사, root 담당자의 실제 로컬 키보드 재현으로 해소됐다. 이번 수정에서 추가 신규 결함을 확인하지 못했다.

Agent Skills `code-review-and-quality` 0.6.19를 적용하여 새 테스트를 먼저 읽은 뒤 구현·전체 호출부·가드를 대조했다. 기준 HEAD는 `d24b8d82149ff8ca42ef9ebe1b15f946a4bc531d`이며 기존 EXT-002 미커밋 변경을 포함한 작업 사본을 리뷰했다. 깨끗한 PR ref 또는 최종 커밋 검증이 아니다.

이번 수정 대상:

- `frontend/src/components/Modal.tsx`: 선택적 `fallbackFocusRef`를 추가한다. 정리 함수는 먼저 모달을 닫고, 원래 트리거가 연결돼 있으면 그 트리거를 복원하며, 제거된 경우 연결된 대체 요소로 초점을 복원한다.
- `frontend/src/pages/ProjectHub.tsx:199`: 이름 변경 모달에 기존 `clipSearchInput` ref를 전달한다.
- `frontend/src/components/Modal.test.tsx`: 실제 `Modal` 함수의 effect 정리 함수를 호출하는 hook harness 4건을 추가한다.

## 검토 근거

- 기존 모달 호출부 중 대체 ref를 넘기는 곳은 클립 이름 변경 한 곳이다. 나머지 무옵션 호출부는 연결된 원래 트리거 복원을 유지한다.
- 취소하거나 이름을 바꾼 뒤에도 검색에 일치하면 기존 버튼이 연결돼 있으므로 대체 입력보다 우선한다.
- 이전 버튼·대체 요소가 모두 제거되거나 ref가 `null`이면 선택적 접근과 `isConnected` 가드로 안전하게 종료한다.
- `dialog.close()`가 먼저 실행되어 모달 때문에 외부 검색 입력에 초점을 줄 수 없는 순서 문제를 피한다.
- effect 의존성은 `fallbackFocusRef`이며 실제 호출부가 `useRef`에서 얻은 안정된 객체를 전달하므로 이름 입력·검색 결과 갱신만으로 모달을 닫고 다시 여는 effect 재실행이 발생하지 않는다. 무옵션 호출부의 의존성도 `undefined`로 유지된다.
- fallback은 공통 모달의 선택적 초점 대상이며 제목 검색 정책은 호출부에 남아 있다. 새 의존성·네트워크·저장 데이터 변경이 없다.

## 직접 실행한 로컬 검사

```text
node node_modules/vitest/vitest.mjs run --globals src/components/Modal.test.tsx src/clip-search.test.ts src/workspace-model.test.ts src/project-search.test.ts src/candidate-explorer.test.ts src/workspace-save-queue.test.ts
Test Files: 6 passed; Tests: 41 passed
```

회귀 검사의 유효성은 `frontend/.cache/ext002-user-review-ui/focus/`의 독립 복사본에서 확인했다. `previous?.isConnected`를 `previous`로 바꾸어 연결 확인을 무력화하자, 검색에서 사라진 버튼의 초점 복원 검사만 실패하고 나머지 3건이 통과했다. 복사본을 백업에서 복원한 뒤 4/4 통과했다. 복사본·백업 SHA-256은 `7D12071AEFBE18D22F34EA5678DBA1A38EE855E8B202E16E46CF1A37BCCF105E`로 같았다. 제품 원본에서 변이를 실행하지 않았다.

4건은 실제 브라우저 DOM을 생성하는 검사가 아니라 모달의 effect 정리 함수와 연결·비활성 경계를 다루는 harness다. React 재렌더 및 실제 포커스 동작의 근거는 아래 로컬 CUA 결과로 구분한다.

## 실제 로컬 브라우저 결과 — root 리뷰 담당자 실행

root 담당자가 로컬 CUA에서 Enter로 실행하고 관찰값을 전달했다. 이 하위 리뷰 담당자는 브라우저를 직접 제어하지 않았다.

| 경로 | 관찰한 종료 초점·상태 |
| --- | --- |
| `동점골` 검색 → 이름 변경 → 취소 | `BUTTON`, 접근성 이름 `동점골 장면 이름 변경` |
| 같은 검색 → `동점골 검토장면`으로 저장 | `BUTTON`, 이름 `동점골 검토장면 이름 변경`; 검색어 유지, 결과 1개 |
| 이어 `검토용 이름`으로 저장하여 검색과 불일치 | `INPUT`, 이름 `클립 제목 검색`; 검색어 `동점골` 유지, 결과 0개, `표시 0 / 전체 2개` |
| 검색 해제 → 원래 `동점골 장면`으로 저장 | `BUTTON`, 이름 `동점골 장면 이름 변경`; 원래 두 제목·구간 `150–185`, `10–50`·순서 유지 |

새로고침 후에도 같은 상태를 확인했다. QA용 제목을 원래대로 복원하고 임시 탭을 닫았다. 실제 영상 재생·AI 분석·원격 기능 검증은 이번 초점 수정의 검사 범위에 포함하지 않았다.

## 파일 고정과 검증 한계

다음 SHA-256은 직접 검사·변이 복사본 실행 전후 동일했다. HEAD도 유지됐다.

| 파일 | SHA-256 |
| --- | --- |
| frontend/src/components/Modal.tsx | 18F2A83DB194F3117C1943EABB0B91E41C09AC89A65EB65B1E699DAED7549B77 |
| frontend/src/components/Modal.test.tsx | 11F2AA39438C446F42ECF9A599E4E549C51797C5024299B28E0A81D545A00F94 |
| frontend/src/pages/ProjectHub.tsx | 1D445E453E7AFD03517C3CA560DAB83908BD5FBBF27066AF7C6EBBB1D5B37D66 |

직접 실행 범위는 위 41건이다. 전체 테스트·타입 검사·빌드는 이번 하위 재리뷰에서 재실행하지 않았다. 이 문서의 승인은 확인한 초점 수정과 호출부 범위의 코드 리뷰 판정이다. 커밋·푸시·병합·배포를 실행하지 않았다.
