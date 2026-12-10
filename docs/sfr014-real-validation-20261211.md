# SFR-014 실영상 검증 · 2026-12-11 KST

이 문서는 지정 원본의 로컬 추적과 자동 구도 MP4를 검증한 근거다. 인증 API·편집기 저장/복원·브라우저 동등성은 다른 통합 검증의 범위이며 여기서 통과를 주장하지 않는다. Agent Skills `incremental-implementation`과 설치된 Agency Agents `testing-evidence-collector` 지침을 적용했다.

최종 재검증은 원본 native PTS에서 크롭을 적용한 뒤 `fps=30:round=up`과 CFR 출력을 적용한 코드 기준이다. 초반 held frame은 `-noaccurate_seek`로 보존하며, 브라우저와 같은 `ceil((nativePTS-clipStart)*30-1e-4)` 규칙을 사용했다. 이전 실행 근거는 `v1-before-cfr/`와 `v2-before-native-pts/`에 보존했다.

## 원본과 사전 표본

- 원본: `DeBruyne_RealMadrid_ManCity_UCL_2023_1080p60.mp4`
- 151,254,600 bytes, 표시 크기 1920×1080, 262.757007초.
- 원본 SHA-256: `9ebfd63304ea2d80a25dd4af378ed0b07619e0be01601592e89a84617b8ac0bc`.
- 추적 실행 전과 실제 MP4 생성 후 원본 지문이 동일하다. 원본 파일을 수정·덮어쓰기·초기화하지 않았다. 검증 전용 LocalStore 아래 원본을 읽는 하드링크를 만들었으며 원본/링크의 내용은 변경하지 않았다.
- 추적 결과를 보기 전에 원본 접촉 시트와 독립 프레임을 직접 확인하여 10개 시각, 대상의 보이는 상자, 크롭 가능 여부를 [labels-pre-inference.json](../.cache/sfr014-real/labels-pre-inference.json)에 고정했다. 이는 수동 근사 상자이며 모델 출력 상자가 아니다. 라벨 지문 `e676d3782107901154c9da9a410d8f1805ba3bfa5539c7ccc5e14b8573057f75`.
- 대상은 23·24·25초 데 브라위너, 26·39·40·41·48·49·50초 파란 유니폼의 쿠르투아다. 원본에서 이미 가려진 대상은 보이는 부분의 상자로 평가했다.
- 9:16 최대 내접 크롭은 606×1080 픽셀이다. 근접 상자가 이 폭보다 큰 23·24·25·26·50초와 가로로 다이빙한 41초는 사전에 크롭 불가능으로 표시했다. 크롭 가능 표본은 39·40·48·49초의 4개다.
- [원본 접촉 시트](../.cache/sfr014-real/contact-sheet-0-80.png), [라벨용 원본 프레임](../.cache/sfr014-real/contact-labels-pre-inference.png)을 직접 확인했다. 인접 표본 사이의 컷을 관찰했지만 프레임 단위 컷 정답을 별도로 라벨링한 것은 아니다.

## 실제 로컬 추적

기존 `full_tracking_engine_media.iter_frames`, `NanoDetDetector`, `TrackAssembler`, `full_tracking_job.frame_histogram/scene_cut`를 사용했다. `LocalStore.source_url`의 원본 세대 확인과 localhost Range 응답을 사용했다.

- 원본 0~60초를 2 fps로 관측했다. 전체 262.757007초를 분석한 것으로 표시하지 않는다.
- 로컬 모델 로드·분석 실행은 1회, 프레임별 추론은 120회다. Gemini·외부 공급자 호출은 0건이다. 원본은 외부로 전송하지 않았다.
- 15.5초 처리, 10장면, 227트랙, 1,014관측, 원시 JSON 293,731 bytes.
- 현재 backend `validateTrackingResult(..., {start:0,end:60,sampleFps:2}, true)` 검증 통과.
- [검증된 추적 창](../.cache/sfr014-real/validated-window.json), [실행 기록](../.cache/sfr014-real/tracking-execution.json), [실행 스크립트](../.cache/sfr014-real/run_tracking.py).
- 검증된 창의 파일 지문: `0e35f0b119cbef361aa4b6d69a9c5fe90afc226c58229ec678849aa8d212f842`.

## 대상 보존과 전체 보기

현재 backend `buildCropPlan`의 기본 추천으로 원본 **20.125~50.125초** 계획을 생성했다. 사전 라벨에서 크롭 가능한 4개 표본을 분모로 삼고, 전체 보기 fallback은 성공에서 제외했다.

