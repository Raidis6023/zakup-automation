"""Validate and compare the approved physical cluster and database identity."""
import argparse
import json
from pathlib import Path
import re


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate(value):
    require(isinstance(value, dict) and set(value) ==
            {'system_identifier', 'database_oid', 'database_name'}, 'invalid database identity')
    for key, limit in [('system_identifier', 2**64 - 1), ('database_oid', 2**32 - 1)]:
        number = value[key]
        require(isinstance(number, str) and bool(re.fullmatch(r'[1-9][0-9]{0,19}', number))
                and int(number) <= limit, 'invalid database identity number')
    require(isinstance(value['database_name'], str) and bool(re.fullmatch(
        r'[A-Za-z0-9_.-]{1,63}', value['database_name'])), 'invalid database name')
    return value


def verify(expected, actual):
    require(validate(expected) == validate(actual), 'database identity mismatch')


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate identity key')
        result[key] = value
    return result


def read(path):
    with path.open('rb') as f:
        data = f.read(1024 * 1024 + 1)
    require(0 < len(data) <= 1024 * 1024, 'invalid identity input size')
    return json.loads(data, object_pairs_hook=unique)


def main():
    # Only for trusted backup stage: compare the copied approved context
    # to the result of a direct administrative query against the dump source.
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('context', type=Path)
    cli.add_argument('actual', type=Path)
    args = cli.parse_args()
    try:
        context = read(args.context)
        require(isinstance(context, dict) and type(context.get('version')) is int
                and context['version'] == 2 and 'database_identity' in context,
                'invalid migration context version')
        verify(context['database_identity'], read(args.actual))
    except (ValueError, OSError) as exc:
        cli.exit(1, f'DATABASE IDENTITY REJECTED: {type(exc).__name__}\n')


if __name__ == '__main__':
    main()
