"""Isolated manual outline drag probe. Close the window yourself after saving evidence.

python -B scripts/heading-drag.py PROFILE SHA256 SMALL_PNG [--native]
Use a fresh run per case. Open Outline, expand all, wait one second before
and after each gesture, undo, redo and save. Reopen Drag.md in that vault.
"""
import argparse
import hashlib
import json
from pathlib import Path
import runpy

from isolated_host import ROOT, checked


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('profile', type=Path)
    parser.add_argument('sha256')
    parser.add_argument('image', type=Path)
    parser.add_argument('--native', action='store_true')
    args = parser.parse_args()
    host = runpy.run_path(str(ROOT/'scripts/open-content-fold.py'))
    vault = checked(host['prepare_demo'](args.profile, args.sha256, args.image))
    cfg = checked(vault/'.typora')
    doc = vault/'Drag.md'
    with doc.open('xb') as f:
        f.write(checked(ROOT/'scripts/heading-drag-sample.md').read_bytes())
    probe = cfg/'plugins/drag'
    probe.mkdir()
    js = checked(ROOT/'scripts/heading-drag-observer.js').read_text(encoding='utf8')
    (probe/'main.js').write_text(js.replace('__DRAG_VAULT__', json.dumps(str(vault))), encoding='utf8')
    manifest = dict(id='ic.drag', name='Outline drag recorder', version='1.0.0', description='Isolated fixture only',
                    minCoreVersion='2.9.0', minAppVersion='1.6.0', platforms=['win32'])
    (probe/'manifest.json').write_text(json.dumps(manifest), encoding='utf8')
    active = {'ic.drag': True}
    if args.native:
        checked(cfg/'plugins/dist').rename(vault/'disabled-package')
    else:
        active[host['PLUGIN']] = True
    (cfg/'plugins.json').write_text(json.dumps(active), encoding='utf8')
    data = host['profile'](vault)
    record = dict(version=host['host_version'](), plugins=active, sample=hashlib.sha256(doc.read_bytes()).hexdigest(),
                  candidate=None if args.native else hashlib.sha256((cfg/'plugins/dist/main.js').read_bytes()).hexdigest())
    (vault/'drag-run.json').write_text(json.dumps(record), encoding='utf8')
    proc = host['start_host'](doc, data, data/'drag')
    print(json.dumps(dict(vault=str(vault), pid=proc.pid, **record)), flush=True)


if __name__ == '__main__':
    main()
