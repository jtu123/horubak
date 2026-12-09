# SFR-007 kjh 통합 검증 완료 — 2026-12-09

사용자가 승인한 두 제목·본문을 유지해 기능 보완과 코드 정리를 분리했다. 최신 kjh `4da6847`에 겹친 16개 공통 파일을 통합했으며 SFR-008 평가·v2·E4 관계/행동 게이트·공유 캐시·기존 UI를 보존했다. 기존 실행기 구성 불일치는 최신 kjh의 failed/CONFIG_CHANGED 계약으로 정합했고, 미디어·모델·평가 호출 전에 거부되는 검증은 유지했다.

최종 게시용 worktree의 전체 로컬 회귀 **1347 passed / 기존 POSIX 1 skipped / 271.92초**. 테스트 보강이 실제 게시용 폴더에 들어갔는지 101개 Python 전수 대조 후 실행했다. Python101개 AST·빌드입력 포함106개 SHA를 동결·재확인했고, 독립 통합 리뷰는 Critical0/Required0이다. 새 v2+영구거부 복구16개 및 E4 후속 오류4개, reviewer 별도6개와 schema544조합 동등성도 확인했다. 묶음은 서로 중복되므로 전체 수에 합산하지 않는다.

네이티브 TIMEOUT fixture 두 곳은 이미 끝난 FFprobe의 실행 속도에 좌우되지 않도록 실행 중 분기 진입을 결정적으로 고정했다. 실제 subprocess·기존 deadline·오류·취소·회수 assertion은 유지했고 제품의 시간 초과 처리 코드는 바꾸지 않았다.

**실제 Gemini·경기 AI·원격 기능 시험·main 병합·배포·클라우드 설정·기능 활성화는 계속 보류**한다. 원격 kjh 푸시 전 현재 Pages branch control을 확인하며, 그 확인 전에는 푸시를 완료로 표시하지 않는다. 원본·DB·클립·로그·기존 예산·롤백 자료를 보존하고 배포 잠금을 보유하지 않는다. 자동 배포 설정은 변경하지 않는다. 아래 SFR-008의 과거 실제 AI 허용은 이번 작업의 승인으로 재사용하지 않는다.

실행 근거는 원래 프로젝트 루트 `.cache/sfr007-kjh-publish-20261209/`의 `final-full-local.log`, `final-publish-manifest.json`, `final-publish-freeze-check.json`, `job-integration.md`, `media-integration.md`, `artifact/ai-integration.md`, `integration-independent-review.md`, `artifact/integrated-refactor-equivalence.json`에 있다. 승인 메시지 원문은 `commit1.txt`, `commit2.txt`이며 실제 최종 SHA·원격 확인은 `local-commits.json`과 후속 푸시 결과에 기록한다.

---

# SFR-007 동작 보존 코드 정리 — 2026-12-09

Agent Skills 0.6.19 `code-simplification`을 적용했다. 최근 SFR-007 수정본을 대상으로 함수의 호출·테스트·오류 경로와 Git 이력을 확인했으며, 정밀 미디어·게시 복구·예산 처리를 보존하는 작은 변경만 반영했다. 작업 기준은 `5cc8a96e77d74addfeec7c2cb8a78c9cffa3ab62` 위의 미커밋 변경과 r3 리뷰 입력 88개다. 새 커밋은 없다.

## 변경한 내용

1. `recommendation_job.py`: `paused → partial → failed` 중첩 삼항을 명시적인 `if/elif/else`로 변경했다. `RESOURCE_BUSY` 우선순위와 `partial` 평가 순서, 이후 `update_state` 호출은 같다.
2. `recommendation_scan.py`: 읽는 곳이 없는 `span_index`와 `enumerate`를 제거했다. 구간 순서·캐시 키·근거·진단은 원래 `left, right`를 사용하므로 유지된다.
3. `recommendation_scan.py`: 스키마별 `scanRange/targetRange/candidateRange` 중첩 선택을 명시적인 분기로 변경했다. 입력 조회 순서와 기본 `None`, 반환 스키마·직렬화 순서를 보존했다.

