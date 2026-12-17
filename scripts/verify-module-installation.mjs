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
// The explicit insert command must pull in the disk/lock/recovery owner. No other business UI is allowed.
assert.deepEqual(nav.ids, ['source-safety','navigation'])
assert.ok(!nav.inputs.some(file => /heading-numbering|image-management|export|src\/main/.test(file)))
assert.deepEqual(nav.inputs.filter(f => f.startsWith('src/document-utilities/')).map(f => path.basename(f)), [
  'document-edit-guard.ts', 'document-protection-interaction.ts', 'document-protection.ts',
  'document-recovery-view.ts', 'document-utilities-context.ts', 'task-status.ts',
])
const heading = await buildSelection(['headings'])
assert.deepEqual(heading.ids, ['source-safety','headings'])
assert.ok(heading.inputs.includes('src/heading-numbering/outline-label-controller.ts'))
assert.ok(heading.inputs.includes('src/navigation/toc-numbering-controller.ts'))
assert.ok(!heading.inputs.some(f => /navigation-entry|insert-toc|image-management|document-diagnostic-|code-fence|paragraph-layout|caption-service|formula-|export|src\/main/.test(f)))
const formula = await buildSelection(['formula'])
assert.deepEqual(formula.ids, ['formula'])
for (const input of ['src/modules/heading-scope.ts', 'src/heading-numbering/heading-override-resolution.ts']) {
  assert.ok(heading.inputs.includes(input) && formula.inputs.includes(input), input)
}
assert.ok(!formula.inputs.some(f => /headings-entry|heading-preferences|outline-label-controller|numbering-persistence-service|source-session|document-source-transaction|src\/main/.test(f)))
const kinds = ['figure', 'table', 'code']
const captionPackages = []
for (const kind of kinds) {
  const id = kind + '-caption'
  const pkg = await buildSelection([id])
  captionPackages.push(pkg)
  assert.deepEqual(pkg.ids, ['source-safety', id])
  for (const other of kinds) {
    for (const suffix of ['-targets.ts', '.scss']) {
      const file = 'src/heading-numbering/caption-' + other + suffix
      assert.equal(pkg.inputs.includes(file), kind === other, file)
    }
  }
  assert.ok(!pkg.inputs.some(f => /headings-entry|heading-preferences|code-fold-entry|code-fence|formula-entry|image-edit-entry|image-library|image-upload|image-toolbar|src\/main/.test(f)))
}
const captions = await buildSelection(kinds.map(k => k + '-caption'))
for (const file of ['src/modules/source-session.ts', 'src/modules/caption-runtime.ts',
  'src/heading-numbering/caption-base.scss', 'src/heading-numbering/object-number-persistence-service.ts']) {
  assert.equal(captions.inputs.filter(f => f === file).length, 1, file)
}
const edit = await buildSelection(['image-edit'])
assert.deepEqual(edit.ids, ['source-safety', 'image-edit'])
assert.ok(edit.inputs.includes('src/document-utilities/image-toolbar.scss'))
assert.ok(edit.inputs.includes('src/modules/image-selection.ts'))
assert.ok(!edit.inputs.some(f => /library-entry|image-library|object-number-persistence|image-conversion|image-upload|export|src\/main/.test(f)))
assert.deepEqual(edit.inputs.filter(f => f.startsWith('src/heading-numbering/')), ['src/heading-numbering/caption-line.ts'])
const check = await buildSelection(['check'])
assert.deepEqual(check.ids, ['check'])
assert.ok(check.inputs.includes('src/document-utilities/document-diagnostics-authority.ts'))
assert.ok(!check.inputs.some(f => /document-source-transaction|diagnostic-fix-|source-session|library-entry|export|code-fold-entry|image-edit-entry|formula-entry|src\/main/.test(f)))
const repair = await buildSelection(['repair'])
assert.deepEqual(repair.ids, ['source-safety', 'check', 'repair'])
assert.ok(repair.inputs.includes('src/document-utilities/document-diagnostic-fix-controller.ts'))
assert.ok(repair.inputs.includes('src/modules/source-session.ts'))
for (const id of ['word', 'web-render', 'pdf', 'png']) {
  const selection = await buildSelection([id])
  assert.deepEqual(selection.ids, ['png', 'pdf'].includes(id) ? ['web-render', id] : [id])
  assert.equal(selection.inputs.includes('src/infrastructure/png-capture.ts'), id === 'png')
  assert.equal(selection.inputs.includes('src/infrastructure/word-layout.ts'), id === 'word')
  assert.equal(selection.inputs.includes('src/heading-numbering/native-web-blocks.ts'), id !== 'word')
  assert.equal(selection.inputs.includes('src/modules/print-layout.ts'), ['png', 'pdf'].includes(id))
  assert.ok(!selection.inputs.some(f => /source-session|image-properties|formula-projection-controller|library-entry/.test(f)))
}
const both = await buildSelection(['navigation','headings'])
assert.deepEqual(both.ids, ['source-safety','headings','navigation'])
// Full and minimal selections use one host binding and one copy of the shared theme.
for (const bundle of [core, nav, heading, formula, both, edit, check, repair, captions, ...captionPackages]) {
  for (const shared of ['src/infrastructure/host-guides.ts', 'src/infrastructure/shared-chrome.scss', 'src/utils/ui-interaction.ts']) {
    assert.equal(bundle.inputs.filter(f => f === shared).length, 1, shared)
  }
  const css = await readFile(path.join(bundle.folder, 'style.css'), 'utf8')
  assert.equal(css.match(/--ic-guide-right:\s*16px\b/g)?.length, 1)
  assert.equal(css.split('--ic-surface:').length - 1, 1)
}
for (const bundle of [nav,heading,both]) {
  for (const shared of ['src/modules/source-session.ts','src/modules/shared-toc.ts','src/infrastructure/document-source-transaction.ts']) {
    assert.equal(bundle.inputs.filter(f => f === shared).length, 1)
  }
}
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
  console.log(JSON.stringify({ core: core.digest, navigation: nav.digest, rollback: true, preservedSettings: true,
    captionPackages: [...captionPackages, captions].map(pkg => path.dirname(pkg.folder)) }))
} finally {
  if (path.dirname(config) !== tmp || !(await realpath(config) === config) || !path.basename(config).startsWith('ic-verify-')) throw Error('Unexpected verification folder')
  await rm(config, { recursive: true })
}