| 사전 원본 시각 | 관측 대상 | 판정 | 계획의 대상 상자 보존율 |
|---|---|---|---|
| 23초 | 데 브라위너 근접 | 전체 보기 / unfittable | 100%, 크롭 성공으로 계산하지 않음 |
| 24초 | 데 브라위너 근접 | 전체 보기 / unfittable | 100%, 크롭 성공으로 계산하지 않음 |
| 25초 | 앞선 선수에게 일부 가려진 데 브라위너 | 전체 보기 / gap | 100%, 크롭 성공으로 계산하지 않음 |
| 26초 | 쿠르투아 근접 | 전체 보기 / gap | 100%, 크롭 성공으로 계산하지 않음 |
| 39초 | 흰 수비수 뒤의 쿠르투아 | 크롭 가능, crop | 100% |
| 40초 | 흰 수비수에게 일부 가려진 쿠르투아 | 크롭 가능, crop | 100% |
| 41초 | 가로 다이빙 쿠르투아 | 전체 보기 / unfittable | 100%, 크롭 성공으로 계산하지 않음 |
| 48초 | 페널티 지역 쿠르투아 | 크롭 가능, crop | 100% |
| 49초 | 골문 앞 쿠르투아 | 크롭 가능, crop | 100% |
| 50초 | 쿠르투아 등 근접 | 전체 보기 / gap | 100%, 크롭 성공으로 계산하지 않음 |

- 독립 크롭 가능 표본 **4/4 = 100%**에서 상자 면적의 90% 이상을 보존했다. 이 4개 표본에 한정하여 초기 95% 목표를 충족했다.
- 전체 사전 표본 10개 중 crop 4개, 전체 보기 6개다. 전체 계획은 900프레임 중 crop 282, 전체 보기 **618/900 = 68.67%**다. 전체 보기 사유는 gap 483프레임, unfittable 135프레임이다.
- 이는 대상 보존 기하학의 결과다. 기본 추천 트랙이 쿠르투아의 의미상 신원을 인식했다는 증거는 아니다. 39·40초 추천 t128은 흰 선수와도 겹치며 48·49초 추천 t166의 구도 안에 파란 골키퍼가 함께 들어왔다. 장르 전체 정확도나 골·선방 의미 탐지의 성공으로 확대 해석하지 않는다.
- [계획](../.cache/sfr014-real/auto-plan.json), [평가 원자료](../.cache/sfr014-real/quality-default.json), [원본·수동 상자·추적·계획 오버레이](../.cache/sfr014-real/auto-plan-overlays.png).
- 계획 파일 지문: `f4882d9faf4043f31ac885c4c57ab75e798ea3d74d970ca275367301c26b9df9`.

## 실제 production 렌더와 디코딩

`validate_request`로 계획을 확인한 뒤 **production `RenderSession.encode()`를 직접 호출**했다. 실제 인증된 HTTP 요청 흐름을 대체하는 테스트로 표시하지 않는다. 원본 `source_store/source_url/probe` 검증과 기존 처리/출력 제한이 적용됐다.

- [실제 MP4](../.cache/sfr014-real/actual-auto-crop.mp4): 9,156,432 bytes, SHA-256 `72b974804fcc2129347e8ef4b19a4e154d2d61ba3640c118686b18f45c507eed`.
- 41.469초 처리로 120초 처리 제한 이내, 128 MiB 출력 제한 이내다.
- H.264 1080×1920, square pixels, `r_frame_rate=30/1`, `avg_frame_rate=30/1`, 디코딩한 영상 프레임 900개, AAC 44.1kHz stereo. 영상·음성·컨테이너 길이가 모두 30.000초다.
- 원본 음성을 20.125초에서 추출한 8kHz mono PCM과 출력 0초의 PCM을 ±100ms 범위로 교차상관 비교했다. 최적 지연은 **0ms**, Pearson 상관은 **0.99852**였다. 이 측정은 음성의 원본 대비 이동을 확인한 것으로, 사람이 입모양을 따로 라벨링한 검증은 아니다.
- 임시 명령 파일 5,111 bytes, 세션 종료 후 임시 렌더 디렉터리 정리 확인. 저장한 검증용 MP4·근거는 별도로 유지했다.
- 출력 격자 시각은 `20.125 + n/30`이다. 원본 표시 프레임은 그 시각 이하의 마지막 native PTS를 사용한다. 해당 native PTS의 계획 인덱스는 브라우저와 동일한 `ceil((nativePTS-20.125)*30-1e-4)`이며 0~899로 제한한다. 아래 7개 모두 출력 프레임 번호와 계획 인덱스가 일치했다.
- 정수 표본의 출력 샘플도 같은 ceil 규칙으로 선택했다. 출력 격자는 표본보다 25ms 뒤이며, 실제 native 프레임은 그보다 0~10.367ms 앞선다. 원본 PTS는 ffprobe로 독립 읽었고 `source-native-pts.json`에 보존했다.
- 첫 출력 프레임은 원본 **20.120100초** 프레임을 보존했다. 클립 시작 20.125초보다 4.9ms 앞선 실제 held frame이며, 임의로 다음 프레임을 당겨 채운 것이 아니다. 시작 프레임의 독립 원본 비교 MAE는 1.596/255다.

