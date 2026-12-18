"""Repeatable Windows Typora stress run. Use an isolated profile seed as for open-content-fold.py.

python -B scripts/heading-soak.py PROFILE SHA256 SMALL_PNG --cycles 1000
Keep the test editor in front. No account files, clipboard or application preferences are edited.
"""
import argparse
import hashlib
import json
from pathlib import Path
import runpy
import time

import psutil
import win32api
import win32con
import win32file
import pywintypes
import win32gui as gui
import win32process

from isolated_host import ROOT, arguments, checked, profile, require


HOST = runpy.run_path(str(ROOT/'scripts/open-content-fold.py'))
LARGE = '# 压力测试\n\n[TOC]\n\n' + ''.join(
    f'## {i}. 章节 {i}\n\n### {i}.1 前段\n\n测试正文\n\n### {i}.2 后段\n\n复核正文\n\n'
    for i in range(1, 81)) + '正文 END\n'
SMALL = '# Second\n\n## 1. Return\n'


def prepare(opts):
    vault = HOST['prepare_demo'](opts.profile, opts.sha256, opts.image)
    config = vault/'.typora'
    observer = config/'plugins/soak'
    observer.mkdir()
    script = checked(ROOT/'scripts/heading-soak-observer.js').read_text(encoding='utf8')
    (observer/'main.js').write_text(script.replace('__SOAK_VAULT__', json.dumps(str(vault))), encoding='utf8')
    manifest = dict(id='ic.soak', name='Isolated soak', version='1.0.0', description='Heading lifecycle probe',
                    minCoreVersion='2.9.0', minAppVersion='1.6.0', platforms=['win32'])
    (observer/'manifest.json').write_text(json.dumps(manifest), encoding='utf8')
    (config/'plugins.json').write_text(json.dumps({HOST['PLUGIN']: True, 'ic.soak': True}), encoding='utf8')
    (vault/'HN.md').write_bytes(LARGE.encode())
    (vault/'Second.md').write_bytes(SMALL.encode())
    return vault


