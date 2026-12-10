# Q01 Recommendation Quality Registry v1

## Scope and guarantees

This is a read-only, Python standard-library metadata reader for local Q01 preparation.
Historical observations, latest code metadata, and captured runtime metadata remain separate.
It does not run models, import product modules, use network/DB/ledger APIs, or alter results.
Artifact integrity and consistent attribution are checked; model quality and runtime truth are not certified.
The existing SFR-008 benchmark rubric, source-slot allocation, and pass thresholds remain unchanged.

## CLI

    python scripts/recommendation_quality_registry.py --root ROOT --manifest REL --output REL

ROOT is an explicitly selected local evidence directory; REL paths are relative to ROOT.
Output is a new local JSON file, opened exclusively; an existing path is never overwritten.
Exit codes: 0 = ready metadata, 3 = incomplete metadata, 2 = invalid input or unsafe output.
Every report has qualityAccepted=false; ready does not mean quality acceptance or execution approval.
The reader completes validation before creating the report and prints only a small status summary.

## Manifest input

| Field | Type / rule |
|---|---|
| schemaVersion | Integer 1; booleans do not count as integers. |
| evaluationSetRef | Ref to the existing SFR-008 evaluation-set JSON. |
| sourceGroups | Array of SourceGroup records; one declaration per independent group. |
| historicalRuns | Array of HistoricalRun records; immutable historical records only. |
| latestCode | MetadataRecord describing the inspected source tree, separately from execution. |
| capturedRuntime | MetadataRecord or null; a saved runtime observation, never inferred from code. |

Unknown top-level or record fields are rejected rather than silently exported.
Identifiers cannot contain colons or absolute filesystem/URI paths; references use the separate guarded path type.
A Ref is exactly {path, sha256}: a root-relative path and lowercase 64-hex SHA-256.
The digest is over exact referenced file bytes, not a normalized JSON serialization.
metadataRefs and evidenceRefs are arrays of Ref; duplicates within either array are rejected.
evidenceRefs establish documentary provenance only and are never copied into report payloads.
metadataRefs identify bounded JSON snapshots with the fixed metadata fields below.
All references must match their expected byte hashes before any metadata is used.

## SourceGroup and source slots

| Field | Type / rule |
|---|---|
| sourceGroupId | Nonempty bounded identifier, unique in sourceGroups. |
| canonicalSourceSha256 | SHA-256 of the group's designated original source. |
| developmentExposed | Boolean, or null when not established by retained evidence. |
| variantSha256s | Array of unique source byte hashes for known copies/reencodes; may be empty. |

Canonical and variant hashes cannot belong to two groups; a canonical hash is not repeated as a variant.
A different byte hash alone never proves an independent source; declared variants share one group.
Historical runs may reuse a group, its canonical source, or any registered variant.
A known run sourceSha256 must belong to its declared sourceGroupId.
The evaluationSetRef supplies the existing sourceSlots, not a second allocation maintained by Q01.
Preserve its 24 unique IDs, tuning/heldout × 12 video-type allocation, and source:null placeholders.
A populated slot must resolve to one declared group and a canonical/variant hash in that group.
One independent group may occupy only one source slot; clones/reencodes cannot fill another slot.
Reject group or source-hash reuse across slots, including reuse within the same split.
Any developmentExposed=true in the group or slot excludes that entire group from heldout.
Conflicting known exposure declarations are invalid; unknown exposure cannot establish heldout eligibility.
Missing source slots and metadata stay incomplete; this reader does not certify human labels or quality.
Group declarations bind existing evidence; this tool does not reread or rehash the original video.

## HistoricalRun and MetadataRecord

HistoricalRun fields are id, jobId, resultVersion, sourceGroupId, sourceSha256, purposeId,
rangeMode, requestedRange, metadataRefs, and evidenceRefs.
id is a unique nonempty row identifier; jobId is a recorded job identifier or null.
resultVersion is a positive integer or null; a known (jobId,resultVersion) pair identifies one row.
A repeated known job/result pair is rejected, even with a different row id or purpose.
sourceGroupId, sourceSha256, and purposeId are nonempty identifiers/hashes or null.
rangeMode is omitted, selected, or unknown (default); requestedRange is {startSeconds,endSeconds} or null.
omitted requires null and records known request omission; selected requires a valid range.
unknown requires null plus a missing reason; effective analysisRange never substitutes for the original request.
A known range uses finite numbers with 0 <= startSeconds < endSeconds in original-source seconds.
Run-snapshot durations can constrain historical ranges only when that snapshot itself binds the same known jobId/sourceSha256.
Unbound durations cannot fill, conflict with, or invalidate a bound run duration.
Evaluation-slot durations are keyed by exact source SHA, never by independent source group.
Canonical and variant hashes share leakage/exposure grouping, not duration or time-coordinate identity.
Do not normalize a requested partial range into a full-source range.

