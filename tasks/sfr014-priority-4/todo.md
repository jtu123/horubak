# SFR-014 작업 목록 · 4순위

[구현 계획](plan.md)과 함께 사용한다. 아래 체크박스는 향후 구현·검증 항목이다. 예상 경로는 원격 main `ee5bf40` 기준이다.

## T01 · 공통 좌표와 출력 단면을 검증한다

**범위** M · 계획의 첫 작업 · 의존성 없음

현재 main 및 담당 변경을 대조하고, 기존 SFR-013 결과의 장면/트랙·관측 좌표와 9:16 FFmpeg 단일 출력의 원본 회전·SAR·시작 시각을 대조한다. 합성 표식 영상 한 편의 컷 전후 프레임을 브라우저와 디코딩 MP4로 비교할 얇은 수직 흐름, 고정 합성 fixture와 수동 확인한 로컬 원본을 정한다.

- [x] 공통 프레임·표시 픽셀·클립 상대 출력 시간, 회전/SAR/프레임 방식의 지원 범위와 크기/부하 상한을 고정한다. 실제 원본에서 기대 대상과 샘플 타임코드를 사전 표시한다.
- [x] 분기·저장으로 넘어가기 전에 소수점 시작·정지·탐색·연속 재생·컷 경계의 브라우저 프레임과 디코딩 MP4 비교를 통과한다.

예상 경로 `frontend/src/components/VideoPreview.tsx`, `ai-server/media_render.py`, `ai-server/tests/test_media_render_extensions_ffmpeg.py`. 검증 `pytest -q tests/test_media_render_extensions_ffmpeg.py` 및 로컬 Chromium/FFmpeg.

## T02 · 추적 결과에서 크롭 계획을 만든다

**범위** M · 의존성 T01

- [x] 저장한 대상 우선, 미선택 시 유효 추천, 장면 전환, 프레임 경계 클램프와 각 공백의 정책이 같은 입력에서 같은 계획을 생성한다. 59.9/60/60.1초 연속·실제 컷·누락 창 및 명시 선택 부재를 나눠 시험한다.
- [x] 계획 형식과 최대 입력·구간 수를 명시하고 비정상 좌표·타임코드·과대 계획을 반환하기 전에 차단한다.

예상 경로 `ai-server/full_tracking_control.py` 연결부, 새 순수 크롭 계산 모듈·pytest, 공유 계약 fixture. 검증 `pytest -q tests/test_sfr014_crop_plan.py`(신규).

## T03 · 인증된 계획 조회와 저장을 연결한다

**범위** M · 의존성 T02

- [x] 로그인 소유자와 현재 원본·작업·클립을 검증하고 취소·지연 시 인터페이스가 이전 계획을 재사용하지 않는다.
- [x] 최신 저장된 선택·구간·비율·계획 지문을 참조하고 기존 클립의 조회·수동 편집과 호환된다. 조회 사이에 창/선택이 바뀌면 혼합 계획이 나오지 않는다.

예상 경로 `backend/src/render-snapshot.ts` 인접 연결부, `backend/src/validation.ts`, 새 API 테스트·계약. 검증 `pnpm exec tsx --test test/sfr014-crop-plan.test.ts`(신규), 저장 검증 집중 테스트.

## T04 · 편집기와 결과의 자동 구도를 미리 본다

**범위** M · 의존성 T03

- [x] 9:16 자동 구도를 켜고 미리보기 양쪽 화면에서 같은 계획·컷을 쓴다. 빠른 탐색·새로고침도 정확히 복원된다.
- [x] 미처리·미검출·일부 전체 보기·재계산/오류 상태를 구분하고, 자동 해제·수동 복귀·Undo/Redo가 작동한다.

예상 경로 `frontend/src/components/VideoPreview.tsx`, `frontend/src/pages/{Editor,Results}.tsx`, 새 계획 조회 모듈과 집중 검증. 검증 `pnpm exec vitest run` 및 로컬 Chromium 실제 재생.

## T05 · 같은 계획으로 단일 MP4를 만든다

**범위** M · 의존성 T03, T04

- [x] 서버에 저장된 편집·검증된 원본·계획이 일치할 때 같은 구도와 전체 보기 구간을 적용한다. 기대 계획을 렌더 시작 및 첫 바이트 전에 비교하고 경합 시 409를 확인한다.
- [x] 실제 출력의 구도·컷·자막·음성과 최악 60초의 렌더/파일 한도를 검증한다. 자동 구도 출력 지원 버전이 없는 서버와 구형 단일 출력·합본, 미지원 입력·취소를 회귀 검증한다.

예상 경로 `backend/src/{cloud-render,media-render-contract}.ts`, `ai-server/media_render.py`, Python·Node 렌더 집중 테스트. 검증 `pytest -q tests/test_media_render.py tests/test_media_render_extensions_ffmpeg.py`, `pnpm exec tsx --test test/cloud-render.test.ts` 및 실제 MP4 디코딩.

## T06 · 사용자 수락과 인계를 기록한다

**범위** S · 의존성 T05

- [x] G1~G4를 실행하고 기존 수동/자동 전환과 비지원 상태를 기록한다. 실제 원본 시각, 기대·관측 구도, 대상 포함률·흔들림·전체 보기 분모, 컷과 A/V 동기, 다시 열 때의 저장값을 남긴다.
- [x] 영향 경로 전체 테스트·프런트/백엔드 타입 검사·Vite 빌드와 독립 리뷰를 마친다. 장면·원본·버전별 사용자 수락 근거가 재현 가능하다.

예상 경로 새 검증 기록 및 기능 문서. 확인 명령은 각 패키지의 등록된 테스트·빌드 스크립트를 쓴다.

### 확인 지점

- [x] T01~T02 종료 후 좌표·시간과 합성 컷/가림·샘플 경로의 G1을 고정한다.
- [x] T03~T04 종료 후 인증 조회·최신 저장·실제 화면 복원을 확인한다.
- [x] T05~T06 종료 후 실제 MP4의 구도·자막·오디오를 대조하고 G1~G4 근거를 첨부한다.

## 완료 기록 · 2026-12-11 KST

T01~T06을 구현하고 로컬 수락을 통과했다. 독립 최종 리뷰 Critical 0 / Required 0. 간소화 후 backend185·frontend488·Python100 및 native8개, 브라우저52표본·인증 앱10흐름을 확인했다. main 병합·배포·원격 푸시는 하지 않았다.

[최종 구현·검증 기록](../../docs/sfr014-implementation-20261211.md)
