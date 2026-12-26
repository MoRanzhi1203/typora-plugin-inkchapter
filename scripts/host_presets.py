"""Isolated Typora fixtures. No production defaults or account preferences are written."""
import hashlib
import json
import tempfile
from copy import deepcopy
import os
from pathlib import Path
import re
import time

PRESETS = ('default', 'full-feature-preview', 'regression', 'fault-injection')
FULL = PRESETS[1]
SCOPE = dict(resetLevel=2, prefixLevel=2, style='dash', missingLevelPolicy='nearest-ancestor')
# Ordinary Electron logging is not a debugger. Keep unrelated flags, PATH and USERPROFILE.
DEBUG_ENV = {'NODE_OPTIONS', 'NODE_INSPECT_RESUME_ON_START', 'NODE_INSPECTOR_PUBLISH_UID',
             'ELECTRON_RUN_AS_NODE', 'ELECTRON_ENABLE_STACK_DUMPING', 'ELECTRON_ENABLE_LOGGING',
             'ELECTRON_LOG_FILE', 'ELECTRON_DEBUG_NOTIFICATIONS', 'VSCODE_INSPECTOR_OPTIONS'}


def host_env(args, parent=None):
    if any(re.match(r'^--(?:inspect(?:-brk|-port|-wait)?|remote-debugging-(?:port|pipe|address))($|[=\s])',
                    arg, re.I) for arg in args):
        raise ValueError('Typora 不接受调试启动参数；请使用隔离测试观察器。')
    return {k: v for k, v in (os.environ if parent is None else parent).items() if k.upper() not in DEBUG_ENV}


def formulas():
    return dict(enabled=True, formulaMode='inkchapter', preset='chapter-dash', scope=SCOPE.copy())


def preset(name, scenario=None):
    if name not in PRESETS or (scenario and name not in PRESETS[2:]):
        raise ValueError('只有隔离回归或故障测试允许场景覆盖。')
    if name != FULL:
        return deepcopy(scenario or {})
    render = dict(globalOrigin='EXPLICIT_USER_SETTING', **{'global': dict(storageMode='render', syncTiming='manual')})
    headings = dict(globalOrigin='EXPLICIT_USER_SETTING', **{'global': dict(storageMode='source', syncTiming='save')})
    return dict(debug=False, numberingPersistence=headings, objectNumberingPersistence=render,
                levelRange=dict(defaultMaxLevel=6, documentOverrides={}),
                captionFormula=formulas(), caption=dict(schemaVersion=1, types={
                    k: dict(enabled=True, preset='chapter-dash', scope=SCOPE.copy())
                    for k in ('figure', 'table', 'code')}),
                image=dict(enabled=True, placement='document'),
                ui=dict(bodyTocVisible=True, bodyTocNumberingEnabled=True, codeBlockPreviewLines=10,
                        codeBlockAutoExpandOnEdit=True, diagnosticProfile='general'))


def native_preferences(raw):
    value = json.loads(bytes.fromhex(raw.decode('ascii')).decode('utf8')) if raw else {}
    if not isinstance(value, dict):
        raise ValueError('隔离偏好格式异常')
    return value


def startup_profile(data):
    """Only before launch, never against the account profile or a redirected file."""
    root = Path(__file__).resolve().parents[1]/'artifacts'
    file = data/'profile.data'
    if (data.parent != root or not data.name.startswith(('profile-inkchapter-preview-', 'profile-hp-', 'profile-test-'))
            or file.resolve() != file):
        raise ValueError('仅允许隔离测试配置目录')
    raw = file.read_bytes() if file.exists() else None
    prefs = native_preferences(raw)
    # New isolated profiles exercise inline math; preserve explicit off controls.
    if prefs.get('enableAutoUpdate') is False and 'enable_inline_math' in prefs:
        return False
    prefs.setdefault('enable_inline_math', True)
    prefs['enableAutoUpdate'] = False
    with tempfile.NamedTemporaryFile(dir=data, delete=False) as tmp:
        tmp.write(json.dumps(prefs, ensure_ascii=False).encode().hex().encode('ascii'))
    staged = Path(tmp.name)
    try:
        if raw is None:
            staged.rename(file)  # Windows: no replace
        elif file.read_bytes() == raw:
            staged.replace(file)
        else:
            raise RuntimeError('启动前隔离偏好已变化')
    finally:
        staged.unlink(missing_ok=True)
    return True


