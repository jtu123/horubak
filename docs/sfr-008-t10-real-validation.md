# SFR-008 T10 실제 장면 탐지·목적 그룹 복원 검증

2026-12-09 E13 종료 기준 기록이다. **T10은 검증 미완료다.** 로컬 제품 소스는 `7ae0d3a1a8d21989285d4e70186a51d470eac6f2`이며 아직 kjh에 전달하지 않았다. E13은 scan 전송 제한180초와 이전 결과의 평가 출처 표시를 구현·검토했다. 실제 C8은 공급자503/504 뒤 정상 cancelled/v0·후보0으로 끝났고, 골·빌드업의 기준/직접/문맥/관계·평가 의미는 **NOT TESTED**다. C8 이후 새 로그인 A·B·채택 전체의 exact 복원은 독립40검사와 원본 재생·새로고침으로 통과했고, 복원 중 count_tokens0·generate_content0을 확인했다. 이는 성공한 C 게시의 수락이 아니다. E11 C6의 잘못된 사건 승인·의미 Required1 이력은 남기며 E12/E13의 미시험을 그 해결로 표시하지 않는다. E14는 같은 코드의 한정 재시도 준비이며 이 문서 동결 시점에 실제 C9은 없다.

## 리비전·전달 범위

| 구분 | 리비전과 상태 |
| --- | --- |
| 기존 A·B·구 C 실제 실행 | `66fb6d1c8269dc4211aefc2b33cb448fda60454a` |
| E4 검증 코드 | `4cb0368e1b1db14d111ef4169c93e6c71478b91a` |
| 이미 kjh로 전달한 E4 코드·상태 문서 | `4da6847f1c2870760110a3ba8f45bad187fe2914` |
| E6 진단 보존 로컬 커밋 | `f741334470c3d5e7c917f7be728a4669a366e8e5` |
| E7 intent wire 수정·실제 C2 로컬 소스 | `9a807ceb64c7293332d1996b1b598406903a2e89`, `fresh-local-v4` |
| E8 고정 코드·실제 C3 | `3587de3a8d58349c14096a977f640f2fd8e0ee15`, `fresh-local-v5`. C3 partial/v1·후보0, 이후 저장 복원·모델0 통과 |
| E9 고정 코드·실제 C4 | `5736fe0e30eb1cd707322a05326b06d9e9297f5a`, `fresh-local-v6`. C4 partial/v1·후보0, 이후 저장 복원·모델0 통과 |
| E10 고정 코드·실제 C5 | `ba822d0b0423cc2c8f4a008909c777768bf28298`, `fresh-local-v7`. C5 partial/v1·후보0, 이후 저장 복원·모델0 통과 |
| E11 고정 코드·실제 C6 | `f1205f5c55ea6999bf94ac0d33f686ba53218d6a`, `fresh-local-v8`. completed/v1·후보0이지만 실제 수락 실패, 후속 복원·모델0 통과 |
| E12 고정 코드·실제 C7 종료 | `37e5dcef0e56badf2daf83c0dce17237145fcfb4`, `fresh-local-v9`. native989통과/기존POSIX1제외·실행 전 품질0/NOOP. C7 cancelled/v0·후보0·의미 정확성미시험, 후속 복원·모델0 통과 |
| E13 고정 코드·실제 C8 종료 | `7ae0d3a1a8d21989285d4e70186a51d470eac6f2`, `fresh-local-v9`. native1007통과/기존POSIX1제외·프런트253·타입/빌드·독립제품/실행물 품질0·간소화NOOP. C8 cancelled/v0·후보0·의미미시험, 후속 복원·모델0 통과 |
| 이전 원격 ref 확인 | 2026-12-09 05:43 UTC(14:43 KST) readonly fetch: kjh=`4da6847f1c2870760110a3ba8f45bad187fe2914`, main=`232080c8cab7519d16d3bd9426e5f1ed4136c907` |
| 최신 원격 관측 전달 | 2026-12-09 09:05 UTC(18:05 KST) 문서 확인 시 총괄의 새 readonly fetch 결과: origin/kjh=`a705cb8b154a6e115be4aaba11a54aed20bef835`(`refactor: SFR007 코드 정리`), main=`232080c8cab7519d16d3bd9426e5f1ed4136c907`. 로컬7ae0은 아직 통합·푸시하지 않았으며 다른 담당의 kjh 전진을 보존한다 |

E6~E13의 후속 로컬 커밋을 이미 kjh에 전달한 것처럼 표시하지 않는다. E13 실제 실행 중 HEAD를 변경하지 않았고 종료·보존 후 문서를 갱신했다. 최신 승인 범위는 **지정 MP4·파생 영상/음성/근거의 기존 Google Gemini API 전송을 포함한 로컬 실제 AI 검증과 검증·리뷰 통과 변경의 kjh 전달**이다. 이전 전송 승인 대기는 해소됐다. main 병합·푸시, 운영/스테이징 기능 시험, Pages·Worker·Cloud Run 배포와 설정 변경은 하지 않는다. 기존 원본·채택·실패·작업·감사·예산을 보존한다.

## 고정 원본·환경

| 항목 | 값 |
| --- | --- |
| 지정 원본 | `DeBruyne_RealMadrid_ManCity_UCL_2023_1080p60.mp4` |
| SHA-256 | `9ebfd63304ea2d80a25dd4af378ed0b07619e0be01601592e89a84617b8ac0bc` |
| 원본 버전 | upload `066aa4a8-43ab-48b4-a9e1-808b865cc08b`, GCS generation `1795753833728207`, CRC32C `ZC9Tsg==` |
| 원본·분석 범위 | 151254600B, 1920×1080, 전체 `0–262.757007초` |
| 전사 | `2b67f902-452c-4c56-9d95-0cd217e4ad65`, completed, 133 segments |
| 기존 실제 실행 모델·프로필 | Google Gemini API `gemini-3.5-flash-lite`, `t10-real-bounded-v4-20261204`(C6까지) |
| E12 실행 모델·프로필 | 같은API/v1의 exact `gemini-3.8-flash`, 새 전용 profile·명시적 thinking LOW. metadata get/list와 실제 generation end 성공2건 확인(마지막 응답은 취소 후 미저장). 실제 목적 정확성은 미시험 |
| E13 실행 모델·프로필 | 같은API/v1·`gemini-3.8-flash` LOW, `t10-real-g38-low-bounded-20261209`, private9·평가SDK20 유지. scan180초·전역90초·평가300초 soft bound |
| 실행 | 인증된 로컬 SPA·BFF·Python worker, generation 고정 GCS 원본 읽기, 기존 LocalStore·SQLite·SDK 감사 이어 사용 |

생성 목적에는 QA 정답 시각을 주입하지 않는다. 원본 시각 확인은 생성 후 결과 검수이며 사용자가 사전에 정답을 입력해야 하는 서비스 기능이 아니다. 특정 영상·선수·종목의 고정 시각 분기도 추가하지 않았다.

## 실패 분석과 수정 이력

Agent Skills 계획과 **일반 Council FULL** 검토 후 Agency AI Engineer·Code Reviewer·Minimal Change Engineer·Evidence Collector를 적용했다. E4 Council은 Karpathy·Ada·Sutskever 심의와 별도 의장 판정으로 `STRUCTURED_BOUND`를 선택했다. 가중 득표 2.625/3.5·중대 반대0이었다. 계획·코드 품질 승인은 실제 장면 수락과 구분한다.

