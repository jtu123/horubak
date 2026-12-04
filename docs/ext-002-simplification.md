# EXT-002 동작 보존 간소화 검토 — 2026-12-04

Agent Skills `code-simplification` 0.6.19 전체 지침을 읽고, 독립 리뷰의 Critical/Required 0 판정 이후 변경 부분만 검토했다. 기준 HEAD는 `d24b8d82149ff8ca42ef9ebe1b15f946a4bc531d`이며 의도된 미커밋 변경을 대상으로 했다.

## 결론

**NOOP — 제품 코드·테스트를 변경하지 않았다.** 삭제할 불필요한 함수·중복·사용하지 않는 import를 확정하지 못했다. 줄 수를 줄이기 위한 인라인화나 목록 컴포넌트 전체 분리는 수행하지 않았다.

- `searchClips`는 기존 `searchText`를 재사용하는 제목 전용 필터다. 검색 대상과 저장 순서 보존을 명명하고 검사하는 작은 경계이므로 유지했다.
- `moveProjectClip`은 ID 조회·이동 경계 no-op·배열 복사·한 칸 교환만 수행한다. 전체 정규화나 새 정렬 필드를 추가할 필요가 없다.
- store의 `moveClip` 연결은 현재 프로젝트에서 연산하고 기존 편집 권한·저장 직렬화를 통과시키는 경로다. 렌더 시점 배열을 직접 저장하는 방식으로 합치지 않았다.
- `moveSavedClip`과 포커스 ref/layout effect는 검색 중·저장 실패 시 이동을 막고, 경계에서 비활성화된 버튼 대신 같은 행의 가능한 버튼을 선택한다. 최초 리뷰에서 확인한 포커스 회귀를 해결하는 처리라 제거하지 않았다.
- 두 검색 지우기 조작은 이미 `clearClipSearch` 하나를 공유한다. 제목 검색과 추천 후보/프로젝트 검색의 상태는 합치지 않았다.
- CSS는 새 검색 영역에만 적용된 규칙이다. 기존 편집기 레이아웃·미리보기 여백은 정리 범위에 넣지 않았다.
- 제목/경계/연속 이동/편집 격리/저장 왕복 회귀 검사는 서로 다른 계약을 확인한다. 실제 로컬 API 검사에서 합성 adoption 입력을 명시한 설명도 증거의 범위를 구분하므로 유지했다.

## 전후 동일성

다음 파일의 SHA-256을 검토 시작과 종료에 비교해 모두 동일함을 확인했다. 제품·테스트의 간소화 추가 diff는 0이다.

| 파일 | 시작·종료 SHA-256 |
|---|---|
| `frontend/src/pages/ProjectHub.tsx` | `CEEA9793E154FA520BA0786A03F08EB66D1B7342FEE352D36945606A7D66AA54` |
| `frontend/src/clip-search.ts` | `E40963B0C0C7E41E11A5C59922B3D92F14470254D3167FB25456319EA126E7C7` |
| `frontend/src/workspace-model.ts` | `18665246AA2EDCEA72C75AB470D5B5B20D2C0F190CF4ECC549032F3D152D0D5E` |
| `frontend/src/store.tsx` | `2B70428D1281C51C549E606AFDAD3ABBA18366C331640D0C27E19C4F0F61711D` |
| `frontend/src/styles/editor-v3.css` | `AC1185A87BC54D72126AD41EE2AA47F9E3891C81C4F08EF0CE265412C7C231DD` |
| `frontend/src/clip-search.test.ts` | `3B74F77C8B8DC8DACF960322C743499C30EA4EA5C5983280F679BAA91779A745` |
| `frontend/src/workspace-model.test.ts` | `1131CCB1A1E296CE023D8D685587F77902F9D1A4167B3157CC0CC8B30721AB98` |
| `backend/test/clip-persistence.test.ts` | `31B5E67E81169C363D05C02E602462AA39963EA7825A404F9AF6644FBDD64C16` |

## 실제 실행한 검사

`frontend`에서 다음 명령을 실행했다.

```powershell
node node_modules/vitest/vitest.mjs run --globals src/clip-search.test.ts src/workspace-model.test.ts src/project-search.test.ts src/candidate-explorer.test.ts src/workspace-save-queue.test.ts
```

결과: **5파일·37개 통과**, 실패·건너뜀 0. `git diff --check`도 통과했다. 제품 코드 수정이 없어 이 간소화 단계에서는 타입 검사·프로덕션 빌드를 다시 실행하지 않았다. 최종 전체 검사·타입/빌드와 실제 브라우저 기록은 부모 작업의 통합 검증으로 구분한다.

커밋·푸시·클라우드·원격 모델·브라우저 조작은 수행하지 않았다. 이 검토에서 작성한 파일은 본 기록 하나다.
