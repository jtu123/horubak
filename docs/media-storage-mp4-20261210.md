# 신규 영상 서버 보관·MP4 출력·최초 전사 조회 보완

## 작업 기준과 현재 상태

- 기준 main: `cdb9c55f15fcf62f192b281fea4f92f933bf3123`.
- 격리 브랜치: `codex/media-persistence-export-20261210`.
- 구현·로컬 검증 완료. 현재 변경은 미커밋이며 kjh/main 푸시·운영 배포는 하지 않았다. 사용자가 요청한 커밋 제목·상세 메시지 사전 승인 절차를 유지한다.
- 기존 원본·클립·운영 DB·IAM·Secret·로그·예산·롤백 자료를 변경하지 않았다. 실제 Gemini 시험·모델 변경은 계속 보류한다.

## 1. 신규 파일의 서버 보관

등록 화면이 서버 연결 capability를 확인하고 기존 분할 원본 업로드 API를 재사용한다. 프로젝트 저장 응답 확인 → 분할 업로드 → 파일 검증·보관 완료 → 저장 상태 확인 → 프로젝트 이동 순서다. 등록만으로 전사·추천·추적 작업을 실행하지 않는다. 취소/재시도에서는 같은 프로젝트·업로드를 유지한다. 기존 Node multipart 업로드 신호와 cloud resumable 신호를 구분하고, 업로드 서버가 없는 환경의 현재 창 전용 모드는 명확히 유지한다.

첨부한151254600바이트 경기 영상으로 실제 로컬 등록·서버 프로세스 재시작·페이지 새로고침 뒤 파일 재선택 없는 원본 재생을 확인했다. 별도 등록에서8MiB 업로드 후 취소→같은 파일 재시도→보관 완료를 확인했다. 새 init1회·complete1회이며 중복 프로젝트가 생기지 않았다. 기존 브라우저에만 있던 파일을 서버로 소급 복구하는 기능은 아니다.

## 2. MP4 출력 연결

새 인증 public proxy와 기존 Python/FFmpeg를 연결했다. 저장된 클립ID·편집값·원본 upload/generation을 확인하고 첫 다운로드 byte 전에도 재검사한다. private protocol `mp4-v1`·출력 바이트 헤더·스트림 완결성을 검증한다. 부분 전송·범위 초과·다른 사용자·미저장 편집·원본 교체는 성공으로 처리하지 않는다.

지원:30~60초,4개 비율,원본 전체/중앙 채움,기본 자막ON/OFF. 자막OFF는 전사가 없어도 출력한다. 저장 전사가 없으면 저장한 수동 문구를 사용할 수 있다. 자료·분할 화면/수동 위치·확대/단어 강조는 명시적으로 비활성 또는 거부한다. 처리120초·전체180초·출력128MiB·동시1개이며 취소/연결 종료 시 프로세스·파일·슬롯을 회수한다.

실제 로컬 웹에서 별도 클립 두 개(0~30초/30~60초)를 저장·새로고침·복원했다. 16:9 자막OFF와9:16 한국어 자막ON 모두 실제 MP4를 다운로드하고 H264/AAC·해상도·약30초 길이를 ffprobe로 확인했다. 한국어 합성 프레임을 직접 확인했다. 기존 Node/libass와 같은 글자 크기 계약이며 브라우저 CSS 픽셀과 출력 크기의1:1 일치는 보장하지 않는다.

기존 Node 렌더도 숨김 상위 폴더에서 다운로드하는 오류, 정확한 소수60초 경계 거부, 헤더 전 다운로드 대기 중 timeout 뒤 성공하는 오류를 수정했다. 공통 config/바이트 상한을 재사용해 계약 중복을 줄였다.

## 3. 등록 직후 전사 조회 오류

저장 ACK 전에 신규 프로젝트가 목록/Hub에 노출되던 경합을 제거했다. 업로드 중에는 같은 세션의 다른 저장이 끼지 않게 하고 계정·원본 변경은 중단한다. 취소 시 이미 확인된 저장 ACK는 같은 계정에 보존한다. 실패를 샘플 성공으로 바꾸거나404를 무조건 재시도하는 방식은 사용하지 않았다.

