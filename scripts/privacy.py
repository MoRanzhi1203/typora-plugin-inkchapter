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
    r'(^|/)(?:\.env(?!\.example$)(?:\..*)?|\.typora|\.trae|\.claude|\.codex|\.dsh|\.picgo|\.vscode|'
    r'AGENTS\.private\.md|\.prompt-backup[^/]*|artifacts|prompts|id_rsa|id_ed25519|picgo\.config\.json|'
    r'[^/]*\.(?:p12|pfx|pem|key|jks|crt|cer|log|jsonl|dmp|bundle)|[^/]*\.(?:private|local)\.[^/]+|'
    r'[^/]*(?:(?:\b|_)trae[-_]|_dsh|\.prompt\.|prompt-(?:archive|cleanup|consolidation|lifecycle))[^/]*\.md|'
    r'(?:settings-(?:before|after)|.*(?:runtime-load|last-run|processes|settings-snapshot|dom-dump))\.json)(/|$)|'
    r'^(?:docs/(?:audit|archive|private|evidence|requirements|maintenance|diagnostics/runtime-evidence)/|'
    r'docs/roadmap/(?:core-upgrade|issue-and-error-ledger)\.md$|runtime/evidence/|test/protection-profiles/|'
    r'test/vault/(?:_backup/|scratch/(?:formula-render-full-rollback|project-archive-)|runtime/acceptance/.*\.json$)|'
    r'scripts/[^/]+/win32-helper/(?:bin|obj)/|(?:docs-cleanup-plan|test-vault-[\w-]+)\.txt$|'
    r'(?:repair-progress|source-self-audit)\.md$|docs/typora-startup-loading-(?:audit|test-matrix)\.md$|'
    r'docs/diagnostics/(?!GUI_ACCEPTANCE_DEVTOOLS\.js$)[^/]*(?:acceptance|report|execution-log|ledger|checklist|audit)[^/]*\.(?:md|js)$|'
    r'docs/quality/[^/]*(?:audit|acceptance|checklist|delivery)[^/]*\.md$|'
    r'docs/modules/image-management/(?:[gp]\d+-[^/]+|[^/]+-(?:report|audit))\.md$)', re.I)
RULES = {
    'credential': rb'(?:gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?)[a-zA-Z0-9_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{12,}|(?:https?|ssh|ftp)://[^\s/:@]+:[^\s/@]+@',
    'credential field': rb'''(?i)(?<!\w)["']?(?:access[_-]?token|api[_-]?key|client[_-]?secret|password|secret[_-]?key|token)["']?\s*[:=]\s*["'][a-z0-9_+/=.-]{20,}["']''',
    'credential assignment': rb'''(?im)(?:\bauthorization\s*:\s*bearer\s+|^[ \t]*(?:export[ \t]+)?(?:\w+_)?(?:access[_-]?token|api[_-]?key|client[_-]?secret|password|secret[_-]?key|token)[ \t]*=[ \t]*)(?!\+\+)[a-z0-9_+/=.-]{20,}(?=[ \t\r\n#;]|$)''',
    'local profile': rb'''(?i)(?:[a-z]:[/\\]+users[/\\]+|(?-i:/(?:Users|home)/))[^\x00-\x7f][^/\\"'\r\n]*|[a-z]:[/\\]+(?:private|backups?|[^/\\\s]*backups)[/\\]+[^/\\"'\r\n]*''',
    'personal path': rb'(?i)(?:[a-z]:[/\\]+users[/\\]+|(?-i:/(?:Users|home)/))(?!(?:alice|bob|example|test|me|user|username|someone|name|runner|public)(?![\w.-]))[\w.-]+|[a-z]:[/\\]+(?:anaconda\d*|typora|nodejs|TyporaImageLibrary|[^/\\\s]+[/\\]+typora-plugin-inkchapter)(?:[/\\]|$)',
    'assistant instructions': r'(?im)^\s*#{0,5}\s*(?:(?:trae|codex|dsh|claude)\s*(?:完整|修复|开发|任务|p0|指令)|你(?:现在)?是.{0,40}(?:工程师|助手|开发者)|(?:任务目标|执行指令|提示词正文)\s*[:：]?\s*$|you are (?:codex|claude|an? .{0,25}agent))'.encode(),
    'host snapshot': rb'(?i)"(?:requestToken|runtimeSessionId|activeFilePath|userDataDir)"\s*:\s*"[^"\n]{12,}"',
}
PRIVATE_HEADING = re.compile(
    r'(?im)^[ \t]*#{1,6}[ \t]*[^\r\n]{0,130}?(?:\btrae(?:\b|[：—])|\bdsh\b|开发指令|任务账本|'
    r'prompt (?:archive manifest|cleanup history|lifecycle|consolidation record)|runtime acceptance 测试报告|'
    r'project archive / md consolidation|inkchapter\s*-\s*项目规则)')