| 단계 | 확인한 문제와 수정 |
| --- | --- |
| E4 기반 | 실제 영상 ID 누락·연속 커버리지 부족을 엄격히 거부하고 동일 AV의 목적 없는 보정을 영속 1회로 제한했다. 상대 목적은 실제 기준·타깃 AV, 전후 순서·같은 시퀀스·인과 연결에 결속했다. 뒤쪽 248초 패스를 178초 골의 직전으로 승인하던 반례를 거부한다. |
| E6 진단 | 같은 C1을 정상 재개해 unknown intent의 제한·비밀 제거 원문을 보존했다. 실제 응답은 relational/before·원문 구절을 파싱했으나 `literalQuote`에 따옴표 없는 관계 단어를 넣었다. 기존 strict validator의 unknown 거부는 정당했다. E6은 그 거부를 완화하지 않고 원인을 관측했다. |
| E7 wire 수정 | 원래 요청에 균형 잡힌 실제 따옴표가 없으면 공급자 schema의 `literalQuote`만 null로 제한한다. count/generate는 같은 schema를 사용하며 원문·strict validator는 유지한다. 실제 인용의 ordinary 예외와 일반 A/B payload는 보존했다. `fresh-local-v4`로 실행 계약을 분리했다. |
| E7 실제 C2의 다음 실패 | 유효 intent 이후 77초 인근 coarse 두 힌트가 reference 2슬롯을 모두 차지했다. 두 국소 검색 창의 IoU는 약0.980198이었다. 이미 pool에 있던 실제178–181초 힌트는 rank3으로 재관찰하지 못했다. 첫 공급자503과 이후 중복 슬롯 배정 실패는 별개다. 77초 직접 AV를 골로 거부한 strict gate는 정상이다. |
| E8 현재 수정 | relevance 순서를 유지하되 canonical `candidate_bounds`의 검색 창 IoU≥0.9인 추가 힌트는 검색 슬롯에서만 건너뛰고 최대2개의 다른 창을 고른다. seed·event ID·시각·pool·캐시를 합치거나 재시간 지정하지 않는다. skip을 불일치나 분석 완료로 기록하지 않는다. `fresh-local-v5`의 코드 검사는 통과했고 실제 C3에서77초·178초 두 창이 선택됐다. 그러나 텍스트 child matcher가 유효한 empty를 반환해 실제 AV 검증에는 도달하지 못했다. |
| E9 현재 수정 | 기존 최대2개 canonical 창마다 원래 continuous 자식 최대1개를 실제 기준 AV 검사 후보로 배정한다. 해당 창의 text matched 자식을 우선하고, matcher 전역 오류가 없을 때만 결정적 geometry fallback을 허용한다. 원래 parentId·parentRange·canonical 범위·자식 lineage를 검사하고 선택한 ID를 제외해 전체 최대2개를 고른다. metadata를 실제 AV 입력에 추가하지 않으며 직접 non_match/unknown은 그대로 거부한다. v6의 코드 검사·리뷰는 통과했고 실제 C4에서77초 child fallback의 AV 검사 진입과 정상 non_match를 확인했다. coarse subset 응답이178초 관측을 누락해 해당 창은 검사하지 못했다. |
| E10 DENSE_RANK | coarse reference만 모든 배치 eventId를 정확히 한 번 반환하는 strict 정수0~100의 DENSE_RANK로 전환한다. 저장 전·cache hit callback, reference QueryScope, 최대8개 ID enum과 동일 count/generate wire를 결속한다.0점도 보존하고 invalid cache는 추가 모델0·임의 보충/덮어쓰기0으로 실패시킨다. ordinary/child subset과 실제 AV·상한은 유지하며 v7로 격리한다. v7 코드 검사는 통과했고 실제24개 관측을8개씩3배치로 정확히 반환해0점도 보존했다. 실제 C5는 직접 AV 단계의 문맥 조건 해석으로 수락하지 못했다. |
| E11 구현·검사 중 | 정확한 `QueryScope(reference)`와 `ActionGateResponse` 조합에서만 reference direct 지시를 바꾼다. 핵심 동작·물리 결과는 직접 엄격 검증하고 넓은 문맥 조건은 원래 full reference clause를 그대로 받는 기존30초 context에서 확인한다. context non_match/unknown이면 proof·pointer·관계0이다. target/ordinary·다른 schema는 유지하고 지시 fingerprint·v8로 격리한다. |
| E12 고정 구현 | 양성 reference context가 인용한 ID와 원래 context role·검증된 actual video/mp4 또는 audio/wav proof가 최소1개 교차해야 한다. canonical context tile·원본/범위/바이트/SHA를 확인하며 저장 전과 cache 복원에 같은 guard를 적용한다. reference+ContextResponse에 반환 계약만 명시하고 actual 지시·v9를 지문에 결속한다. target-only·ASR-only·발명/미전달/교체 ID는 실패하며 서버가 인용을 보충하지 않는다. |

E9는 일반 Council FULL 재진술·3라운드와 별도 비심의 의장 검토를 거쳤다. `BOUNDED_AV`가 2.625/3.5로 선택됐고 중대 반대0이었다. 전역 matcher 오류가 하나라도 있으면 모든 geometry fallback을 금지하며 원래 오류와 정상 matched 후보를 보존한다. 창마다 원래 자식1개·서로 다른 ID2개와 기존 검사 상한을 유지하는 계획 승인이다. 실제 기준 사건이나 C4 성공의 승인이 아니다.

E10도 일반 Council FULL3라운드와 별도 비심의 의장이 `DENSE_RANK`를2.625/3.5·중대 반대0으로 승인했다. 제공한 관측의 조용한 ID 누락을 계약 오류로 검출하는 제한 구현 승인이다. 모든 ID가 있어도 전부0점이나 오순위는 정상 형식일 수 있고, 실제 C4 pool의 all-zero 반례에서는240초 창을 고를 수도 있다. dense 점수는 검사 우선순위이며 실제 AV proof·부재·분석 완료·공개 평가 점수가 아니다. 서버가 정답 점수나 시각을 채우지 않으며, 실제 C5 성공은 보장하지 않는다.

E11도 일반 Council FULL3라운드·별도 비심의 의장에서 `ROLE_SPLIT`2.625/3.5·중대 반대0으로 제한된 지시 변경을 승인했다. 관측되지 않은 물리적 성공·실패를 배경 조건으로 바꿔 우회하지 않는다. full reference의 중요한 조건은 context에서 모두 확인해야 하며 핵심 득점 관측만으로 동점골 proof를 만들 수 없다. 새 단계·재시도·창·상한은 추가하지 않지만 기존 context에 도달하면 C5의14 SDK보다 실제 호출이 늘 수 있고 기존 예산으로 예약한다. 같은 모델의 두 단계가 독립적이거나 의미적으로 정확하다고 보장하지 않는다.

E12는 일반 Council FULL3라운드·별도 비심의 의장이 `CITE_STRONG_LOW`를2.625/3.5·중대 반대0으로 승인했다. 실제 문맥 인용은 provenance guard이며 의미의 진실성을 보장하지 않는다. 무관한 context ID를 붙이거나 모델이 물리 결과를 오인하면 여전히 실제 검수에서 실패해야 한다. 새 모델·cold 관측·지시의 복합 시험이므로 개선이 있더라도 단독 모델 능력으로 귀속하지 않는다.

[인용 회복](../ai-server/recommendation_recovery.py), [관계 계약](../ai-server/recommendation_relations.py), [제한된 탐색 통합](../ai-server/recommendation_temporal.py)은 기존 중앙 SDK·예산·취소·deadline 경로를 사용한다. reference2·공유 국소 창8·30초·8MiB·최종 검증8·작업300 SDK/예약4 USD 상한을 높이거나 검증을 완화하지 않았다. 동일 검색 창에서 나온 서로 다른 child/occurrence는 각각 보존한다. unknown·invalid·미관찰은 빈 정상 결과나 완료로 바꾸지 않는다.

새 정책은 `RECOMMENDATION_REFINEMENT_ENABLED=true`와 `RECOMMENDATION_E4_ENABLED=true`에서만 사용한다. 기존 refinement-only v2와 기본 legacy, 이미 게시한 결과·채택은 유지한다. 구 정책의 미완료 실행은 새 설정으로 모델 호출하기 전에 `CONFIG_CHANGED`로 막으며 기존 결과를 재작성하지 않는다.

## 실제 장면·작업별 판정

