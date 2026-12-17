import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm, cp } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { buildSelection } from './build-modules.mjs'
import { installSelection, inspectPackage } from './module-installation.mjs'

const core = await buildSelection([])
const nav = await buildSelection(['navigation'])
assert.deepEqual((await buildSelection(['navigation','navigation'])).resources, nav.resources)
assert.ok(!core.inputs.some(file => /heading-numbering|navigation|image-management|document-utilities|export|src\/main/.test(file)))
assert.ok(!nav.inputs.some(file => /heading-numbering|image-management|document-utilities|export|src\/main/.test(file)))
assert.ok(nav.inputs.includes('src/navigation/toc-numbering-controller.ts'))
const tmp = await realpath(os.tmpdir())
const config = await mkdtemp(path.join(tmp, 'ic-verify-'))
const untouched = path.join(config, 'data', 'ranzhi.inkchapter.json')
try {
  await mkdir(path.join(config, 'plugins'))
  await mkdir(path.dirname(untouched))
  await writeFile(untouched, '{"version":11,"settings":{"custom":true}}')
  const before = await readFile(untouched)
  const base = await installSelection({ config, source: core.folder, digest: core.digest })
  const upgrade = { config, source: nav.folder, digest: nav.digest, previous: core.digest }
  await assert.rejects(installSelection({ ...upgrade, previous: nav.digest }), /清单摘要/)
  const damaged = path.join(config, 'damaged')
  await cp(nav.folder, damaged, { recursive: true })
  await writeFile(path.join(damaged, 'main.js'), 'modified')
  await assert.rejects(installSelection({ ...upgrade, source: damaged }), /程序资源摘要/)
  await writeFile(path.join(damaged, 'extra.js'), 'unlisted')
  await assert.rejects(installSelection({ ...upgrade, source: damaged }), /资源清单/)
  await assert.rejects(installSelection({ ...upgrade, verify() { throw Error('post-swap-failure') } }), /post-swap-failure/)
  await inspectPackage(base.target, core.digest)
  const next = await installSelection(upgrade)
  await inspectPackage(next.previous, core.digest)
  await inspectPackage(next.target, nav.digest)
  const restored = await installSelection({ config, source: next.previous, digest: core.digest, previous: nav.digest })
  await inspectPackage(restored.target, core.digest)
  assert.deepEqual(await readFile(untouched), before)
  console.log(JSON.stringify({ core: core.digest, navigation: nav.digest, rollback: true, preservedSettings: true }))
} finally {
  if (path.dirname(config) !== tmp || !(await realpath(config) === config) || !path.basename(config).startsWith('ic-verify-')) throw Error('Unexpected verification folder')
  await rm(config, { recursive: true })
}
