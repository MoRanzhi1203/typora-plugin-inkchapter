/** Local SDK. The only executable input is the version-controlled rule engine. */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { build } from 'esbuild'
import { extensionId, ruleExtension, ruleSpec } from '../src/core/rule-extension.ts'
import { canonical, exists, regularBytes } from './installation-journal.mjs'
import { buildSelection } from './build-modules.mjs'
import { inspectPackage } from './module-installation.mjs'
import { ruleReceipt } from './rule-packages.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const json = obj => JSON.stringify(obj,null,2) + '\n'
const write = (dir,file,data) => writeFile(path.join(dir,file),data,{ flag: 'wx' })
async function directory(parent,leaf,create = false) {
  await canonical(parent)
  const dir = path.join(parent,leaf)
  if (create && !await exists(dir)) await mkdir(dir)
  await canonical(dir)
  return dir
}
async function location(id,init = false) {
  if (!extensionId(id)) throw Error('请指定 ext- 开头的扩展标识。')
  const base = await directory(await directory(path.resolve(root),'artifacts',init),'extensions',init)
  const dir = path.join(base,id)
  if (init) await mkdir(dir)
  await canonical(dir)
  return dir
}
export async function template(id) {
  const dir = await location(id,true)
  const src = await directory(dir,'src',true), tests = await directory(dir,'tests',true)
  const docs = await directory(dir,'docs',true)
  await directory(dir,'dist',true)
  await write(dir,'manifest.json',json({ api: 1, id, name: '术语一致性', kind: 'terms', version: '1.0.0', configVersion: 2 }))
  await write(src,'rules.json',json([{ from: '人工智慧', to: '人工智能', boundary: 'literal' },
    { from: 'colour', to: 'color', boundary: 'word' }]))
  await write(tests,'cases.json',json([
    { markdown: '关于人工智慧。', after: ['关于人工智能。'] },
    { markdown: 'A colour and coloured.', after: ['A color and coloured.'] },
    { markdown: '# colour\n\n~~~\n人工智慧\n~~~', after: [] },
  ]))
  await write(docs,'README.md','# 术语一致性\n\n在墨章设置里打开术语一致性，检查普通正文，逐处核对后修正。示例：人工智慧 → 人工智能。' +
    '依赖正文保护模块。联通时检查需要文档检查权，修正需写入权与有效批准或交接；不自动保存。\n')
  return { id, dir }
}

async function engine() {
  const result = await build({ absWorkingDir: root, entryPoints: ['src/modules/rule-actions.ts'],
    bundle: true, write: false, platform: 'node', format: 'esm' })
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
}
export async function checkProject(id) {
  const dir = await location(id)
  const read = async (parent,name) => JSON.parse(await regularBytes(path.join(parent,name),128 << 10))
  const manifest = await read(dir,'manifest.json')
  if (manifest?.id !== id || Object.hasOwn(manifest,'rules')) throw Error('清单标识或字段无效。')
  const spec = ruleExtension({ ...manifest, rules: await read(await directory(dir,'src'),'rules.json') })
  const cases = await read(await directory(dir,'tests'),'cases.json')
  const docs = await regularBytes(path.join(await directory(dir,'docs'),'README.md'),128 << 10)
  if (!docs.toString('utf8').trim() || !Array.isArray(cases) || !cases.length || cases.length > 64) throw Error('缺少有效的说明或样本。')
  const { ruleActions } = await engine()
  const a = ruleActions(spec,() => true,() => '',() => ({}))
  let positive = false, negative = false
  for (const [i,c] of cases.entries()) {
    if (typeof c?.markdown !== 'string' || !Array.isArray(c.after) || c.after.length > 32 || c.markdown.length > 4096 ||
        Object.keys(c).length !== 2) throw Error('样本格式无效。')
    const hits = a.scan(c.markdown)
    if (hits.length !== c.after.length || hits.some(({ row },j) => a.plan(c.markdown,row.match).next !== c.after[j])) {
      throw Error('第 ' + (i + 1) + ' 项样本结果不一致。')
    }
    if (hits.length) positive = true
    else negative = true
  }
  if (!positive || !negative) throw Error('需要命中和不命中两类样本。')
  const actions = [a.check,a.fix].map(({ contract }) => ({ ...contract, moduleId: id, moduleVersion: spec.version,
    ui: 'src/modules/rule-extension.ts', service: 'src/modules/rule-actions.ts', tool: 'inkchapter_invoke_action',
    tests: ['src/modules/rule-actions.test.ts','src/agent-bridge/operations.test.ts','tests/cases.json'] }))
  return { spec, module: ruleSpec(spec), actions, tests: cases.length, ...ruleReceipt([spec]) }
}

export async function buildProject(id,bridge = false) {
  const project = await checkProject(id)
  const report = await buildSelection(bridge ? [id,'agent-bridge'] : [id],[project.spec])
  const { data, index } = await inspectPackage(report.folder,report.digest)
  if (index.extensionDigest !== project.extensionDigest) throw Error('扩展构建结果不一致。')
  const dist = await directory(await location(id),'dist')
  const release = await mkdtemp(path.join(dist,'candidate-'))
  const folder = await directory(release,index.id,true)
  for (const [file,bytes] of data) await write(folder,file,bytes)
  await inspectPackage(folder,report.digest)
  await write(release,'capabilities.json',json(project))
  return { id, version: project.spec.version, folder, digest: report.digest, modules: report.ids, tests: project.tests }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [action,id,...extra] = process.argv.slice(2)
  if (!['new','check','build'].includes(action) || extra.length && !(action === 'build' && extra.length === 1 && extra[0] === '--bridge')) {
    throw Error('用法：extension new|check|build ext-name [--bridge]')
  }
  console.log(json(await (action === 'new' ? template(id) : action === 'check' ? checkProject(id) : buildProject(id,!!extra.length))))
}
