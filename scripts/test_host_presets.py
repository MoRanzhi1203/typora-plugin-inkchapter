"""Negative cases for isolated host setup; no editor or real profile needed."""
import json
from pathlib import Path
import unittest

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

    def test_reject_official_preferences(self):
        with self.assertRaises(ValueError):
            hp.consented_seed(Path('Typora/profile.data'), Path('other'), 'x')

    def test_launch_environment(self):
        for flag in ('--inspect-brk','--inspect=0','--remote-debugging-pipe','--REMOTE-DEBUGGING-PORT=1234'):
            with self.assertRaises(ValueError): hp.host_env([flag])
        self.assertEqual(hp.host_env([], {'Node_Options':'x','ELECTRON_RUN_AS_NODE':'1','TEMP':'ok'}), {'TEMP':'ok'})


if __name__ == '__main__':
    unittest.main()
