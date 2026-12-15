"""Serial Windows smoke test. The observer only reports the current fixture and loaded instance."""
import ctypes
import os
import hashlib
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import psutil
import win32api as api
import win32con as c
import win32gui as gui
import win32process
import win32com.client
from PIL import ImageGrab

ctypes.windll.user32.SetProcessDPIAware()
root = Path(__file__).resolve().parents[1]
exe = Path(os.environ.get('TYPORA_EXE') or shutil.which('Typora.exe') or 'Typora.exe').resolve()
suite, folder = sys.argv[1:]
vault = Path(folder).resolve()
enabled = suite == 'export'
doc = vault / ('Export-Fixture.md' if enabled else 'NoPlugin.md')
config = vault / '.typora'
receipt = config / 'inkchapter-runtime-load.json'
snapshot = vault / 'observer.json'


def require(ok, message):
    if not ok:
        raise RuntimeError('BLOCKED: ' + message)


def wait(fn, seconds=15):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        result = fn()
        if result:
            return result
        time.sleep(.15)
    raise TimeoutError('BLOCKED: ' + fn.__name__)


def windows(pid):
    found = []
    def collect(h, _):
        if gui.IsWindowVisible(h) and win32process.GetWindowThreadProcessId(h)[1] == pid:
            found.append(h)
    gui.EnumWindows(collect, None)
    return found


def desktop():
    return gui.GetForegroundWindow() and not any(p.name().lower() == 'typora.exe' for p in psutil.process_iter())


def prepare():
    require(suite in ('export', 'no-plugin') and vault.parent == root/'artifacts'
            and vault.name.startswith('hp-'+suite+'-') and doc.is_file() and not config.exists(), 'unexpected fixture')
    wait(desktop, 4)
    observer = config/'plugins'/'observer'
    observer.mkdir(parents=True)
    (config/'data').mkdir()
    for name in ('core.json', 'env.json'):
        shutil.copyfile(root/'test/vault/.typora'/name, config/name)
    if enabled:
        shutil.copytree(root/'test/vault/.typora/plugins/dist', config/'plugins/dist')
        (config/'data/ranzhi.inkchapter.json').write_text(json.dumps({'settings': {
            key:{'documentOverrides':{doc.name:{'storageMode':'source','syncTiming':'save'}}}
            for key in ['numberingPersistence','objectNumberingPersistence']}}))
    (config/'plugins.json').write_text(json.dumps({'ic.observer': True, 'ranzhi.inkchapter': enabled}))
    (observer/'manifest.json').write_text(json.dumps(dict(id='ic.observer', name='Observer', version='1.0.0',
        minCoreVersion='2.9.0', minAppVersion='1.6.0', platforms=['win32'])))
    (observer/'main.js').write_text('''export default class {
      constructor(app){this.app=app}
      load(){
        const fs=reqnode('fs'), target=TARGET
        const errors=[]
        addEventListener('error',e=>errors.push(String(e.message).slice(0,180)))
        addEventListener('unhandledrejection',e=>errors.push(String(e.reason).slice(0,180)))
        const report=()=>{
          const path=File.bundle?.filePath
          const loaded=!!this.app.plugins.instances['ranzhi.inkchapter']
          const heading=document.querySelector('#write h2')?.textContent
          const images=[...document.querySelectorAll('#write img')].map(i=>[i.naturalWidth,i.naturalHeight,i.width])
          const blocks=[...document.querySelectorAll('#write > *')].filter(e=>e.querySelector('table,img')||e.matches('[class*=caption]')||/^[图表] /.test(e.textContent)).map(e=>[e.tagName,e.className,e.innerText.slice(0,90),e.querySelector('img')?.parentElement.className,e.querySelector('table')?.offsetWidth,e.offsetTop,e.offsetHeight])
          const toc=document.querySelector('#write .md-toc')
          fs.writeFileSync(target,JSON.stringify({path,loaded,heading,images,blocks,errors:errors.slice(-5),toc:toc?.querySelectorAll('a').length,
            focus:document.hasFocus(),stamp:Date.now()}))
        }
        this.timer=setInterval(report,350)
      }
      unload(){clearInterval(this.timer)}
    }'''.replace('TARGET',json.dumps(str(snapshot))),encoding='utf8')


def export(h, pid, check, ext, y):
    out = vault/'out'/('result.'+ext)
    require(not out.exists(), 'existing export')
    check()
    for x, top, click in [(33,41,True),(280,619,False),(380,y,True)]:
        check()
        require(win32process.GetWindowThreadProcessId(gui.WindowFromPoint((x,top)))[1] == pid,'menu owner')
        api.SetCursorPos((x,top))
        if click:
            api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
            api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
        time.sleep(.65)
    def dialog():
        d = gui.GetForegroundWindow()
        return d if d in windows(pid) and gui.GetClassName(d)=='#32770' and gui.GetWindow(d,4)==h else None
    try:
        d = wait(dialog)
    except TimeoutError:
        print(ext,[(gui.GetClassName(w),gui.GetWindow(w,4)==h,gui.GetForegroundWindow()==w) for w in windows(pid)],flush=True)
        if gui.GetForegroundWindow()==h:
            check()
            ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/(ext+'-timeout.png'))
        raise
    def edit():
        fields = []
        gui.EnumChildWindows(d,lambda w,_: fields.append(w) if gui.GetClassName(w)=='Edit' and
            gui.IsWindowVisible(w) and gui.GetDlgCtrlID(w)==1001 else None,None)
        return fields[0] if len(fields)==1 else None
    field = wait(edit)
    require(dialog()==d and not out.exists(), 'target changed')
    gui.SendMessage(field,c.WM_SETTEXT,0,str(out))
    buf = gui.PyMakeBuffer(4096)
    n = gui.SendMessage(field,c.WM_GETTEXT,2048,buf)
    require(bytes(buf)[:2*n].decode('utf-16-le')==str(out) and dialog()==d,'save path')
    gui.PostMessage(d,c.WM_COMMAND,1,0)
    def exported():
        try:
            return out.stat().st_size and gui.IsWindowEnabled(h)
        except FileNotFoundError:
            return False  # PNG stitching can replace the original file atomically.
    wait(exported,35)
    time.sleep(1.5)


