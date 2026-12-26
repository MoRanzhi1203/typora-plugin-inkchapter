import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm, cp } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { migrateIndependentControls } from '../src/settings/independent-controls.ts'
import { restoreMigration } from './settings-migration.mjs'
import { observeStartup } from '../src/infrastructure/installation-startup.ts'
import { verifyInstallationScope, verifyLibraryChange } from './verify-installation-grant.mjs'
import { verifyRecovery } from './verify-installation-recovery.mjs'
import { buildSelection } from './build-modules.mjs'
import { installSelection, inspectPackage } from './module-installation.mjs'
import { manage, applyReviewedBuild, rollbackReviewed, moduleTransition, switchInstalled } from './module-manager.mjs'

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
// CommonMark's fenced-code tokenizer is not the editor's code-fence feature.
const fencedTokenizer = /(?:^|\/)node_modules\/micromark-core-commonmark\/lib\/code-fenced\.js$/
assert.ok(!heading.inputs.some(f => !fencedTokenizer.test(f) &&
  /navigation-entry|insert-toc|image-management|document-diagnostic-|heading-redundant-bold|code-fence|paragraph-layout|caption-service|formula-|export|src\/main/.test(f)))
const paragraph = await buildSelection(['paragraph'])
assert.deepEqual(paragraph.ids,['source-safety','paragraph'])
for (const file of ['paragraph-control.ts','paragraph-layout-store.ts','paragraph-projection.scss']) {
  assert.ok(paragraph.inputs.includes('src/heading-numbering/' + file))
  assert.ok(!heading.inputs.includes('src/heading-numbering/' + file))
}
assert.ok(!paragraph.inputs.some(file => /headings-entry|heading-numbering-service|agent-bridge|src\/main/.test(file)))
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
  assert.ok(!pkg.inputs.some(f => !fencedTokenizer.test(f) && /headings-entry|heading-preferences|heading-redundant-bold|code-fold-entry|code-fence|formula-entry|image-edit-entry|image-library|image-upload|image-toolbar|src\/main/.test(f)))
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
const agent = await buildSelection(['agent-bridge'])
const navigationLink = await buildSelection(['agent-bridge','navigation'])
const navigationManifest = (await inspectPackage(navigationLink.folder,navigationLink.digest)).index.modules
assert.ok(navigationManifest.find(m=>m.id==='agent-bridge').optional.includes('navigation'))
assert.ok(navigationManifest.find(m=>m.id==='navigation').provides.includes('navigation.files'))
assert.ok(!agent.inputs.includes('src/file-transfer/file-copy-service.ts'))
assert.ok(!agent.inputs.includes('src/infrastructure/current-file-reveal.ts'))
assert.deepEqual(agent.ids, ['source-safety', 'agent-bridge'])
assert.ok(!agent.inputs.some(f => /check-entry|repair-entry|document-diagnostics-authority|modelcontextprotocol|inkchapter-mcp/.test(f)))
assert.ok(!agent.inputs.some(f => /agent-fix-plan|document-diagnostic-fix-v2/.test(f)))
assert.ok(!agent.inputs.some(f => /local-library|image-inline|image-upload|github-resources|github-cli-request|word-entry|web-render-entry/.test(f)))
const publishing = await buildSelection(['agent-bridge', 'word', 'web-render', 'pdf', 'png', 'image-edit', 'library'])
for (const id of ['agent-bridge', 'word', 'web-render', 'pdf', 'png', 'image-edit', 'library']) {
  assert.ok(publishing.inputs.includes('src/modules/' + id + '-entry.ts'), id)
}
for (const file of ['src/image-management/local-library.ts', 'src/image-management/image-inline.ts', 'src/infrastructure/export-destination.ts']) {
  assert.equal(publishing.inputs.filter(f => f === file).length, 1, file)
}
assert.ok(!publishing.inputs.some(f => /modelcontextprotocol|inkchapter-mcp|github-resources|github-cli-request|image-upload-service/.test(f)))
const connected = await buildSelection(['agent-bridge','github'])
assert.deepEqual(new Set(connected.ids),new Set(['source-safety','agent-bridge','library','github']))
for (const file of ['src/modules/github-entry.ts','src/image-management/github-resources.ts','src/image-management/github-cli-request.ts','src/image-management/repository-upload.ts','src/image-management/repository-download.ts']) {
  assert.equal(connected.inputs.filter(f => f === file).length,1,file)
  assert.ok(!publishing.inputs.includes(file),file)
}
assert.ok(!connected.inputs.some(f => /modelcontextprotocol|inkchapter-mcp|image-upload-service/.test(f)))
const adapter = await buildSelection(['image-edit','github'])
assert.match(adapter.resources['upload-cli.cjs'],/^[a-f0-9]{64}$/)
await inspectPackage(adapter.folder,adapter.digest)
for (const bundle of [agent,edit,publishing,connected]) assert.equal(bundle.resources['upload-cli.cjs'],undefined)
const editing = await buildSelection(['agent-bridge', 'repair'])
assert.deepEqual(editing.ids, ['source-safety', 'agent-bridge', 'check', 'repair'])
for (const file of ['src/agent-bridge/operations.ts', 'src/document-utilities/agent-fix-plan.ts', 'src/modules/source-session.ts']) {
  assert.equal(editing.inputs.filter(f => f === file).length, 1)
}
assert.ok(!editing.inputs.some(f => /modelcontextprotocol|inkchapter-mcp|image-upload|export-entry/.test(f)))
for (const selection of [core, nav, heading]) {
  assert.ok(!selection.inputs.some(f => /agent-bridge|modelcontextprotocol|inkchapter-mcp/.test(f)))
}
const check = await buildSelection(['check'])
assert.deepEqual(check.ids, ['check'])
assert.ok(check.inputs.includes('src/document-utilities/document-diagnostics-authority.ts'))
assert.ok(!check.inputs.some(f => /document-source-transaction|diagnostic-fix-|source-session|library-entry|export|code-fold-entry|image-edit-entry|formula-entry|src\/main/.test(f)))
const repair = await buildSelection(['repair'])
assert.deepEqual(repair.ids, ['source-safety', 'check', 'repair'])
assert.ok(repair.inputs.includes('src/document-utilities/document-diagnostic-fix-controller.ts'))
assert.ok(repair.inputs.includes('src/modules/source-session.ts'))
assert.ok(check.inputs.includes('src/document-utilities/heading-redundant-bold.ts'))
assert.ok(!check.inputs.includes('src/document-utilities/heading-redundant-bold-fix.ts'))
assert.ok(repair.inputs.includes('src/document-utilities/heading-redundant-bold-fix.ts'))
assert.ok(!repair.inputs.some(f => f.includes('/katex/')))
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
  for (const shared of ['src/infrastructure/host-guides.ts', 'src/infrastructure/shared-chrome.scss', 'src/settings/ribbon-visibility.ts', 'src/utils/ui-interaction.ts']) {
    assert.equal(bundle.inputs.filter(f => f === shared).length, 1, shared)
  }
  const css = await readFile(path.join(bundle.folder, 'style.css'), 'utf8')
  assert.equal(css.match(/--ic-guide-right:\s*16px\b/g)?.length, 1)
  assert.equal(css.split('--ic-surface:').length - 1, 1)
  assert.equal(css.split('body.inkchapter-ribbon-hidden .typ-ribbon{').length - 1, 1)
}
for (const bundle of [nav,heading,both]) {
  for (const shared of ['src/modules/source-session.ts','src/modules/shared-toc.ts','src/infrastructure/document-source-transaction.ts']) {
    assert.equal(bundle.inputs.filter(f => f === shared).length, 1)
  }
}
assert.ok(nav.inputs.includes('src/navigation/toc-numbering-controller.ts'))
const tmp = await realpath(os.tmpdir())
const sandbox = await mkdtemp(path.join(tmp, 'ic-verify-'))
// Keep the installer's account-local records inside this disposable profile as well.
process.env[process.platform === 'win32' ? 'LOCALAPPDATA' : 'HOME'] = sandbox
const config = path.join(sandbox, '.typora')
const untouched = path.join(config, 'data', 'ranzhi.inkchapter.json')
try {
  await mkdir(config)
  await mkdir(path.join(config, 'plugins'))
  await writeFile(path.join(config, 'plugins.json'), '{}')
  await mkdir(path.dirname(untouched))
  await writeFile(untouched, '{"version":11,"settings":{"custom":true}}')
  const before = await readFile(untouched)
  const isolated = async dir => {
    assert.equal(await realpath(dir), config)
    assert.equal(path.dirname(config), sandbox)
  }
  await isolated(config)
  await verifyInstallationScope(config)
  const base = await verifyRecovery(config, core, nav, isolated)
  const upgrade = { config, source: nav.folder, digest: nav.digest, previous: core.digest }
  await assert.rejects(installSelection({ ...upgrade, previous: nav.digest }), /清单摘要/)
  const changedAdapter = path.join(config,'changed-adapter')
  await cp(adapter.folder,changedAdapter,{ recursive:true })
  await writeFile(path.join(changedAdapter,'upload-cli.cjs'),'modified')
  await assert.rejects(inspectPackage(changedAdapter,adapter.digest),/程序资源摘要/)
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
  const open = () => manage({ action: 'open', config })
  const state = await open()
  const registry = path.join(config,'plugins.json')
  for (const invalid of ['', '{', '[]']) {
    await writeFile(registry,invalid)
    await assert.rejects(open(), { installerCode:'PROFILE_REGISTRY_UNREADABLE' })
    await assert.rejects(manage({ action:'reviewRollback', config, revision:state.revision }), { installerCode:'PROFILE_REGISTRY_UNREADABLE' })
    assert.equal(await readFile(registry,'utf8'),invalid)
    await inspectPackage(base.target,core.digest)
  }
  await writeFile(registry,'{}')
  const query = { action: 'review', config, revision: state.revision, selected: ['headings'] }
  const preview = await manage(query)
  assert.deepEqual(preview.automatic, ['source-safety'])
  const installation = moduleTransition(state,preview,'install','headings')
  assert.deepEqual(installation.installOrder,['source-safety','headings'])
  assert.equal(installation.rollbackPoint,core.digest)
  assert.throws(() => moduleTransition(state,preview,'install','source-safety'),/UNRELATED_SELECTION/)
  assert.throws(() => moduleTransition(state,preview,'update','headings'),/MODULE_NOT_INSTALLED/)
  assert.throws(() => moduleTransition(state,preview,'erase','headings'),/INVALID_REQUEST/)
  await assert.rejects(manage({ ...query, selected: ['headings', 'headings'] }), /重复/)
  await assert.rejects(manage({ ...query, action: 'apply', selected: [], token: preview.token }), /选择已更改/)
  await assert.rejects(manage({ ...query, selected: ['missing'] }), /Missing module/)
  await assert.rejects(applyReviewedBuild(state, preview, nav, isolated), /与预览不一致/)
  await writeFile(untouched, '{"version":999,"settings":{}}')
  await assert.rejects(applyReviewedBuild(state, preview, heading, isolated), /不兼容/)
  await inspectPackage(restored.target, core.digest)
  await writeFile(untouched, before)
  for (const denied of ['withdraw','activate','confirm']) {
    const checked = []
    await assert.rejects(applyReviewedBuild(state,preview,heading,isolated,phase => {
      checked.push(phase)
      if (phase === denied) throw Error('GRANT_REVOKED')
    }),/GRANT_REVOKED/)
    assert.equal(checked.at(-1),denied)
    assert.equal((await open()).revision,state.revision)
    await inspectPackage(base.target,core.digest)
    assert.deepEqual(await readFile(untouched),before)
  }
  const swapped = await applyReviewedBuild(state, preview, heading, isolated)
  await inspectPackage(swapped.backup, core.digest)
  // Simulate a newer independently versioned consumer. Its dependency and all program bytes still match.
  const receipt = path.join(base.target, 'installation.json')
  const original = await readFile(receipt), newer = JSON.parse(original)
  newer.modules.find(m => m.id === 'headings').version = '2.0.0'
  await writeFile(receipt, JSON.stringify(newer))
  await assert.rejects(open(), /版本较新/)
  assert.deepEqual(JSON.parse(await readFile(receipt)), newer)
  await writeFile(receipt, original)
  const updated = await open()
  assert.deepEqual(updated.requested, ['headings'])
  assert.deepEqual(updated.installed.map(m => m.id), ['source-safety', 'headings'])
  await assert.rejects(manage(query), /已变动/)
  const back = await manage({ action: 'reviewRollback', config, revision: updated.revision })
  assert.equal(back.digest, core.digest)
  assert.deepEqual(back.removed, ['source-safety', 'headings'])
  await assert.rejects(rollbackReviewed(config, updated.revision, preview.token, isolated), /失效/)
  await assert.rejects(rollbackReviewed(config,updated.revision,back.token,isolated,phase => {
    if (phase === 'confirm') throw Error('GRANT_REVOKED')
  }),/GRANT_REVOKED/)
  await inspectPackage(base.target,heading.digest)
  await rollbackReviewed(config, updated.revision, back.token, isolated)
  await inspectPackage(base.target, core.digest)
  const reverted = await open()
  assert.notEqual(reverted.revision, state.revision)
  await assert.rejects(manage(query), /已变动/)
  const forward = await manage({ action: 'reviewRollback', config, revision: reverted.revision })
  await rollbackReviewed(config, reverted.revision, forward.token, isolated)
  await assert.rejects(rollbackReviewed(config, updated.revision, back.token, isolated), /已变动/)
  const refreshed = await open()
  const addNav = await manage({ ...query, revision: refreshed.revision, selected: ['navigation', 'headings'] })
  await applyReviewedBuild(refreshed, addNav, both, isolated)
  const joint = await open()
  const reviewSwitch = (id,op,token) => switchInstalled(config,id,op,token,isolated)
  const stop = await reviewSwitch('source-safety','disable')
  assert.deepEqual(stop.steps,[...joint.installed.map(m => m.id)].reverse())
  assert.ok(!JSON.stringify(stop).includes('custom'))
  await assert.rejects(reviewSwitch('pdf','enable'),/MODULE_NOT_INSTALLED/)
  await assert.rejects(reviewSwitch('headings','disable',stop.token),/STALE_PLAN/)
  await assert.rejects(switchInstalled(config,'source-safety','disable',stop.token,() => { throw Error('busy') }),/busy/)
  assert.deepEqual(await readFile(untouched),before)
  const off = await reviewSwitch('source-safety','disable',stop.token)
  assert.equal(off.state,'SETTINGS_VERIFIED_RESTART_REQUIRED')
  await assert.rejects(reviewSwitch('source-safety','disable',stop.token),/STALE_PLAN/)
  const restoreHeading = await reviewSwitch('headings','enable')
  assert.deepEqual(restoreHeading.steps,['source-safety','headings'])
  await reviewSwitch('headings','enable',restoreHeading.token)
  const preserved = JSON.parse(await readFile(untouched,'utf8')).settings
  assert.equal(preserved.custom,true)
  assert.deepEqual(preserved.moduleEnabled,{ navigation:false,headings:true,'source-safety':true })
  const restoreNav = await reviewSwitch('navigation','enable')
  await writeFile(untouched,JSON.stringify({version:11,settings:{custom:false}}))
  await assert.rejects(reviewSwitch('navigation','enable',restoreNav.token),/STALE_PLAN/)
  await writeFile(untouched,before)
  await assert.rejects(reviewSwitch('source-safety','disable',stop.token),/STALE_PLAN/)
  const onlyNav = await manage({ ...query, revision: joint.revision, selected: ['navigation'] })
  assert.deepEqual(onlyNav.removed, ['headings']) // Do not remove the shared source provider.
  const keep = moduleTransition(joint,onlyNav,'uninstall','headings')
  assert.deepEqual(keep.removed,['headings'])
  assert.deepEqual(keep.installOrder,['source-safety','navigation'])
  assert.equal(keep.rollbackPoint,both.digest)
  assert.throws(() => moduleTransition(joint,onlyNav,'uninstall','source-safety'),/MODULE_REQUIRED/)
  const excessive = await manage({ ...query, revision:joint.revision, selected:[] })
  assert.throws(() => moduleTransition(joint,excessive,'uninstall','headings'),/UNRELATED_SELECTION/)
  await applyReviewedBuild(joint, onlyNav, nav, isolated)
  const single = await open()
  const remove = await manage({ ...query, revision: single.revision, selected: [] })
  assert.deepEqual(remove.removed, ['source-safety', 'navigation'])
  await applyReviewedBuild(single, remove, core, isolated)
  assert.deepEqual((await open()).installed, [])
  await assert.rejects(installSelection({ ...upgrade, beforeSwap: () => installSelection(upgrade) }), /另一次安装/)
  await assert.rejects(installSelection({ ...upgrade, verify: () => writeFile(path.join(base.target, 'main.js'), 'changed') }), /程序资源摘要/)
  await inspectPackage(base.target, core.digest)
  assert.deepEqual(await readFile(untouched), before)
  // Extension payloads are data. The installer rebuilds only the fixed engine and binds the entire normalized selection.
  const extension = { api: 1, kind: 'terms', id: 'ext-terms', name: '术语一致性', version: '1.0.0', configVersion: 1,
    rules: [{ from: '人工智慧', to: '人工智能' }] }
  const selected = [extension.id]
  const inspect = async extension => manage({ action: 'review', config, revision: (await open()).revision, selected, extension })
  await assert.rejects(inspect({ ...extension, entry: 'other.js' }),/INVALID_EXTENSION/)
  await assert.rejects(buildSelection(selected,[extension,extension]),/不一致/)
  await assert.rejects(buildSelection([],[extension]),/不一致/)
  const add = await inspect(extension), initial = await buildSelection(selected,[extension])
  assert.deepEqual(add.automatic,['source-safety'])
  assert.ok(initial.inputs.includes('src/modules/rule-extension.ts'))
  assert.ok(!initial.inputs.some(file => file.startsWith('src/agent-bridge/')))
  assert.equal(add.extensions[0].rules[0].boundary,'literal')
  assert.equal(extension.configVersion,1)
  await applyReviewedBuild(await open(),add,initial,isolated)
  const present = await open()
  assert.deepEqual(present.extensions,add.extensions)
  const changed = { ...extension, configVersion: 2, rules: [{ from: 'colour', to: 'color', boundary: 'word' }] }
  await assert.rejects(inspect(changed),/版本号/)
  const upgradeRule = { ...changed, version: '1.1.0' }
  const update = await inspect(upgradeRule), modern = await buildSelection(selected,[upgradeRule])
  const unchanged = await inspect(extension)
  assert.notEqual(update.token,unchanged.token)
  assert.throws(() => moduleTransition(present,unchanged,'update',extension.id),/VERSION_UNCHANGED/)
  assert.throws(() => moduleTransition(present,update,'update','source-safety'),/UNRELATED_UPDATE/)
  assert.deepEqual(moduleTransition(present,update,'update',extension.id).updates,[{ id:extension.id, from:'1.0.0', to:'1.1.0' }])
  await assert.rejects(applyReviewedBuild(present,update,initial,isolated),/预览不符/)
  await inspectPackage(base.target,initial.digest)
  await applyReviewedBuild(present,update,modern,isolated)
  await assert.rejects(inspect(extension),/版本号/)
  const upgraded = await open()
  const restore = await manage({ action: 'reviewRollback', config, revision: upgraded.revision })
  await rollbackReviewed(config,upgraded.revision,restore.token,isolated)
  await inspectPackage(base.target,initial.digest)
  const withRules = await open()
  const removeRule = await manage({ action: 'review', config, revision: withRules.revision, selected: [] })
  await applyReviewedBuild(withRules,removeRule,core,isolated)
  const gone = await open()
  assert.deepEqual(gone.extensions,[])
  const undoRemove = await manage({ action: 'reviewRollback', config, revision: gone.revision })
  await rollbackReviewed(config,gone.revision,undoRemove.token,isolated)
  await inspectPackage(base.target,initial.digest)
  await verifyLibraryChange(config,isolated,initial,modern,core)
  await inspectPackage(base.target,initial.digest)
  // First boot evidence is per install generation; a failed or disposed host must not
  // let a third package displace the last confirmed restart target.
  const installed = await open()
  assert.equal(installed.startup,'UNCONFIRMED')
  const {index} = await inspectPackage(base.target,initial.digest)
  const observed = (state,live=true) => observeStartup(base.target,{order:index.modules,state:() => state},() => live)
  assert.equal(await observed('failed'),false)
  assert.equal(await observed('blocked'),false)
  assert.equal(await observed('active',false),false)
  assert.equal((await open()).startup,'UNCONFIRMED')
  assert.equal(await observed('active'),true)
  assert.equal((await open()).startup,'STARTED')
  await applyReviewedBuild(await open(),await inspect(upgradeRule),modern,isolated)
  const unconfirmed = await open()
  assert.equal(unconfirmed.startup,'UNCONFIRMED')
  assert.equal(unconfirmed.protectedRollback,true)
  assert.equal(await observed('active'),false)
  const displace = await manage({ action:'review',config,revision:unconfirmed.revision,selected:[] })
  await assert.rejects(applyReviewedBuild(unconfirmed,displace,core,isolated),/STARTUP_UNCONFIRMED/)
  const rescue = await manage({action:'reviewRollback',config,revision:unconfirmed.revision})
  await rollbackReviewed(config,unconfirmed.revision,rescue.token,isolated)
  assert.equal((await open()).startup,'UNCONFIRMED')
  assert.equal(await observed('active'),true)
  assert.equal((await open()).startup,'STARTED')
  assert.deepEqual(await readFile(untouched),before)
  if (process.platform === 'win32') {
    const historical = { version:11,settings:{ headingNumbering:{ enabled:true,headingStructureMode:'strict' },
      ui:{ ribbon:false },preserve:'仅限合成旧配置' } }
    await writeFile(untouched,JSON.stringify(historical))
    const legacy = await open()
    const plan = await manage({action:'review',config,revision:legacy.revision,selected:['headings']})
    await applyReviewedBuild(legacy,plan,heading,isolated)
    const after = await open()
    assert.equal(after.migrationBackup,true)
    assert.deepEqual(JSON.parse(await readFile(untouched)),historical)
    await assert.rejects(restoreMigration(config),/MIGRATION_NOT_APPLIED/)
    const migrated = structuredClone(historical)
    assert.equal(migrateIndependentControls(migrated.settings,true),true)
    assert.equal(migrated.settings.headingNumberingScopes.globalDefault.numberingStart,'h2')
    await writeFile(untouched,JSON.stringify(migrated))
    const undo = await restoreMigration(config)
    assert.ok(!JSON.stringify(undo).includes(historical.settings.preserve))
    await assert.rejects(restoreMigration(config,'0'.repeat(64),isolated),/STALE_PLAN/)
    const edited = structuredClone(migrated)
    edited.settings.ui.ribbon = true
    await writeFile(untouched,JSON.stringify(edited))
    await assert.rejects(restoreMigration(config,undo.token,isolated),/MIGRATION_DIVERGED/)
    assert.deepEqual(JSON.parse(await readFile(untouched)),edited)
    await writeFile(untouched,JSON.stringify(migrated))
    await assert.rejects(restoreMigration(config,undo.token,() => { throw Error('HOST_BUSY') }),/HOST_BUSY/)
    assert.deepEqual(JSON.parse(await readFile(untouched)),migrated)
    assert.equal((await restoreMigration(config,undo.token,isolated)).state,'SETTINGS_RESTORED')
    assert.deepEqual(JSON.parse(await readFile(untouched)),historical)
    await assert.rejects(restoreMigration(config,undo.token,isolated),/MIGRATION_NOT_APPLIED/)
  }
  console.log(JSON.stringify({ settingsRecovery:process.platform === 'win32', startup: true, libraryChanges: true, extensions: true, core: core.digest, navigation: nav.digest, rollback: true, processRecovery: true, preservedSettings: true, manager: true, headingPackage: path.dirname(heading.folder),
    captionPackages: [...captionPackages, captions].map(pkg => path.dirname(pkg.folder)) }))
} finally {
  if (path.dirname(sandbox) !== tmp || await realpath(sandbox) !== sandbox || !path.basename(sandbox).startsWith('ic-verify-')) throw Error('Unexpected verification folder')
  await rm(sandbox, { recursive: true })
}
