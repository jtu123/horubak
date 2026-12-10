# SFR-014 자동 구도 계약 v1

기준: main `ee5bf40`, 구현 전용 `codex/sfr014-autocrop-20261211`. 인증된 보관 원본의 30~60초 단일 9:16 클립을 지원한다. 기존 클립은 자동 모드를 사용하지 않는다.

## 저장 및 조회

편집의 선택 필드 `autoCrop: {version: 1, jobId: UUID}`로 명시적으로 켠다. 자동 해제 시 이 필드만 제거하며 수동 cropX/cropY/scale은 유지한다. 자료·분할·다른 출력 비율과 합본의 자동 구도는 지원하지 않는다. 합본에 자동 구도 클립이 있으면 본문 생성 전에 422로 거부한다.

`POST /api/projects/:id/crop-plan`은 기존 로그인·CSRF·저장 ACK 규칙을 사용한다. 요청은 `workspaceVersion, clipId, sourceUploadId, sourceGeneration, edit, transcript`이다. `transcript`는 기존 출력 계약의 null 또는 작업/SHA 참조다. 서버 저장 편집·현재 원본·추적 작업을 확인하며 클라이언트 좌표나 필터 표현식은 받지 않는다. 응답은 `Cache-Control: no-store`, `{plan, fingerprint}`다.

계획 지문은 규칙 버전, 저장 ACK/클립 편집, 원본 업로드/세대/체크섬, 추적 작업/SHA, 검증한 불변 창 결과와 모든 저장 대상 선택을 포함한다. 선택은 해당 창에 트랙이 없더라도 보존하여 명시 대상이 사라진 동안 다른 추천 대상으로 바뀌지 않는다. 창을 읽는 동안 저장·원본·선택이 바뀌면 409다.

## 좌표·시간·정책

`plan = {version:1, sourceWidth, sourceHeight, startSeconds, endSeconds, fps:30, frames}`. 표시 원본의 정규화 좌표 `frame = {x,y,width,height,mode:'crop'|'full',reason?}`를 사용한다. 프레임 n의 원본 시각은 `startSeconds+n/30`, 총수는 정확한 십진 구간 길이×30의 올림이다. 소비자는 프레임 사이를 보간하지 않는다. 브라우저는 실제 표시 프레임의 requestVideoFrameCallback mediaTime으로 ceil((mediaTime-startSeconds)×30-1e-4) 인덱스를 선택하고 배열 범위로 제한한다. 표시 프레임의 마이크로초 반올림 오차를 허용하며 정확한 격자 시각 n/30은 n이다. 프레임 수 계산에는 이 허용 오차를 사용하지 않는다., 격자 사이 원본 프레임은 다음 계획 샘플을 사용한다. 이 규칙은 낮은 프레임률의 격자 밖 장면 컷이 다음 원본 프레임까지 늦게 적용되는 것을 막으며 구도 전환의 앞당김은 출력 1프레임 이내다. 해당 API가 없는 브라우저는 자동 구도를 켤 수 없다.

crop은 표시 원본 안에 들어가는 최대 짝수 픽셀 9:16 사각형이다. x/y도 짝수 픽셀 격자다. full은 항상 0,0,1,1이며 원본 전체를 검은 여백과 함께 비율을 유지해 보여 준다. FFmpeg 자동 회전 후 표시 차원으로 정규화하고 SAR=1로 맞춘다.

장면별 명시 선택을 우선하며 없으면 읽은 창의 가장 이른 유효 추천을 고정한다. 같은 장면·트랙에서 양쪽 관측 간격이 최대 1초일 때만 보간한다. 60초 조회 경계에 합성된 tail gap은 실제 컷으로 취급하지 않는다. 카메라는 대상이 작은 여유 안에 들어오는 동안 이전 중심을 유지한다. 관측 부족은 gap, 명시 대상 부재는 missing_subject, 대상 크기 초과는 unfittable 원본 전체 보기다. 미처리 창과 조회 오류는 계획 자체를 사용할 수 없는 별도 오류다.

## 출력과 한도

`/api/media/config`의 선택 필드 `autoCropVersion:1`을 확인한다. 부재 시 기존 출력은 유지하고 자동 출력만 비활성화한다. 단일 렌더 요청에 기대 `cropPlanFingerprint`를 보낸다. 서버가 계획을 다시 생성하여 비교하고, 출력 첫 바이트 전에 창/선택/저장을 재검사한다. 불일치는 기존 `RENDER_INPUT_CHANGED` 409다.

내부 Python 요청의 top-level `cropPlan`에는 서버가 계산한 숫자 배열만 포함한다. 원본/저장 구간/크기/프레임 수/격자를 검증하고 고정 이름 command 파일로 crop x/y 및 full fallback을 전환한다. 먼저 seek 직전의 표시 원본 프레임을 보존하고 원본 PTS에서 동일한 ceil 규칙으로 구도를 적용한 뒤 30fps로 복제한다. 원본 화면이 유지되는 저FPS·가변 프레임 구간에 카메라만 따로 움직이지 않는다. 자동 경로에서 음수 seek 전 구간의 오디오는 trim하고 출력 시각을 0으로 맞춘다. 자막은 구도와 프레임률 정규화 후 기존 경로로 합성한다.

상한: 짝수 내접 크롭의 각 변 최소 2픽셀(미달 시 조회에서 422), 원본 각 축 4096, 면적 4096×2160, 클립60초, 최대1800출력프레임, 인접 추적창3개/관측4320개, 계획JSON512KiB. 추가 command 파일은256KiB 이하다. 기존 단일 출력128MiB/처리120초/전체180초를 유지한다. 합본 기존256MiB 임시 한도는 단일 출력 한도로 설명하지 않는다. 취소·실패·완료 시 command 파일도 기존 RenderSession 디렉터리와 함께 정리한다.

## 참고

- [requestVideoFrameCallback의 표시 프레임 mediaTime](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)
- [FFmpeg crop 및 명령 필터](https://ffmpeg.org/ffmpeg-filters.html#crop), [sendcmd](https://ffmpeg.org/ffmpeg-filters.html#sendcmd_002c-asendcmd)
- [승인 계획](../tasks/sfr014-priority-4/plan.md)