느린 저장 ACK·계정 교체·취소 회귀와 실제 브라우저 등록에서 확인했다. 실제 HTTP 로그는 작업공간 PUT200 뒤 source307·최초 transcript200이며, UI는 `저장된 전사가 없어요` 상태를 정상 표시했다. 브라우저 콘솔 오류0·해당 통합 실행400이상 응답0. 전사를 새로 생성한 시험은 아니다.

## 적용한 절차

Agent Skills의 계획·TDD/점진 구현·독립 code-review-and-quality·code-simplification을 적용하고 설치된 Agency Frontend Developer/Backend Architect/API Tester 프로필로 역할을 나눴다. Council에서 기존 서비스를 재사용하는 제한된 동기 렌더와 실패/회수 조건을 검토했다. 작성자와 교차 reviewer의 소유 파일을 구분했다.

독립 리뷰에서 발견한 byte 헤더 누락·첫 byte 전 변경 경합·소수 구간·임시 정리 슬롯·회전 치수·로컬 timeout을 재현해 수정했다. 전체 회귀에서 발견한 Cloud Build allowlist 누락도 `!media_render.py` 하나만 추가해 수정했다. 미검증 클라우드 동작을 로컬 통과로 집계하지 않는다.

## 검증 근거

- UI284개 전체 통과. 프런트 타입 검사·서버 모드 MP4 ON/OFF 빌드 통과. 기존500kB 번들 경고는 남아 있다.
- API140개 전체 통과(skip0), 타입 검사 통과. 공통 config 간소화 뒤 영향받는 렌더24개·타입 검사를 다시 통과했다.
- AI 전체 실행:1390개 통과·POSIX 전용1개 제외·packaging1개 실패. 실패 원인은 새 모듈의 Cloud Build 업로드 제외였고, allowlist 수정 후 해당 회귀1개 통과. 합계1391개 검증 완료이며, 수정 후 AI 전체를 다시 실행했다고 표시하지 않는다. Python 런타임 소스는 전체 실행 중 바뀌지 않았다.
- 실제30초 FFmpeg5가지: 자막OFF/한국어ON/무음/회전90도/SAR2. 실제 브라우저 다운로드2개는 별도 연결 검증이다.
- Worker `nodejs_compat` 적용 로컬 dry-run 통과. Docker COPY와 Cloud Build 업로드/import closure 회귀 통과.
- 실제 모델 호출0·운영 배포0. 테스트가 시도한 외부 네트워크는 로컬 guard로 차단했으며 실제 외부 공급자 응답을 사용하지 않았다.

상세 로컬 로그는 공유 프로젝트의 `.cache/media-persistence-export-20261210/`에 보존한다: `integration/report.md`, `python/report.md`, `frontend/implementation.md`, `frontend/cross-review-local.md`, `final-checks/review.md`, `final-checks/aggregate.json`, `final-checks/packaging-green.log`, `final-checks/simplification.md`, `final-checks/worker-dryrun.md`.

## 남은 운영 반영·롤백

현재 운영 MP4 feature flag와 분석 서버 설정은 그대로다. 실제 GCS 업로드·Cloudflare 스트리밍·Cloud Run Linux 한글 폰트/처리량은 운영 반영 시 별도 검증해야 한다. Docker가 설치돼 있지 않아 Linux 이미지를 로컬 실행하지 못했다. 모델 품질 검증은 이 작업과 분리해 계속 보류한다.

승인 후 반영 순서는: 기존 설정/리비전 스냅샷 보존 → Python 새 이미지 기본 OFF 배포·config 확인 → Worker API → 웹(기본 OFF) → 모델 호출 없이 원본/MP4 실연결 확인 → 명시적 활성화다. 기존 Worker 배포의 `nodejs_compat`를 유지한다. 새 권한·Secret·버킷·DB migration은 필요하지 않다.

문제 시 먼저 MP4 `MEDIA_RENDER_ENABLED`/웹 flag를 OFF로 복원하고 웹·Worker·Run을 보존된 직전 버전으로 되돌린다. 원본·클립·DB·로그는 삭제하지 않는다. 기존 `.cache/branches-merge-release-20261209/rollback.md`와 스냅샷을 유지하며 아직 어떤 롤백도 실행하지 않았다.
