# EXT-002 이름 변경 모달 포커스 수정 간소화 — 2026-12-04

Agent Skills `code-simplification` 0.6.19 전체 지침은 앞선 EXT-002 간소화 단계에서 읽었으며 같은 지침을 이번 후속 수정에 적용했다. 독립 재리뷰의 Critical/Required 0 판정 이후, 새 `Modal.tsx` 포커스 반환·`ProjectHub.tsx` 이름 변경 모달의 ref 전달·`Modal.test.tsx` 네 회귀 사례만 감사했다. 다른 제품 기능·문서·테스트는 변경하지 않았다.

## 결론

**NOOP — 제품 코드·테스트 변경 없음.** 다음 처리는 모두 현재 요구에 필요하며 더 합칠 중복이나 삭제할 불필요한 함수는 확인하지 못했다.

- 모달 cleanup에서 `dialog.close()`를 먼저 실행한 뒤 외부 요소로 포커스를 돌리는 순서를 유지했다. 모달이 열린 동안 바깥 요소가 inert인 플랫폼 동작과 관련된 처리이므로 제거하지 않았다.
- 기존 열기 버튼이 연결돼 있으면 그 버튼으로, 검색 결과에서 이름 변경 후 사라졌으면 `fallbackFocusRef.current`로 반환하는 분기를 유지했다. 이름 변경 외 기존 호출자는 선택 인자 생략으로 기존 반환 경로를 사용한다.
- 반환 대상의 `isConnected` 검사는 페이지까지 사라졌을 때 분리된 요소를 포커스하지 않는 경계다. 두 검사를 합쳐 다른 대상 선택 규칙으로 바꾸지 않았다.
- `ProjectHub`는 이미 존재하는 검색 입력 ref를 한 prop으로 전달한다. 새 전역 포커스 서비스나 별도 wrapper가 필요하지 않다.
- 네 테스트는 필터에서 사라진 열기 버튼·남아 있는 버튼·fallback 없는 기존 호출자·분리된 fallback을 각각 확인한다. 테스트의 모달 열림/닫힘과 연결 상태 모사는 이 플랫폼 경계를 재현하는 데 필요하므로 유지했다.

## 전후 동일성

| 파일 | 검토 시작·종료 SHA-256 |
|---|---|
| `frontend/src/components/Modal.tsx` | `18F2A83DB194F3117C1943EABB0B91E41C09AC89A65EB65B1E699DAED7549B77` |
| `frontend/src/pages/ProjectHub.tsx` | `1D445E453E7AFD03517C3CA560DAB83908BD5FBBF27066AF7C6EBBB1D5B37D66` |
| `frontend/src/components/Modal.test.tsx` | `11F2AA39438C446F42ECF9A599E4E549C51797C5024299B28E0A81D545A00F94` |

세 파일 해시가 모두 같으며 이 간소화 단계의 제품·테스트 추가 diff는 0이다.

## 직접 실행한 검사

```powershell
# frontend 작업 폴더
node node_modules/vitest/vitest.mjs run src/components/Modal.test.tsx
git diff --check
```

결과: **1파일·4개 통과**, 실패·건너뜀 0. diff 검사도 통과했다. 제품 코드를 변경하지 않아 이 단계에서 타입 검사·프로덕션 빌드나 실제 브라우저 조작은 반복하지 않았다. 부모가 수행한 전체 210개·타입/빌드·네 실제 브라우저 경로 확인과 이 간소화 단계의 직접 실행을 구분한다.

이 작업에서 작성한 파일은 본 기록 하나다. 커밋·푸시·설치·클라우드·원격 모델·브라우저 조작은 수행하지 않았다.
