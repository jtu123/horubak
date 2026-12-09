"""Compact provider grammar; strict response validation stays in local models.

Large dynamic enums and repeated array/numeric bounds can exceed the provider's
structured-output state budget. Carry these rules as descriptions instead of
grammar, then enforce the original Pydantic and grounding checks on the reply.
"""
import copy
import json


_BOUNDS = ('minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
           'minItems', 'maxItems', 'minLength', 'maxLength')


def _describe(node, label, value):
    rule = label + ': ' + json.dumps(value, ensure_ascii=False, separators=(',', ':'))
    previous = node.get('description', '')
    node['description'] = previous + '\n' + rule if previous else rule


def describe_choices(node, values):
    """Attach exact request-scoped identifiers without expanding the grammar."""
    _describe(node, 'Only these exact values are allowed', values)


def provider_schema(schema):
    """Return a projection; never mutate the strict schema or static enums."""
    projected = copy.deepcopy(schema)

    def visit(node):
        if isinstance(node, list):
            for value in node:
                visit(value)
        elif isinstance(node, dict):
            rules = {name: node.pop(name) for name in _BOUNDS if name in node}
            if rules:
                _describe(node, 'Server-validated constraints', rules)
            for value in list(node.values()):
                visit(value)

    visit(projected)
    return projected
