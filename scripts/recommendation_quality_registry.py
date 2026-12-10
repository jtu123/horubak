"""Read-only local Q01 metadata registry; no model, app, DB, or network imports."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path, PureWindowsPath
import re
import stat

MAX_BYTES = 16 * 1024 * 1024
METADATA_FIELDS = ('codeRevision', 'configSha256', 'model', 'policyVersion', 'profileFingerprint')
IDENTITY_FIELDS = ('jobId', 'resultVersion', 'sourceGroupId', 'sourceSha256', 'purposeId', 'rangeMode', 'requestedRange')
VIDEO_TYPES = ('lecture', 'speech', 'podcast', 'interview', 'meeting', 'sports', 'game',
               'demonstration', 'vlog', 'screen_tutorial', 'music_performance', 'silent_scene')
EXIT_CODES = {'ready': 0, 'incomplete': 3, 'invalid': 2}


class RegistryError(ValueError):
    """Only stable, non-sensitive codes may be displayed."""


def require(condition, code):
    if not condition:
        raise RegistryError(code)


def keys(value, allowed, required=()):
    require(isinstance(value, dict), 'expected_object')
    require(set(value) <= set(allowed) and set(required) <= set(value), 'invalid_fields')


def identifier(value):
    return (isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.@/+=-]{0,199}', value) is not None
            and not re.search(r'(?i)(^sk-|^AIza|^bearer)', value))


def sha256(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def parse_json(data):
    def unique(pairs):
        result = {}
        for name, value in pairs:
            require(name not in result, 'duplicate_json_key')
            result[name] = value
        return result
    def constant(_):
        raise RegistryError('nonfinite_json_number')
    try:
        text = data.decode('utf-8-sig')
        depth, quoted, escaped = 0, False, False
        for char in text:
            if quoted:
                if escaped:
                    escaped = False
                elif char == '\\':
                    escaped = True
                elif char == '"':
                    quoted = False
            elif char == '"':
                quoted = True
            elif char in '[{':
                depth += 1
                require(depth <= 64, 'excessive_json_depth')
            elif char in ']}':
                depth -= 1
        value = json.loads(text, object_pairs_hook=unique, parse_constant=constant)
        def finite(item):
            if isinstance(item, float):
                require(math.isfinite(item), 'nonfinite_json_number')
            elif isinstance(item, dict):
                for child in item.values():
                    finite(child)
            elif isinstance(item, list):
                for child in item:
                    finite(child)
        finite(value)
        return value
    except RegistryError:
        raise
    except (ValueError, UnicodeError, RecursionError):
        raise RegistryError('invalid_json') from None


def linked(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


class Reader:
    def __init__(self, root):
        require(not str(root).startswith(('\\\\', '//')), 'network_root_forbidden')
        candidate = Path(root).absolute()
        for part in (candidate, *candidate.parents):
            require(not linked(part), 'linked_path_forbidden')
        require(candidate.is_dir(), 'root_not_directory')
        self.root = candidate.resolve(strict=True)
        self.observed = {}

    def path(self, relative, output=False):
        require(isinstance(relative, str) and relative and not any(ord(c) < 32 for c in relative), 'invalid_path')
        require(not PureWindowsPath(relative).drive and ':' not in relative, 'absolute_path_forbidden')
        normalized = relative.replace('\\', '/')
        parts = normalized.split('/')
        require(not normalized.startswith('/') and all(p not in ('', '.', '..') for p in parts), 'path_traversal_forbidden')
        require(all(not p.endswith(('.', ' ')) and not re.fullmatch(r'(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?', p) for p in parts),
                'device_path_forbidden')
        require(all(not (p.lower() in ('credentials', 'secrets', 'id_rsa') or p.lower().startswith('.env')
                         or Path(p).suffix.lower() in ('.key', '.pem', '.p12', '.pfx')) for p in parts), 'sensitive_path_forbidden')
        target = self.root.joinpath(*parts)
        for part in (target, *target.parents):
            if os.path.lexists(part):
                require(not linked(part), 'linked_path_forbidden')
            if part == self.root:
                break
        require(target.resolve(strict=False).is_relative_to(self.root), 'path_outside_root')
        if output:
            require(not target.exists() and not target.is_symlink(), 'output_exists')
            require(target.parent.is_dir(), 'output_parent_missing')
        else:
            require(target.is_file() and stat.S_ISREG(target.stat().st_mode), 'input_not_regular_file')
        return target, '/'.join(parts)

    def read(self, relative, expected=None):
        path, normalized = self.path(relative)
        with path.open('rb') as stream:
            before = os.fstat(stream.fileno())
            data = stream.read(MAX_BYTES + 1)
            require(len(data) <= MAX_BYTES, 'input_too_large')
            digest = hashlib.sha256(data).hexdigest()
            stream.seek(0)
            repeated = stream.read(MAX_BYTES + 1)
            after = os.fstat(stream.fileno())
        self.path(relative)
        signature = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
        require(signature(before) == signature(after) == signature(path.stat()) and repeated == data, 'input_changed')
        require(expected is None or digest == expected, 'evidence_hash_mismatch')
        require(normalized not in self.observed or self.observed[normalized] == digest, 'input_changed')
        self.observed[normalized] = digest
        return data, digest

    def ref(self, value, parse=False):
        keys(value, ('path', 'sha256'), ('path', 'sha256'))
        require(sha256(value['sha256']), 'invalid_sha256')
        data, digest = self.read(value['path'], value['sha256'])
        _, normalized = self.path(value['path'])
        ref = {'path': normalized, 'sha256': digest}
        return (parse_json(data) if parse else None), ref

    def recheck(self):
        for relative, digest in list(self.observed.items()):
            self.read(relative, digest)

def range_identity(value):
    mode = value.get('rangeMode', 'unknown')
    requested = value.get('requestedRange')
    require(mode in ('omitted', 'selected', 'unknown'), 'invalid_range_mode')
    if mode == 'selected':
        keys(requested, ('startSeconds', 'endSeconds'), ('startSeconds', 'endSeconds'))
        start, end = requested['startSeconds'], requested['endSeconds']
        require(number(start) and number(end) and 0 <= start < end, 'invalid_requested_range')
    else:
        require(requested is None, 'ambiguous_requested_range')
    return mode, requested


def identity(value):
    result = {name: value.get(name) for name in IDENTITY_FIELDS}
    for name in ('jobId', 'sourceGroupId', 'purposeId'):
        require(result[name] is None or identifier(result[name]), 'invalid_identity')
    require(result['resultVersion'] is None or type(result['resultVersion']) is int and result['resultVersion'] > 0,
            'invalid_result_version')
    require(result['sourceSha256'] is None or sha256(result['sourceSha256']), 'invalid_source_sha256')
    result['rangeMode'], result['requestedRange'] = range_identity(value)
    return result


def snapshot(value, kind):
    allowed = {'schemaVersion', 'kind', 'provenance', 'capturedAtUtc', 'durationSeconds', *METADATA_FIELDS, *IDENTITY_FIELDS}
    keys(value, allowed, ('schemaVersion', 'kind', 'provenance', 'capturedAtUtc'))
    require(type(value['schemaVersion']) is int and value['schemaVersion'] == 1, 'invalid_snapshot_version')
    require(value['kind'] == kind, 'snapshot_kind_mismatch')
    require(value['provenance'] in ('captured_metadata', 'documented_claim'), 'invalid_snapshot_provenance')
    when = value['capturedAtUtc']
    if when is not None:
        require(isinstance(when, str) and len(when) <= 40, 'invalid_capture_time')
        try:
            parsed = datetime.fromisoformat(when.replace('Z', '+00:00'))
            require(parsed.tzinfo is not None and parsed.utcoffset() == timezone.utc.utcoffset(parsed), 'invalid_capture_time')
        except ValueError:
            raise RegistryError('invalid_capture_time') from None
    for name in METADATA_FIELDS:
        item = value.get(name)
        require(item is None or (sha256(item) if name in ('configSha256', 'profileFingerprint') else identifier(item)),
                'invalid_metadata_value')
    duration = value.get('durationSeconds')
    require(duration is None or number(duration) and duration > 0, 'invalid_duration')
    identity(value)
    return value


def references(reader, refs, parse=False):
    require(isinstance(refs, list) and len(refs) <= 64, 'invalid_reference_list')
    results, seen = [], set()
    for value in refs:
        data, ref = reader.ref(value, parse=parse)
        canonical = os.path.normcase(str(reader.path(ref['path'])[0]))
        require(canonical not in seen, 'duplicate_reference')
        seen.add(canonical)
        results.append((data, ref))
    return results


def project_record(reader, record, kind, declared=None):
    keys(record, ('metadataRefs', 'evidenceRefs'), ('metadataRefs', 'evidenceRefs'))
    evidence = [ref for _, ref in references(reader, record['evidenceRefs'])]
    meta, seen_values = dict.fromkeys(METADATA_FIELDS), {}
    provenance = {name: [] for name in METADATA_FIELDS}
    merged = dict(declared) if declared is not None else None
    identity_provenance = {name: 'unknown' if value is None or name == 'rangeMode' and value == 'unknown'
                           else 'manifest_declared' for name, value in (merged or {}).items()}
    if merged is not None and merged['rangeMode'] == 'omitted':
        identity_provenance['requestedRange'] = 'manifest_declared'
    unbound, duration = False, None
    snapshots = references(reader, record['metadataRefs'], parse=True)
    for value, ref in snapshots:
        value = snapshot(value, kind)
        observed = identity(value)
        if merged is not None:
            for name in IDENTITY_FIELDS[:5]:
                current, incoming = merged[name], observed[name]
                require(current is None or incoming is None or current == incoming, 'run_identity_conflict')
                if incoming is not None:
                    merged[name] = incoming
                    identity_provenance[name] = value['provenance']
            mode, requested = observed['rangeMode'], observed['requestedRange']
            if mode != 'unknown':
                require(merged['rangeMode'] == 'unknown' or
                        (merged['rangeMode'] == mode and merged['requestedRange'] == requested), 'run_range_conflict')
                merged['rangeMode'], merged['requestedRange'] = mode, requested
                identity_provenance['rangeMode'] = identity_provenance['requestedRange'] = value['provenance']
        bound = (merged is None or observed['jobId'] is not None and observed['sourceSha256'] is not None
                 and observed['jobId'] == merged['jobId'] and observed['sourceSha256'] == merged['sourceSha256'])
        unbound = unbound or not bound
        incoming_duration = value.get('durationSeconds') if bound else None
        require(duration is None or incoming_duration is None or duration == incoming_duration, 'duration_conflict')
        if incoming_duration is not None:
            duration = incoming_duration
        proof = dict(ref, kind=kind, provenance=value['provenance'], capturedAtUtc=value['capturedAtUtc'])
        for name in METADATA_FIELDS:
            incoming = value.get(name)
            require(name not in seen_values or incoming is None or seen_values[name] == incoming, 'metadata_conflict')
            if incoming is not None:
                seen_values[name] = incoming
                if bound:
                    meta[name] = incoming
                    provenance[name].append(proof)
    missing = {name: 'unbound_run_metadata' if unbound else 'missing_metadata'
               for name, item in meta.items() if item is None}
    result = {'metadata': meta, 'missingReasons': missing, 'provenance': provenance,
              'metadataRefs': [ref for _, ref in snapshots], 'evidenceRefs': evidence}
    if merged is not None:
        for name, item in merged.items():
            if item is None and name != 'requestedRange' or name == 'rangeMode' and item == 'unknown':
                missing['identity.' + name] = 'missing_identity'
        result.update(identity=merged, identityProvenance=identity_provenance)
        if duration is not None and merged['rangeMode'] == 'selected':
            require(merged['requestedRange']['endSeconds'] <= duration, 'range_outside_source')
    return result


def validate_sources(groups, evaluation):
    require(isinstance(groups, list) and len(groups) <= 1024, 'invalid_source_groups')
    indexed, hash_owners = {}, {}
    for group in groups:
        fields = ('sourceGroupId', 'canonicalSourceSha256', 'developmentExposed', 'variantSha256s')
        keys(group, fields, fields)
        name, canonical, variants = group['sourceGroupId'], group['canonicalSourceSha256'], group['variantSha256s']
        require(identifier(name) and name not in indexed and sha256(canonical), 'invalid_or_duplicate_source_group')
        require(group['developmentExposed'] is None or type(group['developmentExposed']) is bool, 'invalid_exposure')
        require(isinstance(variants, list) and len(variants) <= 1024 and all(sha256(item) for item in variants),
                'invalid_source_variants')
        hashes = [canonical, *variants]
        require(len(hashes) == len(set(hashes)), 'duplicate_source_hash')
        for digest in hashes:
            require(digest not in hash_owners, 'source_hash_in_multiple_groups')
            hash_owners[digest] = name
        indexed[name] = group
    keys(evaluation, ('schemaVersion', 'status', 'createdAtKST', 'splitUnit', 'requiredGoalsPerSource', 'requiredRaters',
                      'rubricVersion', 'gradeMax', 'minimumHeldOutDuplicatePairs', 'minimumHeldOutProtectedPairs',
                      'sourceSlots', 'requiredStressCases', 'groupingRule'))
    frozen = {'schemaVersion': 1, 'requiredGoalsPerSource': 2, 'requiredRaters': 2, 'gradeMax': 4,
              'minimumHeldOutDuplicatePairs': 30, 'minimumHeldOutProtectedPairs': 30}
    require(all(type(evaluation.get(name)) is int and evaluation[name] == value for name, value in frozen.items()),
            'evaluation_contract_changed')
    require(evaluation.get('splitUnit') == 'independent_source_group' and
            evaluation.get('rubricVersion') == 'sfr008-purpose-0-4-v1', 'evaluation_contract_changed')
    slots = evaluation.get('sourceSlots')
    require(isinstance(slots, list) and len(slots) == 24, 'source_slots_require_24')
    ids, allocations, used_groups, used_hashes, unknown, missing, durations = set(), set(), set(), set(), [], [], {}
    for slot in slots:
        keys(slot, ('id', 'split', 'videoType', 'source'), ('id', 'split', 'videoType', 'source'))
        slot_id, allocation = slot['id'], (slot['split'], slot['videoType'])
        require(identifier(slot_id) and slot_id not in ids, 'duplicate_or_invalid_source_slot')
        require(allocation[0] in ('tuning', 'heldout') and allocation[1] in VIDEO_TYPES
                and allocation not in allocations, 'invalid_source_slot_allocation')
        ids.add(slot_id); allocations.add(allocation)
        source = slot['source']
        if source is None:
            missing.append(slot_id)
            continue
        keys(source, ('sourceGroupId', 'sha256', 'filename', 'assetRef', 'bytes', 'durationSeconds', 'width', 'height',
                      'audioPresent', 'developmentExposed', 'provenance', 'evidenceReference', 'humanLabelsRegistered',
                      'purposePairFrozen'))
        require(isinstance(source, dict) and identifier(source.get('sourceGroupId'))
                and sha256(source.get('sha256')) and type(source.get('developmentExposed')) is bool
                and isinstance(source.get('provenance'), str) and 0 < len(source['provenance'].strip()) <= 4096,
                'invalid_registered_source')
        group_id, source_hash = source['sourceGroupId'], source['sha256']
        require(group_id in indexed and hash_owners.get(source_hash) == group_id, 'unregistered_source_group_or_hash')
        require(group_id not in used_groups and source_hash not in used_hashes, 'source_group_reused_in_slots')
        group_exposed = indexed[group_id]['developmentExposed']
        exposed = source['developmentExposed']
        require(group_exposed is None or group_exposed == exposed, 'source_exposure_conflict')
        require(not (slot['split'] == 'heldout' and (exposed or group_exposed is True)), 'development_source_in_heldout')
        used_groups.add(group_id); used_hashes.add(source_hash)
        if group_exposed is None:
            unknown.append(slot_id)
        duration = source.get('durationSeconds')
        require(duration is None or number(duration) and duration > 0, 'invalid_duration')
        if duration is not None:
            durations[source_hash] = duration
    availability = {'totalSlots': 24, 'registeredSlots': len(used_groups),
                    'unregisteredSlotIds': sorted(missing), 'unknownExposureSlotIds': sorted(unknown)}
    return indexed, hash_owners, durations, availability

def empty_report():
    return {'schemaVersion': 1, 'status': 'invalid', 'qualityAccepted': False,
            'inputSha256': {'manifest': None, 'evidence': []}, 'sourceGroups': [], 'sourceAvailability': {},
            'historicalRuns': [], 'latestCode': None, 'capturedRuntime': None, 'missing': [], 'errors': [],
            'limitations': ['Artifact hashes establish byte integrity, not honest capture or semantic correctness.',
                            'Historical, source-code and saved runtime observations are separate; runtime captures may be stale.',
                            'Metadata readiness is not quality acceptance or permission to call models or deploy.']}


def build_registry(root, manifest_path):
    report = empty_report()
    try:
        reader = Reader(root)
        data, manifest_sha = reader.read(manifest_path)
        manifest = parse_json(data)
        fields = ('schemaVersion', 'evaluationSetRef', 'sourceGroups', 'historicalRuns', 'latestCode', 'capturedRuntime')
        keys(manifest, fields, fields)
        require(type(manifest['schemaVersion']) is int and manifest['schemaVersion'] == 1, 'invalid_manifest_version')
        report['inputSha256']['manifest'] = manifest_sha
        evaluation, _ = reader.ref(manifest['evaluationSetRef'], parse=True)
        groups, hash_owners, durations, availability = validate_sources(manifest['sourceGroups'], evaluation)
        report['sourceGroups'] = [groups[name] for name in sorted(groups)]
        report['sourceAvailability'] = availability
        missing = ['sourceSlots.' + item + ':unregistered_source' for item in availability['unregisteredSlotIds']]
        missing += ['sourceSlots.' + item + ':unknown_exposure' for item in availability['unknownExposureSlotIds']]
        rows = manifest['historicalRuns']
        require(isinstance(rows, list) and len(rows) <= 1024, 'invalid_historical_runs')
        if not rows:
            missing.append('historicalRuns:missing_history')
        row_ids, job_results = set(), set()
        for row in rows:
            fields = ('id', *IDENTITY_FIELDS, 'metadataRefs', 'evidenceRefs')
            keys(row, fields, ('id', 'metadataRefs', 'evidenceRefs'))
            row_id = row['id']
            require(identifier(row_id) and row_id not in row_ids, 'duplicate_or_invalid_run_id')
            row_ids.add(row_id)
            declared = identity(row)
            record = project_record(reader, {name: row[name] for name in ('metadataRefs', 'evidenceRefs')}, 'run', declared)
            bound = record['identity']
            group_id, source_hash = bound['sourceGroupId'], bound['sourceSha256']
            require(group_id is None or group_id in groups, 'unknown_run_source_group')
            require(source_hash is None or group_id is None or hash_owners.get(source_hash) == group_id,
                    'run_source_group_mismatch')
            if source_hash in durations and bound['rangeMode'] == 'selected':
                require(bound['requestedRange']['endSeconds'] <= durations[source_hash], 'range_outside_source')
            job_result = (bound['jobId'], bound['resultVersion'])
            if None not in job_result:
                require(job_result not in job_results, 'duplicate_job_result')
                job_results.add(job_result)
            record['id'] = row_id
            report['historicalRuns'].append(record)
            missing += ['historicalRuns.' + row_id + '.' + name + ':' + reason
                        for name, reason in record['missingReasons'].items()]
        for field, kind in (('latestCode', 'code'), ('capturedRuntime', 'runtime')):
            value = manifest[field]
            if value is None and field == 'capturedRuntime':
                missing.append('capturedRuntime:missing_snapshot')
                continue
            record = project_record(reader, value, kind)
            report[field] = record
            missing += [field + '.' + name + ':' + reason for name, reason in record['missingReasons'].items()]
        reader.recheck()
        _, normalized_manifest = reader.path(manifest_path)
        report['inputSha256']['evidence'] = [{'path': path, 'sha256': digest}
            for path, digest in sorted(reader.observed.items()) if path != normalized_manifest]
        report['missing'] = sorted(set(missing))
        report['status'] = 'incomplete' if missing else 'ready'
    except RegistryError as error:
        report['errors'] = [str(error)]
    except (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError):
        report['errors'] = ['invalid_local_input']
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True)
    parser.add_argument('--manifest', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args(argv)
    report = build_registry(args.root, args.manifest)
    try:
        reader = Reader(args.root)
        output, _ = reader.path(args.output, output=True)
        with output.open('x', encoding='utf-8') as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write('\n')
    except (OSError, ValueError, TypeError):
        print(json.dumps({'status': 'invalid', 'qualityAccepted': False, 'errors': ['output_not_created']}))
        return 2
    print(json.dumps({'status': report['status'], 'qualityAccepted': False}, ensure_ascii=True))
    return EXIT_CODES[report['status']]


if __name__ == '__main__':
    raise SystemExit(main())