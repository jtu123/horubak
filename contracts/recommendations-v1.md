# SFR-007 추천 분석 연결 계약 v1

2026-12-03, 기준 main2733b4b / lee cb0c0c9의 전사 추천·후보 채택 흐름을 재사용해 확장한다. 기존 Spring 서버를 Cloudflare 데모에 추가 배포하지 않는다. 인증된 공개 API는 현재 Node/Cloudflare 공통 서버, 내부 분석 API는 Python이다. 구현 협업의 공통 계약이며 실제 Gemini 입력 지원·운영 비용을 검증 완료했다는 의미는 아니다.

## 입력과 공개 API

공개 접두사는 `/api/recommendations/projects/:id`다. 프로젝트 소유자만 접근하며 변경 요청은 기존 세션·CSRF와 JSON 검증을 적용한다. 브라우저는 원본·전사 원문·GCS 주소를 보내지 않는다.

- `GET /config` → `{configured:boolean,reason:string|null}`. 비밀값은 반환하지 않는다.
- `POST /jobs` → 202 `{job}`. 입력 `{purpose,focus?,signals?,targetCount?,idempotencyKey?}`.
- `GET /jobs/latest` → `{job: Job|null,previousJob?:Job|null}`. 새 작업이 대기 중이면 같은 원본의 이전 completed/partial 게시 결과를 복원할 참조를 제공한다.
- `GET /jobs/:jobId` → `{job}`.
- `POST /jobs/:jobId/cancel`, `/resume` → `{job}`. 요청 본문은 `{}`.
- `GET /jobs/:jobId/result?version=N` → `Result`. version 생략은 최신 게시 버전이다. 결과 버전0은 결과 준비 전(409)이다.

목적은1~1000자, 관심 대상은 최대200자, 목표 개수 기본5/1~10이다. signals는 `speech|visual|music|screen`의 중복 없는 배열이며 기본 visual+speech, visual 또는 screen이 있어야 한다. 원본은 등록된 FullSource(4GiB·10시간)를 재사용하고 후보는30~60초다. 30초 미만 원본은 자동 추천 범위 밖이다.

서버가 원본과 같은 완료된 STT/추적 결과를 선택해 입력 스냅샷에 고정한다. 고정 jobId/원본 SHA 불일치는 거부한다. 같은 입력의 활성 작업·동일 idempotencyKey 요청은 기존 작업으로 결합한다. 의도적 재생성은 새로운 키를 사용하되 사용자/전역 예산은 누적한다.

## Job

기존 FullSTT 작업 공통 필드:
`id,state,source,duration,processedSeconds,chunkSeconds=300,completedChunks,totalChunks,sourceSha256,error,createdAt,updatedAt`.

추가 필드:

```ts
input: {purpose:string,focus?:string,signals:ContentSignal[],targetCount:number}
inputHash: string | null // 최초 원격 생성 전만 null; 이후64자리 SHA256
transcript: {jobId:string,sourceSha256:string} | null
tracking: {jobId:string,sourceSha256:string} | null
candidateCount: number // 0..10
resultVersion: number // 0=미게시, 1이상은 불변 버전
phase: 'queued'|'evidence'|'generating'|'completed'
scanRanges: {start:number,end:number}[]
analyzedRanges: {start:number,end:number}[]
failedRanges: {start:number,end:number,code:string}[]
usage: {calls:number,inputTokens:number,outputTokens:number,reservedUsd:number}
resumeAllowed: boolean
```

state는 기존 `queued|running|cancelling|cancelled|interrupted|failed|completed`와 `partial|paused`다. error는 null 또는 `{code,message}`다. sourceSha256은 처리 전만 null이며 실제 원본 해시와 의존 결과 해시가 일치해야 한다. inputHash는 원본·입력·고정 분석 참조·분석 설정의 canonical snapshot 해시다. scanRanges/모델 분석 성공 범위/실패 범위는 별개다. 실제 관찰한 프레임/음성 범위는 candidate.evidence로 설명하며 전체 구간의 모든 순간을 이해했다고 표시하지 않는다.

## Result

```ts
{
  jobId: string, inputHash: string, sourceSha256: string,
  resultVersion: number,
  candidates: {
    id:string,startSeconds:number,endSeconds:number,
    title:string,summary:string,reason:string,
    evidence:{id:string,kind:'speech'|'scene'|'sound'|'track',start:number,end:number,description:string}[],
    warnings:string[]
  }[],
  emptyReason:string|null
}
```

최대10개, 각 후보30~60초/원본 범위 내, 실제 검증한 근거 참조 필수다. 점수는 제공하지 않는다. 브라우저 Candidate.score는 null/미평가를 지원한다. 같은 job/구간/근거의 재개는 안정적인 candidateId를 유지하고 변경한 구간/근거는 새 ID를 부여한다. `(jobId,resultVersion,candidateId)`가 완전한 참조다. 후보 없음과 공급자/형식 오류를 구분한다. 음량만으로 환호, 성긴 정지 프레임만으로 득점을 확인했다고 표현하지 않는다.

## 클립 저장 호환

Clip에 선택 필드 `recommendationRef`와 `recommendationCandidate`를 추가한다. 기존 클립은 계속 읽는다.

```ts
recommendationRef: {
 jobId:string,resultVersion:number,candidateId:string,inputHash:string,
 sourceUploadId:string,sourceSha256:string,
 transcript?:{jobId:string,sourceSha256:string}
}
recommendationCandidate: {
 id:string,title:string,summary:string,start:number,end:number,reason:string,
 evidenceIds:string[],evidenceKind:'speech'|'scene'|'sound',score:null,
 evidence?:{id:string,kind:'speech'|'scene'|'sound'|'track',start:number,end:number,description:string}[],
 warnings?:string[]
}
```

근거는 최대20개/문자열 길이 제한을 검증한다. 서버 프로젝트 저장·재조회·프런트 정규화에서 유지한다. 원본 uploadId가 다르면 최신 원본으로 대체 재생하지 않는다. 같은 원본이어도 고정 전사 job/SHA와 현재 맥락 API가 다르면 검토를 차단하고 재추천을 안내한다. 재분석은 채택한 클립을 덮어쓰지 않는다.

## 내부 Python API와 운영 조건

내부 접두사는 `/api/recommendations/full/jobs`, 전부 POST와 기존 서비스 인증을 적용한다.

- `/config` 입력 `{}` → `{configured,reason,model?,profileVersion?,capabilities?}`.
- `/create` 입력 `{jobId,source,input,transcript,tracking}` → Job.
- `/status`,`/dispatch`,`/cancel`,`/resume` 입력 `{jobId}` → Job(또는 dispatch 완료 신호).
- `/result` 입력 `{jobId,resultVersion?}` → Result.

기본 OFF. 모델/키/유한 예산 프로필 미설정이면 생성503. 신규 추천 실행자1개·대기20개·사용자 실행/대기 각1개, CPU 잠금 대기60초 후 paused. 첫 공급자 호출 전에 영속 예산 예약, 응답 불명은 소비 유지, 재시도/재개/재생성도 누적한다. 원본과 결과는 기존 private GCS/명시적 로컬 드라이버를 사용하고 기존 원본·분석·DB를 삭제하지 않는다.
