"""Bounded private failure evidence; diagnostics never mark analysis as complete."""
import hashlib
import json
import os
import re

from pydantic import ValidationError

from full_tracking_job import digest
from full_tracking_store import Conflict
from recommendation_budget import usage

MAX_RAW_BYTES = 32 * 1024
_SENSITIVE_KEY = re.compile(r'authorization|cookie|headers?|api.?key|token|password|secret|credential|inline.?data|^data$|^bytes$', re.I)
_SENSITIVE_FRAGMENT = re.compile(r'(?:authorization|cookie|headers?|api.?key|token|password|secret|credential|inline.?data|data|bytes)[^\s:=]{0,24}\s*[:=]', re.I)


def _bounded_text(text, maximum):
    return text.encode('utf-8', errors='replace')[:maximum].decode('utf-8', errors='ignore')


def _safe_text(value, maximum):
    text = str(value)
    # Escaped field names and broken key/value fragments are not safe previews.
    if re.search(r'\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2})', text) or _SENSITIVE_FRAGMENT.search(text):
        return '[sensitive field content redacted]'
    for name, secret in os.environ.items():
        if secret and len(secret) >= 6 and re.search(r'key|token|password|secret|credential', name, re.I):
            text = text.replace(secret, '[redacted]')
    text = re.sub(r'(?i)bearer\s+[^\s,;"\'}]+', 'Bearer [redacted]', text)
    text = re.sub(r'AIza[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9._-]+', '[redacted]', text)
    text = re.sub(r'https?://[^\s<>"\']+', '[url redacted]', text)
    text = re.sub(r'data:[^,\s]+,[A-Za-z0-9+/=_-]+', '[media redacted]', text)
    text = re.sub(r'(?im)^.*(?:authorization|x-goog-api-key|cookie|headers?)\s*[:=].*$', '[headers redacted]', text)
    text = re.sub(r'[A-Za-z0-9+/=_-]{256,}', '[opaque data redacted]', text)
    return _bounded_text(text, maximum)


def _safe_value(value):
    if isinstance(value, dict):
        return {_safe_text(key, 200): '[redacted]' if _SENSITIVE_KEY.search(str(key)) else _safe_value(item)
                for key, item in value.items()}
    if isinstance(value, list):
        return [_safe_value(item) for item in value]
    return _safe_text(value, MAX_RAW_BYTES) if isinstance(value, str) else value


def raw_response(value):
    try:
        return None if value is None else getattr(value, '_diagnostic_raw_response', None) or value.model_dump_json()
    except Exception:
        return None


def _error_message(error):
    if isinstance(error, json.JSONDecodeError):
        return f'Invalid JSON at line {error.lineno}, column {error.colno}, position {error.pos}'
    if isinstance(error, ValidationError):
        types = sorted({item['type'] for item in error.errors(include_input=False, include_context=False, include_url=False)})
        return _safe_text('Structured response validation failed: ' + ', '.join(types), 1500)
    text = str(error)
    if _SENSITIVE_KEY.search(text) or '{' in text or '[' in text:
        return '[sensitive or structured error details omitted]'
    return _safe_text(text, 1500)


def record_failure(store, plan, stage, error, *, raw_response=None, context=None):
    """Best effort, immutable slot per reserved call, at most maxCalls private files."""
    try:
        maximum = plan['configuration'].get('maxCalls', plan['configuration'].get('evaluation', {}).get('maxCalls', 0))
        if type(maximum) is not int or not 1 <= maximum <= 500:
            return None
        calls = usage(store, plan['id'])['calls']
        slot = max(1, min(maximum, calls if type(calls) is int else 0))
        value = {'jobId': plan['id'], 'inputHash': plan['inputHash'], 'sourceIdentity': digest(plan['source']),
                 'stage': _safe_text(stage, 100), 'callIndex': slot, 'model': plan['configuration'].get('model'),
                 'errors': []}
        seen = set()
        while error is not None and id(error) not in seen and len(value['errors']) < 5:
            seen.add(id(error))
            code = getattr(error, 'code', 'MODEL_RESPONSE_INVALID' if isinstance(error, (ValueError, TypeError)) else None)
            value['errors'].append({'type': type(error).__name__, 'code': _safe_text(code, 80) if code is not None else None,
                                    'message': _error_message(error)})
            error = error.__cause__
        if context is not None:
            value['context'] = _safe_text(json.dumps(_safe_value(context), ensure_ascii=False), 2048)
        if raw_response is not None:
            text = str(raw_response)
            encoded = text.encode('utf-8', errors='replace')
            value['rawResponseSha256'] = hashlib.sha256(encoded).hexdigest()
            value['rawResponseTruncated'] = len(encoded) > MAX_RAW_BYTES
            if value['rawResponseTruncated']:
                value['rawResponse'] = '[oversized response omitted]'
            else:
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError as parse_error:
                    value['rawResponse'] = '[invalid JSON omitted]'
                    value['rawResponseParseError'] = {'type': type(parse_error).__name__, 'line': parse_error.lineno,
                                                      'column': parse_error.colno, 'position': parse_error.pos}
                else:
                    if not isinstance(parsed, dict):
                        value['rawResponse'] = '[non-object JSON omitted]'
                        value['rawResponseJsonType'] = type(parsed).__name__
                    else:
                        safe = json.dumps(_safe_value(parsed), ensure_ascii=False)
                        value['rawResponse'] = _bounded_text(safe, MAX_RAW_BYTES)
                        value['rawResponseTruncated'] = len(safe.encode('utf-8')) > MAX_RAW_BYTES
        path = f'recommendation-jobs/{plan["id"]}/diagnostics/{slot:04d}.json'
        record = {'sha256': digest(value), 'diagnostic': value}
        try:
            store.write_json(path, record, expected='0')
        except Conflict:
            existing, _ = store.read_json(path)
            if (not existing or existing.get('sha256') != digest(existing.get('diagnostic'))
                    or existing['diagnostic'].get('inputHash') != plan['inputHash']):
                return None
        return path
    except Exception:
        # Failure reporting must never replace the original failure or invent success.
        return None
