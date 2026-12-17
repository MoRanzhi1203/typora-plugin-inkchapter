"""Run the isolated real-Typora long-PNG width matrix and inspect the outputs."""
import hashlib
import json
import secrets
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import psutil
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / 'artifacts'
MIN_LONG_HEIGHT = 16000


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def typora_processes():
    found = []
    for process in psutil.process_iter(['pid', 'name', 'create_time', 'exe']):
        try:
            if (process.info['name'] or '').lower() == 'typora.exe':
                found.append({key: process.info[key] for key in ('pid', 'create_time', 'exe')})
        except (psutil.AccessDenied, psutil.NoSuchProcess):
            pass
    return found


def fixture(sections):
    parts = ['# InkChapter Markdown 长图验收', '', '[TOC]', '']
    for index in range(1, sections + 1):
        parts.extend([
            f'## 第 {index} 节 自然排版样本', '',
            '这是使用正常 Markdown 编写的学术与技术正文。它用于验证真实 Typora 长图导出、分页片段拼接、文字连续性和源码保护。', '',
            '> 引用内容保留正常 Markdown 语义，并包含 [项目链接](https://example.com)。', '',
            '- 一级列表项目', '  - 嵌套列表项目', '  - 第二个嵌套项目', '',
            '| 指标 | 数值 | 说明 |', '| --- | ---: | --- |',
            f'| section | {index} | Markdown 表格 |', '| status | pass | 可编辑内容 |', '',
            '$$', r'E = mc^2 + \sum_{i=1}^{n} i', '$$', '',
            '```ts', f'const section = {index}', "console.log('InkChapter long PNG', section)", '```', '',
        ])
        if index % 8 == 0:
            parts.extend([f'![第 {index} 节图片](icon.png)', '', f'图 {index} 自然 Markdown 图片', ''])
    parts.extend(['## 参考文献', '', '1. Markdown 与 Typora 兼容性验收。', '2. InkChapter 多格式导出回归。', ''])
    return '\n'.join(parts)


def inspect_png(path):
    with Image.open(path) as image:
        image.load()
        width, height = image.size
        rgb = image.convert('RGB')
        seams = []
        for boundary in range(8000, height, 8000):
            samples = []
            for y in range(boundary - 3, boundary + 4):
                row = bytes(channel for x in (8, width // 2, width - 8) for channel in rgb.getpixel((x, y)))
                samples.append(hashlib.sha256(row).hexdigest()[:16])
            seams.append({'row': boundary, 'rowHashes': samples,
                          'adjacentRowsDistinct': len(set(samples)) > 1})
    return {'file': str(path), 'bytes': path.stat().st_size, 'sha256': sha256(path),
            'width': width, 'height': height, 'seams': seams}


def main():
    sections = int(sys.argv[1]) if len(sys.argv) > 1 else 72
    vault = ARTIFACTS / ('hp-long-png-' + secrets.token_hex(3))
    out = vault / 'out'
    out.mkdir(parents=True)
    icon = Image.new('RGB', (96, 96), '#2a9d8f')
    icon.save(vault / 'icon.png')
    document = vault / 'Long-PNG.md'
    document.write_text(fixture(sections), encoding='utf8')
    (vault / 'fixture.json').write_text(json.dumps({'sections': sections}), encoding='utf8')
    before = sha256(document)
    existing = typora_processes()
    started = datetime.now(timezone.utc).isoformat()
    run = subprocess.run([sys.executable, '-X', 'utf8', str(ROOT/'scripts/verify-desktop.py'),
                          'long-png', str(vault)], cwd=ROOT, text=True, capture_output=True)
    after = sha256(document)
    outputs = [inspect_png(out/f'result-{width}.png') for width in (1600, 2400)
               if (out/f'result-{width}.png').is_file()]
    report = {
        'generatedAt': datetime.now(timezone.utc).isoformat(), 'startedAt': started,
        'vault': str(vault), 'markdownSections': sections,
        'processesBefore': existing, 'processesAfter': typora_processes(),
        'driverExitCode': run.returncode, 'driverStdout': run.stdout, 'driverStderr': run.stderr,
        'sourceBefore': before, 'sourceAfter': after, 'sourceUnchanged': before == after,
        'outputs': outputs,
    }
    report['verdict'] = ('PASS' if run.returncode == 0 and before == after and len(outputs) == 2
                         and all(item['height'] >= MIN_LONG_HEIGHT and item['width'] in (1600, 2400)
                                 and item['seams'] and all(seam['adjacentRowsDistinct'] for seam in item['seams'])
                                 for item in outputs) else 'FAIL')
    target = vault / 'long-png-report.json'
    target.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report['verdict'] == 'PASS' else 2


if __name__ == '__main__':
    raise SystemExit(main())