MetadataRecord fields are metadataRefs and evidenceRefs.
latestCode and capturedRuntime cannot supply defaults or repair missing values in historicalRuns.
Different result versions are separate observations; later success never rewrites earlier failure.
Repeated code revisions, policies, models, and profile fingerprints across rows are explicitly allowed.
A historical row cannot combine differing known code/config/model/profile identities from multiple snapshots.

## Fixed metadata snapshot fields

| Field | Type / rule |
|---|---|
| codeRevision | Recorded source revision string or null. |
| configSha256 | Hash of the sanitized effective configuration artifact, or null. |
| model | Recorded model ID or null; no model is selected by this tool. |
| policyVersion | Recorded policy version string or null. |
| profileFingerprint | Recorded profile fingerprint SHA-256 or null. |
| jobId / resultVersion | Same historical identity types as above, or absent/null. |
| sourceGroupId / sourceSha256 | Same source identity types as above, or absent/null. |
| purposeId / rangeMode / requestedRange | Same purpose/mode/range types as above, or absent/default/null. |
| durationSeconds | Finite positive original-source duration, or absent/null. |

Snapshots require schemaVersion:1, kind:run|code|runtime, provenance:captured_metadata|documented_claim,
and capturedAtUtc:null or an ISO8601 UTC timestamp; the kind must match the containing record.
Metadata/binding fields are optional; absent/null is unknown with an explicit missing reason.
Unknown snapshot fields, raw prompts, transcript bodies, request payloads, cookies, keys, and tokens are rejected.
Only this allowlist may appear in output; evidence content and exception payloads are not echoed.
A manifest declaration alone cannot verify codeRevision, model, configuration, policy, or profile.
Known values must be present in referenced metadata bytes; matching known declarations must agree.
Multiple snapshots may fill nulls, but conflicting known values in one record are invalid.
Historical identity fields in each snapshot must match the containing run whenever both are known.
A snapshot must itself bind matching known jobId and sourceSha256 to substantiate run metadata.
Missing snapshot binding leaves run metadata unknown; it cannot inherit the container's binding.
Model/profile/config in latestCode describe source declarations only, not effective runtime activation.
capturedRuntime describes only its saved observation, not the current deployed runtime.
A matching file hash proves byte identity, not that a snapshot was honestly captured from execution.

## Report output and state

Required output fields: schemaVersion, status, qualityAccepted, inputSha256, sourceGroups,
sourceAvailability, historicalRuns, latestCode, capturedRuntime, missing, errors, limitations.
inputSha256 records the manifest and each inspected Ref byte hash using relative paths only.
Historical output has id, identity, identityProvenance, metadata, missingReasons, provenance, metadataRefs, evidenceRefs.
Identity preserves jobId/resultVersion/sourceGroupId/sourceSha256/purposeId/rangeMode/requestedRange.
Manifest-only identity/range declarations stay manifest_declared, never captured or verified.
Each metadata value is either the evidenced value or null; missing lists the qualified field and reason.
sourceAvailability distinguishes registered, unregistered, and unknown-exposure source slots.
No full source text, raw snapshot object, absolute user path, secret, or raw provider error is exported.
invalid means malformed/unsafe/conflicting input; incomplete means valid shape with missing evidence.
ready means all Q01 metadata required by this contract is evidenced and internally consistent.
Both ready and incomplete retain qualityAccepted=false and an attestation/runtime-age limitation.
Report order is deterministic for unchanged inputs; timestamps are not used as inferred evidence.

## File safety and immutability

Reject absolute, drive-qualified, UNC/network, empty, NUL, dot, and parent-traversal reference paths.
Resolve ROOT and each target; require containment, regular files, and no symlink/junction traversal.
Reject output aliases to inputs and output symlinks; reject an existing destination, including dangling links.
Bound each JSON/evidence read to 16 MiB and reject oversized input before parsing or copying it.
Reject duplicate JSON object keys at every depth, non-finite numbers, malformed UTF-8, and excessive nesting.
Do not follow embedded paths or URLs, evaluate Python, import configuration, or recursively scan directories.
Hash input bytes before and after reading; changes during the read invalidate that observation.
Create only the explicitly requested report; do not update manifests, historical results, caches, or originals.

## Minimum local checks

Accept repeated code/profile values in distinct historical rows and registered variants in their one group.
Reject conflicting code/model/profile snapshots inside one run, wrong hashes, and mismatched run identities.
Reject duplicate groups, cross-group canonical/variant hashes, cloned slots, and exposed heldout sources.
Keep absent runtime/model/range metadata null; preserve historical failure and success as separate rows.
Reject traversal, symlinks/junctions, duplicate keys, oversize reads, and output overwrite attempts.
Assert source/evidence bytes unchanged and provider/DB/ledger/network calls zero in every fixture run.