RULES = {name: re.compile(pattern) for name, pattern in RULES.items()}
REQUIRED = {'main.js', 'manifest.json', 'style.css', 'upload-cli.cjs', 'locales/.gitkeep'}
hits = set()
count = 0
# Reviewed guide crops and rasterized brand vectors. Replacements require review.
REVIEWED_IMAGES = {
    'assets/branding/logo-light.png': 'db3f0f0657ad6d35927b7fd7254da28c34e7bfe504a661d8d0caf3e57d14b88c',
    'assets/branding/logo-dark.png': '8797d058ab43ae0bed4194a2bcecb28a2fd536154566c0a2bd14bd6e594df3ec',
    'docs/illustrations/object-reference-check.png': 'bd48505f6626ec1813f1c551da113c93d45f96a8d3075e51160b7736a2cf4510',
    'docs/illustrations/object-number-preview.png': 'e0d49717e1c5f3467046284518b0b5c3de50fc390a5241ca3d5ed30d0840650d',
    'docs/illustrations/object-manager.png': 'ed3651a729104385a5fad138da199b17ab393292fb4c8ce36249e6250b9537c4',
    'docs/illustrations/image-width-axis.png': '3173bc00b79d022eeb3b9cf6eb4d9e2417627f8afa9d43efed4536b640fe5302',
    'docs/illustrations/editor-outline.png': 'cfe9b9c0842e711f17e2ab28a7105d17ab9201b5b068be9fa743a64b8499b905',
    'docs/illustrations/outline-menu.png': '20e8b44a14afeedf58fb2c49179bdec9ca404fb089d8ec84ae43f5bc667e60d3',
    'docs/illustrations/diagnostics.png': '7dc2ba3f28e4203c21c13519030bce684de7a7fbc4ebe835ef7b20a1af277d79',
    'docs/illustrations/edit-lock.png': 'f9ad30019b64899b3ccf9f7b887c6191c10d5b4881d1aec4f4669a2cae8aea56',
    'docs/illustrations/code-fold.png': '557f3d8db9d99d94f768526495b72c9c9ec35c2bf6b20dc9a2b35ff36677cf54',
    'docs/illustrations/table-caption.png': '102b3dba6d59345b1814ca9f38c1f89e257fd14f5c6fb7eda5192371aebd82a3',
    'docs/illustrations/typography.png': '90a10ee0c3113327ec9a55054d89604b27cad41290be87d9107b699e8d95286c',
    'docs/illustrations/png-options.png': '42681943c69db50dcc471aace56f4e8ce6a3ef204d3d6d0a3fcb3e0d7e29730a',
    'docs/illustrations/pdf-options.png': 'f74aea02687e764f5eca82139bb6e6e463cc60e55cbfd5cc4f11274370cb0d01',
    'docs/illustrations/caption-options.png': '4d20d0f85cfda0e0aa417464af221a9a3eace50e169d60212901c0a60157aca6',
}
SYNTHETIC = {
    'github-connection-test.test.ts': {'ea6f9b95842a'},
    'image-upload-service.test.ts': {'60df4a7c0a60'},
    'image-remote-url.test.ts': {'fbddae166ead'},
    'phase-7r-3-8-closure.test.ts': {'42508193e023'},
    'pandoc-executable.test.ts': {'9b643592eff7', '544319991d26', '131911aa2c00'},
    'mathjax-render-route-trace.test.ts': {'33a1c8264266'},
    'verify-image-privacy.mjs': {'f73e6faeeb0e', '42508193e023'},
    'word-layout.test.ts': {'6f62357a4c34'},
    'inkchapter-path-authority.test.ts': {'6e391d9feaed'},
}


