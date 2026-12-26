"""Negative cases for isolated host setup; no editor or real profile needed."""
import hashlib
import json
import tempfile
from pathlib import Path
import unittest
import sys
from unittest.mock import patch

import host_presets as hp


class PresetTest(unittest.TestCase):
    def setUp(self):
        self.settings = hp.preset(hp.FULL)
        self.files = {f: 'a'*64 for f in ('main.js','style.css','manifest.json','upload-cli.cjs','locales/.gitkeep')}
        self.native = dict(inline=True, nativeNumber=False)

    def receipt(self, actual=None):
        return hp.receipt(hp.FULL, Path('Content-Fold.md'), '1.6.7.0', 'v', self.files,
                          self.settings, native=self.native, actual=actual)

    def test_modes_and_isolation(self):
        self.assertEqual(hp.preset('default'), {})
        for name in ('default', hp.FULL, 'unknown'):
            with self.assertRaises(ValueError): hp.preset(name, {'fault':True})
        for name in ('fault-injection','regression'):
            copy = hp.preset(name, self.settings)
            copy['captionFormula']['enabled'] = False
            self.assertTrue(self.settings['captionFormula']['enabled'])

    def test_missing_evidence_and_native_mismatch(self):
        rec = self.receipt()
        self.assertFalse(rec['fullPreviewAllowed'])
        self.native['inline'] = False
        self.assertFalse(self.receipt(rec['expected'])['fullPreviewAllowed'])
        self.assertTrue(self.receipt()['restart'])

    def test_migration_and_override(self):
        checks = self.receipt()['expected']
        self.settings['captionFormula']['template'] = '({n})'
        self.assertTrue(self.receipt(checks)['fullPreviewAllowed'])
        self.settings['numberingPersistence']['documentOverrides'] = {'other':{'storageMode':'source'}}
        self.assertFalse(self.receipt(checks)['fullPreviewAllowed'])

    def test_wrong_type_and_secrets(self):
        self.settings['captionFormula']['enabled'] = 1
        self.settings['image']['token'] = self.native['secret'] = 'SENSITIVE'
        result = self.receipt(self.receipt()['expected'])
        self.assertIsNone(result['globalSettings']['formula'])
        self.assertFalse(result['fullPreviewAllowed'])
        self.assertNotIn('SENSITIVE', json.dumps(result))

    def test_missing_candidate(self):
        del self.files['style.css']
        self.assertFalse(self.receipt(self.receipt()['expected'])['fullPreviewAllowed'])

    def test_inline_math_default_and_explicit_off(self):
        root = Path(__file__).resolve().parents[1]/'artifacts'
        root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root, prefix='profile-inkchapter-preview-') as tmp:
            data = Path(tmp)
            self.assertTrue(hp.startup_profile(data))
            file = data/'profile.data'
            self.assertIs(hp.native_preferences(file.read_bytes())['enable_inline_math'], True)
            file.write_bytes(json.dumps({'enable_inline_math': False}).encode().hex().encode())
            self.assertTrue(hp.startup_profile(data))
            self.assertIs(hp.native_preferences(file.read_bytes())['enable_inline_math'], False)
            self.assertFalse(hp.startup_profile(data))

    @unittest.skipUnless(sys.platform == 'win32', 'Windows host')
    def test_preview_installs_native_sidebar_before_launch_without_replacing_theme(self):
        import isolated_host as host
        root = host.ROOT/'artifacts'
        root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root, prefix='inkchapter-preview-') as tmp:
            vault = Path(tmp)
            plugins = vault/'Typora/plugins'
            plugins.mkdir(parents=True)
            (plugins/'loader.js').write_bytes(b'bootstrap')
            (plugins/'loader.json').write_bytes(b'{"coreVersion":"2.9.13"}')
            with patch.object(host.shell, 'SHGetFolderPath', return_value=tmp), \
                    tempfile.TemporaryDirectory(dir=root, prefix='profile-inkchapter-preview-') as profile, \
                    patch.object(host, 'profile_path', return_value=Path(profile)):
                css = host.profile(vault)/'themes/base.user.css'
                self.assertEqual(css.read_bytes(), (host.ROOT/'src/settings/sidebar-startup.css').read_bytes())
                css.write_bytes(b'/* existing theme */')
                host.profile(vault)
                self.assertEqual(css.read_bytes(), b'/* existing theme */')
                self.assertFalse((vault/'Typora/themes').exists())

    def test_reject_official_preferences(self):
        with self.assertRaises(ValueError):
            hp.consented_seed(Path('Typora/profile.data'), Path('other'), 'x')

    def test_native_seed_only_preserves_math_and_no_rewrite(self):
        root = Path(__file__).resolve().parents[1]/'artifacts'
        root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root, prefix='profile-inkchapter-preview-') as src, \
                tempfile.TemporaryDirectory(dir=root, prefix='profile-inkchapter-preview-') as dest:
            seed = Path(src)/'profile.data'
            data = Path(dest)
            raw = json.dumps(dict(enableAutoUpdate=True, skipUpdate='other', cancelUpdate='today',
                                  enable_inline_math=True, uuid='not-for-copy')).encode().hex().encode()
            seed.write_bytes(raw)
            hp.consented_seed(seed, data, hashlib.sha256(raw).hexdigest())
            file = data/'profile.data'
            self.assertEqual(hp.native_preferences(file.read_bytes()), dict(enableAutoUpdate=False, enable_inline_math=True))
            self.assertFalse(hp.startup_profile(data))
            self.assertTrue(hp.startup_profile(Path(src)))
            self.assertEqual(hp.native_preferences(seed.read_bytes())['uuid'], 'not-for-copy')
            file.write_bytes(b'invalid')
            with self.assertRaises(ValueError): hp.startup_profile(data)
            self.assertEqual(file.read_bytes(), b'invalid')
        with self.assertRaises(ValueError): hp.startup_profile(root.parent)

    @unittest.skipUnless(sys.platform == 'win32', 'Windows host')
    def test_other_windows_never_receive_input(self):
        import isolated_host as host
        with patch.object(host.gui, 'GetWindowText', side_effect=['保存', '外部文件修改', '冲突', '导出失败', 'Error', 'HU.md - Typora']), \
             patch.object(host, 'dismiss_startup_update') as dismiss:
            host.check_startup(None, None, [], range(6))
            dismiss.assert_not_called()
        # Matching words and even a matching filename are insufficient for UIA input.
        suffix = '?curVersion=1.6.7&newVersion=1.14.18'
        for page in ['typora://app/typemark/window.html', 'typora://app/typemark/export.html',
                     'https://app/typemark/updater/updater.html', 'typora://other/typemark/updater/updater.html']:
            self.assertFalse(host.updater_url(page + suffix))
        self.assertTrue(host.updater_url('typora://app/typemark/updater/updater.html'+suffix))

    def test_launch_environment(self):
        for flag in ('--inspect-brk','--inspect=0','--remote-debugging-pipe','--REMOTE-DEBUGGING-PORT=1234'):
            with self.assertRaises(ValueError): hp.host_env([flag])
        self.assertEqual(hp.host_env([], {'Node_Options':'x','ELECTRON_RUN_AS_NODE':'1','TEMP':'ok'}), {'TEMP':'ok'})


if __name__ == '__main__':
    unittest.main()
