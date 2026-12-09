# SFR-008 리뷰 보완 및 구간 제어 검증 — 2026-12-10

## 범위와 기준

Agent Skills `/review`의 Optional 1건과 실행이 멈췄던 구간 제어 테스트 7건을 마무리한다. 기존 검토 HEAD는 `d7dd069b134d65dc45826b1a003847aeadf34720`이다. 후속 작업 시작 시 원격 kjh가 다른 담당의 MP4 변경을 포함한 `6c2aa10f3fc206e2480f734e2140af85650b626f`으로 진전해, clean 로컬 구현 브랜치를 해당 kjh로 fast-forward한 뒤 보완했다. 이 작업에서 main을 병합하거나 변경하지 않았다.

Agent Skills의 계획·체계적 디버깅·테스트·독립 코드 리뷰·간소화 절차와 설치된 Agency API Tester, Test Automation Engineer, Code Reviewer 프로필을 적용한다. Council quick 검토는 Ada/Feynman 두 live seat, 두 라운드, Feynman 가중치1.5로 계획 승인2.5/2.5였다. 네이티브 호스트의 같은 제공자/모델을 사용한 관점별 검토이며 다중 제공자 검토로 주장하지 않는다.

## 보완한 테스트

`ai-server/tests/test_recommendation_reference_context.py`에 25줄, parametrized test 하나를 추가했다. 실제 전달된 합성 영상·음성 AV가 바이트 증명과 원본/범위 검증을 통과하지만 정규 문맥 타일은 아닌지 먼저 확인한다. 그 ID를 context 역할에도 넣더라도 문맥 근거로 인정하지 않는지 검증한다. 기존 정상 사례인 정규 문맥 타일의 target 역할 공유는 그대로 유지한다.

현재 코드에서 영상·음성 두 경우 모두 통과한다. 격리 사본에서 `recommendation_temporal.py:155`의 `(row['start'], row['end']) in tiles` 조건만 제거하면 두 테스트가 모두 `DID NOT RAISE`로 실패하며, 정확한 바이트 원복 뒤 다시 통과한다. 일반 제품 요청에서 재현된 기능 결함을 고친 것이 아니라 방어 조건의 직접 회귀 검증을 추가한 것이다. 제품 실행 코드·기존 assertion·의존성은 변경하지 않았다.

## 미완료 7건의 원인과 완료 결과

기본 제한 실행 경계에서는 Windows asyncio 이벤트 루프의 내부 self-pipe 연결 생성이 다음 경로에서 대기한다.

`TestClient._portal_factory → start_blocking_portal → Runner._lazy_init → ProactorEventLoop → _make_self_pipe → socket._fallback_socketpair → accept`

제품 앱을 import하지 않는 최소 비동기 GET·동기 GET·잘못된 POST 입력도 각각 독립 프로세스에서 같은 위치로 멈췄다. 동일 코드·명령·Python·패키지와 동일 12초 상한을 사용한 일반 로컬 실행 경계에서는 각각 200·200·422 및 예상 본문을 받았다. 스택은 5초에 수집했다. 특정 내부 OS/보안 정책 이름까지 확인한 것은 아니며, 실행 경계에 따른 앱 진입 전 연결 생성 정지를 확인했다.

최신 kjh 기준 기존 구간 제어 7개는 **7 passed(1.85초)**, 관련 추천 제어를 합친 묶음은 **16 passed(1.38초)**다. 16개에 7개가 포함된다. 테스트·fixture 수정, 스킵, 기다리는 시간 증가, 이벤트 루프 정책 교체, HTTP 경로 우회는 필요하지 않았다.

검증한 서비스 계약은 잘못된 구간 4종의 422/저장 전 거부, 미지원 서버 2종의 503/작업 미생성, 지원 구간의 원본 길이·선택 범위·청크·설정 버전 유지다. 추가 제어 검증은 인증, 생성·취소·명시 재개, 큐와 실행 불명 상태를 포함한다. 실제 FastAPI HTTP 경로와 합성 MemoryStore를 사용하며 원격 저장소나 공급자 품질을 검증한 것은 아니다.

