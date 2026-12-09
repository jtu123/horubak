# 연결 계약 v1

## 보관

`GET /api/health`의 기존 sourceUploads(Node multipart)는 유지한다. `resumableSourceUploads: true`는 기존 fullTrackingConfigured와 같은 저장 서버 연결 조건일 때만 추가한다. 프런트는 이 신호를 우선해 프로젝트 저장 응답을 기다린 뒤 fullTrackingApi의 source/init/uploadResumable/complete/source 조회를 사용한다. jobs.create는 호출하지 않는다.

## 출력 capability

- public `GET /api/media/config`: 인증 후 private config를 읽어 엄격 검증한다. node local mountSources 구성에서는 local config를 제공하며 cloud route와 중복 등록하지 않는다.
- private `GET /api/media/config`: `{protocol:"mp4-v1", enabled:true, mode:"cloud", maxClipSeconds:60, maxOutputBytes:134217728, processingTimeoutSeconds:120, totalTimeoutSeconds:180, layouts:["full","speaker"]}`.
- 구버전 응답·503·protocol 불일치는 출력 미연결 상태다. 기존 VITE_MP4_RENDER_ENABLED가 정확히 true여야 프런트 출력이 가능하며 config도 실제 활성 상태여야 한다. 이번에는 운영 설정을 바꾸지 않는다.

## 렌더 요청

public POST `/api/projects/:id/render` cloud mode:

```
{clipId, sourceUploadId, sourceGeneration, edit: savedClipEditSnapshot,
 subtitleSrt?: "validated clip-relative SRT"}
```

인증·CSRF·owner 확인, DB saved clip의 edit와 요청 snapshot을 미리보기 전용 showSafeArea를 제외하고 정규화 대조한다. draft 구간을 그대로 출력하지 않는다. 현재 sourceRevision의 tracking_source_uploads 완료 FullSource만 쓰고 uploadId/generation을 요청과 대조한다. recommendationRef가 지정한 원본 버전도 일치해야 한다. 임의 ownerId·source URL·objectKey·출력 경로는 요청에서 받지 않는다. 자막SRT는 크기/형식/0~클립길이 범위를 검사하고 subtitleVisible=false면 전사가 필요 없다. 자막ON이지만 저장전사가 없으면 저장한 수동 문구를 클립 전체 길이의 literal SRT로 구성한다(필요하면 public이 직접 구성). 실제 전사의 timed SRT는 프런트가 같은 원본/클립의 기존 export helper로 구성해 전달한다. 둘 모두 사용자 소유의 자막 내용 입력이며 FFmpeg 인자/파일 경로로 해석하지 않는다.

private POST `/api/media/render`:

```
{ownerId, projectId, clipId, source: FullSource,
 edit: {startSeconds,endSeconds,aspectRatio,layout,cropX,cropY,scale,
        subtitleVisible,subtitleSrt,subtitleSize,subtitleColor,subtitleBold,
        subtitlePosition,subtitleHighlightKeywords}}
```

private은 Source의 objectKey가 owner/project/uploadId로 계산한 canonical source_key와 일치하는지 검사한다. 현재지정세션의 immutable generation reader만 사용한다. clip30~60초(기존 UI 범위), 4GiB·10시간·4K 원본, 출력4비율·full/speaker·기본스타일만 지원한다. cropX/cropY=50,scale=1, highlight없음 조건. 자막OFF는 supplied SRT를 무시한다. 모든 인자는 allowlist로 서버에서 생성한다.

응답: video/mp4 stream, `X-Horubak-Render-Protocol: mp4-v1`, `X-Horubak-Render-Bytes: 실제출력바이트`, no-store, 안전한 attachment filename. Content-Length와 원본 경로/토큰은 내보내지 않는다. public은 header와바이트상한 확인 후 첫byte전에 clip/source를 다시 검사하고 reader→res.write/drain으로 전달한다. 스트림 전체 바이트가 선언값과 다르면 실패 연결종료로 처리한다.

Python/API 전체 deadline180초, FFmpeg는 min(120초,남은deadline), 동시1개, 출력128MiB. private/public disconnect·timeout에서 프로세스 tree·reader·loopback·temp·slot을회수한다. cap으로중간종료된영상은 길이/probe검증을통과할수없다. publicrate제한·타계정거부·원본/편집교체경합을회귀검증한다.

Node local mode는 기존 raw render body 계약을 유지하고 프런트는 mode에 따라 기존payload를 쓴다. 기존 source upload 기능은 그대로다. 숨김상위폴더 다운로드오류만 fixed relative output.mp4+private temporary root로 수정한다.

Python 오류 code(고정메시지,내부로그/원본경로노출없음): MEDIA_RENDER_INVALID(422), UNSUPPORTED_RENDER_EDIT(422), MEDIA_RENDER_BUSY(503+Retry-After), MEDIA_RENDER_TIMEOUT(504), MEDIA_RENDER_FAILED(502), MEDIA_RENDER_TOO_LARGE(413), SOURCE_CHANGED(409), SOURCE_NOT_FOUND(404), TOOLS_UNAVAILABLE(503).

컨테이너는 fonts-noto-cjk 패키지·고정 FontName=Noto Sans CJK KR를 추가한다. 로컬 Windows fallback 검증과 실제 Linux 이미지 CJK 검증은 구분한다.
