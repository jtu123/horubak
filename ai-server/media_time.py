"""Round-trip numeric values for native duration parsers that reject exponents."""
from decimal import Decimal, InvalidOperation


def native_time(value):
    try:
        timestamp = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError) as error:
        raise ValueError('Invalid native timestamp') from error
    if not timestamp.is_finite():
        raise ValueError('Invalid native timestamp')
    return format(timestamp, 'f')
