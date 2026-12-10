# 자료 분석·화면 보존 v1 계약

SFR-015·016의 로컬 구현 계약이다. 서버 보관 원본에서 저장한 **30~60초 클립 한 개**를 분석한다. 원본 등록 상한 4GiB·10시간과 분석 창 상한은 별도다. 장편 전체의60초 창 대기열·진행/재개는 [전체 자료 작업 계약](information-full-v1.md)으로 추가됐다. 실제10시간 성능 수락은 별도다.

## 공개 인증 API

- `POST /api/information/projects/:id/analyze` — 입력은 `{clipId}`만 허용한다. 소유자, CSRF, 저장 클립 구간, 현재 원본 uploadId/generation과 선택한 추적 근거를 서버에서 결정한다. `{analysis}`를 반환한다.
- `GET /api/information/projects/:id?clipId=...` — 현재 입력에 일치하는 `{analysis}` 또는 `{analysis:null}`. 다른 입력의 과거 결과를 대신 반환하지 않는다.
- `POST /api/information/projects/:id/cancel` — `{clipId}`. 해당 서버에서 진행 중인 현재 입력에 대해서만 중단을 요청한다.

요청 식별은 소유자·프로젝트·클립·원본 revision/고정 generation·구간·선택 추적·정책 버전에 묶인다. 같은 활성 요청은 한 작업으로 합치며 입력이 바뀌면 결과 저장·전달을 거부한다. 브라우저가 보낸 상자·원본 경로·분석 ID를 신뢰하지 않는다. 공개 DB에는 `information_analyses`가 추가된다. 기존 테이블/데이터를 삭제하지 않는다.

## 내부 API와 결과

내부 서비스 토큰으로 보호되는 `POST /api/information/analyze`에 `{ownerId,projectId,analysisId,attemptId,source,startSeconds,endSeconds}`를 전달한다. `source`는 기존 FullSource 계약이다. `POST /api/information/cancel`은 `{ownerId,projectId,analysisId,attemptId}`를 받는다. 서버가 생성한 원본 경로만 열고 저장 객체 generation을 분석 전후 확인한다.

```ts
type Range = {start:number;end:number};
type Box = {x:number;y:number;width:number;height:number};
type InformationAnalysis = {
  version:1;id:string;sourceUploadId:string;sourceGeneration:string;
  startSeconds:number;endSeconds:number;state:'completed'|'partial';
  coverage:Range[];
  regions:Array<Range & {id:string;kind:'slide'|'board'|'screen';box:Box;confidence:number}>;
  failedRanges:Array<Range & {code:string}>;
  subjectRegions?:Array<Range & {box:Box}>;
};
```

시각은 모두 원본 초이며 구간은 `[start,end)`다. 상자는 회전·SAR을 적용한 표시 방향 기준 정규화 xywh다. 숫자는 유한하고 원본·클립 경계를 벗어나면 거부한다. 분석은 2fps/최대 120셀, 5초 단위 체크포인트와 명시적 재시도를 지원한다. 상태·취소 명령은 기존 Local/GCS 저장 어댑터로 보존한다. 모델 API나 OCR 외부 서비스는 호출하지 않는다. 현재 검출은 OpenCV의 사각형·문자 형태 에지 휴리스틱이며 실제 문구 이해·자료 의미 정확도를 보장하지 않는다.

`coverage`는 해당 시각을 처리했다는 뜻이다. 자료 검출 성공률과 다르다. 자료가 없어도 처리 완료일 수 있고 실패 구간은 미확인이다. 전 프레임 장면 전환 검사에서 컷이 샘플 셀 내부에 있으면 그 셀의 자료 상자를 쓰지 않는다. 최대 0.5초 앞서 원본 전체 대체가 발생할 수 있다. 컷 검사 실패·취소는 부분 상태로 남긴다. 클립 native 분석은 HTTP 공유 잠금과 장편 worker가 사용하는 분산 자원 임대를 확인하며 자원을 얻지 못하면 BUSY를 반환한다. 캐시 읽기는 임대를 필요로 하지 않는다.

## 배치·저장·출력

`EditState.informationAnalysisId`는 현재 서버 분석만 가리킨다. `material`/`split` 모드는 9:16·중앙 위치·확대1배, 자막이 있으면 아래쪽 배치로 제한한다. 공개 렌더는 저장한 편집·workspaceVersion·전사 기대값·원본 generation을 재확인하고 서버 결과를 내부 payload에 넣는다.

같은 원본 시각에서 자료 근거가 있으면 자료를 잘리지 않게 contain한다. `split`은 같은 시각의 선택된 피사체 근거가 있을 때 자료 위/피사체 아래를 배치한다. 피사체 근거가 없으면 자료 중심, 자료 근거가 없거나 실패한 시각은 원본 전체로 대체한다. 서로 다른 장면·추적 ID·관측 공백을 가로질러 피사체 상자를 만들지 않는다. 추적 관측을 클립 상대 2fps 셀에 맞출 때 해당 셀 전체의 연속 근거가 있어야 한다.

1080×1920에서 자막 ON은 영상 영역1688px/아래 자막232px, 분할 위1152px/아래536px다. OFF는 전체1920px, 분할 위1152px/아래768px다. 상자는 짝수 픽셀로 내림하며 미리보기와 FFmpeg에 같은 규칙을 적용한다. 자료는 contain, 피사체는 cover다. 미리보기는 한 video의 재생 시계를 canvas에서 읽으며 출력은 원본 오디오 한 트랙을 유지한다.

`/api/media/config`의 기존 `protocol:'mp4-v1'`, `layouts:['full','speaker']`는 유지하고 선택 기능 `informationLayoutVersion:1`만 추가한다. 이 값이 없는 구형 서버에서는 새 모드를 활성화하지 않는다. 새 모드는 단일 MP4만 지원하며 합본은 명시적으로 거부한다. 기존 full/speaker·자막OFF·수동 문구·SRT·어절 강조 경로는 유지한다. 긴 그래프는 세션 임시 파일로 전달하며 요청 정리 시 함께 삭제한다.

## 수락 경계

생성한 두 장면 실제 MP4와 수동 상자/실제 CV 결과를 사용한 경로 검증은 사람 라벨 기반 현장 인식 품질과 구분한다. 실제 강의·칠판·화면 캡처 표본의 IoU·재현율·오탐률, 자료 필수 문구 가독성은 별도 표본이 확보되기 전에는 합격으로 보고하지 않는다. 장편 전체 처리·최악 부하·원격 서버/컨테이너 검증도 별도다. 실제 Gemini 시험·커밋·푸시·병합·배포는 보류한다.
