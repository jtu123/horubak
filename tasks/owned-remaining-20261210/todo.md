# 담당 잔여 기능 작업 목록

- [x] R01 최신 main/담당 범위·별도 작업 폴더·기존 코드 5개 이상 확인
- [x] R02 Agency UX/API 설계 탐색과 변경 경계 작성
- [x] R03 Council FULL 3라운드·별도 의장 검토, 보완 반영 (3.5/3.5 조건부 진행, 시험 완료 아님)
- [x] E01 사건 선택·계획 전달 계약/공유 fixture (최대3파일). 검증: 신구 payload·상한·원본/상대 시간 사례
- [x] E02 선택 모델·backend 필드 검증 (최대5파일). 검증: 중복/누락/원본/잘못된 범위·저장 왕복
- [x] E03 원자적 채택/선택·삭제·원본 교체 store 연결 (최대3파일). 검증: 최신 상태·ID 재사용·상한·ACK barrier
- [x] E04 기존 추천 API 기반 사건 검색 UI (최대3파일). 검증: 요청 shape·operation/이전 결과·빈 조건
- [x] E05 순서 저장·검토·계획 내보내기 UI (최대4파일). 검증: B/A 순서·삭제·저장 실패·원본 변경
- [x] E06 로컬 인증/고정 분석 응답·실제 원본 재생·새로고침 왕복. 검증: 실제 미디어와 모의 추론 구분
- [x] W01 optional 어절 계약과 교차 fixture (최대4파일). 검증: 구형/유효/시간 밖/배열·바이트 상한
- [x] W02 어절 생산·저장 검증 (최대5파일). 검증: 그룹·300초 소유 경계·불변 구형 창
- [x] W03 frontend 어절 전달·검증 (최대4파일). 검증: HTTP→Utterance 시각 보존
- [x] W04 목록 페이지 독립 시계·어절 미리보기/자료 출력. 순수 시계/출력 helper·테스트, 표시 컴포넌트·CSS·테스트, 두 호출자 연결로 나누어 검증
- [x] W05 리뷰 보완 3파일: 완료 클립 재생 전사와 목록 창/오류 분리. 290~330초·stale/abort·자체 오류/목록 오류 8개 회귀
- [x] Q01 독립 code-review-and-quality, 최종 Required/Critical 0
- [x] Q02 code-simplification 검토, 필요한 helper 보존·추가 구조 변경 no-op·재검증
- [x] Q03 UI373·API149·AI1648/POSIX1 제외, 타입·빌드·실제 로컬 매체/고정 추론·종료·인계 기록
- [x] G01 새 커밋 제목/본문은 commit-proposal.md에 초안으로 제시. 승인 전 commit/push/main/배포 하지 않음

## 사용자 승인 후속 · 실제 렌더 연결

- [x] R-C01 기존 렌더/API/UI/저장/전사 계약 확인, Council FULL 3라운드·별도 의장 검토와 반례 반영
- [x] R-C02 합본/어절 capability·canonical 요청·전체 상한 계약 작성
- [x] R-U01 optional word 설정·ACK owner/version snapshot 및 12개 집중 회귀
- [x] R-W01 caption 모델·ASS keyword/active helper와 안전 경계/실제 프레임 검증
- [x] R-W02 단일 강조 렌더·구형 SRT 호환·package 연결
- [x] R-A01 합본 session·형식 정규화·safe concat·관측한도/취소/timeout/child회수
- [x] R-B01 서버 전사 창·저장선택·추천참조·ACK snapshot 조회/검증
- [x] R-B02 단일 강조/합본 proxy 및 첫byte재검사·완전한 streaming/오류/취소
- [x] R-U02 capability/UI toggle·공통비율·실제 합본/강조 MP4 공개응답·수정시abort/취소
- [x] R-Q01 작성자 외 독립 리뷰·mutation 반증/복원, Required/Critical0까지 수정
- [ ] R-Q02 간소화·UI400/API165·타입/빌드·AI1695/POSIX1제외 및 환경실패1개 별도재확인·공개응답 실제디코딩 완료. 브라우저 파일저장 완료는 다운로드 도구 중단으로 미확인
- [x] R-Q03 최종 구현/검증/한계/롤백보존 기록, 새 커밋 제목/본문 초안 갱신(승인 전 커밋0)

## 사용자 독립 재리뷰 이후 · 미해결

- [ ] R-Q04 발화 시작/끝 경계에서 문구·어절 대응을 보존해 UI/ASS 강조 차이 수정 및 같은 반례 재검증
- [ ] R-Q05 저프레임 합본에서 출력 시간축/FPS를 자막 전에 적용하고 어절 전/중/후 실제 프레임 재검증
- [ ] R-Q06 P2 두 건 수정 후 Agent Skills 독립 재리뷰. 위 R-Q01 완료 표시는 이전 구현 중 리뷰 이력이다
- [x] G02 최신 리뷰와 미해결 상태를 포함한 커밋 제목·본문 및 대상 파일 준비. 승인 전 스테이징/커밋/푸시0
