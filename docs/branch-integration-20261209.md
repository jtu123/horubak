# kjh·lee·park 통합 준비 — 2026-12-09

## 범위와 현재 상태

사용자가 원격 `kwon`은 `kjh`라고 확인하고 세 브랜치의 main 병합·데모 갱신을 요청했다. 기존의 상위 모델 비교 보완 작업은 미뤘으며 실제 Gemini 시험·모델 변경은 이번 범위 밖이다.

격리 브랜치 `codex/integrate-branches-20261209`에서 no-commit 병합·충돌 해소·로컬 검증을 완료했다. 사용자가 제목 `최신 통합`, 본문 `AI 시작 의존성 오류 수정` 및 검증 문구로 수정해 진행하도록 승인했다. 실제 커밋·push·각 배포 결과는 공유 작업 폴더의 단계별 영수증으로 별도 기록한다.

| 참조 | 고정 SHA |
|---|---|
| 기존 main | 232080c8cab7519d16d3bd9426e5f1ed4136c907 |
| kjh | a705cb8b154a6e115be4aaba11a54aed20bef835 |
| lee | 09c264799d2e30e8b5e8daa4f92ea985d6c04f96 |
| park | 20157d676169cc6dcb689d8e2b4be05c1fc911b3 |

## 통합 내용

- kjh의 SFR-007 전체 원본 탐색·결과 복구 보완과 기존 추천 코어/E4 코드를 통합한다. 실제 득점 품질의 12월9일 미통과 기록은 그대로이며 이번 로컬 검사로 품질 통과라고 하지 않는다.
- lee의 로컬 원본/MP4 렌더 변경을 통합한다. Node 렌더는 입력·자막 OFF·지원 스타일·레이아웃을 명시적으로 처리하고 미지원 편집값을 거부한다. 동시1개·120초 제한·취소 후 자식 종료 대기·임시 파일 정리를 보완했다.
- park의 레이아웃 저장 enum/UI 변경을 통합한다. 원본 전체 contain 표시를 유지하고 자료/분할은 기존 저장값 읽기와 안내를 보존한다.
- 보안 파일은 실제 main 인증 구현을 유지했다. 오래된 park의 빈 security.ts가 인증을 덮어쓰지 않도록 해결했다. Editor/VideoPreview/workspace-model에서는 현재 전사·맥락·추적·자막·원본 연결을 보존했다.
- 새 unconditional Python dotenv import는 의존성이 없어 실제 import 오류를 재현했다. 해당 추가만 제거해 기존 환경변수 주입 방식을 유지했다. 요구사항/이미지 의존성 집합은 바뀌지 않는다.

## 운영 제공 한계

- **운영 Cloudflare에는 MP4 렌더 API가 없다.** 이번에는 해당 서버를 새로 만들지 않으며 `VITE_MP4_RENDER_ENABLED=false`로 기능 상태를 정직하게 표시한다. 로컬 Node용 렌더 소스 통합을 운영 MP4 완성으로 보고하지 않는다.
- 자료 중심·분할 화면은 실제 합성/화면 구성이 연결되지 않아 새 선택은 준비 상태다. 과거 저장값은 유지하되 미리보기는 원본 전체로 보여주고 안내한다. SFR-016 전체 완료로 표시하지 않는다.
- Node 렌더의 단어 강조·수동 크롭·확대·자료/분할 영상 합성은 명시적으로 미지원이다. 실제 FFmpeg 출력 영상/폰트 품질 시험은 이번에 하지 않았다.
- 모델 교체·추가 Gemini 호출·추천 품질 재시험은 하지 않았다. SFR-007의 실제 득점 추천 품질은 여전히 미통과다.

## 검증

- 프런트 258개 통과. 타입 검사·Vite 빌드 및 server/MP4 OFF 고정 빌드 통과. 기존 JS 번들500kB 경고는 남아 있다.
- backend 전체121개 통과, Python 실행기 미지정으로 제외됐던2개는 실행기를 지정해 별도로 모두 통과(총123개). 로컬 workerd Node HTTP bridge도 포함한다.
- AI 전체1347개 통과, native POSIX process-group/signals1개는 Windows에서 제외. 외부 네트워크를 차단하고 고정 응답만 사용했다.
- backend 타입 검사, 병합 diff/충돌 검사, 명백한 키 패턴 파일명 수준 검사 통과.
- Worker bundle dry-run 통과. 실제 게시하지 않았다.
- 독립 code-review-and-quality Critical0/Required0. 간소화 판정은 별도 로컬 기록에 남긴다.

## 승인 후 배포 순서

1. 커밋 제목/본문 승인 후 frozen refs와 최신 원격 main이 같은지 다시 확인한다. force push는 하지 않는다.
2. 사용자 지정 제목을 그대로 사용하며 `[CF-Pages-Skip]` 접두어를 추가하지 않는다. 같은 커밋의 고정 패키지를 준비하고, 분석 서버/Job·Worker를 먼저 반영한 뒤 main을 push해 자동 Pages 빌드를 시작한다. 자동 빌드가 실패하거나 올바른 산출물이 아니면 준비한 고정 Pages 패키지로 동일 커밋을 수동 반영한다. Pages의 production branch main/자동 배포ON/preview None을 현재 대시보드에서 읽기 확인했다.
3. 실제 운영 리소스와 활성 큐/실행을 재확인하고 공유 배포 잠금을 취득한다. 원본·DB·로그·작업·클립·예산·Secret·IAM을 보존한다.
4. AI API/Job을 같은 새 이미지로 맞춘다. 기존 main은 video capability만으로 연속v4를 선택하지만 새 코드는 명시적 continuous flag가 필요하므로, 연속 영상 경로를 유지하려면 **continuous=true로 v5 정책 전환**을 기록해야 한다. 단순 이미지 교체·모든 설정 불변이라고 설명하지 않는다. 범위 선택 false, refinement/E4/evaluation 미설정, 기존 모델·예산은 유지한다. 구v4 활성 작업은 새 정책에서 재개되지 않으므로 큐가 비었는지 직전에 확인한다.
5. Worker/Pages는 현재 namespace·Secret binding·compatibility·로그 설정과 `HORUBAK_AUTH → horubak-auth-test`를 유지해 같은 커밋으로 게시한다. DB migration/초기화는 하지 않는다.
6. 실제 serving/Job/Worker/Pages 식별자와 헬스·웹/API 연결을 확인한다. 추가 Gemini 요청이나 샘플 성공 대체는 하지 않는다.

실제 단계별 영수증이 생기기 전에는 배포 완료로 보고하지 않는다. 롤백 기준은 `.cache/branches-merge-release-20261209/inventory`와 `rollback.md`에 보존한다.
