# OpusClip 화면 구조 참조 기록

확인일: 2026-12-04. 로그인 앱은 인증 화면으로 이동해 직접 내부 화면을 확인하지 못했다. 아래는 공식 도움말의 실제 이미지·애니메이션 프레임과 공식 4.0 변경 안내를 구분해 작성한 구현 기준이다. **최신 로그인 앱과의 픽셀 일치 검증을 의미하지 않는다.**

## 참조의 버전과 한계

- [4.0 변경 안내](https://help.opus.pro/docs/article/what-changed-in-opusclip-4-0): Submit의 Recipe 우선 구성, Recipe 안의 Clipping 설정, 개별 자동 편집 토글, Brand Kit 명칭을 확인했다.
- [Recipes](https://help.opus.pro/docs/article/how-to-use-recipes): 입력 → 설정 → Summary → Create와 설정 보존·생성 제한 안내를 확인했다. 이 페이지에 근거하지 않는 홈의 정확한 크기는 확정하지 않았다.
- [4.0 공식 발표](https://www.opus.pro/blog/opusclip-4-0)의 두 animated WebP를 실제 프레임으로 확인했다. 업로드 상단의 Clip long video / Auto-edit footage 탭, 설정 행의 토글, 스타일 썸네일 선택, 이름 입력 후 Recipe 저장 모달을 볼 수 있다. 영상용 확대·연출된 단편이므로 앱 전체 치수 기준으로 사용하지 않는다.
- 캘린더 도움말의 홈/달력/예약 모달 이미지에는 **2025년 날짜가 찍혀 있다.** Classic 계열의 공간 배치 근거이며 최신 4.0 화면이라고 주장하지 않는다.
- `share-project-my-projects.png`는 파일명과 달리 **클립 결과의 목록 보기**이다. 프로젝트 목록 전체 화면의 근거로 쓰지 않는다.
- `asset-library.png`는 글로벌 보관함 전체가 아니라 **편집기의 Media 패널 크롭**, `team.png`는 팀 관리 전체가 아니라 **계정 드롭다운**이다.

## 구현에 사용할 공간 배치

Before는 참조 이미지에서 실제로 관찰한 구조이며, 현재 호루박에 해당 기능이 없다는 뜻이 아니다. After의 CSS 수치는 구현 제안값이고 원격 앱에서 측정한 값이 아니다.

| Before · 참조에서 관찰 | After · 호루박 구현 기준 | Why · 근거/주의 |
| --- | --- | --- |
| Brand Kit 3024×1718 이미지에서 좌측 약119px의 아이콘 전용 레일, 상단 한 줄 작업바 | 약60~64 CSS px 공통 레일. 본문은 레일을 제외한 전체 영역. 제목·상황 액션은 상단에 고정 | 고해상도 캡처의 약2배 스케일로 해석한 제안. 큰 고정 폭 텍스트 사이드바와 통계 카드 헤더를 쓰지 않음 |
| 4.0 공식 발표의 입력 상단에 Clip long video / Auto-edit footage 탭 | 홈 중앙의 입력 프레임 안에 작업 유형 탭, URL 입력·파일 업로드. 그 아래 Recipe와 최근 프로젝트 | 전체 홈의 정확한 4.0 치수는 미확인. 홈의 거대 배경 워드마크는 Classic 참고 이미지에만 있으므로 필수로 복제하지 않음 |
| Recipe 설정의 기능별 행, 우측 켜기/끄기 토글, 기능별 스타일 썸네일 | 기능 그룹을 접기/펼치기. 선택 설정과 생성 버튼은 Summary 영역에 모음 | 4.0 공식 안내·Recipes·공식 발표 프레임 |
| 결과 Grid 크롭(1280×678)은 다섯 열. 상단 결과 개수와 우측 Select/Filter/정렬/다운로드. 카드 아래 점수·작은 액션 | 썸네일 중심 반응형 그리드, 1440px 기준4~5열. 선택 모드에서만 일괄 작업바. 원본 근거와 실제 상태 표시 | [Bulk Download](https://help.opus.pro/docs/article/bulk-download). 점수의 존재를 UI에 옮기더라도 가짜 바이럴 수치는 만들지 않음 |
| 결과 List 예시는 좌측 반응/점수 → 세로 프리뷰 → 장면 분석/전사 → 우측 수직 액션 | Grid/List 전환. List에서는 영상·근거·편집/출력 액션을 하나의 행 안에서 비교 | [프로젝트 공유](https://help.opus.pro/docs/article/share-project)의 공식 이미지. 이 구성을 편집기 자체로 혼동하지 않음 |
| 편집기 GIF 1930×1074 프레임: 중앙 세로 캔버스, 우측 약276px Media 패널, 상단 좌측 프레임 도구, 상단 우측 Save/Export, 하단 재생/시간 룰러 | 영상 캔버스를 중심에 고정. 재생/타임라인 아래, Media·Captions 등 도구는 우측 패널. 전사는 독립 탐색 모드/패널로 연결 | [배경 편집](https://help.opus.pro/docs/article/editor-background-controls). 좌측 전사+우측 속성의 정확한 최신 전체 배치는 이 이미지로 확정할 수 없음 |
| 전사 GIF는 문장 흐름 그대로 표시하고 처음/끝 Add a section. 단어 선택 시 근처 Apply/Cancel 툴바 | 시간 정보를 연결한 전사 텍스트. 선택한 구간 가까이에 편집 액션. 앞뒤 맥락 추가는 전사 상하단에서 진입 | [자막 편집](https://help.opus.pro/docs/article/change-captions). 플레이어와 전사의 선택·시간 연결은 기능 검증이 별도 필요 |
| Brand Kit: 넓은 좌측 설정 카드열, 우측 고정 9:16 프리뷰와 그 위 9:16/16:9/1:1/4:5 pill. 상단 저장/복제저장/undo/redo | 설정/프리뷰 2열, 좌측 약55~60%·우측 약30~35% 공간. 화면비 변경이 동일 프리뷰에 반영 | [Brand Kit](https://help.opus.pro/docs/article/how-to-use-brand-kit). 원본 이미지에서 프리뷰 폭약670px, 좌측 카드폭약1280px; 약2배 캡처 |
| Media 패널: 상단 제목 → 드래그 업로드 → All/Images/Videos/Audio 탭 → 썸네일 목록 | 보관함도 같은 콘텐츠 유형 필터와 썸네일 문법으로 통일. 편집 중에는 우측에서 열기 | [사용자 미디어](https://help.opus.pro/docs/article/upload-media). 글로벌 보관함의 정확한 화면을 본 것은 아님 |
| Calendar 참고: 제목/예약/파일업로드 왼쪽, 시간대 오른쪽. 월 이동은 달력 위 가운데, 7열 그리드, 날짜 셀 안 게시 상태 카드 | 월간 그리드와 선택 날짜의 작업. 상태·시간대·게시대상 표시. 미연결 게시 기능은 실제 성공처럼 보이지 않게 함 | [Bulk Scheduler](https://help.opus.pro/docs/article/bulk-scheduler). 2025년 이미지로 구조만 참조 |
| Schedule Post 모달: 좌측 계정 선택, 중앙 클립 순서/게시문, 우측 세로 썸네일, 하단 우측 Select time/Schedule | 계정 → 대상 클립 → 시간/시간대 → 확인 액션 순서. 상단 닫기, 본문 스크롤, 하단 액션 고정 | 같은 공식 Bulk Scheduler 자료. 실제 게시 연동은 별도 작업 |
| 팀 참고는 계정 드롭다운의 계정/팀 만들기/언어/로그아웃 그룹 | 워크스페이스 전환은 레일 상단 계정 팝오버. 상세 팀/권한 화면은 기존 기능 계약에 맞춤 | [Team Management](https://help.opus.pro/docs/article/6219255-team-management). 전체 회원·권한 테이블의 정확한 Opus 배치는 미확인 |

## 표면·타이포·모션

관찰된 화면은 검정/짙은 중성 회색 캔버스, 조금 밝은 설정 패널, 얇은 경계선, 흰색 주 액션을 사용한다. 초록은 점수·선택 상태·영상 자막 등에 제한적으로 보인다. 큰 그라데이션 장식 대신 실제 영상과 설정을 주 시각 재료로 둔다. 정확한 글꼴 이름은 확인하지 않았다.

Emil 기준으로 키보드 탐색은 즉시 응답하고, 드롭다운은 트리거 기준으로 짧게 전환하며, 버튼 누름 피드백과 focus-visible을 유지한다. Taste는 실제 영상·명확한 주 액션·하나의 표면/간격 체계 검토에 적용한다. 제품 편집기에 마케팅 페이지의 ‘한 화면 한 섹션’ 규칙을 강제로 적용하지 않는다.

## 실제로 열어 본 이미지

공식 문서 링크에서 얻은 자산 URL을 사용했다. MintCDN 변환 쿼리는 서명 오류가 있어 같은 원본 경로의 변환 쿼리만 제거했다. 원본은 변경하지 않았다. 애니메이션은 중간 프레임과 연락 시트로 확인했다.

개인 검증 아티팩트 폴더: `C:/Users/권준한/.codex/visualizations/2026/10/22/01a163e6-39ac-7751-93ed-e8267f575a48/outputs/opus-reference-20261204/`

- `brand-kit-overview.png` —3024×1718
- `results-select.png` —1280×678
- `editor-background.gif` —1930×1074,495프레임; `editor-mid.png`
- `captions-editor.gif` —1064×1060,230프레임; `captions-editor-mid.png`
- `asset-library.png` —844×700
- `projects.png` —1024×466, 결과 List 크롭
- `scheduler.png` —2476×1304, 결과 List의 게시 액션 크롭
- `schedule-modal.png`, `calendar-nav.png`, `calendar.png` —Classic 구조 참고
- `team.png` —646×1022, 계정 메뉴 크롭
- `auto-edit-4.webp`, `recipe-4.webp` 및 각각 `-sheet.jpg` —4.0 공식 발표의 연출 프레임
