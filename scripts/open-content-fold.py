"""Open one prepared Content-Fold preview on Windows; never answer dialogs or close the editor."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import shutil
import tempfile
import host_presets as presets
import sys
import time

import psutil
import pywintypes
import win32api
import win32event
import win32gui as gui
import win32process
from win32com.shell import shell, shellcon

ROOT = Path(__file__).resolve().parents[1]
EXE = Path(os.environ.get('TYPORA_EXE', shutil.which('Typora.exe') or 'Typora.exe'))
PLUGIN = 'ranzhi.inkchapter'
FILES = ('main.js', 'style.css', 'manifest.json', 'upload-cli.cjs', 'locales/.gitkeep')


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def checked(p):
    require(p.resolve() == p, '发现重定向路径，请核对隔离库位置。')
    return p


def load(p):
    return json.loads(checked(p).read_bytes())


def inventory(folder):
    return {n: hashlib.sha256(checked(folder/n).read_bytes()).hexdigest().upper() for n in FILES}


FRAMEWORK_FILES = ('core.js', 'core.css', 'locales/lang.zh-cn.json', 'locales/lang.en.json', 'locales/lang.de.json')
RELEASE_ENV = {'PLUGIN_GLOBAL_DIR': '{VAULT}/.typora/no-global-plugins'}


def install_framework(source, target):
    checked(target).mkdir(exist_ok=True)
    checked(target/'locales').mkdir(exist_ok=True)
    for item in FRAMEWORK_FILES:
        src, dst = checked(source/item), checked(target/item)
        raw = src.read_bytes()
        if not dst.exists():
            with dst.open('xb') as stream:
                stream.write(raw)
        require(raw == dst.read_bytes(), '隔离框架版本不符，请新建预览库。')
    require({f.relative_to(target).as_posix() for f in target.rglob('*') if not f.is_dir()} == set(FRAMEWORK_FILES),
            '框架目录存在额外资源。')


def profile(vault):
    # Electron data is separate from the account's home. Install only the framework bootstrap.
    data = checked(vault.parent / ('profile-' + vault.name))
    plugins = checked(data/'plugins')
    source = Path(shell.SHGetFolderPath(0, shellcon.CSIDL_APPDATA, None, 0))/'Typora/plugins'
    source = source.resolve(strict=True)
    require(source == (Path.home()/'.typora/community-plugins').resolve() or
            source == Path(shell.SHGetFolderPath(0, shellcon.CSIDL_APPDATA, None, 0))/'Typora/plugins',
            '社区引导目录与预期不符，请核对框架安装位置。')
    bootstrap = checked(source/'loader.js').read_bytes()
    version = load(source/'loader.json')['coreVersion']
    require(re.fullmatch(r'\d+\.\d+\.\d+', version), '框架版本不合法。')
    release = load(vault/'.typora/env.json') == RELEASE_ENV
    plugins.mkdir(parents=True, exist_ok=True)
    if release:
        install_framework(checked(source/version), checked(plugins/version))
    require({p.name for p in plugins.iterdir()} <= ({'loader.js', 'loader.json', version} if release else {'loader.js', 'loader.json'}), '预览配置有额外插件，请使用独立目录。')
    for name, content in [('loader.js', bootstrap), ('loader.json', json.dumps(dict(coreVersion=version, debug=False)).encode())]:
        target = checked(plugins/name)
        if not target.exists():
            with target.open('xb') as out:
                out.write(content)
        require(target.read_bytes() == content, '隔离引导器版本不符，请新建预览目录。')
    return data


def matching_process(doc):
    matches = []
    for p in psutil.process_iter(['name']):
        if (p.info['name'] or '').lower() != 'typora.exe':
            continue
        try:
            args = p.cmdline()[1:]
            if any(a.startswith('--type=') for a in args):
                continue
            if any(Path(a) == doc for a in args):
                require(Path(p.exe()).samefile(EXE), '同稿由其他宿主打开，请人工核对。')
                matches.append(p)
        except psutil.NoSuchProcess:
            continue
    require(len(matches) <= 1, '同一示例已有多个进程，请人工确认窗口。')
    return matches[0] if matches else None


def inspect_window(pid, doc):
    editors, dialogs = [], []
    def visit(hwnd, _):
        if not gui.IsWindowVisible(hwnd):
            return
        tid, owner = win32process.GetWindowThreadProcessId(hwnd)
        if owner != pid:
            return
        title, kind = gui.GetWindowText(hwnd), gui.GetClassName(hwnd)
        if kind == '#32770' or title == 'Error':
            numbers = []
            def text(child, _):
                value = gui.GetWindowText(child).strip()
                if re.fullmatch(r'[0-9]{1,10}', value):
                    numbers.append(value)
            gui.EnumChildWindows(hwnd, text, None)
            dialogs.append(f'PID={pid} TID={tid} HWND={hwnd} class={kind} 显示数字={numbers or "未读到"}')
        elif kind == 'Chrome_WidgetWin_1' and title in (doc.name+' - Typora', doc.name+'• - Typora'):
            editors.append(hwnd)
    gui.EnumWindows(visit, None)
    require(not dialogs, 'Typora 出现原生对话框：' + '; '.join(dialogs) + '。请保留现场核查，不将数字直接解释为系统错误。')
    require(len(editors) <= 1, '检测到重复文档窗口，请核对已有窗口。')
    return editors[0] if editors else None


def verify(doc, expected, started, marker):
    cfg = doc.parent/'.typora'
    # A previous renderer may have left a valid-looking receipt. Bind both to this launch.
    root = cfg/'plugins/dist'
    stamp = cfg/'inkchapter-runtime-load.json'
    if not stamp.exists() or stamp.stat().st_mtime < started:
        return False
    try:
        latest = load(stamp)
        candidates = [load(p) for p in (cfg/'window-runtime').glob('*.json') if p.stat().st_mtime >= started]
    except (FileNotFoundError, json.JSONDecodeError):
        return False  # writer between creation and flush; still subject to the deadline
    for record in candidates:
        if Path(record.get('activeFilePath') or '') != doc or record.get('loadedAt') != latest.get('loadedAt'):
            continue
        for row in (record, latest):
            require(row['pluginId'] == PLUGIN and row['loadSource'] == 'vault' and row['initializationCount'] == 1 and
                    Path(row['pluginRoot']) == root and Path(row['mainJsPath']) == root/'main.js' and
                    row['buildMarker'] == marker and row['mainJsSha256'].upper() == expected['main.js'] and
                    {k: v.upper() for k, v in row['resources'].items()} == expected,
                    '墨章回执与隔离目录或候选不一致，请检查五项资源及初始化次数。')
        return True
    return False



def host_version():
    version = win32api.GetFileVersionInfo(str(EXE), '\\')
    return '.'.join(map(str, [version['FileVersionMS'] >> 16, version['FileVersionMS'] & 65535,
                             version['FileVersionLS'] >> 16, version['FileVersionLS'] & 65535]))


def start_host(doc, data, log, extra=()):
    args = ['--user-data-dir='+str(data), *extra, str(doc)]
    env = presets.host_env(args)
    with log.with_suffix('.out').open('xb') as out, log.with_suffix('.err').open('xb') as err:
        return subprocess.Popen([str(EXE), *args], cwd=ROOT, env=env,
                                creationflags=subprocess.DETACHED_PROCESS, stdout=out, stderr=err)


def prepare_demo(seed, digest, image, name=presets.FULL):
    require(name in (presets.FULL, 'regression'), '演示模板仅供独立预览或隔离验收。')
    vault = checked(Path(tempfile.mkdtemp(dir=checked(ROOT/'artifacts'), prefix='inkchapter-preview-')))
    cfg = vault/'.typora'
    (cfg/'data').mkdir(parents=True)
    (cfg/'plugins/dist/locales').mkdir(parents=True)
    (vault/'Content-Fold.assets').mkdir()
    (vault/'out').mkdir()
    require(checked(image).parent.parent == ROOT/'artifacts' and image.name == 'small.png'
            and image.read_bytes().startswith(b'\x89PNG\r\n\x1a\n'), '请指定隔离夹具 small.png。')
    shutil.copyfile(image, vault/'Content-Fold.assets/small.png')
    shutil.copyfile(checked(ROOT/'scripts/feature-preview.md'), vault/'Content-Fold.md')
    (cfg/'env.json').write_text(json.dumps(RELEASE_ENV), encoding='utf8')
    for item in ('core.json',):
        shutil.copyfile(checked(ROOT/'test/vault/.typora'/item), cfg/item)
    for item in FILES:
        shutil.copyfile(checked(ROOT/'dist'/item), cfg/'plugins/dist'/item)
    (cfg/'plugins.json').write_text(json.dumps({PLUGIN:True}), encoding='utf8')
    (cfg/'data/ranzhi.inkchapter.json').write_text(json.dumps({'settings':presets.preset(presets.FULL)}), encoding='utf8')
    data = profile(vault)
    if seed:
        presets.consented_seed(seed, data, digest)
    elif name == presets.FULL:
        raise ValueError('完整预览需要已校验的行内数学偏好。')
    return vault


def save_receipt(target, record):
    with checked(target).open('x', encoding='utf8') as stream:
        json.dump(record, stream, ensure_ascii=False, indent=2)


def check_settings(vault, name, evidence=None):
    cfg = vault/'.typora'
    folder = cfg/'plugins/dist'
    location = checked(cfg/'data/ranzhi.inkchapter.json')
    settings = load(location)['settings'] if location.exists() else {}
    return presets.receipt(name, vault/'Content-Fold.md', host_version(), load(folder/'manifest.json')['version'],
                           inventory(folder), settings, native=(evidence or {}).get('native'),
                           actual=(evidence or {}).get('checks'))


def full_preview(seed, digest, image):
    # Test actual rendering with a disposable twin. Never copy its observer, caches or edited profile.
    global stage
    stage = '准备独立校准副本'
    vault = prepare_demo(seed, digest, image)
    doc, cfg = vault/'Content-Fold.md', vault/'.typora'
    observer = cfg/'plugins/preview-check'
    observer.mkdir()
    save_receipt(observer/'manifest.json', dict(id='ic.preview-check', name='Preview check', version='1.0.0',
                 description='Isolated preview check', minCoreVersion='2.9.0', minAppVersion='1.6.0', platforms=['win32']))
    js = checked(ROOT/'scripts/preview-check.js').read_text(encoding='utf8')
    (observer/'main.js').write_text(js.replace('__DOCUMENT__', json.dumps(str(doc))), encoding='utf8')
    (cfg/'plugins.json').write_text(json.dumps({PLUGIN: True, 'ic.preview-check': True}), encoding='utf8')
    stage = '检查独立校准窗口'
    proc, hwnd, child = preview(vault, calibration=True)
    proof = Path(str(doc)+'.checks.json')
    deadline = time.monotonic()+15
    while not proof.exists() and time.monotonic() < deadline:
        require(proc.is_running() and inspect_window(proc.pid, doc) == hwnd, '校准窗口已改变。')
        time.sleep(.2)
    require(proof.is_file(), '未取得实际渲染回执，请检查行内数学及框架。')
    evidence = load(proof)
    result = check_settings(vault, presets.FULL, evidence)
    result.update(pid=proc.pid, born=proc.create_time(), seedSha256=digest, source='isolated-calibration')
    save_receipt(vault/'effective.json', result)
    require(child and proc.is_running() and inspect_window(proc.pid, doc) == hwnd and gui.IsWindowEnabled(hwnd)
            and gui.GetWindowText(hwnd) == doc.name+' - Typora' and evidence.get('clean') is True
            and doc.read_bytes() == (ROOT/'scripts/feature-preview.md').read_bytes(), '校准稿或窗口状态改变，请人工检查。')
    kids = proc.children(recursive=True)
    gui.PostMessage(hwnd, 0x0010, 0, 0)  # WM_CLOSE on the clean, disposable calibration window only
    require(child.wait(timeout=12) == 0 and not psutil.wait_procs(kids,timeout=5)[1], '校准实例未正常退出。')
    require(result['fullPreviewAllowed'], '校准不通过：'+', '.join(result['differences'])+'；检查原生偏好并重启。')
    stage = '核对人工库与校准副本'
    manual = prepare_demo(seed, digest, image)
    for item in ('Content-Fold.md', 'Content-Fold.assets/small.png', '.typora/core.json', '.typora/env.json'):
        require(checked(manual/item).read_bytes() == checked(vault/item).read_bytes(), '演示输入已改变。')
    preview(manual, twin=result)


def preview(vault, calibration=False, twin=None):
    global stage
    stage = '核对隔离示例与候选'
    require(checked(vault).parent == ROOT/'artifacts' and re.fullmatch(r'inkchapter-preview-[\w-]+', vault.name),
            '请指定 artifacts 下已准备好的 inkchapter-preview-* 目录。')
    doc, cfg = checked(vault/'Content-Fold.md'), checked(vault/'.typora')
    allowed = {PLUGIN: True, **({'ic.preview-check': True} if calibration else {})}
    directories = {'dist','preview-check'} if calibration else {'dist'}
    require(doc.is_file() and load(cfg/'plugins.json') == allowed and
            {p.name for p in checked(cfg/'plugins').iterdir()} == directories, '请检查示例及仅加载墨章的插件清单。')
    require(load(cfg/'env.json') in (RELEASE_ENV, {'PLUGIN_CORE_PATH':'{VAULT}/../../node_modules/@typora-community-plugin/core/dist/core.js',
            'PLUGIN_GLOBAL_DIR':'{VAULT}/../../dist/plugins'}), '框架路径不属于测试配置。')
    release = load(cfg/'env.json') == RELEASE_ENV
    require(release or not (calibration or twin), '完整预览需要发行版框架。')
    global_dir = checked(cfg/'no-global-plugins' if release else ROOT/'dist/plugins')
    require(not global_dir.exists() or not any(global_dir.iterdir()), '检测到额外的全局插件，请使用空隔离目录。')
    folder = checked(cfg/'plugins/dist')
    require({checked(p).relative_to(folder).as_posix() for p in folder.rglob('*') if not p.is_dir()} == set(FILES),
            '插件目录含额外资源。')
    expected = inventory(ROOT/'dist')
    require(inventory(cfg/'plugins/dist') == expected, '隔离库与 PROJECT 资源不同，请核对候选，勿覆盖已有库。')
    marker = re.search(r"INKCHAPTER_BUILD_ID = '([^']+)'", (ROOT/'src/core/build-identity.ts').read_text(encoding='utf8'))
    require(marker, '未找到构建标记。')
    stage = '识别已有窗口'
    # Keep the handle through the receipt check. Do not launch twice on concurrent requests.
    key = hashlib.sha256(str(doc).casefold().encode()).hexdigest()
    lock = win32event.CreateMutex(None, False, 'Local\\InkChapterPreview-' + key)
    require(lock and win32api.GetLastError() != 183, '同一预览正在启动，请等待该次校验结束。')
    proc = matching_process(doc)
    child = None
    name = presets.FULL if calibration or twin else 'default'
    stamp = str(time.time_ns())
    pre = check_settings(vault, name)
    if name == presets.FULL:
        require(not pre['differences'] and proc is None, '演示设置与预设不符或存在同稿进程。')
    if twin:
        require(all(twin[k] == pre[k] for k in ('host','plugin','resources','globalSettings','documentOverrides')),
                '宿主版本、资源或设置已改变，请重新校准。')
        pre.update(calibration=twin['pid'], calibratedChecks=twin['effective'])
    save_receipt(vault/('preflight-'+stamp+'.json'),pre)
    if proc is None:
        stage = '准备独立 Electron 目录和社区引导器'
        data = profile(vault)
        if twin:
            require(hashlib.sha256(checked(data/'profile.data').read_bytes()).hexdigest() == twin['seedSha256'],
                    '行内数学偏好已改变。')
        log = data / f'launch-{time.time_ns()}'
        stage = '创建 Typora 进程'
        child = start_host(doc, data, log)
        proc = psutil.Process(child.pid)
    started = proc.create_time()
    if calibration or twin:
        require(Path(proc.exe()).samefile(EXE) and proc.cmdline()[1:] == ['--user-data-dir='+str(data),str(doc)],
                '预览命令或进程身份不符。')
    deadline = time.monotonic()+20
    while time.monotonic() < deadline:
        stage = '检查 Typora 进程与文档窗口'
        if child and child.poll() is not None:
            raise RuntimeError(f'Typora 提前退出，退出码={child.returncode}。请检查单实例转交及启动日志。')
        require(proc.is_running(), '目标进程已退出，请检查宿主日志。')
        hwnd = inspect_window(proc.pid, doc)
        if hwnd and gui.IsWindowEnabled(hwnd):
            stage = '核对墨章加载与当前文档回执'
            if verify(doc, expected, started, marker.group(1)):
                if calibration:
                    return proc, hwnd, child
                post = check_settings(vault, name)
                post.update(pid=proc.pid, born=started, hwnd=hwnd, loaded=True, manualVisualCheck='pending')
                if twin:
                    require(not post['differences'], '加载后配置出现差异，请保留窗口核查。')
                    post.update(calibration=twin['pid'], calibratedChecks=twin['effective'],
                                calibratedNative=twin['nativeMath'], seedSha256=twin['seedSha256'])
                save_receipt(vault/('runtime-'+stamp+'.json'),post)
                print(json.dumps(dict(born=started, host=post['host'], mode='started' if child else 'reused', pid=proc.pid, hwnd=hwnd,
                                      vault=vault.name, source='vault', resources=expected)))
                return
        time.sleep(.2)
    raise RuntimeError(f'等待超时，PID={proc.pid}。请核对宿主对话框、框架引导器和本次回执；不会再次启动。')


if __name__ == '__main__':
    stage = '参数检查'
    try:
        if len(sys.argv) == 5 and sys.argv[1] == '--full':
            full_preview(Path(sys.argv[2]).absolute(), sys.argv[3], Path(sys.argv[4]).absolute())
        else:
            require(len(sys.argv) == 2, '用法：python scripts/open-content-fold.py <已准备的隔离示例目录> 或 --full <隔离 profile.data> <SHA256> <隔离 small.png>')
            preview(Path(sys.argv[1]).absolute())
    except (OSError, subprocess.TimeoutExpired, pywintypes.error, psutil.Error, RuntimeError, ValueError, KeyError, TypeError) as error:
        code = getattr(error, 'winerror', None)
        source = getattr(error, 'funcname', None) or type(error).__name__
        detail = str(error) if isinstance(error, (RuntimeError, ValueError)) and not isinstance(error, json.JSONDecodeError) else '请核对进程、路径、读写权限及引导配置。'
        print(f'预览失败 [{stage}] {source} Win32={code if code is not None else "未取得"}：{detail}', file=sys.stderr)
        sys.exit(1)