최근 검증본과의 차이는 제품 2파일의 위 세 곳뿐이다. 기존 테스트를 수정하거나 삭제하지 않았다. 비교 patch·이전 원문·전후 88개 입력 지문은 프로젝트 루트 `.cache/sfr007-simplification-20261209/`에 보존한다.

## 유지한 함수와 구조

미디어·AI·Job 세 범위를 별도 검토했으나 안전하게 삭제할 미사용 함수는 발견하지 못했다. `_publication_recovery_pending`, `_configuration_supported`, `_settle_usage`, `_thinking_options`, `native_time`, `prepare_selected_audio`, `_video_pts_bounds`는 실제 호출과 책임이 있다.

`_save`는 immutable CAS의 다른 값을 거부하고 `_save_source`는 먼저 확정한 유효 원본 관측을 재사용한다. 두 함수를 합치면 충돌 의미가 흐려지므로 유지했다. Job의 취소·중단·실행권 상실 분기, Fraction·정수 PTS·legacy clock, 프로세스 회수·timeout·크기 guard도 유지했다. 중복처럼 보이는 모델 schema도 이름·상한·캐시 지문이 달라 통합하지 않았다.

## 로컬 검증

- 변경 1 후: 게시 복구·continuous Job·영구 중단 **310 passed**.
- 변경 2 후: scan·refinement·기존 P2·영구 중단 **129 passed / 1 skipped**.
- 변경 3 후: schema·scan·refinement·SDK·사고 토큰 **144 passed / 1 skipped**.
- before/current 동등성: 스키마 출력 JSON·예외·입력 조회 순서 **180조합**, 종료 상태·예외·평가 순서 **18조합** 동일. Python 83파일 AST 오류0.
- 독립 최종 `code-review-and-quality`: **Critical 0 / Required 0**. 집중428통과/1제외, 별도schema75조합 동일. `RESOURCE_BUSY` 조건 반전은 기존 행동 검사8개가 검출했고, 변이 프로세스 종료 후 새 프로세스의 정상8개를 재통과했다. 제품 파일은 변이하지 않았다.
- 최종 전체 로컬 회귀: **1,001 passed / 기존 POSIX 1 skipped / 258.10초 / exit0**. 기존 FFmpeg·FFprobe를 명시해 합성 AV·오디오 경계와 로컬 API를 포함했다. 제외 항목은 Windows에서 실행할 수 없는 `test_posix_timeout_stops_sigterm_ignoring_child_and_grandchild`이며 다른 플랫폼 검증으로 꾸미지 않는다.
- 단계별 묶음은 서로 중복되므로 고유 테스트 수로 더하지 않는다. 이 최종 전체 수치는 간소화 후 실제 재실행이며 이전 r2/r3 기록을 재사용한 수치가 아니다.

상세 증거: 프로젝트 루트 `.cache/sfr007-simplification-20261209/independent-review.md`, `final-full-local-python.log`, `equivalence-result.json`, `simplification.patch`, `before-manifest.json`, `after-manifest.json`, `final-source-check.json`. 이후 88개 입력은 간소화 후 동결본과 일치해야 하며 diff 검사로 공백 오류도 확인한다. 프런트엔드·TypeScript·배포 입력은 수정하지 않았으므로 UI 빌드·이미지 빌드는 재실행하지 않았다.

## 보류·보존

실제 Gemini·지정 경기 AI·인증 원격 웹 시험·이미지 빌드·클라우드 설정·커밋·푸시·main 병합·배포·기능 활성화는 수행하지 않는다. 사용자 원본·DB·클립·로그·기존 예산·롤백 자료를 보존한다. 기본 OFF 정책과 과거 v1 읽기·원본 타임코드·후보 ID·오류 동작도 유지한다. 로컬 고정 응답과 합성 AV 검증을 실제 경기 품질 수락으로 표시하지 않는다.
