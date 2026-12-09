# 신규 영상 서버 보관·MP4 연결·등록 조회 순서 보완

기준 main: cdb9c55f15fcf62f192b281fea4f92f933bf3123. 작업 브랜치 codex/media-persistence-export-20261210. 사용자가 세 기능의 수정을 직접 요청했다. 기존 tasks/plan.md와 todo.md는 미완료 SFR 작업이므로 덮어쓰지 않고 이 변경의 계획·체크리스트를 tasks/media-persistence-export/ 아래에 둔다.

## 범위·경계

기존 Cloudflare 인증/DB, 비공개 GCS 원본 저장소, Cloud Run 분석 서비스, FFmpeg를 재사용한다. Gemini 호출·모델 변경·새 전사/추천/추적 작업 시작 없이 등록만으로 원본 보관이 완료돼야 한다. 기존 원본·클립·사용자 DB·로그·예산·Secret·IAM을 보존한다. 이번 구현에서 커밋·원격 push·main 병합·운영 배포는 하지 않고, 사전 메시지 승인을 위한 검토 가능한 결과를 준비한다.

### 1. 등록·업로드·조회 순서

- 기존 `sourceUploads:true`는 Node multipart 등록을 의미하므로 재사용하지 않는다. `resumableSourceUploads` capability를 별도로 제공한다.
- server mode 신규 파일 등록은 프로젝트 작업공간 **저장 응답 확인 → 기존 full-tracking init → uploadResumable → complete → 서버 원본 확인 → 프로젝트 이동** 순서다. `jobs/create`는 호출하지 않는다.
- 4GiB·10시간 조건과 기존 원본 checksum/generation 검사·소유권·CSRF를 유지한다. 전체 파일을 Worker 메모리에 올리지 않고 기존 분할 GCS 업로드를 재사용한다.
- 등록 요청은 생성한 project ID를 고정한다. 취소/실패 후 같은 파일 재시도는 같은 프로젝트·진행 세션을 사용하고 기존 성공 데이터·다른 사용자 자료를 지우지 않는다.
- 계정/세션 전환·저장 충돌·중간 원본 변경은 업로드/이동을 중지한다. 이전 계정 데이터로 재저장하지 않는다.
- 등록 화면에 저장·업로드 진행/취소·재시도 상태를 표시하고 성공 전에 성공 안내나 프로젝트 분석 패널을 마운트하지 않는다.
- 최초 전사 조회 오류는 재시도로 덮지 않고 프로젝트 저장 완료를 이동의 선행 조건으로 만들어 재현/회귀 검증한다.

### 2. MP4 연결

- 새 Job 종류·새 버킷을 추가하지 않는다. 현재 30~60초 클립의 출력은 기존 Run 서비스에서 bounded sync FFmpeg → streaming download로 연결한다. 120초 내 처리 보장은 하지 않으며 시간 초과는 명확한 실패다. 상시 시간 초과가 측정되면 후속 background render 설계를 검토한다.
- private `/api/media/config`로 protocol `mp4-v1`, 최대60초/출력 바이트/지원 편집을 확인한다. public config는 인증 상태에서 private capabilities를 검증하며 구버전/잘못된 응답은 비활성 상태다.
- public render는 프로젝트 소유자 → 저장 clipId → 출력 가능한 편집값 → 현재 등록 원본 uploadId/generation을 확인한다. 요청의 expected edit/source와 서버 값을 대조하고 원본 경로·파일명·서비스 URL을 클라이언트에서 받지 않는다. 렌더 후 첫 다운로드 byte 전에도 원본/클립이 그대로인지 검사한다.
- 지원 범위는 기존 Node 렌더와 같은 full/speaker,4개 비율,기본 자막이다. 미지원 자료/분할·수동 위치/확대·단어 강조는 출력 전에 설명하거나 명시적으로 거부한다. 결과가 미리보기와 다른 상태로 성공하지 않는다.
- 자막 OFF는 전사가 없어도 출력한다. 자막 ON은 같은 원본의 저장 전사 또는 저장한 수동 문구로 만든 검증된 SRT를 사용한다. 클립 타임라인·입력 크기·텍스트/시간을 검증하고 provider에 임의 FFmpeg 인자를 받지 않는다.
- Python은 `SeekableSource.source_url`로 고정 generation의 비공개 원본을 읽고 기존 managed subprocess/process-tree 종료 도구를 재사용한다. 공유 lock으로 동시 렌더1개,threads1·120초 상한·최대128MiB 출력,취소·클라이언트 종료·실패의 하위 프로세스/임시 파일/slot 회수를 보장한다.
- 출력은 H264/AAC 또는 무음이며 실제 결과의 비율·길이·바이트를 검사한다. Cloud Run의 HTTP/1 일반 응답32MiB 제한을 고려해 Content-Length 없는 StreamingResponse와64KiB chunk를 사용한다. Worker는 전체 MP4를 Buffer로 만들지 않고 backpressure를 유지한다. 렌더·전송 전체에 유한 상한을 둔다.
- 프런트는 명시적 MP4 feature flag와 runtime capability가 모두 준비돼야 출력 버튼을 활성화한다. 실제 렌더 중 취소·진행·실패를 표시한다. 저장하지 않은 편집/원본 변경은 출력을 거부한다.
- Node 로컬 렌더의 숨김 상위 경로 실패는 상대 파일명+명시 root로 수정하고 회귀를 추가한다. 모든 dotfiles 허용으로 풀지 않는다.

