#!/usr/bin/env python3
"""Preview and explicitly maintain an OpenSpec ownership catalog.

Writes use a sibling .lock file; remove a stale lock manually after verifying that
no writer owns it. Hash checks are not a filesystem compare-and-swap against
non-cooperating editors. A write flag does not confer integration authorization.
"""
import argparse
import copy
import difflib
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile


def sibling(name):
    spec = importlib.util.spec_from_file_location('_catalog_' + name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    old = sys.dont_write_bytecode
    try:
        sys.dont_write_bytecode = True
        spec.loader.exec_module(module)
    finally:
        sys.dont_write_bytecode = old
    return module


ddd = sibling('ddd')
resolve_project_root = ddd.resolve_project_root
FIELDS = {'depends_on': 'dependency', 'contracts': 'contract',
          'architecture': 'architecture', 'decisions': 'decision'}


def pairs(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError(f'Duplicate JSON key: {key}')
        result[key] = value
    return result


def parse(raw):
    return json.loads(raw.decode('utf-8'), object_pairs_hook=pairs)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def target(root, name):
    p = Path(name)
    if not name or p.is_absolute() or any(part in ('.', '..') for part in name.split('/')):
        raise ValueError('Catalog target must be a safe project-relative path')
    current = root
    for part in p.parts:
        current = current / part
        if current.is_symlink():
            raise ValueError(f'Symlink in catalog target: {current}')
    if not current.resolve().is_relative_to(root):
        raise ValueError('Catalog target escapes project')
    if current.exists() and not current.is_file():
        raise ValueError('Catalog target is not a regular file')
    return current


def inventory(root):
    specs = root / 'openspec/specs'
    return sorted(str(p.relative_to(root)) for p in specs.rglob('spec.md')
                  if p.is_file() and p.resolve().is_relative_to(specs))


def starter():
    here = Path(__file__).parent
    for path in (here.parent / 'templates/catalog.json', here.parent / 'files/templates/catalog.json'):
        if path.is_file():
            return parse(path.read_bytes())
    raise ValueError('Canonical catalog starter not found')


def serialized(data):
    return (json.dumps(data, indent=2, ensure_ascii=False) + '\n').encode('utf-8')


def change(data, args):
    if args.kind is not None and not args.kind.strip():
        raise ValueError('Kind must be nonempty')
    result = copy.deepcopy(data)
    if args.command == 'add':
        row = {'id': args.id, 'kind': args.kind, 'path': args.path, 'depends_on': args.depends_on or []}
        for field, attr in [('contracts', 'contract'), ('architecture', 'architecture'), ('decisions', 'decision')]:
            value = getattr(args, attr)
            if value is not None:
                row[field] = value
        result['specs'].append(row)
    else:
        rows = [r for r in result['specs'] if r['id'] == args.owner]
        if not rows:
            raise ValueError(f'Unknown owner: {args.owner}')
        row = rows[0]
        for field in ('kind', 'path'):
            if getattr(args, field) is not None:
                row[field] = getattr(args, field)
        for field in FIELDS:
            replacement = getattr(args, 'set_' + field)
            additions = getattr(args, 'add_' + field)
            removals = getattr(args, 'remove_' + field)
            clear = getattr(args, 'clear_' + field)
            if sum(bool(x) for x in (replacement, additions or removals, clear)) > 1:
                raise ValueError(f'Conflicting edit modes for {field}')
            if replacement is not None:
                row[field] = replacement
            elif clear:
                row[field] = []
            elif additions or removals:
                values = list(row.get(field, []))
                for value in removals or []:
                    if value not in values:
                        raise ValueError(f'Cannot remove absent {field} value: {value}')
                    values.remove(value)
                values.extend(additions or [])
                row[field] = values
    return result


def persist(path, raw, expected, init, root, candidate):
    lock = path.with_name(path.name + '.lock')
    fd = None
    temp = None
    try:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            raise ValueError(f'Catalog lock exists: {lock}; verify ownership before manual removal')
        target(root, str(path.relative_to(root)))
        if init:
            if path.exists():
                raise ValueError('Catalog already exists')
        else:
            current = path.read_bytes()
            if digest(current) != expected:
                raise ValueError('Catalog fingerprint changed')
        # Recheck references under the lock; referenced files are not locked.
        ddd.Catalog(root, data=candidate)
        # Even semantic no-ops must acquire the lock and verify freshness.
        if not init and current == raw:
            return
        tmpfd, temp = tempfile.mkstemp(prefix='.' + path.name + '.', dir=path.parent)
        with os.fdopen(tmpfd, 'wb') as stream:
            if not init:
                os.fchmod(stream.fileno(), stat.S_IMODE(path.stat().st_mode))
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        target(root, str(path.relative_to(root)))
        ddd.Catalog(root, data=candidate)
        if init:
            os.link(temp, path)  # atomic no-clobber creation
        else:
            if digest(path.read_bytes()) != expected:
                raise ValueError('Catalog fingerprint changed before commit')
            os.replace(temp, path)
        persisted = parse(path.read_bytes())
        ddd.Catalog(root, data=persisted)
        if persisted != candidate:
            raise ValueError('Persisted catalog differs from validated candidate; no rollback attempted')
    finally:
        if temp is not None and os.path.exists(temp):
            os.unlink(temp)
        if fd is not None:
            os.close(fd)
            os.unlink(lock)


class JsonParser(argparse.ArgumentParser):
    def error(self, message):
        print(json.dumps({'error': message}))
        self.exit(2)


def parser_for_cli():
    parser = JsonParser(description=__doc__)
    parser.add_argument('--root')
    parser.add_argument('--catalog', default='openspec/catalog.json')
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('scan')
    init = sub.add_parser('init')
    add = sub.add_parser('add')
    update = sub.add_parser('update')
    for p in (init, add, update):
        p.add_argument('--write', action='store_true')
    for p in (add, update):
        p.add_argument('--expect-sha256')
    add.add_argument('--id', required=True)
    add.add_argument('--kind', required=True)
    add.add_argument('--path', required=True)
    add.add_argument('--depends-on', action='append')
    for flag in ('contract', 'architecture', 'decision'):
        add.add_argument('--' + flag, action='append')
    update.add_argument('owner')
    update.add_argument('--kind')
    update.add_argument('--path')
    for field, singular in FIELDS.items():
        plural = field.replace('_', '-')
        update.add_argument('--set-' + plural, dest='set_' + field, action='append')
        update.add_argument('--add-' + singular, dest='add_' + field, action='append')
        update.add_argument('--remove-' + singular, dest='remove_' + field, action='append')
        update.add_argument('--clear-' + ('dependencies' if field == 'depends_on' else plural), dest='clear_' + field, action='store_true')
    return parser


def run(args):
    root = resolve_project_root(args.root, helper_file=__file__)
    path = target(root, args.catalog)
    exists = path.exists()
    raw = path.read_bytes() if exists else None
    fingerprint = digest(raw) if exists else None
    if args.command == 'scan':
        result = {'operation': 'scan', 'catalog': args.catalog, 'sha256': fingerprint,
                  'status': 'absent', 'unlisted_main_specs': inventory(root), 'inventory_complete': True}
        if exists:
            try:
                graph = ddd.Catalog(root, data=parse(raw))
                result.update(status='valid', unlisted_main_specs=[
                    name for name in inventory(root) if (root / name).resolve() not in graph.paths])
            except (ValueError, OSError, RuntimeError) as error:
                result.update(status='invalid', error=str(error), unlisted_main_specs=None, inventory_complete=False)
        return result
    if args.command == 'init':
        if exists:
            raise ValueError('Catalog already exists')
        candidate = starter()
        owner = None
    else:
        if not exists:
            raise ValueError('Catalog does not exist; initialize it first')
        data = parse(raw)
        ddd.Catalog(root, data=data)
        candidate = change(data, args)
        owner = args.id if args.command == 'add' else args.owner
    ddd.Catalog(root, data=candidate)
    noop = exists and candidate == data
    proposed = raw if noop else serialized(candidate)
    before = '' if raw is None else raw.decode('utf-8')
    diff = ''.join(difflib.unified_diff(before.splitlines(keepends=True), proposed.decode('utf-8').splitlines(keepends=True), fromfile=args.catalog, tofile=args.catalog + ' (proposed)'))
    if args.write:
        if args.command != 'init':
            expected = args.expect_sha256
            if not expected or not re.fullmatch(r'[0-9a-f]{64}', expected):
                raise ValueError('Writing requires a lowercase SHA-256 via --expect-sha256')
            if expected != fingerprint:
                raise ValueError('Catalog fingerprint changed')
        else:
            expected = None
        persist(path, proposed, expected, args.command == 'init', root, candidate)
    result = {'operation': args.command, 'catalog': args.catalog, 'owner': owner,
              'validation': 'valid', 'sha256': fingerprint, 'proposed_catalog': candidate,
              'diff': diff, 'no_op': noop, 'written': bool(args.write and not noop)}
    if args.command == 'init':
        result['note'] = 'An empty catalog does not register existing specs; run scan.'
    return result


def main():
    args = parser_for_cli().parse_args()
    try:
        result = run(args)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 1 if result.get('status') == 'invalid' else 0
    except (OSError, ValueError, RuntimeError) as error:
        print(json.dumps({'error': str(error)}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
