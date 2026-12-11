# 캡스톤디자인1조

**AI 결합 영상물 하이라이트 숏폼 자동 제작 시스템** 프로젝트입니다. 모든 분야의 영상물을 대상으로, 원본에서 자동 또는 사용자가 지정한 핵심 포인트나 특정 장면/음성을 찾고 여러 숏폼 클립을 제작하는 서비스를 개발합니다.

웹 화면(frontend), API 서버(backend), AI 분석 서버(ai-server) 세 부분으로 구성됩니다. 서버 계정으로 로그인하면 원본 업로드부터 전사·추천·편집·MP4 출력까지 실제 서버에서 처리됩니다. 백엔드 없이 화면만 확인하는 브라우저 데모 모드도 남아 있습니다.

## 구성

| 폴더 | 역할 |
|---|---|
| `frontend` | React + Vite 웹 화면 (`127.0.0.1:5173`) |
| `backend` | Express API 서버 (`127.0.0.1:8080`). 계정·프로젝트·작업 기록을 SQLite(`backend/data/horubak.sqlite`)에 저장. 배포 시 같은 코드가 Cloudflare Worker + Durable Object에서 동작 |
| `ai-server` | FastAPI 분석 서버 (`127.0.0.1:8000`). 원본 보관, 전체 전사, 피사체 추적, 추천, 자료 화면 분석, MP4 출력 담당 |
| `contracts` | 서버 사이 요청·응답 규격 문서 |
| `docs` | 설계·통합·검토 기록 |

## 실행 (로컬 개발)

개발에 사용한 환경은 Node.js 24, pnpm 11, Python 3.12입니다. 세 서버를 각각 다른 터미널에서 실행합니다.

```
# 1) AI 분석 서버
cd ai-server
.venv\Scripts\uvicorn main:app --host 127.0.0.1 --port 8000 --env-file .env

# 2) API 서버 (파일 변경 시 자동 재시작)
cd backend
pnpm dev

# 3) 웹 화면
cd frontend
pnpm dev
```

브라우저에서 http://127.0.0.1:5173 을 열고 아이디로 가입·로그인합니다.

- `frontend/.env`의 `VITE_AUTH_MODE=server`일 때 실제 서버를 사용합니다.
- 최상위 **사이트 실행.cmd**는 `VITE_AUTH_MODE=demo`로 화면만 실행합니다. 이 모드는 브라우저 저장소만 쓰며 업로드·분석·출력이 동작하지 않습니다.
- AI 서버 코드를 바꾼 뒤에는 AI 서버를 직접 재시작해야 합니다(자동 재시작 없음).

## 데이터 저장 위치

| 데이터 | 저장 위치 |
|---|---|
| 계정·세션·감사 기록 | backend SQLite (`users`, `sessions`, `audit_log` 등) |
| 프로젝트·클립·편집값 | backend SQLite `projects.document` (JSON). 프로젝트별 `revision`으로 저장 충돌을 판단해, 여러 창에서 서로 다른 프로젝트를 동시에 편집할 수 있음 |
| 원본 영상 | AI 서버 연결 시 AI 저장소(`project_source_uploads`). AI 서버가 없을 때만 로컬 디스크(`project_sources`, `backend/data/originals/files`) |
| 전사·추적·추천·자료 분석 작업 | backend SQLite의 `*_jobs` 테이블 + AI 서버 |
| 프로젝트 버전 | backend SQLite `project_versions` |
| 출력 기록·결과 파일 | `render_results`·`render_metrics` + `backend/data/originals/render-history` (Cloudflare 배포에서는 기록만) |
| 브랜드 프리셋 | backend SQLite `user_preferences` (데모 모드는 브라우저 localStorage) |

삭제한 프로젝트는 목록에서만 숨겨졌다가(`projects.archived_at`) **7일 뒤 영구 정리**됩니다. AI 저장소의 원본·작업 결과, 로컬 원본·출력 파일, 관련 DB 행이 함께 지워지며, 진행 중인 작업이 있거나 AI 저장소 정리에 실패하면 다음 주기(6시간)에 다시 시도합니다. 기간은 `PROJECT_RETENTION_DAYS`로 바꾸고 `0`이면 끕니다. 구현: [project-purge.ts](backend/src/project-purge.ts)

DB 구조 변경 규칙은 [database-contract.ts](backend/src/database-contract.ts) 상단 주석을 따릅니다. 기존 테이블 변경은 `MIGRATIONS`에 단계로 추가하며, 적용 기록은 `schema_migrations`에 남습니다.

## 기능 연결 상태

| 항목 | 현재 상태 |
|---|---|
| 아이디 가입·로그인·관리자 화면 | 서버 연결 |
| 소셜 로그인(구글·네이버·애플) | 서버 구현. 각 서비스 키를 `backend/.env`에 설정해야 동작 |
| 원본 업로드 | 이어 올리기 가능한 AI 저장소 업로드 (MP4·MOV, 최대 4GB·10시간) |
| 영상 URL 등록 | 주소 저장만 지원. 링크에서 원본 가져오기는 미지원 |
| 한국어 전체 전사 | AI 서버(Whisper) 연결 |
| 피사체 추적·자동 구도 | AI 서버 연결 |
| 하이라이트 추천·맥락 검토 | AI 서버 연결. Gemini 키가 없으면 실행되지 않음(샘플 결과로 대체하지 않음) |
| 자료 화면 분석(자료·분할 레이아웃) | AI 서버 연결 |
| 자연어 편집 명령 | AI 서버 연결 |
| MP4 출력·합본 출력 | AI 서버 연결. 출력 이력·결과 파일 보관 |
| 프로젝트 버전 저장·복원 | 서버 연결 |
| SRT·편집 JSON·어절 시간 자료 | 브라우저에서 파일 생성 |
| 브랜드 프리셋 | 브라우저 저장·미리보기. 최종 출력 적용은 미연결 |
| 게시·협업·성과·결제 | 화면만 있음. 실제 기능은 미연결 |

## 관련 문서
- [AI 서버 배포](ai-server/deployment.md)
- [Cloudflare 분석 연결](backend/cloudflare/analysis-deployment.md)
- [Stageshow 정적 검수](frontend/src/components/stageshow/REHEARSAL.md)
