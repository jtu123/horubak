# EXT-002 Pages 단독 배포 준비 · 2026-12-04

정적 파일·저장된 배포 기록을 읽어 작성한 실행 준비 문서다. 이 문서를 작성한 하위 작업은 원격 조회, 빌드, Git 변경, 인증 변경 또는 배포를 실행하지 않았다. 부모 작업은 이후 사용자가 제안한 feat 커밋 제목·본문, EXT-002만의 `main` 통합·배포를 승인했다고 전달했다. 별도 SFR-008은 제외한다. 실행 권한과 현재 운영 상태는 부모 작업이 대조하며, 이 문서 자체는 승인이나 새 원격 상태 확인을 대신하지 않는다.

## 대상과 보존 기준

| 항목 | 저장된 사실 / 실행 시 조건 |
|---|---|
| 기준 소스 | `d24b8d82149ff8ca42ef9ebe1b15f946a4bc531d` |
| EXT-002 작업 | `.cache/ext002-implementation-20261204`, 현재 미커밋 |
| 운영 Pages | `horubak`, `https://horubak.pages.dev` |
| Cloudflare 계정 | `2eb0b2e89370b1d4f23f4f98fbee4ce6` |
| Pages 운영 브랜치 | **`horubak/cloudflare-demo`**. Git의 `main` 이름으로 Pages를 업로드하지 않는다. |
| 마지막 저장된 운영 Pages | `000d4940-92d6-4f8b-849c-99c361aec3ab`, source `d24b8d8`, 저장 시각 `2026-12-04T02:26:12.6902200Z` |
| 인증 Worker | `horubak-auth-test`, `faaadfed-1606-4367-9618-f8e0ebb8ce7c`에 트래픽 100% 유지 |
| Pages 함수 | `frontend/functions/api/[[path]].ts`, `HORUBAK_AUTH` 서비스 바인딩을 통해 동일 요청을 Worker로 전달 |
| 함수 라우트 | `frontend/public/_routes.json`: `include=["/api/*"]`, `exclude=[]` |
| Cloud Run | `horubak-analysis-range-d24b8d8`, 기존 이미지·트래픽 유지 |
| 추적 Job | `horubak-full-tracking`, 기존 이미지·설정 유지, 실행하지 않음 |
| 범위 기능 | 서비스와 Job의 `RECOMMENDATION_ANALYSIS_RANGE_ENABLED=false` 유지 |
| Secret / DB / 데이터 | Secret, AUTH_STORE, DB 스키마·내용, 원본·클립·기존 작업·결과를 변경하거나 삭제하지 않음 |

EXT-002의 제품 변경은 저장 클립 검색·순서 이동, 기존 저장 모델 연결과 Modal 포커스 복원이다. 배포 허용 목록과 최종 소스 커밋은 별도 범위 감사 결과로 확정한다. `kjh`의 SFR-008 변경 전체를 통합하거나 빌드하지 않는다. backend의 추가 항목은 로컬 저장 계약 테스트이며 Worker 배포 대상이 아니다.

현재 읽은 로컬 `.cache/horubak-production-deploy.lock`는 존재하지 않았다. 이 사실로 나중의 배포 잠금을 대신할 수 없다. 다른 작업자의 배포 상태를 재확인하고 동일 잠금 경로를 `CreateNew`로 확보한 뒤 진행한다. 잠금이 있으면 소유자를 확인하며, 다른 작업의 잠금을 삭제하거나 덮어쓰지 않는다.

## 빌드와 Pages 설정의 차이

운영의 마지막 검증된 업로드는 **로컬 `VITE_AUTH_MODE=server` 빌드 + 직접 업로드**였다. `frontend/src/services/api.ts`는 값이 `demo`일 때만 브라우저 저장 모드를 사용한다. `frontend/.env.example`도 `server`와 `VITE_AUTH_TEST=false`를 설명한다.

보존된 Pages 설정에는 `[vars].VITE_AUTH_MODE="demo"`가 남아 있다. 직접 업로드한 Vite 산출물에는 로컬 빌드 시 값이 이미 포함되므로, 해당 Pages 설정을 바꾸지 않고도 server 모드 파일을 배포한 기존 경로를 재사용한다. **기본 `pnpm build` 또는 작업자의 기존 demo 산출물을 업로드하지 않는다.**