## 작업 순서와 소유권

1. root: 계획·공통 protocol·Node public render proxy/서버 capability·통합. 다른 작업의 원본 보존.
2. Agency Frontend Developer: store/NewProject 저장 barrier와 보관 연결·진행 UX, Results/capability·렌더 취소·자막OFF·회귀.
3. Agency Backend Architect: Python media_render 모듈/main router 연결·실 FFmpeg/인증/취소/자원 제한 tests.
4. root/독립 reviewer: Node 숨김 다운로드 회귀·API 권한/계약 tests. Code Review and Quality 반복 후 Code Simplification과 재검증.

의존 관계: 계약 확정 → Python/private와 Node/public, frontend 구현을 분리 병렬 → 실제 로컬 HTTP/UI/FFmpeg 결합 → 독립 리뷰 → 간소화 → 최종 로컬 검증. 현재 운영 설정은 변경하지 않는다.

## 완료 기준

- 느린 workspace 저장을 제어한 회귀에서 저장 전 source/transcript GET이 발생하지 않음. 실패/취소·같은 파일 재시도·계정 전환·409 보존 확인.
- 실 로컬 등록 → 비공개 저장 원본 완료(새 분석 job0) → 새로고침 무재선택 원본 재생 → 두 클립 저장·복원 → 실제 MP4 다운로드·ffprobe/자막ON/OFF 확인. 고정 공급자와 실제 파일 시험을 구분한다.
- Node/Python 계약 왕복, 잘못된 clip/source/edit·타 사용자·CSRF 거부, 구버전 config 비활성, 지원하지 않는 편집 거부, process timeout/disconnect 회수, 응답 stream byte 상한·중간 source 변경 거부.
- 영향받는 테스트·타입·build·Worker dry-run 통과. 기존 전체 회귀는 기능 경계를 확인한 뒤 실행한다. Gemini 실호출0·운영 데이터/코드 배포0.

## 공식 근거

- https://docs.cloud.google.com/run/quotas : 일반 HTTP/1 응답32MiB, chunked/streaming 예외.
- https://starlette.dev/responses/ : FileResponse는 Content-Length를 포함하므로 이번 출력은 StreamingResponse를 사용한다.
- https://developers.cloudflare.com/workers/platform/limits/ : 스트리밍 및 메모리 한도 고려.

## 체크리스트

- [x] Council quick 설계 검토와 보완 (council.md; 조건부 guarded-sync3.0/3.5)
- [x] 재현 회귀(RED)와 protocol 고정
- [x] 등록 보관/저장 순서 구현
- [x] Python 렌더·Node proxy 연결
- [x] 결과 UI·자막OFF·취소 구현
- [x] Node 숨김 경로 수정
- [x] 독립 리뷰·Required/Critical0
- [x] 간소화·재검증·실제 로컬 파일/UI 시험
- [x] 변경/제한/미배포/승인 필요 내용을 인계
