# SFR-014 코드 간소화 · 2026-12-11 KST

독립 재리뷰의 Critical 0 / Required 0 확인 뒤 Agent Skills `code-simplification`과 설치된 Agency Agents Code Reviewer 프로필을 적용했다. 아래 백엔드 담당자의 수정 범위는 새 백엔드 두 모듈이다. 해당 담당자는 프런트·Python·저장 데이터·원본·다른 담당자의 변경은 건드리지 않았다. 이 기록은 커밋·병합·배포 승인이 아니다.

## 최소 변경

- `backend/src/auto-crop-plan.ts`: 창 처리 범위 확인과 중복 관측 제거의 조밀한 제어문을 여러 줄로 펼쳤다. TypeScript scanner에서 주석·공백을 제외한 토큰 해시가 전후 동일하다. 조건, 연산 순서, 경계, 오류와 계획 형식을 바꾸지 않았다.
- `backend/src/auto-crop.ts`: `readBinding`의 원본 JSON 중복 파싱을 제거했다. 기존 row·source_revision·upload_id guard를 먼저 수행하고 원본을 한 번 파싱한다. `sourceResult(rawSource)`로 같은 검증을 거친 뒤 반환하는 `binding.source`는 정규화된 복사본 대신 원래 파싱 객체를 사용하여 지문을 보존한다. 저장 재검사·취소 확인과 await 뒤 재검사를 여러 줄로 분리했다.

새 함수·타입·정책·API·일반화 계층을 추가하지 않았다. 필요했던 재검사나 오류 처리를 제거하지 않았다. 다른 부분의 스타일 변경, 임의 이름 변경, 범위 밖 중복 제거는 수행하지 않았다.

## 동작 보존

수정 전 실제 저장 추적 창과 경계 fixture를 읽어 골든을 고정하고 수정 후 같은 명령을 다시 실행했다. 다음 7개 계획의 의미 SHA-256이 모두 일치했다.

| 입력 | 전후 동일 계획 SHA-256 | 프레임 |
|---|---|---:|
| 지정 경기 원본20.125~50.125 | `e6bc41b60ef9ecbe87bdcc36e85dbc5c1ee5c48704bf6b9c6bcfde44bf480e53` | 900 |
| 소수점 시작 | `eb985c8ad8c531b000f6898d3a5e48612ac5f7eec3d91802c21288cba76dd0c4` | 900 |
| 60초 연속 창 | `4928292035be65bee21ac7645e4740901e70f7e006f76d97554897e8d6adb221` | 900 |
| 실제 장면 컷 | `d507cd1340b72afc555ace9a899ad1e3ea0d472a2b2ffded984c02eca8a66b6d` | 900 |
| 명시 선택 부재 | `5b1a7f90acffdb625af479a943c79486b4fd650192df1d09c095c5d649315468` | 900 |
| 정확32.2초 | `02d4271f572ec4409a697f47368bce2635a30d2fcebf070b8707e243f1f5e915` | 966 |
| 실제 미세 초과32.20000000000001초 | `0d1d464b250d7e196ab7c9e7eb043fb086e04482e1f33de13a68bcc6574965be` | 967 |

고정 소유자·작업·저장 지문과 실제 불변 추적 창을 localhost 제공자로 연결한 `loadCropPlan`의 계획 해시는 첫 행과 같고 기대 지문은 전후 모두 `b1110bed40f9e4a8b3d33662d63d62f8a0f550a546044423036f0e4996de9bc8`다. 이 고정 fixture 검증은 실제 인증 앱 수락을 대신하지 않는다. 실제 로그인·첫 바이트 경합은 별도 HTTP 회귀와 상위 통합 검증에서 확인한다.

| 파일 | 수정 전 파일 SHA-256 | 수정 후 파일 SHA-256 |
|---|---|---|
| auto-crop-plan.ts | `d85cb36a044a1e386b7e095ee67af629a7b647b2ddfd59ba43e75559213ac67b` | `541dea66d4ec871cdc51c7a3f49066d0dc06b67bebc59f2268c1dd76cec56ce0` |
| auto-crop.ts | `829393933274487bf90574e564102e467da647b0424ec9d611e3d712eff51851` | `67badea1a985b587eebb26f0681ed49d9a992820f44cb004d9f5f624a1f6fc5b` |

순수 계산 모듈 토큰 해시는 전후 모두 `c7c6311d6a35309d1363edfe47faa2751e17ef4b5a81f44ddac7fc355f36ce0a`다. 로더는 중복 파싱을 제거했으므로 토큰 자체는 바뀌며 골든 계획/지문과 HTTP 경합 시험으로 동작 보존을 검사했다.

## 재검증

- `node --import ./backend/node_modules/tsx/dist/loader.mjs --test backend/test/auto-crop-plan.test.ts`: 9/9 통과, 테스트 수정 없음.
- `node --import ./backend/node_modules/tsx/dist/loader.mjs --test --test-name-pattern='auto crop|explicit absent|selection change' backend/test/cloud-render.test.ts`: 4/4 통과, 테스트 수정 없음.
- `node backend/node_modules/typescript/bin/tsc --project backend/tsconfig.json --noEmit`: 통과.
- `node --import ./backend/node_modules/tsx/dist/loader.mjs .cache/sfr014-simplification/verify.mjs`: 골든7개·계획 지문·계산 토큰 동일 통과.

상세 원자료는 [evidence.json](../.cache/sfr014-simplification/evidence.json), 재현 스크립트는 [verify.mjs](../.cache/sfr014-simplification/verify.mjs)에 있다. 상위 담당자가 이후 전체 백엔드 및 실제 앱 흐름을 최종 재실행한다.

## 상위 담당자의 프런트 정리와 최종 검증

`VideoPreview.tsx`의 JSX 중첩 스타일 삼항식을 `previewVideoStyle: CSSProperties`와 기존의 수동/자동대기/자동계획3가지 분기로 풀었다. 함수·상태·정책·수학을 추가하지 않았다. 프런트55파일488개, TypeScript, 기본 및 QA 빌드를 다시 통과했다. 이후 현재 코드의 인증 앱10흐름과 실제 native MP4를 재검증했고 시작·종료 코드와 번들 지문이 같았다. 최종 backend185개 전체도 통과했고 최종 독립 delta 검토는 Critical 0 / Required 0이다.

최종 인증 앱 근거는 원래 프로젝트 루트 `.cache/sfr014-native/evidence/app-acceptance-1796921445377/app-acceptance.json`이다. 통합 결과와 범위는 [구현 검증 기록](sfr014-implementation-20261211.md)을 따른다.
