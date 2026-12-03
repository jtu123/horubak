"""Check local Python import closure of the actual Docker COPY source patterns."""
import ast
from pathlib import Path
import shlex


def test_docker_copy_includes_every_internal_runtime_import():
    root = Path(__file__).resolve().parents[1]
    modules = {path.stem: path for path in root.glob('*.py')}
    copied = set()
    for line in (root / 'Dockerfile').read_text(encoding='utf-8').splitlines():
        if not line.startswith('COPY '):
            continue
        fields = shlex.split(line)
        for pattern in fields[1:-1]:
            if not pattern.startswith('--'):
                copied.update(path.stem for path in root.glob(pattern) if path.suffix == '.py')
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
