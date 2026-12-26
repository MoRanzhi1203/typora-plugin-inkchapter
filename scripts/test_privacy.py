"""Exercise publication boundaries with synthetic data; no host or network required."""
from pathlib import Path
import io
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile

import privacy


class PrivacyTests(unittest.TestCase):
    def setUp(self):
        privacy.hits.clear()

    def test_renamed_documents_and_local_profiles(self):
        for example in ('# Example — ' + 'Trae 任务账本', '# ' + 'DSH Execution',
                        '{"system":"你是' + '项目工程师"}', 'C:/Users/' + '示例作者/Documents',
                        'Authorization: ' + 'Bearer ' + 'a' * 32, 'ACCESS_TOKEN=' + 'x' * 40):
            with self.subTest(example=example[:7]):
                privacy.hits.clear()
                privacy.content('notes.md', example.encode())
                self.assertTrue(privacy.hits)

    def test_public_examples_and_runtime_source(self):
        for name in ('.env.example', 'src/runtime/paths.ts', 'test/fixtures/academic-chart.png'):
            privacy.check_path(name)
        privacy.content('docs/example.md', b'%APPDATA%/Typora <PROJECT_ROOT> ${secrets.EXAMPLE}')
        self.assertFalse(privacy.hits)

    def test_guide_screenshots_are_bound_to_reviewed_bytes_and_paths(self):
        for name in privacy.GUIDE_SCREENSHOTS:
            data = (Path(__file__).resolve().parents[1] / name).read_bytes()
            privacy.check_path(name)
            privacy.content(name, data)
            self.assertFalse(privacy.hits)
            privacy.content(name, data + b'changed')
            self.assertIn((name, 'unreviewed screenshot'), privacy.hits)
            privacy.hits.clear()
        privacy.check_path('docs/illustrations/other.png')
        self.assertTrue(privacy.hits)

    def test_private_paths_and_generated_output(self):
        for name in ('.env.local', 'docs/diagnostics/EXAMPLE_TRAE_CHECKLIST.md', 'test/vault/_backup/data.md',
                     'docs/audit/evidence/settings.json', 'test/vault/runtime/smoke/assets/example/screenshot.png'):
            with self.subTest(name=name):
                privacy.hits.clear()
                privacy.check_path(name)
                self.assertTrue(privacy.hits)

    def test_member_comments_cannot_bypass_the_zip_gate(self):
        sample = io.BytesIO()
        with zipfile.ZipFile(sample, 'w') as archive:
            for name in privacy.REQUIRED:
                member = zipfile.ZipInfo(name)
                if name == 'main.js':
                    member.comment = b'sk-' + b'x' * 36
                archive.writestr(member, b'example')
        privacy.package(sample, False)
        self.assertTrue(privacy.hits)

    def test_staged_version_checked_even_if_worktree_is_clean(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
            def git(*args):
                subprocess.run(['git', *args], cwd=directory, env=env, check=True, capture_output=True)
            git('init', '-q')
            file = Path(directory) / 'example.txt'
            token = 'ghp_' + 'A' * 32
            file.write_text(token, encoding='utf8')
            git('add', '--', file.name)
            file.write_text('clean', encoding='utf8')
            result = subprocess.run([sys.executable, privacy.__file__], cwd=directory, env=env,
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn('example.txt', result.stderr)
            self.assertNotIn(token, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