def run(vault, cycles, workload=False, duration=0):
    data = profile(vault)
    doc = vault/'HN.md'
    proc = HOST['start_host'](doc, data, data/'soak')
    owner = psutil.Process(proc.pid)
    born = owner.create_time()
    start = time.monotonic()
    counts = dict(switches=0, edits=0, undo=0, redo=0, saves=0, reloads=0, refreshes=0)
    identity = dict(workload=workload, duration=duration, pid=owner.pid, born=born, cycles=cycles,
                    sha256=hashlib.sha256((vault/'.typora/plugins/dist/main.js').read_bytes()).hexdigest())
    (vault/'run.json').write_text(json.dumps(identity))
    print(vault, identity, flush=True)

    def window(name):
        require(owner.is_running() and owner.create_time() == born and
                owner.cmdline() == [str(HOST['EXE']), *arguments(vault), str(doc)], 'Changed process')
        hwnd = gui.GetForegroundWindow()
        require(gui.IsWindowEnabled(hwnd) and win32process.GetWindowThreadProcessId(hwnd)[1] == proc.pid and
                gui.GetWindowText(hwnd) in (name+' - Typora', name+'• - Typora'), 'Not the active test editor')
        return hwnd

    def wait(condition):
        until = time.monotonic() + 25
        while time.monotonic() < until:
            require(proc.poll() is None, 'Typora exited')
            if (vault/'observer-error.txt').exists():
                raise RuntimeError((vault/'observer-error.txt').read_text(encoding='utf8'))
            sample = vault/'view.json'
            # The observer atomically replaces this file. Share delete access
            # and retry only a transient open failure, never the command.
            try:
                handle = win32file.CreateFile(str(sample), win32file.GENERIC_READ,
                    win32con.FILE_SHARE_READ | win32con.FILE_SHARE_WRITE | win32con.FILE_SHARE_DELETE,
                    None, win32file.OPEN_EXISTING, 0, None)
                try:
                    state = json.loads(win32file.ReadFile(handle, win32file.GetFileSize(handle))[1])
                finally:
                    handle.Close()
            except pywintypes.error as error:
                if error.winerror not in (2, 5, 32):
                    raise
                time.sleep(.1)
                continue
            if time.time() - state['sampledAt'] / 1000 < 2:
                require(not state['blocked'], 'Protection triggered; inspect the isolated draft')
                if condition(state):
                    return state
            time.sleep(.1)
        raise TimeoutError('Inspect the isolated session: '+str(vault))

    def step(action, name='Second.md', value=None):
        token = str(time.time_ns())
        command = dict(id=token, action=action, expected=name, value=value)
        tmp = vault/'command.tmp'
        with tmp.open('x', encoding='utf8') as f:
            json.dump(command, f)
        # A Windows reader can briefly hold the previous command without
        # FILE_SHARE_DELETE. Only retry the rename, never replay a keystroke.
        for attempt in range(5):
            try:
                tmp.replace(vault/'step.json')
                break
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(.025)
        result = wait(lambda s: s.get('ack') == token)
        if action == 'switch': counts['switches'] += 1
        if action == 'reload':
            counts['reloads'] += 1
            require(result['metrics']['reloads'] == counts['reloads'], 'Reload not confirmed')

    def keys(key, expected, save=False):
        window('Second.md')
        chord = [ord(key)] if key == '9' else [win32con.VK_CONTROL, ord(key)]
        for code in chord:
            win32api.keybd_event(code, 0, 0, 0)
        for code in reversed(chord):
            win32api.keybd_event(code, 0, win32con.KEYEVENTF_KEYUP, 0)
        wait(lambda s: s['name'] == 'Second.md' and s['md'] == expected and (not save or s['clean']))
        counts[{'9': 'edits', 'Z': 'undo', 'Y': 'redo', 'S': 'saves'}[key]] += 1

    def ready(s):
        return (s['name'] == doc.name and s['md'] == LARGE and s['clean'] and s['synced'] and
                s['metrics']['cache'] == 241 and s['metrics']['menus'] == 1)

    with (vault/'samples.jsonl').open('x', encoding='utf8') as samples:
        for i in range(cycles+1):
            if i:
                window(doc.name)
                step('switch', doc.name)
                wait(lambda s: s['name'] == 'Second.md' and s['md'] == SMALL and s['clean'] and s['synced'])
                if workload or i % 8 == 1:
                    step('focus')
                    edited = SMALL.replace('Return', 'Return9')
                    for key, text in [('9', edited), ('Z', SMALL), ('Y', edited), ('S', edited), ('Z', SMALL), ('S', SMALL)]:
                        keys(key, text, key == 'S')
                    if workload:
                        for extra in range(4):
                            step('focus')
                            keys('9', edited)
                            keys('Z', SMALL)
                            if extra == 0:
                                keys('Y', edited)
                                keys('Z', SMALL)
                    current = wait(lambda s: s['clean'] and s['synced'])
                    for field, action in [('checks', 'checks'), ('enabled', 'numbering')]:
                        for value in (not current[field], current[field]):
                            step(action, value=value)
                            wait(lambda s: s[field] == value)
                            if field == 'checks' and value: counts['refreshes'] += 1
                    if workload:
                        step('checks', value=False)
                        wait(lambda s: not s['checks'])
                        step('checks', value=True)
                        wait(lambda s: s['checks'])
                        counts['refreshes'] += 1
                        if i % 2 == 0:
                            wait(lambda s: s['clean'] and not s['metrics']['pending'] and not s['metrics']['waiting'])
                            step('reload')
                            wait(lambda s: s['clean'] and s['synced'] and s['checks'] and s['metrics']['menus'] == 1)
                step('switch')
            wait(ready)
            time.sleep(.6)
            # Idle measurements do not send input. Require foreground ownership
            # again at each cycle boundary and immediately before every chord.
            if i and duration:
                busy = wait(ready)['metrics']
                busy.update(cycle=i, elapsed=time.monotonic()-start, handles=owner.num_handles(),
                            rss=sum(p.memory_info().rss for p in [owner, *owner.children(recursive=True)]))
                with (vault/'active.jsonl').open('a', encoding='utf8') as active:
                    print(json.dumps(busy), file=active)
                remaining = duration * i / cycles - (time.monotonic() - start)
                if remaining > 0:
                    time.sleep(remaining)
            state = wait(ready)
            metrics = state['metrics']
            metrics.update(counts=counts, cycle=i, elapsed=round(time.monotonic()-start, 2), handles=owner.num_handles(),
                           rss=sum(p.memory_info().rss for p in [owner, *owner.children(recursive=True)]))
            samples.write(json.dumps(metrics)+'\n')
            samples.flush()
            if not i % 10:
                print(i, metrics['elapsed'], metrics['rss'], flush=True)
    # Never close another editor, a dirty test run, or an unexpected modal on failure.
    wait(ready)
    require(doc.read_bytes().replace(b'\r\n', b'\n') == LARGE.encode() and
            (vault/'Second.md').read_bytes().replace(b'\r\n', b'\n') == SMALL.encode(), 'Unexpected disk changes')
    hwnd = window(doc.name)
    require(gui.GetWindowText(hwnd) == doc.name+' - Typora', 'Unsaved draft')
    gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
    tracked = [owner, *owner.children(recursive=True)]
    proc.wait(15)
    _, alive = psutil.wait_procs(tracked, timeout=10)
    result = dict(counts=counts, elapsed=time.monotonic()-start, exitCode=proc.returncode,
                  tracked=[p.pid for p in tracked], survivors=[p.pid for p in alive], window=bool(gui.IsWindow(hwnd)))
    (vault/'closed.json').write_text(json.dumps(result))
    print(result, flush=True)
    require(proc.returncode == 0 and not alive and not result['window'], 'Inspect remaining test resources')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('profile', type=Path)
    parser.add_argument('sha256')
    parser.add_argument('image', type=Path)
    parser.add_argument('--cycles', type=int, default=1000)
    parser.add_argument('--workload', action='store_true', help='5 edits, 2 diagnostic refreshes per cycle; reload every other cycle')
    parser.add_argument('--duration', type=int, default=0, help='Minimum elapsed seconds; release run: --workload --cycles 100 --duration 7200')
    options = parser.parse_args()
    require(options.cycles > 0, 'At least one cycle is required')
    require(options.duration >= 0, 'Invalid duration')
    run(prepare(options), options.cycles, options.workload, options.duration)
