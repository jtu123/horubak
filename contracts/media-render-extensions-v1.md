# mp4-v1 확장: 합본과 어절 강조

2026-12-10. 기존 단일 출력·구형 local renderer와 MP4 byte envelope는 보존한다. 새 기능은 cloud Node→Python 경로의 capability가 일치할 때만 사용한다. 클라이언트 JSON 계획/경로/어절은 실행 입력으로 신뢰하지 않는다.

## 공통 capability

기존 `/api/media/config` 필드에 선택적으로 추가한다. 둘은 독립 capability다. 없으면 새 기능은 OFF다. v1로 선언했는데 필수 수치가 다르면 계약 오류다.

```json
{
  "wordHighlightVersion": 1,
  "assembly": {
    "version": 1,
    "maxClips": 20,
    "maxSeconds": 1200,
    "maxOutputBytes": 134217728,
    "maxTemporaryBytes": 268435456,
    "processingTimeoutSeconds": 900,
    "totalTimeoutSeconds": 960
  }
}
```

단일 출력 처리120초/총180초는 그대로다. 새 합본 한도는 1~20개·각30~60초, 합계1200초다. 256MiB는 실행 중 전체 임시 파일을 검사하는 **관측 한도**이며 물리 디스크 quota가 아니다. `-fs`도 절대 quota라고 표현하지 않는다. 최종 출력은128MiB 이하이며 초과·불완전전송은 실패다. 20개/1200초 입력 수락을 최악 성능 통과로 보고하지 않는다. 합본 오디오 형식은 원본에 오디오 스트림이 있을 때 AAC로 정규화하며, 선택 구간보다 오디오가 짧으면 해당 부족 구간을 무음으로 보완한다. 원본에 오디오 스트림 자체가 없는 경우는 video-only를 보존한다. 원본 파일은 수정하지 않는다.

## 저장된 편집과 ACK

새 `EditState.subtitleWordHighlight?: boolean`은 생략 시 false다. 기존 keyword 색/굵기는 유지하고 새 활성 어절은 밑줄로 표시한다. 기본 단일 출력의 자막OFF·기존SRT/수동 문구 경로는 보존한다. 구형 서버에서 강조나 합본을 조용히 무시하지 않는다.

프런트 동기 `getRenderSnapshot(projectId)`는 로그인 소유자·ACK된 workspace version·프로젝트 깊은 사본을 돌려준다. pending/failure/closed/현재 snapshot 불일치면 null이다. 로컬 모드에는 서버 ACK를 만들어 주지 않는다.

합본 공개 POST `/api/projects/:id/render-assembly`:

```json
{
  "workspaceVersion": 3,
  "sourceUploadId": "uuid",
  "sourceGeneration": "123",
  "clipIds": ["clip-b", "clip-a"],
  "aspectRatio": "16:9",
  "transcript": {"jobId":"uuid", "sourceSha256":"64 hex characters"}
}
```

`transcript`은 존재하지 않는 경우에도 명시적 null이다. 자막OFF인 선택만 있으면 서버는 새 전사 조회를 하지 않는다. 공개단일 `/render`의 새 강조 요청은 기존 clip/source/edit/SRT에 `workspaceVersion`과 위 `transcript` 기대값을 추가한다. 기본 구형 단일 요청은 기존 shape로 계속 지원한다.

서버는 로그인 사용자/CSRF/rate, workspace_version, 저장 sceneSelection의 source 전체·고유 clipIds 순서, 최신 저장 clip/edit, 추천 참조, 현재 source revision/upload/generation/소유 경로를 재조회한다. 요청 기대값이 다르면409. 공급자 await 뒤와 첫 MP4 byte 전에도 같은 snapshot을 재조회한다. 보수적으로 무관한 프로젝트 저장의 전역 버전 변경도 재시도를 요구한다. 공통 출력 비율은 요청에만 적용하고 저장 clip.edit는 바꾸지 않는다.