def session(reopen=False):
    wait(desktop)
    start = time.time()
    process = subprocess.Popen([str(exe),str(doc)],creationflags=subprocess.DETACHED_PROCESS,
                               stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    pid = process.pid
    owner = psutil.Process(pid)
    born = owner.create_time()
    require(Path(owner.exe()).samefile(exe) and str(doc) in owner.cmdline(), 'process command line')
    def target():
        matches = [h for h in windows(pid) if gui.GetWindowText(h)==doc.name+' - Typora']
        return matches[0] if len(matches)==1 else None
    h = wait(target)
    def current():
        if not snapshot.is_file():
            return None
        try:
            data = json.loads(snapshot.read_bytes())
        except ValueError:
            return None
        stamp = data['stamp']/1000
        if stamp >= start and time.time()-stamp < 1.5 and data.get('path')==str(doc) and data.get('heading'):
            return data
    def owned():
        return process.poll() is None and psutil.Process(pid).create_time()==born and h in windows(pid)
    def check():
        data = wait(current,3)
        require(owned() and data['loaded']==enabled and gui.IsWindowEnabled(h),'wrong host or plugin')
        require(gui.GetForegroundWindow()==h and not gui.IsIconic(h),'foreground changed')
    def keys(*codes):
        check()
        for key in codes:
            api.keybd_event(key,api.MapVirtualKey(key,0),0,0)
        for key in reversed(codes):
            api.keybd_event(key,api.MapVirtualKey(key,0),2,0)
        time.sleep(1)
    try:
        try:
            wait(current,18)
        except TimeoutError:
            if owned() and target()==h:
                ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/'unready.png')
            raise
        gui.ShowWindow(h,3)
        time.sleep(2)
        if owned() and current() and gui.GetForegroundWindow()!=h:
            win32com.client.Dispatch('WScript.Shell').AppActivate(gui.GetWindowText(h))
            time.sleep(.6)
        if owned() and target()==h and current() and gui.GetForegroundWindow()!=h:
            x,y,_,_=gui.GetWindowRect(h)
            point=(x+350,y+24)
            require(gui.GetAncestor(gui.WindowFromPoint(point),2)==h,'window is obscured')
            api.SetCursorPos(point)
            api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
            api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
            time.sleep(.4)
        check()
        data = wait(lambda: (d if (d:=current()) and all(i[0] and i[1] for i in d['images']) else None),12)
        if enabled:
            load = json.loads(receipt.read_bytes())
            require(receipt.stat().st_mtime>=start and load['loadSource']=='vault' and
                    Path(load['pluginRoot']).samefile(config/'plugins/dist'),'plugin root')
            for name in ('main.js','style.css','upload-cli.cjs','manifest.json','locales/.gitkeep'):
                require(hashlib.sha256((root/'dist'/name).read_bytes()).hexdigest().upper()==load['resources'][name],
                        'build mismatch: '+name)
            data['resources'] = load['resources']
        else:
            require(not receipt.exists() and '1. 仅源码编号' in data['heading'],'unexpected plugin or heading')
        ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/('reopen.png' if reopen else 'open.png'))
        if not reopen and (not enabled or not (vault/'fixture.json').exists()):
            if not enabled:
                keys(17,191)
                keys(17,191)
            keys(17,83)
            time.sleep(2)
            check()
        if enabled:
            before = doc.read_bytes()
            print('loaded', data['resources']['main.js'], data['images'], data.get('toc'), flush=True)
            failures=[]
            for ext,y in [('docx',652),('html',547),('pdf',517),('png',608)]:
                try:
                    export(h,pid,check,ext,y)
                except TimeoutError as error:
                    check()
                    failures.append((ext,str(error),current().get('errors')))
                    print(failures[-1],flush=True)
                require(before==doc.read_bytes(), 'source changed during '+ext)
                out=vault/'out'/('result.'+ext)
                if out.exists():
                    print(ext, out.stat().st_size,flush=True)
            require(not failures,str(failures))
        data.update(pid=pid,hwnd=h,reopened=reopen)
        return data
    finally:
        if owned() and target()==h and gui.IsWindowEnabled(h) and (current() or not snapshot.exists()):
            gui.PostMessage(h,c.WM_CLOSE,0,0)
            wait(lambda: not gui.IsWindow(h),8)
        require(not gui.IsWindow(h),'unconfirmed or unsaved test window retained')


if __name__ == '__main__':
    prepare()
    result = session()
    if not enabled:
        result = session(True)
    (vault/'host.json').write_text(json.dumps(result,ensure_ascii=False,indent=2), encoding='utf8')
