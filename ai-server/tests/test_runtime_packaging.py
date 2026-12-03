"""Check Docker COPY/import closure against the flat Cloud Build upload allowlist."""
import ast
from fnmatch import fnmatchcase
from pathlib import Path
import shlex


def test_docker_copy_includes_every_internal_runtime_import():
    root = Path(__file__).resolve().parents[1]
    modules = {path.stem: path for path in root.glob('*.py')}
    rules = [line.strip() for line in (root / '.gcloudignore').read_text(encoding='utf-8').splitlines()
             if line.strip() and not line.lstrip().startswith('#')]
    def uploaded(name):
        included = True
        for rule in rules:
            if fnmatchcase(name, rule[1:] if rule.startswith('!') else rule):
                included = rule.startswith('!')
        return included
    inputs = {root / 'Dockerfile'}
    for line in (root / 'Dockerfile').read_text(encoding='utf-8').splitlines():
        if not line.startswith('COPY '):
            continue
        fields = shlex.split(line)
        for pattern in fields[1:-1]:
            if not pattern.startswith('--'):
                inputs.update(path for path in root.glob(pattern) if path.is_file())
    excluded = sorted(path.name for path in inputs if not uploaded(path.name))
    assert not excluded, 'Cloud Build upload excludes Docker inputs: ' + ', '.join(excluded)
    copied = {path.stem for path in inputs if path.suffix == '.py'}
    missing = []
    for module in sorted(copied):
        for node in ast.walk(ast.parse(modules[module].read_text(encoding='utf-8'))):
            if isinstance(node, ast.Import):
                dependencies = [alias.name.split('.')[0] for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                dependencies = [node.module.split('.')[0]]
            else:
                continue
            missing.extend(f'{module} imports uncopied {name}' for name in dependencies if name in modules and name not in copied)
    assert not missing, '\n'.join(sorted(set(missing)))
