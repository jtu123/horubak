# Council quick — 전체 원본 사건 누락 수정

2026-12-04. 사용자 요청은 SFR-007 수정·실제 영상 재검증·통과시 데모 분석 범위 선택 활성화다. 이전 원격 시험 금지는 이번 직접 요청 범위에서 갱신됐으나 별도 예산·공개 접근·커밋 메시지의 승인 조건은 유지한다.

## 패널·의장

설치된 `council/SKILL.md`의 debugging triad Feynman·Socrates·Ada, quick 2라운드를 실행했다. 각 실제 persona의 reasoning_method는 first-principles-reconstruction·elenchic-questioning·formal-stepwise-verification이다. 도메인 가중치는 토론 전에 Ada 1.5, 나머지1로 고정했다. 최종 합성은 패널 토론에 참여하지 않은 root coordinator가 맡았다. 같은 호스트 제공자의 에이전트이며 정확한 모델 식별자는 노출되지 않았다. 다중 외부 제공자 모델 검증을 주장하지 않는다.

## 원안·토론

선택지는 A 희소 프레임/중앙 발췌 확대, B SFR-008 불변 생성 코어만 선별 포팅·회귀·실제 수락, C 전체 SFR-008 완료 대기다.

- Feynman: 관측하지 않은 실제 사건은 판단할 수 없다. B를 지지하되 전체 탐색창의 성공·경계·실제 AV와 필수 단계 전체의 비용을 증명해야 한다.
- Socrates: 별도 호출 자체는 독립 증거가 아니다. 목적·앞선 요약을 사실처럼 재사용하지 않고 원본으로 반증해야 한다. 구버전 실행기가 새 정책을 무시하면 안 된다. 이전 원격 금지 반론은 최신 사용자 직접 요청 확인 후 철회했다.
- Ada: 요청 합집합 coverage, source/정책 지문, actual AV target/범위, 체크포인트·partial·완료 판정이 하나의 포팅 경계다. 미수락 커밋을 복사한 사실은 정확성 증거가 아니다.

Round2에서는 Member A/B/C로 익명화한 의견과 anti-conformity 문구를 전달했고, 전원 조건부 지지에 대해 ‘평가/그룹 없이 분리 불가 또는 관문 실패 시에도 B를 고집할 것인가’라는 반사실을 검토했다. 전원 안전한 분리가 안 되면 C로 전환하며 실영상 실패시 활성화를 보류한다고 답했다. 3개 좌석 모두 STANCE=조건부생성코어, CONFIDENCE=med, DEALBREAKER=yes였다. 이 yes는 실패 조건을 강제한다는 의미로 보존하며 무조건 출시 찬성으로 해석하지 않는다.

## 판정·타협

**B로 로컬 구현 진행, 실제 수락 전 운영 OFF 유지.** 평가·점수·중복·그룹·UI 개편은 제외한다. 현재 생성 v1·30~60초·원본 타임코드·기존 결과/채택 클립 읽기를 유지한다. 불변 `3594da7`의 생성 코어를 검토해 재사용하되 새 정책은 opt-in으로 결속하고 실제 관문을 독립 실행한다.

기본 가중치 합3.5, 합의선2.333. 조건부생성코어는 Feynman0.75 + Socrates0.75 + Ada1.125 = **2.625**, 기준 통과. 무조건 포팅/즉시 활성화 지지0이다.

## Kill 기준·다음 단계

2026-12-04 이후 로컬/실영상 관문에서 다음 중 하나가 관측되면 활성화 판정은 무효다: 미관측 구간 completed, 실제 득점 누락·세리머니/리플레이 오표시, 실제 입력/근거의 지정 경계 초과, 원본 시간·ID/복원 손실, 구버전 정책 무시, 승인 예산 초과, 평가/그룹 없는 안전한 분리 실패. 원인을 수정·재검증하고 분리 불가이면 기존 SFR-008 완료를 기다리는 C로 전환한다.

**단일 다음 행동: 생성 코어 선별 변경과 v1 호환 회귀를 별도 작업 폴더에 구현한다.** 이어 독립 리뷰·간소화·로컬 검증을 마친다. 실제 호출 전에 탐색/국소관찰/목적대조/검증/재시도를 포함한 유한 상한과 접근 실행안을 준비해 필요한 사용자 승인을 받는다. 실제 전체 원본 및150~200초 수락 후에만 승인된 커밋·배포·활성화를 진행한다.

불확실성은 실제 탐지 품질·최악 호출 수·공급자 지연·새 정책과 기존 실행기의 호환성이다. 자신감은 중간이며 한 경기의 수락을 모든 분야의 정확도로 확대하지 않는다.

## 실행 신뢰성

실좌석3·degraded0·offline0, 시뮬레이션0, 외부 유료 모델0. 최초 두 응답은 ‘도구 실행 금지’를 파일 읽기까지로 해석해 persona를 확인하지 않았다. coordinator가 실제 `council-*.md` 경로와 read-only 허용을 정정한 뒤 두 Round1을 다시 받았고 위 합성에는 보완 응답만 사용했다. 임의로 persona를 읽었다고 기록하지 않았다.

---
Session Metadata: schema_version=1; mode=quick; panel_size=3; rounds_run=2; enforcement_calls=3; enforcement_breakdown={agreement_check:3,dissent_quota:0,novelty_gate:0,anti_recursion:0,missing_stance:0}; protocol_corrections=2; tools_used=collaboration+read-only files; provider_count=1; fallbacks_triggered=none; input_tokens_estimate=~unknown; output_tokens_estimate=~unknown; duration_seconds=~unknown.
---