def git(*args):
    return subprocess.check_output(['git', *args])


def check_path(path):
    if FORBIDDEN.search(path):
        hits.add((path, 'private path'))
    if path.lower().endswith(('.png', '.jpg', '.jpeg', '.gif', '.pdf', '.docx', '.zip', '.dll', '.exe')):
        if not (path in REVIEWED_IMAGES or path == 'preview/plugin.zip' or re.fullmatch(
            r'test/(?:fixtures/academic-chart|vault/(?:墨章插件测试/phase6-test|'
            r'(?:runtime/smoke/)?assets/phase7-strict-h1-boundary/boundary-(?:a|b|a-chapter-a2)-figure|'
            r'runtime/smoke/assets/figure-diagnostic-locator-v1/(?:a|b|repeated)-visible))\.png', path)):
            hits.add((path, 'unapproved binary'))


def content(path, data):
    global count
    count += 1
    if path in REVIEWED_IMAGES and hashlib.sha256(data).hexdigest() != REVIEWED_IMAGES[path]:
        hits.add((path, 'unreviewed image'))
    if data.startswith(b'PK\x03\x04'):
        if path != 'preview/plugin.zip':
            hits.add((path, 'unexpected archive'))
            return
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
    markdown_heading = data.lstrip(b'\xef\xbb\xbf \t\n\r').startswith(b'#') and not path.lower().endswith(('.gitignore', '.ps1'))
    if markdown_heading or path.lower().endswith(('.md', '.markdown', '.txt', '.json', '.yml', '.yaml', '.toml', '.mdx', '.rst')) or path in ('commit messages', 'tags', 'commit message'):
        text = data.decode('utf-8-sig', errors='replace')
        if (PRIVATE_HEADING.search(text) or re.search(r'你(?:现在)?是.{0,40}(?:工程师|助手|开发者)', text)
                or re.search(r'(?im)^# InkChapter V5\.[12] .{0,12}(?:Document (?:Toolbar UI Layout Redesign|Status Hub and Image Batch Workflow)|Expandable Document Status Toolbar)\s*$', text)):
            hits.add((path, 'internal task document'))
    for name, pattern in RULES.items():
        if name == 'host snapshot' and b'"' not in data:
            continue
        if name == 'assistant instructions' and not any(x in lower for x in (b'trae', b'codex', b'dsh', b'claude', b'you are', '你'.encode(), '任务目标'.encode(), '执行指令'.encode(), '提示词正文'.encode())):
            continue
        if name in ('personal path', 'local profile') and not any(x in lower for x in (b':/', b':\\', b'/users/', b'/home/')):
            continue
        if name == 'credential assignment' and b'=' not in data and b'authorization' not in lower:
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
            if item.comment:
                content('member metadata', item.comment)
            if item.is_dir():
                if item.file_size:
                    raise SystemExit('Unexpected directory payload')
                continue
            data = archive.read(item)
            content('package/' + item.filename, data)
            if compare and (Path('dist') / item.filename).read_bytes() != data:
                raise SystemExit('Distribution differs from dist')


def scan_objects(objects):
    with subprocess.Popen(['git', 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        for oid, paths in objects.items():
            proc.stdin.write(oid + b'\n')
            proc.stdin.flush()
            actual, kind, size = proc.stdout.readline().split()
            if actual != oid or kind != b'blob':
                raise SystemExit('Unexpected object')
            data = proc.stdout.read(int(size))
            for path in paths:
                content(path, data)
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
            objects.setdefault(oid, set()).add(path)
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
                objects.setdefault(meta.split()[1], set()).add(path)
        scan_objects(objects)
    for path, reason in sorted(hits):
        print(f'PRIVACY_GATE=HIT {path!r} {reason}', file=sys.stderr)
    print(f'PRIVACY_GATE={"FAIL" if hits else "PASS"} objects={count} hits={len(hits)}')
    return int(bool(hits))


if __name__ == '__main__':
    sys.exit(main())
