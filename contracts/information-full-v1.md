# 장편 자료 작업 연결 계약

전체 작업은 클립 분석과 별도이며 기존 `/api/information/analyze`·클립 결과 형식은 유지한다.

## 내부

`GET /api/information/jobs/config` → `{enabled:boolean,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296}`. `INFORMATION_FULL_ENABLED=1` + 기존 저장/실행 설정이 유효해야 enabled. 기본 OFF. 모든 `/api/`는 기존 서비스 토큰 경계 사용.

`POST /api/information/jobs/create` 입력 `{ownerId,projectId,jobId,source}` → `{job}`.
`POST .../status`, `.../cancel`, `.../resume` 입력 `{jobId}` → `{job}`.
`POST .../window` 입력 `{jobId,start}` → `{job,result:InformationAnalysis|null,digest:string|null}`. start는 유한한 원본 시각0<=start<duration이며 서버가 floor(start/60)*60 창으로 조회한다. manifest에 없는 창은 null/null.

```ts
type InformationFullJob = {
  version:1; id:string; sourceUploadId:string; sourceGeneration:string;
  policyVersion:string; duration:number; chunkSeconds:60; sampleFps:2;
  totalChunks:number; completedChunks:number; processedSeconds:number;
  regionCount:number;
  state:'queued'|'running'|'cancelling'|'cancelled'|'interrupted'|'failed'|'completed';
  error:{code:string;message:string}|null;
  createdAt:string;updatedAt:string;
};
```

private job에는 검증용 `source:FullSource`도 추가한다. Node가 저장 원본과 일치하는지 검사하고 공개 응답에서 내부 source/objectKey를 제거한다. `sourceSha256`은 구현 코어가 기존 해시를 계산할 때 선택적으로 검증/기록하되 필수 공개 계약으로 가정하지 않는다. 단일 창은 기존 InformationAnalysis(0<길이<=60)이며 id는 안정된 창 UUID, source/generation/policy와 고정 경계에 결속된다. subjectRegions는 전체 작업에 넣지 않는다.

## 공개

- `GET /api/information/projects/:id/jobs/config` → 같은 config, 인증 필수
- `GET .../jobs/latest` → `{job:InformationFullJob|null}`
- `POST .../jobs` `{}` → `{job}`
- `GET .../jobs/:jobId` → `{job}`
- `POST .../jobs/:jobId/cancel|resume` `{}` → `{job}`
- `GET .../jobs/:jobId/window?start=n` → `{job,result,digest}`. job과 result는 각각 별도 파서로 검증하며 오래된 원본·미공개 창을 표시하지 않는다.

원본·jobId 생성·분석 입력은 인증 서버가 정한다. 활성 원본별 작업 생성은 coalesce한다. 같은 ID로 다른 입력은409. 원본 변경·삭제 callback은 활성 전체 작업을 중단/회수할 때까지 차단한다.

기존 클립 POST `/analyze {clipId}`는 현재 완료 스냅샷을 우선 반환하고, 없으면 matching fulljob 완료 창을 우선 재사용한다. start*2가 정수이고 필요한 창이 모두 commit일 때만 원본 경계로 정확히 잘라 합친다. 필요한 창이 없거나 fractional origin이면 기존 클립 native 경로다. 최종 클립의 id/start/end는 현재 context를 사용하고 현재 선택 추적을 붙여 정규 DB에 저장한다. 내부 provenance에는 jobId/창digest만 보존한다. 전체 작업 진행률은 기존 clip fingerprint에 포함하지 않는다.

## 로컬 시험 설정

`TRACKING_STORAGE_DRIVER=local`, `TRACKING_LOCAL_DIRECTORY=<임시전용>`, `INFORMATION_FULL_ENABLED=1`, 기존 FFmpeg/FFprobe 경로. worker CLI `information_dispatch.py`, runner env `HORUBAK_INFORMATION_RUNNER_ID`. cloud code는 기존 STT 예처럼 `TRACKING_JOB_RESOURCE` 실행별 args override를 사용할 수 있으나 이번 작업에서 실제 실행·설정 변경하지 않는다.


## 구현 확인 및 운영 전제

생성은 HTTP202로 수락한다. 기본 OFF인 `INFORMATION_FULL_ENABLED`는 실제 새 작업/재개에만 적용하고 상태·창 조회·중단은 유지한다. 완료 manifest·진행률·시도·상태는 단일 CAS 문서다. 큐는 대기20개와현재1개로 제한한다. 생성/재개의 영속 operation epoch는 지연 응답을 무효화하며 완료 prefix와 완료 상태는 뒤로 가지 않는다.

원본 변경/삭제/보관 보호는 업로드·소유자 workspace·관리자 보관에 연결한다. 작업 생성/재개 전송이 미확정인 경우 실제 실행 상태가 확인될 때까지 원본을 바꾸지 않는다. `information_full_jobs`, `information_window_digests`, `information_analysis_origins`는 추가 테이블이며 기존 테이블/결과를 삭제하지 않는다. 이전 코드로 돌아갈 때도 새 테이블을 지울 필요가 없다.

로컬 worker의 PID와 생성 시각, 클라우드 실행 상태로 죽은 작업을 확인하고 interrupted로 복구한다. heartbeat가 최근이면 즉시 단정하지 않으며 강제 종료 후 기존 자원 임대 만료까지 잠시 대기할 수 있다. 재개는 새 시도를 만들고 과거 실행/취소/상태 응답이 새 작업을 덮지 못한다.

단일 창75초·공개 클립 경로125초 예산은 자료 캐시 조회와 피사체 조회를 포함한다. 창 cache 조회는 각각10초로 제한한다. 전체 생성/재개는 백그라운드 실행 등록만 기다리며 UI 요청90초 제한이 작업 취소를 뜻하지 않는다. 요청 실패 뒤 상태를 재조회한다.

이 계약의 Cloud Run 분기는 코드/패키징만 검증했다. 실제 Job command/args, 실행 제한, IAM, 배포는 사용자 승인 후 별도 확인해야 한다. Docker build의 모델 다운로드도 실행하지 않았다. 실제10시간/4GiB 성능과 현장 자료 인식 품질은 미검증이다.