| 시나리오 | 작업 ID / 버전 | 관측·판정 |
| --- | --- | --- |
| A `데 브라위너 동점골` | `dcabb88d-1acb-4312-9dec-fc9e04ff3844` / v1 | source66의 completed 결과. 최종1/1, 실제 행동178–180초·target177–180초·클립163.5–193.5초,100점·1위. **실제 골 통과** |
| A 채택 | clip `790a90bc-821b-401b-872a-af9f690427d6` | 원본·범위·근거·채택 객체 전체 보존. E7 및 E8 새 로그인에서 원본178.5초 재생과 편집기 새로고침을 다시 확인했다. |
| B 통제 로컬503·UI 취소 | 실패 `3528f065-8af8-4cf8-8c08-e277ef82ecbc`, 취소 `471b2eb3-db8e-447d-87e9-9ca501697f7e` | 각각 A/v1과 채택 보존. 로컬503은 Python·공급자 호출0의 BFF 실패이며 실제 공급자 장애로 세지 않는다. |
| 첫 실제 B 실패 | `2f0549ca-902f-4cb9-950a-3ed81a1fcb09` / v0 | 8 SDK 후 failed/`RECOMMENDATION_FAILED`. 실패·예약 이력 보존. |
| 성공 B `쿠르투아 선방` | `742899d9-5e04-4d31-ad6b-e1637ada45fe` / v1 | source66의 completed 결과. 클립89.16–119.16초·target96.75–111.57초,97–100초 실제 선방·공 확보와 같은 선방의 리플레이 포함.100점·1위. **일반 목적 통과** |
| 구 C | `59fdd4a9-5c57-4bc8-9b3b-48c4767ddaca` / partial v2 | source66. 후보232.757007–262.757007초·직접248.257007–257.757007초·목적1/4·35점. 완료·목적 충족으로 수락하지 않는다. |
| C1 · E5 생성/E6 진단 재개 | `c8d9abc4-20eb-4278-8c7b-9ab92619da28` / partial v1 | E5 source4da에서 생성하고 E6 sourcef741에서 같은 작업을 진단 재개했다. 누적12 SDK·예약0.216 USD, 후보0. `literalQuote` 부가 필드 때문에 intent가 unknown으로 거부됨을 확인했다. **생성 미완료** |
| C2 · E7 실제 생성 | `3fcfc8cc-26cb-403f-910a-fe5a6317fed7` / partial v1 | source9a,20 SDK·예약0.36 USD. 유효 intent는 relational/before·빌드업/동점골·adjacent=true·literalQuote=null이다. 중복77초 검색 창이 기준2슬롯을 차지해 실제 기준·관계 proof0·공개 후보0. **생성 미완료** |
| C2 이후 새 로그인 A·B·채택 복원 | comparison v2, A/v1 + B/v1 | 목적·작업 ID·결과 버전·후보 순서·점수·근거·결과 전체·A 채택 객체 전체 동일. B98.5초 원본 재생, A178.5초 편집기 재생·새로고침을 확인했다. **저장 복원 통과** |
| 위 복원 중 모델 호출 | E7 native idle 이후 | count_tokens0·generate_content0, raw SDK와 금융·예약 파일15개 전후 불변. **통과** |
| C3 · E8 실제 생성 | `72eb10f4-aa18-4d8b-8055-7ad134a7a7d8` / partial v1 | source3587·v5. 10 SDK(5 count+5 generate), 모두 성공 end·입력9799/출력500·예약0.18 USD. 77초·178초 창은 선택됐고 중립 관측에178–179초 슛·득점으로 기록된 child가 있었으나 child matcher의 matches=[]로 실제 AV gate0·proof0·후보0이다. **생성 수락 실패** |
| C3 이후 새 로그인 A·B·채택 복원 | comparison v2, A/v1 + B/v1 | 작업·목적·버전·후보 순서·결과·근거·채택 객체 전체 동일, B98.5초·A178.5초 재생과 새로고침 확인. SDK253쌍/560행/475742B·금융16파일 전후 불변, count0·generate0. **저장 복원·0호출 통과** |
| C4 · E9 실제 생성 | `c29afc50-55b9-49f9-8ce2-c0f7fc723c5b` / partial v1 | source5736·v6.14 SDK=7 count 성공·6 generate 성공+1 generate503, 입력10881·출력384·예약0.252 USD. batch8의178–181초 continuous 중립 득점 관측이 재개 후 유효 matches=[]에서 누락됐다.77초 실제 AV는 non_match, 기준/관계 proof0·후보0. **생성 수락 실패** |
| C4 이후 새 로그인 A·B·채택 복원 | comparison v2, A/v1 + B/v1 | job core·목적·버전·순서·결과·근거와 채택 전체 객체·B98.5초/A178.5초 재생/reload exact. SDK267쌍/594행/524453B·금융17파일 전후 불변, count0·generate0. **저장 복원·0호출 통과** |
| C5 · E10 실제 생성 | `e70dcc6b-1017-4835-b0b9-318687bef13a` / partial v1 | sourceba8·v7.14 SDK=7 count+7 generate 모두 성공, 입력12390·출력2275·예약0.252 USD. dense24ID·8×3·0점 보존을 확인했고178–181초 관측 우선순위90·child50으로177–180초 실제 AV에 도달했다. 직접 응답은 골을 관측했다고 하면서1:0 overlay를 근거로 동점 조건을 부정했다.30초 context·reference proof0·후보0. **생성 수락 실패** |
| C5 이후 새 로그인 A·B·채택 복원 | comparison v2, A/v1 + B/v1 | 목적·작업/결과v1·순서·결과·근거·채택 전체 객체와 B98.5초/A178.5초 재생/reload exact. SDK281쌍/628행/573167B·금융18파일 전후 불변, count0·generate0. **저장 복원·0호출 통과** |
| C6 · E11 실제 생성 | `5434fb1f-c023-47d5-a22c-11a0cecfd98b` / completed v1 | sourcef120·v8.20 SDK=10 count+10 generate 모두 성공·예약0.36 USD. 평가completed이나 후보0. 실제177–180초 City 득점을 Real 득점으로 오인해 거부하고75.45–78.117초 다른 패스·차단을 동점골로 승인해 잘못된 reference pointer를 만들었다. **실제 수락 실패·Required1 미해결** |
| C6 이후 새 로그인 A·B·채택 복원 | comparison v2, A/v1 + B/v1 | 원래 목적·작업/결과v1·순서·결과·근거·채택 전체와 B98.5초/A178.5초 재생/reload exact. SDK301쌍/670행/597369B·금융19파일 전후 불변, count0·generate0. **저장 복원·0호출 통과** |
| C7 · E12 실제 종료 | `09e76107-911a-424e-add8-a8bc2495ce44` / cancelled v0 | source37e5·v9·3.8 LOW. SDK10=5count성공+5generate(2성공·503×1·504×2), 예약약0.375 USD. failed/v0 뒤 자동재개1회 후 정상취소됐다. 정규 source cache는15–35초 한 창·2사실만 남고 기준/AV/관계/평가·게시·후보 없음. **생성 수락실패·의미 정확성 NOT TESTED** |
| C7 이후 새 로그인 A·B·채택 복원 | comparison v2, A/v1 + B/v1 | 목적·작업/버전·순서·결과/근거·채택 전체와 B98.5초/A178.5초/reload exact. SDK311쌍/693행/623342B·금융20파일 전후 불변·count0/generate0. **복원·0호출 통과** |
| E12 표시 P2 → E13 수정 | 현재 취소 작업과 이전C6 실제완료 평가 | 이전 결과를 보존하며 이전 목적·job/result version을 화면과 data 속성에 결속했다. C7/C8 평가를 만들거나 C6 결과를 삭제하지 않는다. 독립 반례·회귀 통과 |
| C8 · E13 실제 종료 | `c5bffffb-da29-49d6-80c1-b7c6691edf58` / cancelled v0 | source7ae0·v9·3.8 LOW.26SDK=13count성공+13generate(6성공·503×4·504×3), 예약약0.975 USD. 정상재개1회 뒤 정상취소·후보0, 골165초 창 없음·의미 정확성 NOT TESTED |
| C8 이후 새 로그인 A·B·채택 복원 | comparison v2, A/v1 + B/v1 | 목적·작업/버전·후보 순서·전체 결과/근거·A 채택 객체와 B98.5초/A178.5초/reload exact. 독립40검사·SDK337쌍/748행/658369B·금융21파일 불변·count0/generate0. **복원·0호출 통과** |

A 최종 후보 ID는 `candidate-9d41ed194de3a67bb5a62a6333b69b1c89e501053455dfb4c625fe46f3f8e5ad`, B는 `candidate-408d2668c268528b3232b656e40e9eb8da79852a2ff59f312290d8bda2df2538`다. A의 중간 세리머니 오판은 최종 중복 제거 후 게시에서 빠졌으며 내부 판정 전체가 정확했다는 의미는 아니다.

B의 직접 앵커106.417–107.417초는 **리플레이**다. 별도 QA 라이브 선방57–59.75초는 위 B clip·target·directAction 어느 범위에도 없어 **미탐지(unmet)**로 유지한다. 다른 실제 선방의 일반 목적 통과로 이 한계를 해소했다고 표시하지 않는다.

## E7 복원·0호출의 정확한 증거

E7 C2가 partial인 상태임을 유지한 채 native worker 정지·queue 비움·SDK in-flight0을 확인하고 새 인증 문맥으로 복원했다. 독립 검수기는 `--allow-incomplete-generation`으로 저장 복원만 허용하고 `generationReadyForVisualReview=false`, `overallT10Pass=false`를 유지했다.

