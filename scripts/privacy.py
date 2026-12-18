"""Check the index, tracked worktree, full Git history, or a distribution ZIP."""
import argparse
import hashlib
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile

FORBIDDEN = re.compile(
    r'(^|/)(?:\.env(?!\.example$)(?:\..*)?|\.typora|\.trae|\.claude|\.codex|\.dsh|\.picgo|'
    r'AGENTS\.private\.md|\.prompt-backup[^/]*|artifacts|prompts|id_rsa|id_ed25519|picgo\.config\.json|'
    r'[^/]*\.(?:p12|pfx|pem|key|jks|crt|cer|log|jsonl|dmp|bundle)|[^/]*\.(?:private|local)\.[^/]+|'
    r'[^/]*(?:\btrae[-_]|_dsh|\.prompt\.|prompt-(?:archive|cleanup|consolidation|lifecycle))[^/]*\.md|'
    r'(?:settings-(?:before|after)|.*(?:runtime-load|last-run|processes|settings-snapshot|dom-dump))\.json)(/|$)|'
    r'^(?:docs/(?:audit|archive|private|evidence|requirements|maintenance|diagnostics/runtime-evidence)/|'
    r'docs/roadmap/core-upgrade\.md$|runtime/evidence/|test/protection-profiles/|test/vault/runtime/acceptance/.*\.json$)', re.I)
RULES = {
    'credential': rb'(?:gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?)[a-zA-Z0-9_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{12,}|(?:https?|ssh|ftp)://[^\s/:@]+:[^\s/@]+@',
    'credential field': rb'''(?i)(?<!\w)["']?(?:access[_-]?token|api[_-]?key|client[_-]?secret|password|secret[_-]?key|token)["']?\s*[:=]\s*["'][a-z0-9_+/=.-]{20,}["']''',
    'personal path': rb'(?i)(?:[a-z]:[/\\]+users[/\\]+|(?-i:/(?:Users|home)/))(?!(?:alice|bob|example|test|me|user|username|someone|name|runner|public)(?![\w.-]))[\w.-]+|[a-z]:[/\\]+(?:anaconda\d*|typora|nodejs|TyporaImageLibrary|[^/\\\s]+[/\\]+typora-plugin-inkchapter)(?:[/\\]|$)',
    'assistant instructions': r'(?im)^\s*#{0,5}\s*(?:(?:trae|codex|dsh|claude)\s*(?:完整|修复|开发|任务|p0|指令)|你(?:现在)?是.{0,40}(?:工程师|助手|开发者)|(?:任务目标|执行指令|提示词正文)\s*[:：]?\s*$|you are (?:codex|claude|an? .{0,25}agent))'.encode(),
    'host snapshot': rb'(?i)"(?:requestToken|runtimeSessionId|activeFilePath|userDataDir)"\s*:\s*"[^"\n]{12,}"',
}
RULES = {name: re.compile(pattern) for name, pattern in RULES.items()}
REQUIRED = {'main.js', 'manifest.json', 'style.css', 'upload-cli.cjs', 'locales/.gitkeep'}
hits = set()
count = 0
SYNTHETIC = {
    'github-connection-test.test.ts': {'ea6f9b95842a'},
    'image-upload-service.test.ts': {'60df4a7c0a60'},
    'image-remote-url.test.ts': {'fbddae166ead'},
    'phase-7r-3-8-closure.test.ts': {'42508193e023'},
    'pandoc-executable.test.ts': {'9b643592eff7', '544319991d26', '131911aa2c00'},
    'mathjax-render-route-trace.test.ts': {'33a1c8264266'},
    'verify-image-privacy.mjs': {'f73e6faeeb0e', '42508193e023'},
}


def git(*args):
    return subprocess.check_output(['git', *args])


def check_path(path):
    if FORBIDDEN.search(path):
        hits.add((path, 'private path'))
    if path.lower().endswith(('.png', '.jpg', '.jpeg', '.gif', '.pdf', '.docx', '.zip', '.dll', '.exe')):
        if not (path == 'preview/plugin.zip' or re.fullmatch(r'test/(?:fixtures/academic-chart|vault/(?:assets/phase7-strict-h1-boundary/[^/]+|runtime/smoke/assets/[^/]+/[^/]+|墨章插件测试/phase6-test))\.png', path)):
            hits.add((path, 'unapproved binary'))