| 사전 표본 | 출력 격자의 원본 시각 | 실제 원본 native PTS | 출력 PTS | 출력 프레임 = 계획 인덱스 | 관측 모드 | 원본 대비 크롭 면적 | 수동 상자 보존율 | 540×960 비교 MAE / 255 |
|---|---:|---:|---:|---:|---|---:|---:|---:|
| 첫 출력 | 20.125000 | 20.120100 | 0.000000 | 0 | crop | 31.5625% | 사전 라벨 없음 | 1.596 |
| 23초 | 23.025000 | 23.023000 | 2.900000 | 87 | full | 100% | 100% | 0.786 |
| 25초 | 25.025000 | 25.025000 | 4.900000 | 147 | full | 100% | 100% | 0.696 |
| 39초 | 39.025000 | 39.022317 | 18.900000 | 567 | crop | 31.5625% | 100% | 2.058 |
| 40초 | 40.025000 | 40.023317 | 19.900000 | 597 | crop | 31.5625% | 100% | 1.874 |
| 48초 | 48.025000 | 48.014633 | 27.900000 | 837 | crop | 31.5625% | 100% | 1.736 |
| 49초 | 49.025000 | 49.015633 | 28.900000 | 867 | crop | 31.5625% | 100% | 1.655 |

원본을 독립 디코딩하여 같은 계획 사각형으로 만든 기대 이미지와 출력 이미지를 비교했다. MAE는 관측값이며 사전 등록된 1% 좌표 오차 수락 지표를 대신하지 않는다. 수동 원본 상자를 출력에 투영한 보존율과 실제 이미지를 함께 확인했다.

직접 확인한 출력에서 23·25초 근접 장면은 검은 여백과 함께 원본 전체로 보였고, 39·40·48·49초에는 파란 골키퍼의 보이는 영역이 세로 화면 안에 있었다. 25초 원본의 다른 선수 가림과 40초 흰 선수 가림도 출력에 그대로 남았다. [디코딩 비교 시트](../.cache/sfr014-real/decoded-comparison-sheet.png), [프레임별 수치](../.cache/sfr014-real/decoded-quality.json), [렌더 실행 기록](../.cache/sfr014-real/render-execution.json), [추가 지문·음성 수치](../.cache/sfr014-real/additional-metrics.json).

초기 v1 실행에서는 영상 스트림 마지막 패킷 길이가 짧아 `duration=29.966992`, `avg_frame_rate=27000/899`로 기록됐다. CFR 명시 뒤의 v2에서 30초·30/1로 수정됐으며, native PTS·초기 held frame·음성 trim 수정까지 반영한 이 최종 v3에서도 영상/음성 각 30.000000초, 평균 30/1, 900프레임을 다시 확인했다. 초기 v1과 CFR v2 근거는 각각 [v1-before-cfr](../.cache/sfr014-real/v1-before-cfr/)와 [v2-before-native-pts](../.cache/sfr014-real/v2-before-native-pts/)에 보존했다. 최종 스트림 수치는 [final-stream-probe.json](../.cache/sfr014-real/final-stream-probe.json)이다.

## 재현 및 남은 범위

검증 스크립트는 모두 `.cache/sfr014-real/`에 있다. Python 실행은 기존 `.cache/sfr013-implementation-20261127/ai-server/.venv-tracking/Scripts/python.exe`를 사용하고 FFmpeg/FFprobe와 모델 경로는 각 스크립트에 명시돼 있다.

1. `prepare_contact_sheet.py`와 `prepare_label_frames.py`로 원본을 독립 확인한다.
2. 원본을 보고 사전 라벨을 고정한다. 이 실행의 기록은 `labels-pre-inference.json`이다.
3. `run_tracking.py` → `node --import ./backend/node_modules/tsx/dist/loader.mjs .cache/sfr014-real/evaluate_tracking.ts`.
4. `measure_default.py` → `render_actual.py` → `decode_actual.py` → `measure_audio_and_provenance.py`.

정지·탐색·연속 재생의 실제 브라우저 프레임 동등성, 인증된 편집 저장/재로그인 복원, 선택 변경 경합, 합성 영상의 정확한 컷·자막 경계, 최악 크기 60초 원본의 부하, 정지/미세 이동 표식의 P95는 이 실영상 작업에서 검증하지 않았다. 담당 통합 검증의 결과로 별도 판정해야 한다. 모든 장르의 서비스 품질을 이 영상 한 편과 4개 크롭 가능 표본으로 확정하지 않는다.