복원 전후 전체 SDK는 **429111B / 534행 / begin243·terminal243**, SHA `2a1bd76233bf4005e05828657127c0f75576f909b1a467a2ed25464f34241315`로 같다. 금융·예약 파일15개의 목록·크기·해시도 전후 및 보존 파일과 일치한다. 과거 A/B의 positive SDK 이력 canonical SHA도 유지된다. 이 비교가 해당 구간의 count_tokens·generate_content 각0을 뒷받침한다.

comparison v2는 A 목적 `데 브라위너 동점골`과 B 목적 `쿠르투아 선방`의 작업·결과v1을 그대로 가리킨다. API의 job core·결과 전체·comparison·adoptedA 객체와 렌더링 후보 순서 전체를 기존 capsule과 대조했다. 실제 캡처는 두 그룹과 내 클립1, B 원본1:38, A 저장 클립163.5–193.5초·원본178.5초·새로고침을 보여 준다. `restore-accounting-verification.json` SHA는 `a1b5fa50a95fde4d9cbe7a59861f22e1dffe038c0556b824b031b961eeb77af5`다. 직접 오디오를 청취했다고 주장하지 않는다.

**이 PASS는 partial C2 이후 저장 복원·0호출의 통과다.** 성공한 실제 C의 빌드업 탐지까지 통과한 것이 아니므로 전체 T10은 미완료로 남긴다.

## E8 C3 실패와 이후 복원·0호출

E8는 63.45–93.45초와164.5–194.5초 두 reference 창을 선택했다. 후자에는 원래 중립 관측의 continuous178–179초 슛·득점 child가 있었지만5개 원래 child를 받은 유효 matcher cache `matched-6cf4704c4d23e0be048236d483789417f84cd41e51edef5d79aa8db5edec285f.json`의 결과가 `matches=[]`였다. 따라서 이번 실패는178초 창 선택 누락이나 공급자 오류가 아니라 텍스트 검색 누락이 실제 AV 검사 진입을 막은 것이다. 빈 응답에는 내부 이유가 없어 동점 여부·이름 문제를 확정 원인으로 추측하지 않는다. partial/v1·완료 청크0/1·analyzedRanges=[]·후보0을 수락하지 않는다.

C3 뒤 native worker 정지·queue 비움·미종결 SDK0에서 새 로그인 복원을 수행했다. A/B job core·결과 전체·comparison v2·각 목적과 결과v1·후보 순서와 A 채택 전체 객체가 원래 snapshot과 같다. B98.5초, A178.5초와 편집기 새로고침은 같은 원본 version·1920×1080·262.757007초·readyState4로 확인됐다. 이 재생과 원본 GET 전체가0호출 비교 구간 안에 있다.

전후 SDK는 **253 begin/253 terminal / 560행 / 475742B**, SHA `70a5bf47c4f7a6703a9a41762b0022af5a58832679f264df518aaa171551897d`로 같다. 금융·예약16파일의 전체 목록·bytes·SHA도 같다. 따라서 저장 복원과 count_tokens0·generate_content0은 독립 통과했다. E8 실행67파일·Python 소스44개 ZIP·SQLite backup을 보존하고 정상 STOP했다. 이 PASS는 partial C3 이후 저장 복원의 통과이며 **전체 T10은 미완료**다.

## E9 C4의 다른 실패 지점과 이후 복원

C4는18개 neutral source cache의24개 원래 관측을3개 배치로 검색했다. batch0은77초 중복 힌트 둘만85점으로 반환했고, 실제178–181초 continuous·득점 중립 관측이 있는 batch8은 최초503 후 정상 재개에서 `matches=[]`를 저장했다. batch16도 empty였다. 중복 창 skip은 작동했지만 다른 양성이 없어 선택 lineage는63.45–93.45초 창 하나였으며 **178초 창 lineage는 없다**. C3의 child matcher 누락과 같은 실패로 표현하지 않는다. 빈 선택의 내부 이유는 저장 응답에 없으므로 추측하지 않는다.

E9의 창별 child fallback은 실제로 실행됐다.75.45–77.45초 해설 child의 실제74.45–78.45초 AV를 검사해 `non_match/action=null`로 거부했다. 독립 검수의 원본 프레임은 경기51:50·점수1–0의 다른 공격 장면이며,66분대 실제 동점골로 승인하지 않은 거부가 타당하다. 미검사178초 관측을 실제 non_match로 재분류하지 않는다.

partial C4 뒤 native idle·새 로그인에서 A/B v1·comparison v2·각 목적·후보 순서·결과·근거와 A 채택 전체 객체·163.5–193.5초 edit가 보존됐다. B98.5초 모달, A178.5초 편집기와 새로고침은 같은 source version·1920×1080·262.757007초·readyState4로 확인됐다. 모든 재생 GET을 포함한 복원 전후 SDK는 **267 begin/267 terminal / 594행 / 524453B**, SHA `97bf84428b4e2fcf36f9e37725edec9372dcc17434b16f6b3fa06b99cb8e0d7b`로 같고 금융·usage·예약17파일의 목록/bytes/SHA도 같다. count_tokens0·generate_content0은 독립 통과했지만 C4 탐지와 전체 T10은 미완료다.

`e9-independent-C4-review.md` SHA는 `b44b174239c4da9f50d30c883661c80105bca6b19d30587859809ed2dc9f1f1a`다. 실행67파일·소스44 ZIP·SQLite backup을 보존하고2026-12-09 04:02:53 UTC(13:02:53 KST)에 정상 STOP했다.

## E10 C5의 직접 동작·문맥 조건 경계와 이후 복원

C5의 실제 dense 응답은24개 입력 ID를8/8/8개로 정확히 한 번씩 반환했고 누락·위조·중복0, bool/float가 아닌 정수0..100이었다. 실제0점 항목도 캐시에 남는다.178–181초 득점 중립 관측은90점으로 최상위였고 선택 창은164.5–194.5초와63.45–93.45초였다.178–179초 child50점과 다른 창의 fallback도 기존 AV 검사에 도달했다. 이 수치는 검색 우선순위이며 실제 목적 일치 점수나 후보 평가가 아니다.

실제177–180초 direct 응답은 득점을 관측했다고 하면서1:0 표시를1:0 리드를 만드는 골로 해석해 non_match/action=null을 저장했다. 직접 원인은 검색 누락·dense 형식·공급자 오류가 아니라 **짧은 직접 행동 단계에서 경기 상태라는 문맥 조건을 추론해 부정한 응답**이다. 그 raw reason을 실제 점수 변화나 경기 결과의 정답으로 채택하지 않는다. 짧은 영상과1:0 overlay만으로 동점 여부를 새로 확정할 수 없고, 표시 점수가 그 득점으로 갱신된 상태라고 해석할 근거도 부족하다. C5는30초 context로 넘어가지 않았으므로 목적 자격은 미입증이다. 보존된 실제 AV의231246B·SHA `22e0872e24276a80049e95cff4a37dbcfcfb565cf3953ff5fe021fc194c76f03`와 원본/근거 결속을 독립 검증했다.

partial C5 뒤 새 로그인 A/B v1·comparison v2·원래 목적과 순서·결과·근거·A 채택 전체 객체 및163.5–193.5초 edit가 동일하다. B98.5초, A178.5초와 새로고침은 같은 원본version·1920×1080·262.757007초·readyState4로 확인됐다. 모든 재생 GET을 포함한 전후 SDK는 **281 begin/281 terminal / 628행 / 573167B**, SHA `4335ac507be5e3c2e8a39579aa54b00a23c1e58eacd16db647a3ce6bd19f1e51`로 같고 금융/usage/예약18파일의 목록/bytes/SHA도 같다. count_tokens0·generate_content0은 독립 통과했지만 C5 목적 탐지와 전체 T10은 미완료다.

`e10-independent-C5-review.md` SHA는 `ccd70a8e846c92cd74fd0966060b7c7ba953c840fca7a6610e565f05a46ad434`다. 실행67파일·소스44 ZIP·SQLite backup을 보존하고2026-12-09 04:31:25 UTC(13:31:25 KST)에 정상 STOP했다.

## E11 C6의 machine 완료와 실제 의미 실패

C6는 dense24개와178초/77초 창·실제 AV까지 도달했다. 그러나 실제177–180초 City 슈팅·득점은 모델이 Real 득점과1:0 상태라고 오인해 거부했다. 반대로 실제74.45–78.45초 패스·슈팅 차단을75.45–78.117초 동점골로 승인했다. 같은 원본의16개 연속 QA 프레임과 실제 입력8개의 바이트·원본·SHA를 독립 확인했으며 이 다른 장면에는 완성된 골이 보이지 않았다. 짧은 점수판 표시만으로 팀·동점 조건을 새로 확정하지 않는다.

