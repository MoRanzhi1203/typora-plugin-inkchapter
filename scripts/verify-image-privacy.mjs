#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const python = process.platform === 'win32' ? 'python' : 'python3'
const check = spawnSync(python, ['-B', '-X', 'utf8', 'scripts/privacy.py', ...process.argv.slice(2)], {
  cwd: root, stdio: 'inherit', windowsHide: true,
})
if (check.error) console.error('Privacy checks require Python 3.10+ on PATH')
process.exitCode = check.status ?? 2
