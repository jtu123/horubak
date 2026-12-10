# Q03 Local Comparison Manifest v1

## Boundary

This tool only validates a sealed local plan and calculates conservative declared upper bounds.
It has no execute flag, provider client, HTTP path, key lookup, database access, or ledger mutation.
Every report fixes executionAllowed=false, qualityAccepted=false, providerCalls=0,
actualEffectEstablished=false, and generalizationClaimAllowed=false.
ready means localManifestReady only; it is not Q05 permission, live support verification, or actual cost.
All references, strict JSON, file boundaries, immutable reads, and create-only output reuse Q01 Reader.

    python scripts/recommendation_quality_comparison.py --root ROOT --manifest REL --output REL

Exported functions: build_comparison(root,manifest_path), exogenous_fingerprint(manifest),
and model_profile_fingerprint(arm,exogenousFingerprint).
Exit codes: ready0, incomplete3, invalid2.

## Manifest

Top-level fields are schemaVersion:1, registryRef, diagnosisRef, comparisonKind, source, codeRevision,
purposeSha256, rangeMode, requestedRange, candidate, modelRoutingScope, controls, input, limits,
arms, budgetRef, and pilot. Unknown fields are rejected; explicit nulls preserve unavailable facts.
registryRef and diagnosisRef link valid Q01/Q02 reports, including incomplete reports.
Diagnosis registryRef must match the chosen registry bytes. Their known source/code identities must agree.
source is {sourceGroupId,sourceSha256,durationSeconds,proofRef}; proofRef may be null.
Source identity belongs to a Q01 group (canonical source or declared variant); known source duration must be finite and at least30seconds.
codeRevision is a safe identifier or null; purposeSha256 is the sealed purpose/condition hash or null.
Range mode follows Q01. Selected intervals stay inside the source and last at least30seconds.
Known omitted requests analyze the full source; unknown does not imply omission.
candidate is {minSeconds,maxSeconds,maxCount}: 30<=min<=max<=60, and max<=known analysis duration.
modelRoutingScope is a unique nonempty subset of scan, matching, avVerification, evaluation, dedup.

controls has nullable promptRef, policyRef, preprocessingRef, generationRef, requestPolicyRef.
input has nullable initialPayloadRef, clockMapRef, selectionRef, selectionKind, preRegistered.
selectionKind is neutral_preregistered|known_regression|unknown; preRegistered is boolean or null.
The payload, original-clock mapping, selection proof, prompt/policies, and preprocessing remain sealed by byte SHA.
Known regression selection remains a regression diagnostic, never generalization evidence.

## Comparison kinds and arms

D_FIXED freezes one routed stage and the same sealed payload/context/clock/control packet for both arms.
It requires empty requestLineage arrays and permits only a future stage_response_difference interpretation.
E_ADAPTIVE freezes source, purpose/range, routing, controls, and external token/call/budget bounds.
It permits model-dependent child inputs and only a future routing_regime_total_effect interpretation.
It never promises identical endogenous payload bytes or an individual-stage effect.

arms contains exactly two records: armId, blindId, model, exogenousFingerprint, modelProfileFingerprint,
supportRef, pricingRef, requestLineage. Model/fingerprints/support/pricing may be null; IDs are unique safe IDs.
Known models must differ. Arms cannot override shared controls, input policy, thinking settings, or budgets.
Expected exogenous fingerprints hash canonical shared code/source/purpose/range/routing/candidate/control/input/limits/pilot fields.
Refs contribute their byte SHA, not machine-specific paths. Endogenous lineage and arm IDs are excluded; pilot order hashes arm positions.
Model profile fingerprints hash model, support SHA, pricing SHA, and the exogenous fingerprint.
Known incorrect fingerprints are invalid; missing profile inputs leave readiness incomplete.
Allowed differences are arm/blind IDs, model/profile, cited support/prices, and E_ADAPTIVE lineage.

E_ADAPTIVE lineage records are {requestId,parentId,sourceSha256,inputRef,startSeconds,endSeconds,reason}.
Reasons are initial|model_selected_followup|verification_followup.
A nonempty lineage begins with one initial root using the sealed initialPayloadRef SHA.
Children reference earlier same-arm parents, retain the same source SHA, and stay inside the analysis range.
Empty lineage is allowed for an unexecuted plan; no future requests or actual calls are invented.

## Fixed proof snapshots