저장된 Pages config의 `pages_build_output_dir="dist"`, production compatibility date `2026-11-10`, 서비스 `HORUBAK_AUTH → horubak-auth-test`, placement `off`를 유지한다. Wrangler `pages download config`는 `[env.production.placement]`를 빈 표로 내보내 같은 CLI가 거부할 수 있다. 기존과 정확히 같은 빈 표일 때만 업로드용 사본에 `mode="off"`를 넣는다. 서비스·vars·compatibility 설정을 새 기본값으로 대체하지 않는다. config 전후 비교도 이 표현 차이와 생성 시각 주석만 정규화한다.

저장된 config만으로는 원격 `build_command`·`root_dir`, preview 자동 배포 규칙을 알 수 없다. 부모 작업의 최신 공식 `pages project list` 조회는 `Git Provider=Yes`였다. `pages deployment list` 저장 기록은 운영 브랜치만 증명한다. **kjh와 main push 전에도** 승인된 현재 메타데이터 조회로 어떤 push가 별도 빌드를 유발하는지 먼저 판단해야 한다. EXT-002에서 원격 빌드 설정을 변경하지 않는다.

## 실행 전 게이트

1. 부모 작업이 전달한 커밋 제목·본문 승인과 EXT-002만의 최신 Git/배포 권한을 실행 시 기록한다. 이 준비 하위 작업은 Git·클라우드 쓰기를 수행하지 않는다.
2. 독립 `code-review-and-quality`에서 Critical/Required 0, `code-simplification`, 로컬 재검증 근거를 최종 소스와 연결한다. 기존 기록은 프런트엔드 210개, 로컬 API·인증 16개, 타입·빌드 통과이며 최신 소스가 같아야 재사용할 수 있다.
3. `kjh`를 통째로 병합하지 않고 승인된 EXT-002 파일과 종속성만 통합한다. 최종 main 커밋·Git tree·제품 변경 목록을 고정한다. 공유 Modal 변경과 SFR-007/008 기존 코드를 보존한다.
4. kjh/main push가 확인된 Pages Git 연결을 통해 별도 배포를 시작하는지 먼저 확인한다. 동시 배포가 없고 예상 Pages·Worker·Cloud Run 상태일 때만 진행한다.
5. 아래 조회로 새 직전 Pages ID를 확정하고 rollback 목표로 기록한다. 마지막 저장된 `000d4940…`는 예상값일 뿐, 다른 정상 배포가 진행됐다면 임의로 그 배포를 덮어쓰거나 복구하지 않는다.
6. 배포 직전·직후의 Worker 버전, Cloud Run revision/image/traffic 및 Job generation/image/range flag를 비교할 준비를 한다. 값이 다르면 원인을 판단하기 전 출시 완료로 보고하지 않는다.

## 현재 상태 조회 명령 — 작성 중에는 미실행

아래는 승인된 실행 시 사용할 명령이다. 이미 설정된 Wrangler/Google Cloud CLI 인증만 사용한다. 자격 증명 파일, 브라우저 세션, Secret 값 또는 전체 환경을 읽거나 출력하지 않는다. 현재 CLI가 정상 인증되지 않으면 요구되는 공식 인증 절차에서 멈춘다.

```powershell
$extWrangler = 'C:/Users/권준한/AppData/Local/pnpm-cache/dlx/9ee9897d958ee586a91e194c5dc19737/pkg/node_modules/wrangler/bin/wrangler.js'
$env:CLOUDFLARE_ACCOUNT_ID = '2eb0b2e89370b1d4f23f4f98fbee4ce6'
$env:WRANGLER_SEND_METRICS = 'false'
$env:WRANGLER_LOG = 'warn'

& node $extWrangler pages project list --json
& node $extWrangler pages deployment list --project-name horubak --json
& node $extWrangler deployments status --name horubak-auth-test --json
```