Python3.12.14, FastAPI0.165.0, Starlette1.10.0, AnyIO4.16.0, HTTPX0.28.1, pytest8.4.2에서 비교했다. 제품 모듈45개와 해당 제어 테스트·fixture의 바이트가 양 경계에서 같았다. 진단 중 다른 담당이 추가한 문맥 보완 테스트 변경은 별도 기록했으며 전체 파일이 항상 불변이었다고 주장하지 않는다.

## 검증 및 독립 검토

- 문맥 테스트16개 통과, 타일 조건 제거 변이에서 새2개 실패, 원복 후16개 통과.
- 관련 참조·관계6개 파일267개 통과. 새2개를10회 연속 실행해20번 모두 통과했고 실패 후 재시도 방식은 사용하지 않았다.
- 최신 kjh 기준 전체 AI 테스트 **1595 passed / 1 skipped(290.86초)**. 기존 Windows의 POSIX process-group/signals 테스트 제외1건이며 이번 미완료7건은 모두 포함해 통과했다. 명시적 로컬 FFmpeg/FFprobe 경로를 제공해 새 MP4 출력 테스트도 실행했고 외부 소켓 연결은 차단했다. 입력으로 복사한128개 소스/계약 파일은 실행 전후 동일했다.
- 비구현자의 독립5축 재리뷰 **Critical0 / Required0 / Optional0 / Nit0**. 자체격리 context16통과→동일단일조건제거2실패/14통과→정확원복16통과로 직접 확인했다.
- 간소화 검토는 **No-op**. 각 전제 검증을 줄이면 타일 조건을 직접 입증하는 힘이 약해지므로25줄을 유지했다. 간소화 검토자의 자체격리16개도 통과했다.
- 현재 변경은 테스트·검증 문서이므로 프런트엔드/백엔드 타입검사·빌드는 다시 실행하지 않았다. 전체 AI 실행과 독립 시험을 포함해 실제 공급자 호출0, 원격 앱 기능 시험0이다. 최종 문서 검토는 이 결과와 원시 로그를 별도로 대조한다.

제품 경로의 의도된 변경은 테스트 파일 하나다. 새로운 진단·변이·검증 자료는 작업공간 `.cache/sfr008-review-followup-20261210`에 별도로 보존했다. 이전 리뷰와 실제 T10 증거는 덮어쓰지 않았다. 새 Gemini 호출·원격 앱 기능 시험·서비스 실행·배포는 수행하지 않는다.

## 재현

검증 환경이 준비된 이 작업공간의 일반 PowerShell에서 사용한 테스트 명령은 다음과 같다. 제한된 실행 경계에서 동일한 초기화 중단이 재현되면 일반 로컬 실행 권한으로 실행하며 테스트나 제품 로직을 우회하지 않는다.

```powershell
$validationPython = (Resolve-Path '.cache/sfr013-implementation-20261127/ai-server/.venv-tracking/Scripts/python.exe').Path
$env:T10_RUNTIME_ENABLED = '0'
$env:PYTHONDONTWRITEBYTECODE = '1'
Push-Location '.cache/sfr008-implementation-20261204/ai-server'
try {
    & $validationPython -B -m pytest tests/test_recommendation_range_control.py tests/test_recommendation_control.py tests/test_recommendation_reference_context.py -q -p no:cacheprovider
} finally {
    Pop-Location
}
```

## 보존과 전달 제한

기존 phase가 선언한 역사 자료2044개와 phase 원문, 금융25개 및 SDK 감사 파일을 바이트/해시로 확인한다. 이 작업의 최신 kjh 기준 제품 Python45모듈은 변경하지 않고 인계 문서는 기존 전체 prefix를 보존해 추가한다. 이전 T10 실제 수락과 추가57초 선방 미탐지·모든 장르 품질 미인증의 경계는 유지한다.

재리뷰·간소화·최종 검증 통과 후 해당 테스트와 문서 변경만 일반 push로 **원격 kjh에만** 전달한다. main은 조회만 하며 main 커밋·병합·push, Pages/Worker/Cloud Run 서비스·Job·설정 변경과 배포 명령은 없다. `[CF-Pages-Skip] [skip ci]`는 실행 예방 표식이며 외부 배포 시스템의 상태를 모두 조회했다는 증거로 사용하지 않는다.
