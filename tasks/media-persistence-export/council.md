# Council quick: 보관·출력 연결

Panel: architecture triad Ada(형식 불변식,1.5), Feynman(실행/전송 증거,1), Aristotle(상태/범주 구분,1). 같은 host provider의 독립 하위 에이전트3석,2라운드. 의장 root는 토론 멤버가 아닌 coordinator; single-provider fallback, 외부 모델 호출0. 정확한 host 모델명은 별도 조회하지 않았다.

R1: Ada는 owner/project/upload/generation/clip/edit 고정·서버 저장 barrier·전체 deadline·첫byte재검사를 조건으로 수락했다. Feynman은 짧은 FFmpeg와32MiB초과 스트림의 증거를 분리하고 세 시점 취소/미반복 제너레이터 정리를 요구했다. Aristotle은 등록·원본 보관·출력 가능의 상태를 분리하고 자막OFF/저장전사/수동문구 및 runtime/build capability를 명시하라고 요구했다.

R2는 Member A/B/C로 익명 peer 요약과 원문 anti-conformity 지시를 전달했다. Ada는 high, Feynman/Aristotle은 med, 모두 guarded-sync·DEALBREAKER:no. Aristotle은 전송·정리 검증이 초기 수락 근거에 빠졌다는 구체 공백을 인정했다. 다른 멤버는 기존 불변식을 유지하고 시험을 보강했다.

Vote: guarded-sync=1.5+0.75+0.75=3.0, 전체 base3.5의2/3=2.333333을 통과. 만장일치의 의미는 조건부 구현 방향이며 제품 동작 통과를 의미하지 않는다. 소수 반대는 없지만 전송·취소·폰트·실행 시간의 불확실성은 남는다.

## 의장 판정

기존 저장소와 Run에서 bounded sync로 진행한다. 새 Jobkind·DB/버킷 재구축을 이번 범위에 넣지 않는다. PythonFFmpeg120초/렌더·전송 전체180초, 출력128MiB·동시1개, generation고정, cleanup까지slot유지를 동결한다. 실제33MiB초과 전송·느린reader·encode중/첫byte전/전송중 취소와 자막/비율 실제 FFmpeg를 별개 시험한다. clip30~60초 전체가 제한 시간 안에 끝난다는 보장은 하지 않는다.

Acceptable compromises: 기존 Node와 같은full/speaker·기본자막으로 연결하며 수동crop/zoom/단어강조·자료/분할 합성은 계속 명시적 미지원이다. 동기 렌더는 중간 완료율을 꾸며 표시하지 않고 유한한 처리/취소 상태만 제공한다. 컨테이너 CJK 폰트를 명시하되 Windows폰트 시험과 Linux이미지의 실제 검증을 구분한다.

Kill criteria: 이 변경 검증에서 33MiB초과 전송/취소회수/길이검사가 실패하면 렌더 활성화를 보류한다. 기존 계정/버전/원본 경계를 보존하지 못하면 등록 성공 처리를 보류한다. CPU1표본이 상시120초를 넘는 것으로 측정되면 후속 background renderer를 설계한다. 미확인 동작을 성공으로 바꾸지 않는다.

Concrete next step: protocol.md 기준으로 실패 회귀를 작성한다.

Unresolved: 실제 배포 이미지/Cloudflare브리지의 처리 시간과 Linux CJK 출력은 로컬·이미지 환경 가용성에 따라 별도 기록한다. 운영 배포·새 Gemini 시험은 하지 않는다.

Confidence: medium, 기존 업로드 구조는 재사용 가능하지만 새로운 스트림/취소 결합은 아직 검증 전이다.

---
Session Metadata: schema_version1; mode quick; panel_size3; rounds_run2; enforcement_calls0; enforcement_breakdown none; tools_used collaboration+local read; provider_count1; fallbacks_triggered chairman_single_provider; live3/degraded0/offline0; token_estimates ~unknown; duration ~unknown.