def consented_seed(source, data, digest):
    # Only the host-created native preferences of a dedicated empty calibration profile.
    # No account data, caches, history or login material is copied from the user's profile.
    root = Path(__file__).resolve().parents[1]/'artifacts'
    if (source.parent.parent != root or not source.parent.name.startswith('profile-inkchapter-preview-')
            or source.name != 'profile.data' or source.resolve() != source or data.parent != root
            or data.resolve() != data or not data.name.startswith('profile-inkchapter-preview-')):
        raise ValueError('请使用独立校验库，禁止使用正式账户。')
    raw = source.read_bytes()
    if not raw or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError('行内数学配置与校验回执不同；请重新用原生偏好设置校验并重启。')
    prefs = native_preferences(raw)
    # Calibration only needs Markdown math and the export executable. Do not clone UUID, skip/cancel, recent files, etc.
    allowed = ('strict_mode', 'enable_inline_math', 'auto_numbering_for_math', 'pandocPath')
    seed = {key: prefs[key] for key in allowed if key in prefs}
    seed['enableAutoUpdate'] = False
    with (data/'profile.data').open('xb') as out:
        out.write(json.dumps(seed, sort_keys=True).encode().hex().encode('ascii'))


def summary(settings, doc):
    # Allowlist scalar settings, never arbitrary user payloads or dynamic keys.
    def val(d, k, allowed):
        v = d.get(k) if isinstance(d, dict) else None
        return v if type(v) is type(allowed[0]) and v in allowed else None
    f = settings.get('captionFormula') or {}
    c = (settings.get('caption') or {}).get('types') or {}
    ui = settings.get('ui') or {}
    result = dict(formula=val(f,'enabled',(True,False)), mode=val(f,'formulaMode',('inkchapter','typora-native')),
                  numbering=val(f,'preset',('global','chapter-dash','section-dash')),
                  image=val(settings.get('image'),'enabled',(True,False)),
                  toc=val(ui,'bodyTocVisible',(True,False)), preview=val(ui,'codeBlockPreviewLines',range(1,101)),
                  diagnostic=val(ui,'diagnosticProfile',('general','academic','custom','lab-report')))
    result.update({k:val(c.get(k),'enabled',(True,False)) for k in ('figure','table','code')})
    result.update(levels=val(settings.get('levelRange'),'defaultMaxLevel',range(1,7)),
                  tocNumbers=val(ui,'bodyTocNumberingEnabled',(True,False)),
                  expandOnEdit=val(ui,'codeBlockAutoExpandOnEdit',(True,False)),
                  chapterScope=f.get('scope') == SCOPE)
    overrides = {}
    for k in ('numberingPersistence','objectNumberingPersistence'):
        store = settings.get(k) or {}
        values = (store.get('documentOverrides') or {}).get(doc) or {}
        overrides[k] = [val(values,'storageMode',('source','render')),val(values,'syncTiming',('save','manual'))]
        result[k] = val(store.get('global'),'storageMode',('source','render'))
        result[k+'Sync'] = val(store.get('global'),'syncTiming',('save','manual'))
    return result, overrides


def receipt(name, doc, host, version, resources, settings, scenario='', native=None, actual=None):
    if name not in PRESETS or not re.fullmatch(r'[a-z0-9-]{0,72}',scenario):
        raise ValueError('无效预设或场景')
    glob, overrides = summary(settings,doc.name)
    expected = summary(preset(FULL),doc.name)[0] if name == FULL else glob
    diff = [k for k,v in expected.items() if glob.get(k)!=v]
    if name == FULL:
        if any(any(v) for v in overrides.values()): diff.append('documentOverrides')
        def matches(current, target):
            if isinstance(target,dict):
                return isinstance(current,dict) and all(matches(current.get(k),v) for k,v in target.items())
            return type(current) is type(target) and current == target
        if not matches(settings, preset(FULL)): diff.append('preset')
        if any(settings.get(k,{}).get('documentOverrides') for k in
               ('numberingPersistence','objectNumberingPersistence','levelRange')): diff.append('overrideScope')
        if not version or set(resources) != {'main.js','style.css','manifest.json','upload-cli.cjs','locales/.gitkeep'} or not all(
                re.fullmatch('[0-9a-fA-F]{64}',v) for v in resources.values()): diff.append('candidate')
    checks = dict(inline=True, nativeNumber=False, headings=True, figure=True, table=True, code=True,
                  formula=True, fold=True, navigation=True, diagnostics=True, blankLines=True,
                  imageEditor=True, protection=True, feedback=True, export=True) if name == FULL else {}
    native = {k:v for k,v in (native or {}).items() if k in ('inline','nativeNumber','seed') and type(v) is bool}
    actual = {k:v for k,v in (actual or {}).items() if k in checks and type(v) is bool}
    pending = [k for k in checks if k not in actual]
    if name == FULL:
        for k in ('inline','nativeNumber'):
            if k not in native: pending.append('native.'+k)
            elif native[k] is not checks[k]: diff.append('native.'+k)
    diff += [k for k,v in checks.items() if k in actual and actual[k] is not v]
    return dict(preset=name, host=host, plugin=version, resources=resources, nativeMath=native,
                globalSettings=glob, documentOverrides=overrides, scenario=scenario,
                expectedSettings=expected, expected=checks, effective=actual, differences=diff, pending=pending,
                restart=any(k.startswith('native.') for k in diff), reopen='native.inline' in diff,
                fullPreviewAllowed=name==FULL and not diff and not pending, timestamp=time.time())