Each parsed proof has schemaVersion:1 and exactly the following fields.
Other sealed prompt/policy/preprocessing/payload/clock/selection artifacts are opaque hashed files; never exported.

| Proof | Fields |
|---|---|
| source.proofRef | sourceGroupId, sourceSha256, durationSeconds |
| controls.generationRef | sdkVersion, structuredResponseSha256, inputKinds, temperature, topP, maxOutputTokens, thinkingMode, thinkingBudgetTokens, seed |
| arm.supportRef | model, sdkVersion, verified, inputKinds, structuredResponse, thinkingCompatible |
| arm.pricingRef | model, verified, inputUsdPerMillion, outputUsdPerMillion, thinkingUsdPerMillion, countTokensUsdPerCall, otherHttpUsdPerCall |
| budgetRef | capturedAtUtc, maxJobUsd, ownerRemainingUsd, serviceRemainingUsd, dayRemainingUsd, maxJobCalls, ownerRemainingCalls, serviceRemainingCalls, dayRemainingCalls |
| controls.requestPolicyRef | requiresReservationPerCall, unreservedAutoCallsDisabled, allHttpIncludesRetriesAndFollowups |

Generation inputKinds is a nonempty subset of text/images/audio/video. Support must cover it and the same SDK.
Thinking mode is disabled|budgeted|provider_default|unknown. Disabled requires a zero budget/cost-token ceiling.
Budgeted mode requires a known nonnegative hard budget covered by the thinking-token ceiling. The visible-output ceiling must also cover maxOutputTokens.
Unbounded/default thinking blocks readiness; no guessed thought-token default is supplied.
Known incompatible structured response, SDK, or thinking/input support is invalid comparability.
verified=false/null means unverified evidence and blocks readiness; a reference is still only an attestation.
Request-policy booleans must be true or null; false is an unsafe declared plan and invalid.
No proof certifies actual SDK behavior, support, price, reservation enforcement, or runtime activation.

## Calls, bounds, budgets, pilot

limits has nullable inputTokensPerGenerate, outputTokensPerGenerate, thinkingTokensPerGenerate,
generateContentCalls, countTokensCalls, otherHttpCalls, allHttpCalls, reservationCeilingUsd.
Token/call counts are nonnegative integers; a known generate cap must be positive.
allHttpCalls must equal generateContentCalls+countTokensCalls+otherHttpCalls.
These ceilings include retries, continuations, and internal followups; missing finite ceilings block readiness.
Prices are nonnegative finite USD declarations; thinking and visible output are charged separately.
Per arm bound = generateCalls*(inputCap*inputRate+outputCap*outputRate+thinkingCap*thinkingRate)/1e6
+ countTokensCalls*countTokensRate + otherHttpCalls*otherHttpRate.
Exact Decimal arithmetic produces worstCaseCostUsd strings; this may overreserve, never an actual bill.
Each arm must fit common reservationCeilingUsd and snapshot maxJobUsd.
The sum of both arms times pilot.repeats must fit ownerRemainingUsd, serviceRemainingUsd, dayRemainingUsd.
Nullable call-quota fields are strict nonnegative integers; missing call quotas also block readiness.
Per-arm allHttpCalls must fit maxJobCalls; 2*repeats*allHttpCalls must fit all owner/service/day remaining calls.
A snapshot is a hashed declaration, not a live ledger read, lock, reservation, or approval.
Insufficient funds leave a valid plan incomplete with explicit paired-budget blockers.

pilot is {repeats,order,blind:true,seedControl}; order lists a permutation of both arm IDs for each repeat.
seedControl is fixed|unsupported|unknown. Unknown blocks readiness; fixed needs the sealed generation seed.
Small repeat counts are exploratory and establish neither statistical superiority nor generalization.

## Output and states

Output has status, localManifestReady, fixed boundary flags, refs/input hashes, comparisonKind,
permittedFutureInterpretation, packetSelectionClass, exogenousFingerprint, arms,
pairWorstCaseCostUsd, pairWorstCaseCalls, blockers, errors, limitations, and allowedDifferencePaths.
Missing model, source/query/code data, proofs, finite bounds, verified support/prices, or budget => incomplete.
Wrong hashes/types/unknown keys, binding/fingerprint drift, reversed/outside/short ranges, unsafe policy,
incompatible controls, and inconsistent call totals => invalid.
No raw prompt, source text, credential, arbitrary proof body, absolute path, or untrusted error is exported.
Reports do not modify historical results, source data, other reports, budgets, jobs, settings, or deployments.