원래61.45–91.45초 context AV 두 타일은 실제 전달됐지만 match 응답은 target4초 video/audio만 인용하고 context-role ID는0이었다. 제공 ASR의 ‘혹시 득점이 됐다면’은 가정 문장이며 실제 득점 확정 발화로 사용하지 않는다. 문맥을 보지 않았다고 단정하지는 않지만 전체 조건 주장이 실제 context 인용에 결속되지 않았다. 구조적으로 유효한 reference proof·pointer가 잘못된 사건에 저장됐고, 후속45.45–75.45초 타깃 검색이 empty여서 최종 후보0이 됐다. 유효 hash·같은 모델 두 단계의 합의는 의미 정확성의 증거가 아니다.

따라서 native completed/v1·평가completed(0후보)는 T10 성공이 아니다. 독립 실제 검수는 **Critical0/Required1/Optional1**이며 잘못된 사건 승인이라는 Required1은 미해결로 유지한다. 중단 요청은 이미04:51:10 UTC에 native 완료가 저장된 뒤 도착했으므로 C6를 cancelled로 기록하지 않는다. 추가 생성은 없었다. 조기 STOP은 브라우저 보호 가드에 차단됐고, 이후 실제 API/웹 PID·birth와 native idle을 재확인해 동결 장벽 근거를 결속한 뒤 복원했다.

C6 뒤 새 로그인 A/B v1·comparison v2·원래 결과·순서·근거·A 채택 전체와163.5–193.5초 edit, B98.5초/A178.5초 원본 재생·새로고침을 독립 확인했다. 전후 SDK는 **301 begin/301 terminal / 670행 / 597369B**, SHA `dbf31c365d6c45e985563ef70f7201e7f9c7aefedf1d1fa42f4e9a2a88e4a851`로 같고 금융/예약/usage19파일의 목록/bytes/SHA도 같다. count_tokens0·generate_content0은 통과했지만 C6 의미 실패를 해소하지 않는다.

`e11-independent-C6-review.md` SHA는 `6a6aab2a71a4b5a1f7b5e27858e757516fff903fba79f0a20ac49f4d8169aee3`다. 실행67파일·소스44 ZIP·SQLite backup·오류/비용을 보존하고2026-12-09 05:00:30 UTC(14:00:30 KST)에 정상 STOP·EXIT했다.

## E12 별도 모델·평가·예산 프로필의 제한 시험

같은 `generativelanguage.googleapis.com`·기존v1에서 exact `gemini-3.8-flash` get/list와 countTokens/generateContent 지원 metadata를 확인했다. 이 metadata 조회에는 영상 전송·count·generation이0이었다. 이후 실제 C7에서 generation end 성공2건을 확인했으며(그중 마지막 응답은 취소 후 정규 미저장), metadata 가용성과 실제 요청 성공·목적 정확성을 각각 구분한다. 기본 제품 모델·다른 프로필·SDK/API/키·배포 설정은 바꾸지 않고 별도e12 프로필/harness만 고정했다.

시험 설정은 명시적 thinking LOW, 입력0.75/출력3.75 USD/1M의 예약 단가(생각 출력 포함), 가격 적용 만료2027-01-01 이후 실행 거부, 평가 SDK 상한40→20 감소다. launcher·실제 configuration·manifest가 LOW를 유지하는지 검증하며 설정을 조용히 지우거나 다른 override를 허용하지 않는다. 이 값은 시험의 보수적 예약 설정이며 실제 청구액으로 표시하지 않는다. 모델 가용성·공식 자료는 별도 로컬 연구 기록에 남겼다.

당시 UTC12-09 원장은90 SDK·1.62 USD 예약이며 소유자 잔액은3.38 USD·210호출이다.3.8의 최악 예약0.0375 USD/SDK에서 실제 총잔액은 **추가90 SDK/3.38 USD**가 우선한다. 생성 몫3.25 USD(최대86 SDK)·평가 몫0.75 USD(20 SDK)는 개별 배분이며 합계106 SDK를 허용하는 뜻이 아니다. 작업4 USD·owner일5·service일10·SDK300·일300·매체/창/검사 상한은 늘리지 않고 날짜·원장도 초기화하지 않는다.

새 모델/profile/thinking은 새 namespace를 만들므로 옛 Lite 관측을 재라벨링·강제 재사용하지 않고 정상 cold scan한다.18개 source 요청만36 SDK가 필요하다. 평가20으로5후보·10쌍 전체가 완료되지 않을 수 있고 오류·cold scan·평가 부족으로 예산이 소진되면 T10은 미완료다. 후보를 자르거나 미평가를 완료로 바꾸지 않는다. 프로필/하네스는 독립 검토·간소화·binding을 통과했고 실제 C7은 취소 종료했다. 위90 SDK/3.38 USD는 실행 전 snapshot이며 종료 후 원장100 SDK/1.995 USD·잔액3.005 USD/추가80 SDK와 구분한다.

## E12 고정 실행과 C7 시작 당시 스냅샷

코드6파일의 동결 SHA를 유지한 `37e5dcef0e56badf2daf83c0dce17237145fcfb4`에서 전체 native989통과/기존POSIX1제외(163.19초)를 확인했다. 로그 SHA는 `2046aef857934856c388307c3d6faf52cfdf3440b5b78a15b7659141813d73eb`다. 독립 코드 리뷰는106개 통과, fresh/cache 인용 검사·canonical tile·direct dependency의4개 변이를 각각 검출하고 원복 후106개 재통과했으며 Critical0/Required0·간소화NOOP다. 이 코드 품질 통과는 E11 실제 의미 Required1의 해소나 새 C7 수락을 대신하지 않는다.

실행 틀은 로컬 소스15개와 공유 router까지16파일 전체 해시를 검토했다. 독립 Python46·JS36·실제PowerShell AST6·구문4 검사를 확인했고, SDK마다 가격 만료 검사 제거 시2개 회귀 실패·LOW 삭제·CANCEL PID/birth 제거 변이를 검출한 뒤 원복·재통과했다. 프로필/실행 틀도 별도 Critical0/Required0·NOOP다.

manifest SHA `b5da5a44bcbb1d4b6e72856feb2d41d9393a5781e3fd8a0eed69647c1ad92d4e`는 실행소스44개·private9·모델/LOW·단가·평가20·만료·bootstrap을 결속한다. run-plan SHA는 `95efc8482125f0d2f904588738b3517f5c7a23f228a8cabc742a4a9b7c72bb49`다. RUN 직전 baseline은 기존 금융19파일과 SDK **604291B/671행/301 begin·301 terminal/pending0**, SHA `51bfaa63fe3023f259b381d64b1fcda249b937b43501ef3f45fd56d898659fe8`로, C6 보존 뒤 새 API hook만 추가된 상태다. 이 값을 실행 중 현재 SDK/원장으로 표시하지 않는다.

C7 `09e76107-911a-424e-add8-a8bc2495ce44`는2026-12-09 05:42:25 UTC(14:42:25 KST)에 같은 전체 원본·목적으로 시작했다. 최초0–20초 창의 generate는503/UNAVAILABLE였다. 다음15초에서 시작한 창은05:44:14.239 UTC(14:44:14.239 KST)에 실제 end 성공, 입력7256·출력241토큰·56.75초를 기록했다. 이는 기존v1·3.8 Flash·명시LOW·실제 멀티모달 요청의 실행 성공1건이다. 골·선방·빌드업 정확성이나 전체 완료·평가·C7 이후 저장 복원·0호출은 아직 검증하지 않았다. 위 문단은 시작 당시 관측이다. 최종 취소·회계·의미 미시험과 후속 복원은 아래 종료 기록을 기준으로 한다.

## E12 C7 실제 종료·사용량·후속 복원

C7 generation5회는0–20초503/UNAVAILABLE,15–35초성공(56.752568초),30–50초504(88.918735초),45–65초504(89.083986초),기존 자동재개1회 뒤0–20초성공(79.890초) 순서다. count5회는 모두 성공했다. 두 deadline이 기존90초 경계에 닿았다는 관측과 공급자 내부 처리·부하 원인의 확정은 구분한다.