각 명령의 종료 코드를 확인한다. project list는 Git Provider 여부를 보여 주지만 production branch·빌드 규칙 전체를 보여 주지 않는다. 배포 목록은 `Environment=Production`의 ID·Branch·Source를 추려 기록하고, Worker 상태는 버전 1개·100%인지 확인한다. 프로젝트의 `canonical_deployment.id`와 source/build 설정은 다음 공식 GET 경로의 **필요한 필드만** 확인한다.

```text
GET https://api.cloudflare.com/client/v4/accounts/2eb0b2e89370b1d4f23f4f98fbee4ce6/pages/projects/horubak

기록 필드: result.name, result.production_branch,
result.canonical_deployment.id,
result.build_config.build_command, result.build_config.root_dir,
result.build_config.destination_dir,
result.source.type,
result.source.config.production_branch,
result.source.config.production_deployments_enabled,
result.source.config.preview_deployment_setting,
result.source.config.preview_branch_includes,
result.source.config.preview_branch_excludes
```

이미 승인된 프로세스 API 인증이 없으면 Wrangler 저장 토큰을 추출하지 않는다. 기존 인증된 Cloudflare 대시보드의 프로젝트 설정에서 같은 항목을 확인한다. source가 없는 프로젝트는 Git 설정 필드가 없을 수 있으며 그 사실을 기록한다. API 전체 응답은 vars 등의 설정을 포함하므로 로그·채팅에 덤프하지 않는다.

설정 사본은 release 전용 빈 디렉터리에 내려받는다. config 다운로드는 원격 읽기이며 로컬 파일만 만든다. `--force`를 원본 작업 폴더에서 실행하지 않는다. debug 로그는 사용하지 않는다.

```powershell
# $extConfigBefore는 새 release 폴더 내부의 빈 config-before 절대 경로
& node $extWrangler pages download config horubak --cwd $extConfigBefore --force
```

Cloud Run은 기존 로컬 wrapper로 다음 조회만 수행할 수 있다. 아래 format은 필요한 필드를 반환하며 Secret env 값은 제외한다. 서비스·Job env 전체를 출력하지 않는다.

```powershell
$extGcloud = '.cache/sfr013-release-20261127/gcloud/Invoke-Gcloud.ps1'
& pwsh -NoProfile -File $extGcloud run services describe horubak-analysis --project project-a778c6bf-6bf0-47d2-b9a --region asia-northeast3 '--format=json(status.latestReadyRevisionName,status.traffic,spec.template.spec.containers.image)'
& pwsh -NoProfile -File $extGcloud run jobs describe horubak-full-tracking --project project-a778c6bf-6bf0-47d2-b9a --region asia-northeast3 '--format=json(metadata.generation,spec.template.spec.template.spec.containers.image)'
```

range flag는 CLI 응답을 메모리에서 처리하고 `name=RECOMMENDATION_ANALYSIS_RANGE_ENABLED`의 `value`만 선택해 비교한다. 전체 env를 저장·표시하지 않는다. 위 예제는 revision/image/traffic/generation 선택 표시이며 range flag 검사를 완료했다는 뜻이 아니다.

## 산출물 고정과 업로드 순서 — 미실행

1. 승인된 최종 커밋을 가진 깨끗한 release 소스를 사용한다. 작업 중인 `kjh` 전체나 이전 dist를 사용하지 않는다. `git rev-parse HEAD`, `git status --porcelain`, 허용 파일의 diff/tree를 대조한다. 무관한 제품 변경이 포함되면 패키지를 만들지 않는다.
2. 기존 lockfile의 의존성으로 타입·테스트·빌드를 실행한다. `frontend/package.json`에는 별도 lint 스크립트가 없으므로 존재하지 않는 lint를 통과 처리하지 않는다. 불필요한 의존성 갱신은 하지 않는다.
3. `VITE_AUTH_MODE=server`, `VITE_AUTH_TEST=false`를 빌드 프로세스에 명시하고 종료 후 원래 프로세스 값을 복원한다. 개인 `.env*` 내용은 읽지 않는다. 새 깨끗한 소스에 예상하지 않은 env 파일이 있으면 출처를 확인한다.

