# Q02 Recommendation Quality Diagnosis v1

## Purpose and limits

Q02 reads existing normalized stage observations and links them to an immutable Q01 registry report.
It produces structural stage facts and observed-flow flags; it does not establish semantic accuracy or causes.
No provider, product-module, database, ledger, browser, Git, or network access is performed.
The Q01 Reader, strict JSON, path, SHA, and create-only output safeguards are reused unchanged.

## CLI and manifest

    python scripts/recommendation_quality_diagnosis.py --root ROOT --manifest REL --output REL

The manifest is exactly {schemaVersion:1, registryRef:Ref, observationsRef:Ref}.
Ref is the Q01 {path,sha256} root-relative exact-byte reference.
Output is a new file only. Exit codes are ready=0, incomplete=3, invalid=2.
The referenced Q01 report must have schemaVersion:1, status ready|incomplete,
qualityAccepted:false, and no errors. An incomplete Q01 report is valid diagnostic input.
Historical rows bind by recordId to Q01 id and by exact known jobId/resultVersion/sourceSha256.
Unknown or conflicting bindings are invalid; old/new jobs and result versions cannot be merged.
Code, runtime, and source metadata remain in the separately linked registryRef.

## Normalized observation packet

Top-level fields are exactly schemaVersion:1, scope:"curated_stage_observations",
registrySha256 matching registryRef.sha256, and rows (a nonempty array).
Each row has recordId, jobId, resultVersion, sourceSha256, and provenance.
Optional fields are request, stages, axes, recordedOutcome, and scopedBranchObservations.
Unknown fields are rejected at every observation level; no JSON-pointer extraction or raw text is accepted.
Provenance entries are exactly {stage,artifactId,ref}; artifactId is a bounded safe identifier.
Allowed stages are request, runtime, scan, matching, avVerification, evaluation, publication,
recordedOutcome, scopedBranchObservations, coverage, modelFinding, and independentLabel.
Every nonnull stage/request/outcome or known axis requires a matching stage citation.
Each cited artifact is verified by Q01 Reader before observations are used.
A reference proves retained bytes, not that the captured observation was honest or semantically correct.

## Request scope

Request fields are rangeMode, requestedRange, expectedAnalysisRange, effectiveAnalysisRanges,
and effectiveRangeEvidenceEnum; missing fields stay unknown/null.
rangeMode is omitted|selected|unknown under the Q01 rules, and never inferred from effective ranges.
expectedAnalysisRange is null or [start,end]; effectiveAnalysisRanges is null or [{start,end}].
All intervals use finite original-source seconds with 0 <= start < end.
Known selected requests must match known Q01 requests, and all published/effective intervals must stay inside.
effectiveRangeEvidenceEnum is null, declared_cached_scope_not_completed_coverage_or_actual_payload_proof,
or stored_job_analyzed_ranges. These scope declarations never establish completed coverage or actual AV payloads.

## Fixed stage facts

| Stage | Allowed fields |
|---|---|
| runtime | state, failureCode, failureCodeEvidenceEnum |
| scan | windowCount, eventCount, countScopeEnum |
| matching | artifactCount, selectedCount, selectedDistinctEventCount, countScopeEnum |
| avVerification | artifactCount, completedCount, rejectedCount, errorCount, savedCandidateObjectCount, savedNullCandidateCount |
| evaluation | state, assessedCount, duplicateSuppressedCount, targetLimitedCount, totalPoolCount, unevaluatedCount, publishedAssessmentRecordCount, countEvidenceEnum |
| publication | candidateCount, ranges |

Counts are nonnegative integers or null; booleans and non-finite numbers are invalid.
Missing stages/fields normalize to null with missingReasons, never zero.
Runtime/evaluation states are queued|pending|running|partial|completed|failed|cancelled|disabled|skipped|unknown or null.
failureCode is a safe identifier or null; failureCodeEvidenceEnum is stored_error_null|stored_error_code or null.
scan.countScopeEnum is stored_scan_artifacts_and_stored_events or null.
matching.countScopeEnum is stored_match_records_not_attempted_calls or null.
evaluation.countEvidenceEnum is stored_evaluation_coverage_separate_counters or null.
Publication ranges are null or [{id?:safeIdentifier,startSeconds,endSeconds}], including [] for a cited empty list.
Stored artifact counts do not imply attempted/completed requests; saved null candidates do not imply AV rejection.
Full-pool assessed/unevaluated counters and published-assessment counters remain separate.
Actual duplicate suppression and target-count limiting remain separate stored counters.
Known subset counts cannot exceed their known total; no undocumented equality is manufactured.
The sum of known disjoint counts is a lower bound even when another component is unknown.
Saved candidate-object/null counts are disjoint subsets of the saved AV artifact inventory.
Their known sum must fit artifactCount; attempt/completed/rejected/error counts stay separate.
Validation never replaces missing observations with zero in the report.

## Independent axes and recorded outcomes

Optional axes are coverage:full|partial|unknown, modelFinding:found|not_found|unknown,
and independentLabel:present|absent|unjudged; defaults are unknown/unknown/unjudged.
Runtime completion, declared ranges, or zero candidates never fill these independent axes.
Known axes need their own cited prior evidence; an independent label is preserved as a prior claim.
recordedOutcome is null or {label,evidenceType,freshSemanticValidation:false}.
Allowed labels are historical_goal_miss_and_false_goal_publication, historical_goal_miss_empty_result,
previous_local_restoration_pass, requested-action-and-following-closeup-inclusion-observed,
and historical_replay_not_new_live_generation.
evidenceType is documented_claim|previous_browser_assertions|previous_independent_observation_claim.
These historical failure/success/replay labels are retained as recorded, never revalidated by this reader.

## Scoped branches

scopedBranchObservations is null or an array of fixed branch records.
Allowed fields are scopeEnum, coarseSeedId, sourceFingerprint, generationFingerprint, localChildCount,
childMatcherSelectedCount, ordinaryAdmissionPolicy, ordinaryAdmissionMarker, ordinaryAdmissionSelectedCount,
actionDecision, contextDecision, wholeJobCountsImplied, and semanticRootCauseImplied.
scopeEnum is one_saved_coarse_seed_lineage_not_whole_job; fingerprint fields are SHA-256.
Count fields are nullable nonnegative integers; IDs/policies/markers are nullable safe identifiers.
actionDecision is direct|no_action|uncertain or null; contextDecision is match|mismatch|uncertain or null.
wholeJobCountsImplied and semanticRootCauseImplied must both be false.
Branch counts never substitute for job counters, coverage, or semantic causes.

## Report

Output includes schemaVersion, status, registryRef, observationsRef, inputSha256, rows, missing, errors, limitations.
Every report has qualityAccepted:false, freshSemanticValidation:false, causalConclusion:"not_established".
Rows contain recordId, identity, request, stageFacts, observedFlow, axes, recordedOutcome,
scopedBranchObservations, provenance, and missingReasons.
observedFlow contains nullable booleans eventsStored, matchingSelected, avRejectionRecorded,
evaluationSuppressionRecorded, targetLimitRecorded, and publicationRecorded derived only from their named counters.
incomplete means valid attributed observations with missing facts; ready means structural completeness only.
No prompts, provider text, credentials, raw artifact bodies, arbitrary fields, or absolute paths are exported.
All inspected inputs are rehashed for immutability before the new report is created.