failed/v0에서 브라우저가05:47:46.824 UTC에 정상재개1회를 수행했고 root는05:48:10.725 UTC에 취소를 요청했다. 이미 진행 중인 마지막 generation은05:49:24.047991 UTC에 성공했지만 이후 guard가 정규 저장을 막아05:49:24.060267 UTC에 실제 cancelled/v0가 됐다. 요청·cancelling·terminal cancelled를 구분한다. 성공2건은 저장 창2개라는 뜻이 아니며 새3.8 namespace의 정규 관측은 **[15,35] 한 창·모델 주장2사실**뿐이다. 생성 설명을 독립 검증된 사건의 정답으로 승격하지 않는다.

public jobUsage의 입력7256/출력241은 취소 뒤 마지막 성공이 반영되기 전 값이다. raw SDK는 마지막 성공 입력6918/출력413도 별도 기록한다. 두 지표를 같다고 쓰거나 마지막 응답을 버린 것처럼 표시하지 않는다. 실제 SDK10회·예약액0.37499999999999994 USD(약0.375)를 보존하며 실제 청구액으로 주장하지 않는다. C7은 temporal intent·순위·local/direct/context/reference/relation·평가·게시까지 도달하지 않았다. cResult=null·후보0·v0이며 **골·빌드업 정확성과 E12 guard의 실제 의미 효과는 NOT TESTED**다. C6 의미 오류를 C7에서 재현·해결했다고 주장하지 않는다.

05:49:57.233 UTC native barrier는 실제 worker 정지·queue empty·SDK pending0을 확인했다. 이후 fresh login에서 A/B v1·comparison v2·목적·순서·후보·결과/근거와 A 채택 전체 객체·원본 재생/reload를 exact 복원했다. 추천 관련 GET21·전체 API GET53·새 로그인 POST1이 있고 추천 mutation0이다. 모든 재생 GET을 포함한 전후 raw SDK는 **623342B / 693행 / 311 begin=311 terminal / pending0**, SHA `2246cda3604ee9511ecbff3d9b8c2743ae240d7a7ad38d3751abaf7deb688051`로 같고 금융/usage/예약20파일의 목록/bytes/SHA도 같다. count_tokens0·generate_content0은 통과했다. 브라우저는05:50:05.474 UTC에 닫혔다.

E12 당시 화면의 `목적 평가 완료·0/0`은 C7이 평가를 만들었다는 뜻이 아니다. [이전 결과 보존 hook](../frontend/src/services/useRecommendations.ts)은 latest.previousJob인 C6의 실제 published v1·completed-empty 평가를 정상 조회한다. 당시 [패널 표시](../frontend/src/components/RecommendationPanel.tsx)는 C7 취소 뒤에도 분석 중 안내를 쓰고 이전 C6 평가의 job/version 출처를 현재 C7 상태와 분리하지 않아 Required P2가 남았다. **평가 조작이 아니라 현재 취소 작업과 이전 평가 출처의 표시 혼합**이며 C7 EVAL은 실행되지 않았다. 아래 E13은 이전 결과를 보존하면서 이 표시를 수정한 기록이다.

독립 최종 검수 `e12-independent-C7-review.md` SHA는 `4b45b7b4faf5bb461ed0f15eed0229abfcac15ed2f650186fdb6e87cca9c5bca`다. 정상 STOP05:50:52.902 UTC·EXIT05:51:15.123 UTC·controller27799 exit0을 확인했고 `e12-phase-preservation.json` SHA `2e53fb4a82d0702e0ab578f714360ad4481e841ddf4362d5924fb3582a0345a5`에73실행파일·44소스ZIP·SQLite RO backup을 `e12-source37e5-preserved-final`과 함께 보존했다.

## E13 구현·독립 리뷰·실행 고정

작업공간 `tasks/sfr-008-e13-plan.md`는 일반 Council FULL3라운드·live3/provider1·별도 의장의 조건부 `SCAN180` 승인을 받았다(2.625/3.5, 판정 SHA `fddd942880d96b821a4213cdd0de7f56e09d00e08ecd711c8e15664683d5cb16`). 제품5파일을 `7ae0d3a1a8d21989285d4e70186a51d470eac6f2`로 로컬 커밋했다. 선택적 `RECOMMENDATION_SCAN_TIMEOUT_MS`는 연속 원본/자식/direct/context의 기존 scan client에만 적용하며 미설정이면 기존 전역값을 상속한다. 전역 제품 기본60000ms·최대90000ms는 유지하고 이번 시험은 scan180000ms·전역90000ms를 결속했다. legacy·highlight·evaluation의 timeout 소비식과 평가300초 soft bound, 모델3.8 LOW·profileVersion·private9·가격·예산·검증 상한은 바꾸지 않았다. UI는 이전C6의 실제 목적·job/result version을 이전 평가에 표시하고 현재 취소C의 상태와 분리한다. C7 평가를 만들거나 이전 결과를 삭제하지 않았다.

최종 native AI는1007통과·기존POSIX1제외(170.89초), 프런트32파일253통과·TypeScript exit0·빌드 exit0(4.90초)다. backend/contracts는 E13에서 변경하지 않았으며 이전116통과를 새 실행으로 세지 않는다. 제품 독립 리뷰 `e13-product-independent-review.md`는 Critical0/Required0/Optional0·간소화NOOP(SHA `c58d59a5f124e61fb4cd31b388a4487e408a26237e08b4a99424d56ebda462da`)다. 복사본 timeout18·컴포넌트12와6개 변이를 검출·원복했다. 기존 큰 번들 경고는 남는다.

실행 소스는 프로필·검사16개와 공유 router1개를 결속했다. 가격 만료2027-01-01, 실제 SDK client timeout 검증, 원래 capture부터55분의 신규 생성/재개/실제POST 제한과 정상취소, browser wait120분·복원 장벽30분·claim1·resume4·PID/birth/native drain을 유지한다. capture는 CLI 출력 수신 관측이며 토큰 발급·만료의 증명이 아니다. 초기 실행물v1의 취소 확인 표식이 HTTP 성공보다 앞서 기록되는 Required P1을 실제 AST 반례로 검출했다. v2는 성공 응답 뒤 확인하며 실패 뒤 같은 C의 수동 재시도와 다른 작업 취소 차단을 검증했다. v1 실패 근거와 v2 수정을 모두 보존한다.

v2 preparation SHA는 `772d3f496f3aa93616805fc807a73b1bf4001b752930ac5236ba0f6c1e2ead92`다. 별도 복구 독립 리뷰 `e13-recovery-harness-review.md`는 Critical0/Required0/Optional0·간소화NOOP(SHA `35cd4037c4a6b4729be7ed327328d6da3c5de732b0f9ee6f3226865baf509d96`)이며 Python69·JS25·v2 실제PS AST15 및 timeout·POST 나이·55분·취소ACK 변이를 통과했다. 작성자 JS41은 별도 검사다. 앞선 리뷰어의 사용 한도 오류를 리뷰PASS로 세지 않는다. 독립 복사본 router 검사는 TCP EACCES로 실패했고, root의 올바른 native tsx 명령에서는20개 통과(1422.35ms)했다. 첫 tsx loader 누락 로그는 테스트 시작 전0통과의 실행 오류이며 제품 회귀로 분류하지 않는다.

실행 manifest SHA `7228b6628ce3919c6557c7cb7a7be20e9c83104c52dcf3f5e7683e08a3c3c965`는 제품44모듈·private9·모델/LOW·프로필을 결속하고 run-plan SHA `3d19f8a8ca70c39caec1720b4047691244463dad449b2ea13a11874dff2ff91a`는 v2의17소스를 결속한다. C8 시작 전 UTC12-09 원장100SDK·예약1.995 USD/잔액3.005 USD·추가총80SDK는 과거 baseline이며 아래 종료 후 잔액과 구분한다.

## E13 C8 실제 종료·후속 복원

C8 `c5bffffb-da29-49d6-80c1-b7c6691edf58`은2026-12-09 08:20:28.155709 UTC(17:20:28.155709 KST)에 같은 전체 원본·목적 `동점골 직전 빌드업`으로 시작했다. 실제SDK26은 count13성공과 generate13회(6성공·7오류)다. 오류 순서는504/503/503/503/504/503/504이며 예약액은0.9749999999999996 USD(약0.975)다. 첫 generate는178.528361초 뒤504, 다음은142.219194초 뒤 성공했다. 실제180초 client에서 옛90초를 넘긴 전송 성공을 확인했지만 공급자 안정성·의미 정확성·인과를 보장하지 않는다.

