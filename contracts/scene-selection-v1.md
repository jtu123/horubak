# 사건 선택·합본 전달 준비 v1

EXT-004는 기존 RecommendationInput과 작업 API로 원본 검색 조건을 전달한다. 자연어의 새로운 LLM 해석이나 별도 중복 제거 정책은 정의하지 않는다. EXT-008은 그 결과를 검토하고 저장 클립을 순서 있는 선택 목록으로 보존한다.

## 저장 데이터

Project.sceneSelection은 생략 가능한 `{schemaVersion:1, source, clipIds}`다. source는 서버 원본의 `{uploadId,generation,checksum,size,duration}`만 포함한다. 원본 경로·서명 URL·objectKey·키를 포함하지 않는다. clipIds는 해당 프로젝트에 존재하는 고유 클립 ID 1~20개이며 배열 순서가 재생 순서다. 선택 해제는 필드 제거로 표현한다.

클립 채택과 목록 저장은 원자적으로 반영한다. 추천 후보의 동일성은 jobId/resultVersion/candidateId/inputHash/sourceUploadId/sourceSha256으로 판단하며 다른 결과의 같은 candidateId를 합치지 않는다. 클립을 삭제하면 같은 변경에서 선택 참조도 제거하고 빈 선택 필드를 없앤다. 새 원본 연결은 선택 목록을 초기화한다. 클립 편집은 최신 편집값을 사용하며 유효하지 않은 범위에서는 계획 출력을 거부한다.

## 합본 계획

외부 엔진에 넘기기 위한 선언적 JSON이다. `schemaVersion:1, kind:'scene-assembly-plan', rendered:false, timeBase:'source_seconds'`, projectId/projectUpdatedAt/source, ordered segments, totalSeconds를 갖는다. segment에는 clipId/title/edit, startSeconds/endSeconds(원본), outputStartSeconds/outputEndSeconds(누적 상대 초), 존재하는 추천 참조/원본 근거를 포함한다. 클립 길이는 기존 30~60초 조건과 원본 범위 안에 있어야 한다. totalSeconds는 선택한 구간 길이의 합이다.

계획은 저장 큐가 차단되지 않고 현재 프로젝트 배열과 정확히 동일한 snapshot이 ACK됐음을 동기 store action에서 확인한 뒤 그 사본으로만 생성한다. 이전 UI closure의 프로젝트로 재계산하지 않는다. UI는 반환된 계획을 중간 await 없이 다운로드한다. 저장 중/실패/충돌, 다른 원본, 없는 클립, 상한/범위 오류면 거부한다.

이 참조와 클라이언트 JSON은 권한 증명이 아니다. EXT-005 수신 서버는 현재 세션의 프로젝트 소유권, 현재 저장 버전, 원본 upload/generation/checksum/size, 각 클립과 추천 job·결과·근거를 재조회하고 일치시킨 뒤 실행해야 한다. 입력의 파일 경로나 URL로 임의 매체를 읽어서는 안 된다. 현재 이 엔진과 자동 전송 API는 연결되지 않았으며 계획 파일을 완성 MP4 또는 렌더 성공으로 표시하지 않는다.

## 로컬 수락

서버 저장 왕복·두 장면 B/A 순서 복원·동일 ID/편집/근거·각 원본 재생과 편집 진입·정확한 누적 초를 확인한다. 삭제·새 원본·다른 추천 버전의 동일 문자열 ID·늦은 ACK·미저장 편집·잘못된 범위도 시험한다. 고정 응답은 데이터 경로 시험이며 실제 Gemini 사건 정확도나 EXT-005 합본 통합의 수락이 아니다.