## 서버가 만든 렌더 자막

노드는 completed 전사 job/sourceSHA와 현재 원본, 필요한 추천 pinned 전사를 검증한다. 필요한 300초 창을 중복 없이 조회해 기존 `transcriptionWindow`로 파싱하고 semantic content hash를 결속한다. 전송 전 같은 창의 의미 데이터 hash를 다시 확인한다. 전사 job가 전혀 없고 기대값이 null이면, **어절 OFF/정적 keyword만 ON**인 클립은 저장된 수동 문구를 전체 clip base caption으로 사용한다. 새 canonical 경로의 클라이언트 SRT는 신뢰하지 않는다. DB job가 있는데 기대값이 null이면409이며, 완료 전사에서 무음이라고 수동 문구로 대체하지 않는다. 불변 창/검증된 공급자 계약을 전제로 하며 악의적인 외부 서버의 분산 트랜잭션 원자성까지 주장하지 않는다.

Python 단일 `/api/media/render`는 기존 RenderInput을 유지한다. 새로운 스타일을 적용하는 `edit`에 다음을 추가한다. 합본 `/api/media/render-assembly`의 입력은 `{ownerId,projectId,source,aspectRatio,clips:[{clipId,edit}]}`이며 edit 구조가 동일하다.

```json
{
  "captionVersion": 1,
  "captionSegments": [{
    "startSeconds": 1,
    "endSeconds": 3,
    "text": "고정 응답",
    "words": [{"startSeconds":1,"endSeconds":1.4,"text":"고정"}]
  }],
  "subtitleWordHighlight": true,
  "subtitleHighlightColor": "#ffe18b"
}
```

caption과 words는 **clip 상대 초**다. 서버가 원본과 clip의 교집합으로 만들고 정확한 십진 차이를 사용해 경계를 확장하지 않는다. 모든 구간은 양수·유한·부모/clip 안, words 시작 순서 유지다. 문구가 시간 어절과 일치하지 않으면 해당 발화는 기본 문구로 표시한다. wordless 발화·무음에서 시간을 만들지 않는다. 어절ON인데 clip 전체에 실어절이 없으면 명시 거부한다.

하드 입력 상한: clip별 caption≤1000·word/발화≤256·문구≤2000 UTF16단위, 요청 전체 caption≤4000/word≤20000, 내부 JSON UTF8≤3MiB. 생성 ASS 전체≤8MiB/event≤50000. 생성 전에 상한을 검사한다. 기본 단일 무자막/SRT의 기존 200kB 한도는 보존한다.

ASS는 서버 생성 고정 파일만 사용한다. 실제 어절 경계로 전체 base 발화의 event를 나누고 keyword 색/굵기와 active 밑줄을 독립 적용한다. centisecond 강조 시작은 ceil/끝은 floor로 안쪽 양자화하며 접힌 강조만 생략하고 base 문구는 유지한다. 원본 어절 JSON 시각은 바꾸지 않는다. 한글·brace·역슬래시/개행은 libass 규칙에 맞게 리터럴로 이스케이프한다.

## 실제 검증과 보존

같은 보관 원본의 B80~110+A20~50을 공통 비율 MP4로 내려받아 H264/AAC·총60초·장면/톤 접합을 디코딩해 확인한다. 어절ON/OFF·keyword·gap·짧은어절·한글/명령문자·300초 창·stale·취소·timeout·oversize/잘린 응답의 회귀를 검사한다. 실제 ASR/Gemini는 호출하지 않는다. 커밋·원격 시험·배포는 별도 승인 전 보류다.

구현 근거: [FFmpeg concat](https://ffmpeg.org/ffmpeg-formats.html#concat), [ASS 필터](https://ffmpeg.org/ffmpeg-filters.html#ass), [FFmpeg ASS 리터럴 처리](https://www.ffmpeg.org/doxygen/8.1/ass_8c_source.html).