정상재개1회 뒤 root의 취소 ACK는08:41:46.736 UTC, 실제 cancelled/v0는08:43:58.050975 UTC다. 마지막 진행 중 generate는08:43:58.020968 UTC에504로 끝났으므로 취소 뒤 성공 응답을 버린 사례로 주장하지 않는다. cResult=null·후보0이며 새3.8 namespace의 정규 source cache는 **[15,35]·[30,50]·[45,65]·[60,80]·[90,110]·[105,125]·[135,155] 7창/15사실**이다. 골을 포함하는165초 창은 없고 reference/direct/target/relation/평가에 도달하지 않았다. **골·직전 빌드업 의미와 E12 guard의 효과는 NOT TESTED, C8 생성 수락은 검증 미완료**다.

08:44:39.293 UTC native barrier는 API PID3204와 실제 birth08:19:36.4598158 UTC를 양성 대조로 확인하고 모든 worker PID/birth 종료·queue0·SDK pending0을 결속했다. 기본 sandbox `Get-Process`의 빈 결과만을 native 종료 증거로 사용하지 않는다. 이후 새 로그인에서 A/B 목적·작업 ID/v1·후보 순서·점수·근거·결과 전체·comparison v2와 A 채택 객체 전체를 exact 복원했다. B98.5초·A178.5초 원본 재생과 편집기 새로고침은 같은 upload·1920×1080·262.757007초·readyState4였다. 독립40검사와 실제 캡처03–06을 통과했다.

모든 재생 GET을 포함한 복원 전후 raw SDK는 **658369B/748행/337begin=337terminal/pending0**, SHA `74dd6f467a472b03b923273b2b85f12a94202646716472e2b3043fed5c852d9f`로 같고 금융·예약·usage21파일의 전체 목록/bytes/SHA도 같다. 장벽 뒤 추천20건은 모두GET이며 page error0·blocked mutation0·count_tokens0·generate_content0이다. 독립 최종 검수 `e13-independent-C8-report.md` SHA는 `938835252cea12b2d1247068f6d10db04e1a2b6ff58eabc7a11974865894716e`다. 이 PASS는 취소C8 이후 저장 복원의 통과이며 성공한 세 번째 C 게시와 전체T10 완료를 대신하지 않는다.

원본 직접 검수에서 City는 적흑색·Real은 흰색이며 파란 유니폼 쿠르투아의 다이빙·178초 골과 직전 연속 공격을 확인했다. B97–100초 실제 선방과106초 리플레이도 별도 원본 contact sheet로 확인했다. QA시각을 생성 입력에 주입하지 않았으며 추가57–59.75초 미탐지는 남긴다. 정상 STOP08:48:24.756 UTC·EXIT08:49:03.876 UTC·controller exit0 후 실행82파일·AI소스44 ZIP·프런트빌드14 ZIP·SQLite RO backup·사실캐시7파일을 `e13-source7ae0-preserved`에 보존했다. phase SHA는 `c43215c95c05339f204c85182806d87b5cd0b0971bf7eaa145fae4c847c89dd3`다.

## 다음 재시도 조건 — E14 미실행

`tasks/sfr-008-e14-retry.md`는 기존 `WAIT_PROVIDER` 분기의 동일 코드 한정 재시도 기록이다. 새e14에는 검토 완료한v2의17소스 경로만 재바인딩하며 profile 바이트·조건·정책·상한을 유지한다. 옛 state/claim/capture/PID/birth/plan/manifest/log를 복사하지 않고 실제 시작에서 관측한 새 identity만 사용한다. 독립 delta 리뷰와 새 manifest/plan 전에 실제 실행하지 않는다. 시작 목표09:20 UTC(18:20 KST) 이후는 예정 선택이며 예약 자동화나 실행 완료가 아니다. 이 문서 동결 시점에 실제C9은 없다.

UTC12-09 원장은126SDK·예약2.970000000000004 USD이고 잔액은약2.03 USD·**남은 총54SDK**다. source·matcher·AV·관계·평가·오류 전부 이54 안에 포함한다. 같은 실제 의미 지문으로 읽히는7창만 정상 재사용하며 남은cold11창의 source 요청만22SDK가 필요하다(전체cold18창일 때36SDK와 구분). 예산·날짜·원장·가격·모델·상한을 올리거나 초기화하지 않는다. 비어 있지 않은 정상C 게시·전체평가·정확한 원본AV·같은플레이 직전 인과와 그 뒤 exact A/B/채택 복원0을 모두 확인하기 전에는 T10을 완료하지 않는다.

## 로컬 품질 검사·회계 보존

| 단계 | 확인 결과 |
| --- | --- |
| E4 | 독립 Critical0/Required0, 간소화NOOP. AI868통과/기존POSIX1제외, 웹248개·32파일·TypeScript/Vite build, 백엔드116개·Python 계약/TypeScript 통과 |
| E6 | 진단만 추가해 wire·validator·private policy를 바꾸지 않음. native872통과/기존POSIX1제외(158.88초). 실제 C1 원문 보존으로 원인 확인 |
| E7 | 원문 인용 없는 요청의 provider literalQuote null 제약·v4 격리. native886통과/기존POSIX1제외(163.18초). 실제 C2 생성은 미완료이며 저장 복원·0호출은 독립 통과 |
| E8 | source3587의 최종 native895통과/기존POSIX1제외(164.44초), 독립 Critical0/Required0/Optional0·간소화NOOP. manifest44소스·v5. 실제 C3는 생성 수락 실패, 이후 저장 복원·0호출은 독립 통과 |
| E9 | source5736·v6의 최종 native920통과/기존POSIX1제외(167.77초), 독립 Critical0/Required0·간소화NOOP. 하네스17+36·PowerShell구문3 통과. 실제 C4 생성 수락 실패, 후속 복원·0호출 통과 |
| E10 | sourceba8·v7의 최종 native956통과/기존POSIX1제외(165.03초), 독립 Critical0/Required0·간소화NOOP. 하네스17+36·PowerShell구문3 통과. 실제 C5 수락 실패, 후속 복원·0호출 통과 |
| E11 | sourcef120·v8 최종 native972통과/기존POSIX1제외(157.67초), 실행 전 독립 코드 품질0·간소화NOOP·하네스17+36/PS3. 실제 C6 검수의 Required1은 미해결이며 T10 실패, 후속 복원·0호출은 통과 |
| E12 | source37e5·v9 native989통과/기존POSIX1제외(163.19초), 독립 코드106통과·4mutation 검출/원복·품질0/NOOP. 별도 실행물16파일·Python46/JS36/PSAST6/구문4·만료/LOW/CANCEL 변이 검출·원복·품질0/NOOP. C7 cancelled/v0·생성 수락실패/의미 정확성미시험·후속 복원/0호출 통과. 당시 표시 Required P2는 E13에서 수정 |
| E13 | source7ae0·v9 native1007통과/기존POSIX1제외(170.89초), 프런트253·타입/빌드exit0·제품품질0/NOOP. 실행v2 Python69/JS25/PS15·독립품질0/NOOP, root native router20통과. C8 cancelled/v0·후보0·의미미시험, 후속 독립40복원·0호출 통과 |

E8 첫 전체 검사에서는 동률 순서 단언1건이 실패하고 894개가 통과했다. 동률을 다루는 테스트 단언만 수정한 뒤 최종 전체895통과를 확인했다. 최초 실패 로그와 최종 통과 로그를 각각 보존하며 최종 수락은 후자의 동결 바이트를 기준으로 한다.

E6 보존 시점은 SDK223쌍/488행/377267B·금융14파일, E7은 SDK243쌍/534행/429111B·금융15파일, E8은 SDK253쌍/560행/475742B·금융16파일, E9는 SDK267쌍/594행/524453B·금융17파일, E10은 SDK281쌍/628행/573167B·금융18파일, E11은 SDK301쌍/670행/597369B·금융19파일, E12는 SDK311쌍/693행/623342B·금융20파일, E13은 SDK337쌍/748행/658369B·금융21파일이다. 새 실제 호출을 append한 이력이며 감사나 예약액을 초기화하지 않았다. A32 SDK·0.576 USD, 성공 B26 SDK·0.468 USD, 구 C36 SDK·0.648 USD, C1누적12 SDK·0.216 USD, C2 20 SDK·0.36 USD, C3 10 SDK·0.18 USD, C4 14 SDK·0.252 USD, C5 14 SDK·0.252 USD, C6 20 SDK·0.36 USD, C7 10 SDK·약0.375 USD, C8 26 SDK·약0.975 USD는 보존돼 있다. 금액은 **예약액**이며 실제 청구 비용으로 표시하지 않는다.

## 승인·기동의 과거 이력