```powershell
# $extSource는 최종 리뷰 대상 커밋과 일치하는 깨끗한 소스
Push-Location (Join-Path $extSource 'frontend')
$extOldAuthMode = $env:VITE_AUTH_MODE
$extOldAuthTest = $env:VITE_AUTH_TEST
try {
    $env:VITE_AUTH_MODE = 'server'
    $env:VITE_AUTH_TEST = 'false'
    & pnpm exec vitest run --globals --reporter=dot
    if ($LASTEXITCODE -ne 0) { throw 'Frontend tests failed' }
    & pnpm build
    if ($LASTEXITCODE -ne 0) { throw 'Server-mode frontend build failed' }
} finally {
    if ($null -eq $extOldAuthMode) { Remove-Item Env:VITE_AUTH_MODE -ErrorAction SilentlyContinue }
    else { $env:VITE_AUTH_MODE = $extOldAuthMode }
    if ($null -eq $extOldAuthTest) { Remove-Item Env:VITE_AUTH_TEST -ErrorAction SilentlyContinue }
    else { $env:VITE_AUTH_TEST = $extOldAuthTest }
    Pop-Location
}
```

4. 새 `pages-package`에 **dist, 같은 커밋의 functions, 저장한 설정의 업로드용 사본**을 복사한다. 기존 디렉터리를 겹쳐 복사해 오래된 asset이 남게 하지 않는다. Worker 설정·AI 소스·디버그 자료·인증 파일은 포함하지 않는다. `dist/_routes.json`, `functions/api/[[path]].ts`가 승인된 소스와 같은지 확인한다.
5. `sourceCommit`, Git tree, 허용 제품 파일 hash, `frontendBuildMode=server`, 전체 패키지 파일의 상대 경로·bytes·SHA-256을 manifest에 기록한다. 이후 업로드 전 전수 재대조한다. `--commit-dirty=false`는 메타데이터 지정이며 이 검사를 대신하지 않는다.
6. 패키지를 cwd로 두고 기존 CLI로 Pages Functions를 로컬 컴파일한다. 앞서 설명한 빈 placement 이외의 설정 변경이 필요하면 멈추고 재리뷰한다.

```powershell
Push-Location $extPagesPackage
try {
    & node $extWrangler pages functions build functions --outdir $extFunctionsCheck --compatibility-date 2026-11-10
    if ($LASTEXITCODE -ne 0) { throw 'Pages Functions local build failed' }
} finally { Pop-Location }
```

7. 잠금을 확보하고 승인 대상 source/tree, 패키지 hash, 직전 Pages/Worker/runtime을 재대조한다. 롤백 목표는 이 시점의 **canonical production Pages ID**로 정한다.
8. 권한과 위 게이트를 충족한 뒤 아래 Pages 단독 직접 업로드만 실행한다. `$extFinalCommit`에는 실제 승인된 최종 소스 커밋, message에도 승인된 내용을 사용한다. Worker·Cloud Run·Job 배포나 설정 쓰기 명령은 실행하지 않는다.

```powershell
Push-Location $extPagesPackage
try {
    & node $extWrangler pages deploy dist --project-name horubak --branch horubak/cloudflare-demo --commit-hash $extFinalCommit --commit-message $extApprovedMessage --commit-dirty=false
    if ($LASTEXITCODE -ne 0) { throw 'Pages deployment failed; inspect canonical state before retry' }
} finally { Pop-Location }
```

## 공개 확인·감시와 Pages 단독 복구

업로드 성공 표준 출력만으로 완료 처리하지 않는다. canonical production ID가 새 ID, branch가 `horubak/cloudflare-demo`, source가 최종 커밋과 일치하고 이전 ID가 계속 존재하는지 확인한다. 새 config를 별도 디렉터리로 내려받아 앞서 정한 정규화 외에 설정 차이가 없는지도 확인한다.

승인된 공개 확인에서는 canonical origin과 새 고정 deployment origin의 `index.html`, 참조하는 모든 entry JS/CSS를 no-cache로 조회해 HTTP status와 byte SHA-256을 manifest에 대조한다. bundle 개수를 고정하지 않고 HTML이 참조한 파일을 확인한다. `/api/health`의 200과 기대하는 비기밀 health 항목을 확인한다. Worker와 서비스/Job의 선택 메타데이터는 before/after가 일치하고 range OFF여야 한다. 인증된 EXT-002 실조작 확인은 별도 허용된 범위에서 수행하고 로컬 데모·로컬 API·운영에서 관찰한 결과를 구분해 기록한다. 모델 추천 작업은 시작하지 않는다.