def content(path, data):
    global count
    count += 1
    if data.startswith(b'PK\x03\x04'):
        package(io.BytesIO(data), False)
        return
    if data.startswith((b'\xff\xfe', b'\xfe\xff')):
        data = data.decode('utf-16').encode()
    if b'\0' in data and not (data.startswith(b'\x89PNG\r\n\x1a\n') and path.endswith('.png')):
        hits.add((path, 'unexpected binary'))
    # Only documented synthetic Windows directory names are exempt in test code.
    if path.endswith('.test.ts'):
        data = re.sub(rb'(?i)[a-z]:[/\\]+(?:projects[/\\]+typora-plugin-inkchapter|TyporaImageLibrary)(?=[/\\])', b'<TEST_ROOT>', data)
    lower = data.lower()
    for name, pattern in RULES.items():
        if name == 'host snapshot' and b'"' not in data:
            continue
        if name == 'assistant instructions' and not any(x in lower for x in (b'trae', b'codex', b'dsh', b'claude', b'you are', '你'.encode(), '任务目标'.encode(), '执行指令'.encode(), '提示词正文'.encode())):
            continue
        if name == 'personal path' and not any(x in lower for x in (b':/', b':\\', b'/users/', b'/home/')):
            continue
        if name == 'credential field' and not any(x in lower for x in (b'token', b'key', b'secret', b'password')):
            continue
        for match in pattern.finditer(data):
            if (path.startswith('src/') or path == 'scripts/verify-image-privacy.mjs') and hashlib.sha256(match[0]).hexdigest()[:12] in SYNTHETIC.get(Path(path).name, ()):
                continue
            hits.add((path, name + ':' + str(data.count(b'\n', 0, match.start()) + 1)))
            break


def package(source, compare):
    with zipfile.ZipFile(source) as archive:
        members = archive.infolist()
        names = [item.filename for item in members]
        if (len(set(names)) != len(names) or set(names) - {'locales/'} != REQUIRED
                or sum(item.file_size for item in members) > 64 * 1024 * 1024):
            raise SystemExit('Invalid distribution contents')
        content('archive metadata', archive.comment)
        for item in members:
            if item.is_dir():
                continue
            data = archive.read(item)
            content('package/' + item.filename, data)
            if compare and (Path('dist') / item.filename).read_bytes() != data:
                raise SystemExit('Distribution differs from dist')


def scan_objects(objects):
    with subprocess.Popen(['git', 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        for oid, path in objects.items():
            proc.stdin.write(oid + b'\n')
            proc.stdin.flush()
            actual, kind, size = proc.stdout.readline().split()
            if actual != oid or kind != b'blob':
                raise SystemExit('Unexpected object')
            content(path, proc.stdout.read(int(size)))
            if proc.stdout.read(1) != b'\n':
                raise SystemExit('Truncated object')
        proc.stdin.close()
        if proc.wait():
            raise SystemExit('Git object read failed')


def history():
    if git('rev-parse', '--is-shallow-repository').strip() != b'false':
        raise SystemExit('Full history requires fetch-depth: 0')
    objects = {}
    changes = git('log', '--all', '--root', '-m', '--raw', '--no-abbrev', '--no-renames', '--format=', '-z').split(b'\0')
    for i in range(0, len(changes) - 1, 2):
        oid = changes[i].split()[3]
        path = os.fsdecode(changes[i + 1])
        check_path(path)
        if oid.strip(b'0'):
            objects[oid] = path
    if not objects:
        raise SystemExit('Empty history')
    content('commit messages', git('log', '--all', '--format=%B'))
    content('tags', git('for-each-ref', '--format=%(refname) %(contents)', 'refs/tags'))
    scan_objects(objects)
    subprocess.run(['gitleaks', 'git', '.', '--redact', '--log-opts=--all', '--max-archive-depth=3', '--no-banner'], check=True)


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--all', action='store_true')
    mode.add_argument('--history', action='store_true')
    mode.add_argument('--message', type=Path)
    mode.add_argument('--package', type=Path)
    args = parser.parse_args()
    if args.history:
        history()
    elif args.package:
        package(args.package, True)
    elif args.message:
        content('commit message', args.message.read_bytes())
    else:
        objects = {}
        for record in git('ls-files', '-s', '-z').split(b'\0'):
            if not record:
                continue
            meta, raw = record.split(b'\t', 1)
            path = os.fsdecode(raw)
            check_path(path)
            if args.all:
                content(path, Path(path).read_bytes())
            else:
                objects[meta.split()[1]] = path
        scan_objects(objects)
    for path, reason in sorted(hits):
        print(f'PRIVACY_GATE=HIT {path!r} {reason}', file=sys.stderr)
    print(f'PRIVACY_GATE={"FAIL" if hits else "PASS"} objects={count} hits={len(hits)}')
    return int(bool(hits))


if __name__ == '__main__':
    sys.exit(main())
