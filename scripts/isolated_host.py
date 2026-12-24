"""Shared setup for Windows preview and desktop runners; never the account profile."""
import json
from pathlib import Path
import re
import sys
import time
from urllib.parse import parse_qs, urlsplit

import psutil
import win32gui as gui
import win32process
from win32com.shell import shell, shellcon
import host_presets as presets

ROOT = Path(__file__).resolve().parents[1]
ACCESS = '--force-renderer-accessibility'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def checked(p):
    require(p.resolve() == p, '发现重定向路径，请核对隔离库位置。')
    return p


def load(p):
    return json.loads(checked(p).read_bytes())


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
    data = profile_path(vault)
    plugins = checked(data/'plugins')
    source = Path(shell.SHGetFolderPath(0, shellcon.CSIDL_APPDATA, None, 0))/'Typora/plugins'
    source = source.resolve(strict=True)
    require(source == (Path.home()/'.typora/community-plugins').resolve() or
            source == Path(shell.SHGetFolderPath(0, shellcon.CSIDL_APPDATA, None, 0))/'Typora/plugins',
            '社区引导目录与预期不符，请核对框架安装位置。')
    bootstrap = checked(source/'loader.js').read_bytes()
    version = load(source/'loader.json')['coreVersion']
    require(re.fullmatch(r'\d+\.\d+\.\d+', version), '框架版本不合法。')
    release = (vault/'.typora/env.json').is_file() and load(vault/'.typora/env.json') == RELEASE_ENV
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
    # The framework paints its Ribbon before it loads any plugin CSS.
    themes = checked(data/'themes')
    themes.mkdir(exist_ok=True)
    startup = checked(themes/'base.user.css')
    if not startup.exists():
        css = checked(ROOT/'src/settings/sidebar-startup.css').read_bytes()
        with startup.open('xb') as out:
            out.write(css)
    return data


def profile_path(vault):
    artifacts = checked(ROOT/'artifacts')
    if vault == ROOT/'test/vault':
        return checked(artifacts/'profile-test-vault')
    require(checked(vault).parent == artifacts and vault.name.startswith(('hp-', 'inkchapter-preview-')),
            '不是隔离测试库')
    return checked(artifacts/('profile-'+vault.name))


def arguments(vault):
    return ['--user-data-dir='+str(profile_path(vault)), ACCESS]


def initialize(vault):
    flags = arguments(vault)
    for proc in psutil.process_iter(['name']):
        if (proc.info['name'] or '').lower() != 'typora.exe':
            continue
        try:
            if flags[0] in proc.cmdline():
                return flags  # Single-instance handoff: never edit an active profile.
        except psutil.NoSuchProcess:
            continue
    presets.startup_profile(profile(vault))
    return arguments(vault)


def updater_url(value):
    page = urlsplit(value)
    values = parse_qs(page.query)
    return (page.scheme == 'typora' and page.netloc == 'app' and page.path == '/typemark/updater/updater.html'
            and values.get('curVersion') == ['1.6.7'] and len(values.get('newVersion', [])) == 1
            and re.fullmatch(r'\d+\.\d+\.\d+', values['newVersion'][0]) is not None)


def dismiss_startup_update(owner, exe, args, hwnd):
    """Only during a fresh isolated launch, before any test action or handoff."""
    data = Path(args[0].removeprefix('--user-data-dir='))
    if data.resolve() != data or not data.name.startswith(('profile-hp-', 'profile-inkchapter-preview-', 'profile-test-')):
        return False

    def owned():
        return (owner.is_running() and 0 <= time.time()-owner.create_time() < 45
                and Path(owner.exe()).samefile(exe) and owner.cmdline()[1:] == args
                and args[0].startswith('--user-data-dir=') and ACCESS in args
                and Path(args[0].split('=', 1)[1]).parent == ROOT/'artifacts'
                and win32process.GetWindowThreadProcessId(hwnd)[1] == owner.pid
                and gui.IsWindowVisible(hwnd) and gui.GetClassName(hwnd) == 'Chrome_WidgetWin_1'
                and gui.GetWindowText(hwnd) in ('更新', 'Update'))
    if not owned():
        return False
    import comtypes.client as client
    uia = client.GetModule('UIAutomationCore.dll')
    api = client.CreateObject(uia.CUIAutomation, interface=uia.IUIAutomation)
    root = api.ElementFromHandle(hwnd)

    def find(kind):
        items = root.FindAll(uia.TreeScope_Descendants, api.CreatePropertyCondition(uia.UIA_ControlTypePropertyId, kind))
        return [items.GetElement(i) for i in range(items.Length)]

    for _ in range(6):
        pages = find(uia.UIA_DocumentControlTypeId)
        if pages or not owned():
            break
        time.sleep(.2)
    if not pages or not updater_url(str(pages[0].GetCurrentPropertyValue(uia.UIA_ValueValuePropertyId))):
        return False
    boxes = find(uia.UIA_CheckBoxControlTypeId)
    if len(boxes) != 1 or boxes[0].CurrentAutomationId != 'preference-enable-auto-update':
        return False
    buttons = find(uia.UIA_ButtonControlTypeId)
    names = [b.CurrentName for b in buttons]
    for labels in [('跳过该版本', '稍后提醒我', '下载更新'), ('Skip This Version', 'Remind Me Later', 'Download Update')]:
        if all(names.count(k) == 1 for k in labels):
            later = buttons[names.index(labels[1])]
            break
    else:
        return False
    box = boxes[0]
    if not all(e.CurrentProcessId == owner.pid and e.CurrentIsEnabled and not e.CurrentIsOffscreen for e in (box, later)):
        return False
    toggle = box.GetCurrentPattern(uia.UIA_TogglePatternId).QueryInterface(uia.IUIAutomationTogglePattern)
    if toggle.CurrentToggleState == 1 and owned():
        toggle.Toggle()
        time.sleep(.25)
    if toggle.CurrentToggleState != 0 or not owned():
        return False
    later.GetCurrentPattern(uia.UIA_InvokePatternId).QueryInterface(uia.IUIAutomationInvokePattern).Invoke()
    for _ in range(20):
        if not gui.IsWindow(hwnd) or not gui.IsWindowVisible(hwnd):
            return True
        time.sleep(.1)
    return False


def check_startup(owner, exe, args, handles=None):
    if handles is None:
        handles = []
        def collect(hwnd, _):
            if gui.IsWindowVisible(hwnd) and win32process.GetWindowThreadProcessId(hwnd)[1] == owner.pid:
                handles.append(hwnd)
        gui.EnumWindows(collect, None)
    candidates = [h for h in handles if gui.GetWindowText(h) in ('更新', 'Update')]
    if candidates:
        require(len(candidates) == 1 and dismiss_startup_update(owner, exe, args, candidates[0]),
                '无法验证启动更新窗口，请保留现场核查。')


if __name__ == '__main__':
    if sys.argv[1] == '--check-startup':
        try:
            check_startup(psutil.Process(int(sys.argv[2])), Path(sys.argv[3]), sys.argv[4:])
        except psutil.NoSuchProcess:
            pass  # OS handed the launch to an existing window; never follow it.
    else:
        print(json.dumps(initialize(Path(sys.argv[1]).absolute())))