E4 최초 RUN은 지정 MP4·파생 영상/음성/근거의 구체적인 Google Gemini API 전송 승인이 명확하지 않다는 자동 검토 거부로 실행하지 못했다. 대기·START만 수행했고 모델 호출0이었다. 이후 사용자가 해당 payload와 목적지 `generativelanguage.googleapis.com`을 명시 승인해 이 승인 대기는 해소됐다. 현재 미완료 사유를 승인 답변 대기로 표현하지 않는다.

초기 날짜 문자열과 `ConvertFrom-Json`의 DateTime 타입 비교 오류는 실제 UTC ticks 비교로 수정·독립 재검토했다. 기동 실패·정확 PID/birth 종료·기존 계획/로그와 E4 정상 STOP·EXIT 이력은 보존한다. 이후 각 실행은 고정 제품 커밋·프로필·소스44개·별도 manifest/출력 디렉터리에 결속했다. 이전 실행 자료와 실패를 새 실행 성공으로 덮어쓰지 않는다.

## 로컬 근거와 다음 수락 게이트

작업공간의 `.cache/sfr008-t10-real-validation-20261204/`에 다음을 보존한다. 이 경로들은 로컬 증거 식별자이며 저장소 배포 파일이라는 뜻은 아니다.

- `continuation-a-snapshot.json`, `completed-b-snapshot.json`: 실제 A/B·채택·결과·양성 SDK capsule.
- `e4-kjh-delivery.json`: 이미 전달한 `4da6847…`와 검증 코드4cb·main 미변경.
- `e6-phase-preservation.json`, `e6/attempt01/diagnostic-0012.json`: sourcef741의 같은 C1 진단·12SDK·회계14 보존.
- `e7-literal-wire-implementation.md`, `e7-reference-selection-analysis.md`: source9a의 수정·실제77초 중복 슬롯 원인.
- `e7/attempt01/actual-web-results.json`, `e7-independent-actual-review.md`, `e7-independent-visual/`: partial C2·실제 저장 복원 화면·원시 회계 불변의 독립 검수.
- `e7-phase-preservation.json`, `e7-source9a807-preserved/`: SDK243쌍·금융15·SQLite backup·실행 소스 보존.
- `e8-reference-diversity-implementation.md`, `e8/preparation-report.md`, `e8-window-selection-independent-review.md`, `e8-harness-independent-review.md`: E8 변경·실행 틀·독립 코드/하네스 리뷰.
- `e8-ai-native-full.log`, `e8-ai-native-final.log`: 최초 동률 단언 실패와 수정 후 최종895통과를 구분한 로그.
- `e8/runtime_manifest.json`, `e8/run-state.json`: source3587·소스44·v5와 실제 C3 작업 ID의 결속.
- `e8-independent-C3-review.md`, `e8-independent-C3-root-cause.json`, `e8-independent-C3-restore-audit.json`, `e8-phase-preservation.json`: C3의 유효 empty text matcher·AV gate0과 이후 저장 복원·전체 회계0변화 및67실행파일·소스44 ZIP·SQLite backup 보존.
- `e9-council-verdict.md`, `e9-council-audit.md`, `e9-reference-scheduling-implementation.md`: BOUNDED_AV 계획과 v6 구현·검사.
- `e9-independent-C4-review.md`, `e9-independent-C4-root-cause.json`, `e9-independent-C4-restore-audit.json`, `e9-phase-preservation.json`: 실제 coarse subset 누락·정상77초 AV 거부와 후속 복원267쌍/금융17 불변·실행 보존.
- `tasks/sfr-008-e10-plan.md`, `e10-council-verdict.md`, `e10-council-audit.md`: DENSE_RANK 계획·일반 Council 최종 판정. 의장 판정 SHA `6495981ae042c299a11447efb907bbe8822d6c1cb3067569d6a3172c995c45d8`. 실제 dense 계약 통과와 C5의 직접 단계 실패는 별도 기록했다.
- `e10-independent-C5-review.md`, `e10-independent-C5-root-cause.json`, `e10-independent-C5-restore-audit.json`, `e10-phase-preservation.json`: 실제177–180초 AV·모델의 문맥 추론과 후속281쌍/금융18 불변·실행 보존.
- `tasks/sfr-008-e11-plan.md`, `e11-council-verdict.md`, `e11-council-audit.md`: ROLE_SPLIT 계획과 일반 Council 판정. 의장 SHA `ee538aa97ccd0396988ac5616deca955adb6442d79ef15fae4b26c197034cb2e`. sourcef120의 구현·972통과와 실제 C6 의미 실패를 구분했다.
- `e11-independent-C6-review.md`, `e11-independent-C6-media-manifest.json`, `e11-independent-C6-restore-audit.json`, `e11-phase-preservation.json`: 실제 입력8개·잘못된 reference·Required1과 후속301쌍/금융19 불변·STOP/EXIT 보존.
- `tasks/sfr-008-e12-plan.md`, `e12-council-verdict.md`, `e12-reference-context-implementation.md`: CITE_STRONG_LOW 계획·문맥 인용 guard와focused382. 의장 SHA `ca63c276cf175e224901852b6079a297497a3f1cc247f1902bc728d02d7aff9c`.
- `e12-model-availability.json`, `e12-gemini-model-profile-research.md`, `e12-evaluation-allocation-supplement.md`: 모델 metadata GET/LIST·예약 단가/만료·LOW·평가20·총잔액90 SDK의 준비 근거. 실제 C7 최종 수락은 별도 대기.
- `e12-context-av-independent-review.md` SHA `359e091f8488ea9092095a5bb1bab821616b695426e9fcff95d3b11eb9c01470`, `e12-harness-independent-review.md` SHA `f5fc94fc97ee7cb5fc49bca14fcec25be38b31fcfbc1db76188d400d8c723bdb`: 제품/실행 틀의 별도 품질0·NOOP.
- `e12/runtime_manifest.json`, `e12/run-plan.json`, `e12/run-state.json`, `e12/pre-c-start-baseline.json`: source37e5·모델3.8 LOW·C7 실행 ID·실행 전 기존 회계 보존의 결속.
- `e12-independent-C7-review.md`, `e12-independent-C7-observation-terminal.json`, `e12-independent-C7-restore-audit.json`, `e12-independent-C7-network-audit.json`, `e12-phase-preservation.json`: 실제 취소·late success/미저장·정확성미시험·311쌍/금융20 복원0·정상종료·표시출처 P2.
- `tasks/sfr-008-e13-plan.md`, `e13-council-verdict.md`: 조건부SCAN180 일반 Council 계획 승인.
- `e13-ai-native-full.log`, `e13-frontend-full.log`, `e13-frontend-types.log`, `e13-frontend-build.log`: 최종 AI1007/기존skip1·프런트253·타입/빌드 근거.
- `e13-product-independent-review.md`, `e13-recovery-harness-review.md`, `e13/preparation-verification-v2.json`: 제품과 취소복구v2 실행물의 별도 품질0·간소화NOOP. 작성자 검사와 독립 검사를 구분한다.
- `e13-router-native.log`, `e13-router-native-tsx.log`: 첫 loader 실패(테스트 시작 전)와 올바른 native router20통과를 각각 보존했다.
- `e13/runtime_manifest.json`, `e13/run-plan.json`, `e13/run-state.json`, `e13/attempt01/actual-web-results.json`, `e13/attempt01/idle-native.json`: source7ae0·private9·scan180/global90·실제C8·native idle 결속.
- `e13-independent-C8-report.md`, `e13-independent-C8-restore-check-v2.json`, `e13-independent-C8-original-163-181-contact.jpg`, `e13-independent-C8-B-live-replay-96-110-contact.jpg`, `e13-phase-preservation.json`: 실제 공급자 오류·취소·의미미시험, 기존A/B/채택 복원40검사·모델0·7창/15사실·정상종료 보존.
- `tasks/sfr-008-e14-retry.md`: 동일 코드·동일 프로필의 다음 한정 재시도 조건. 실제C9·예약 자동화·T10 완료 근거는 아니다.

다음 실제 실행은 E14 조건·독립 delta 리뷰·새 실행 결속을 통과한 뒤에만 진행한다. 실제C의 비어 있지 않은 정상 게시·전체평가·물리 동작·모든 문맥 조건·골 직전 인과를 원본AV로 독립 수락하고, 그 뒤 native idle·새 로그인·A/B/채택 재생과 전체SDK·예약 파일0변화를 다시 확인해야 한다. 공급자 실패·불일치·unknown·partial·평가/예산 부족이면 복원PASS와 별개로 T10을 미완료로 유지한다. 최종 전달은 이 상태를 정확히 기록해 `kjh`에만 수행하고 main·배포는 진행하지 않는다.