공개 HTML/asset 불일치, health 실패, 서비스 바인딩 유실, server 모드 불일치, 검색/저장 회귀가 발견되면 출시 완료로 기록하지 않고 재리뷰부터 다시 진행한다. 공개 후 기존 로그·감시에서 오류 증가 여부를 확인한다. 이번 준비에서는 새 감시 서비스나 경보를 만들지 않았으며 운영 감시의 활성 상태도 확인하지 않았다.

복구는 **이번 직전 Pages만** 대상으로 한다. Worker·Cloud Run·Job·DB를 되돌릴 필요는 없다. `scripts/deployment/rollback-demo.ps1`, `rollback-latest-demo.ps1`은 11월 고정 ID와 Worker 복구 단계를 포함하므로 이번 출시에 실행하지 않는다. 과거 `main-site-refresh-20261204/rollback.json`의 `ce8722ce…`도 이번 직전 값은 아니다.

```text
POST https://api.cloudflare.com/client/v4/accounts/2eb0b2e89370b1d4f23f4f98fbee4ce6/pages/projects/horubak/deployments/<EXT002-직전-production-ID>/rollback
```

실행 전 canonical ID가 이번 새 ID 또는 이미 복구한 목표 ID인지 GET으로 확인한다. 다르면 다른 출시를 덮어쓰지 않는다. 기존 승인된 API 인증이 없으면 Cloudflare 대시보드의 해당 production deployment에서 `Rollback to this deployment`를 사용한다. Wrangler `4.160.1`에는 Pages rollback 하위 명령이 없다. `success=true`, 결과 ID와 canonical ID 일치를 확인하고 복구 후 공개 asset/health 및 Worker/runtime 불변을 다시 확인한다. 성공 여부를 모르는 상태로 자동 재시도하지 않는다. API 전체 응답이나 token을 로그에 남기지 않는다.

배포 명령이 오류 종료돼도 실제 새 production이 생성됐을 수 있으므로 상태를 먼저 확인한다. 잠금은 자신의 owner가 확인되고 성공 또는 복구 결과를 기록한 경우에만 해제한다. 실패하면 남은 상태와 다음 처리를 인계한다. 기존 파일이나 사용자 데이터를 삭제하지 않는다.

## 기록할 근거

- 승인 근거, 최종 source commit/tree, 범위 감사, 리뷰·간소화·테스트/build 결과.
- manifest와 그 SHA-256, server build mode, dist/functions/routes hash.
- Pages before/after canonical ID, production branch, source, 고정 URL, 설정 비교 결과.
- Worker before/after version/percentage, service revision/image/traffic, Job generation/image, range OFF.
- 공개 asset status/hash, health, 관찰한 EXT-002 흐름과 실행 환경. 미실행은 미실행으로 기록한다.
- rollback 목표, 복구 필요 여부와 결과, 감시 확인 범위, 잠금 상태.

정적 감사 근거: `.cache/sfr007-range-release-20261204/redeploy-main-site.ps1`, `prepare-package.ps1`, `resume-pages.ps1`, `package-manifest.json`, `pages-package/wrangler.toml`, `main-site-refresh-20261204/{result.json,pages-after.json,rollback.json,config-before/wrangler.toml,config-after/wrangler.toml}`, frontend package/API/functions/routes, 로컬 Wrangler `4.160.1` 소스. 인증 정보 저장 파일이나 Secret 값은 읽지 않았다.

문서 검증: 별도 Code Reviewer 하위 작업이 위 근거와 대조해 **Critical 0 / Required 0**으로 판정했다. PowerShell 코드 블록 6개는 Parser로만 검사해 구문 오류 0개였다. 명령은 실행하지 않았으며 제품 코드나 배포 결과 검증으로 해석하지 않는다. `git diff --check`도 통과했다.
