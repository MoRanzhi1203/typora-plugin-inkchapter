import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { buildUploader } from './build-uploader.mjs'
import { sassPlugin } from 'esbuild-sass-plugin'
import typoraPlugin from 'esbuild-plugin-typora'
import { resolveModules } from '../src/core/module-runtime.ts'

import { ruleSpec } from '../src/core/rule-extension.ts'
import { ruleReceipt, selectedRules } from './rule-packages.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const abi = '1'
const load = async name => JSON.parse(await readFile(path.join(root, name), 'utf8'))

// esbuild reports the two byte-identical embedded CSS masks as url-token imports.
// Pin their full bytes, output, kind and count. Never accept a URL or arbitrary data URI.
const emptyParagraphMask = '7fcd7ab73742e2a4794fdb751b30290b56629ba0ab130fc11738f44551ed12dc'

/** Local, immutable packages only. Never import paths supplied on the command line. */
export async function buildSelection(selected, definitions = []) {
  const catalog = await load('src/modules/catalog.json')
  const manifest = await load('src/manifest.json')
  const requested = [...new Set(selected)].sort()
  const rules = selectedRules(requested,definitions)
  catalog.push(...rules.map(ruleSpec))
  const order = resolveModules(catalog, requested, abi, new Set(['workspace', 'editor']))
  const ids = order.map(m => m.id)
  const lines = ["import { packagePlugin } from './src/modules/package-host'"]
  if (rules.length) lines.push("import { ruleFeature } from './src/modules/rule-extension'")
  for (const [i, spec] of order.entries()) {
    const rule = rules.find(r => r.id === spec.id)
    if (rule) {
      lines.push('const feature' + i + '=ruleFeature(' + JSON.stringify(rule) + ')')
      continue
    }
    const entry = 'src/modules/' + spec.id + '-entry.ts'
    if (!spec.resources.includes(entry)) throw Error('Missing resource owner: ' + spec.id)
    lines.push('import { activate as feature' + i + " } from './" + entry + "'")
  }
  const factories = ids.map((id, i) => JSON.stringify(id) + ':feature' + i).join(',')
  lines.push('export default packagePlugin(' + JSON.stringify(catalog) + ',' + JSON.stringify(ids) + ',{' + factories + '},' + JSON.stringify(abi) + ')')
  const uploader = ids.includes('image-edit') && ids.includes('github') ? await buildUploader() : null
  const result = await build({
    loader: { '.svg': 'dataurl' },
    define:{ INKCHAPTER_UPLOAD_CLI_SHA256:JSON.stringify(uploader?.hash ?? '') },
    absWorkingDir: root, stdin: { contents: lines.join('\n'), sourcefile: 'selection.ts', resolveDir: root, loader: 'ts' },
    bundle: true, format: 'esm', minify: true, metafile: true, write: false, outfile: 'main.js',
    // Only the syntax extension is used. The package barrel also imports the
    // HTML renderer and would bundle a second KaTeX into the Typora process.
    alias: { 'micromark-extension-math': fileURLToPath(new URL('./lib/syntax.js', import.meta.resolve('micromark-extension-math'))) },
    plugins: [typoraPlugin({ mode: 'production' }), sassPlugin()],
  })
  const inputs = Object.keys(result.metafile.inputs).sort()
  if (inputs.includes('src/modules/rule-extension.ts') !== !!rules.length) throw Error('Extension resource closure mismatch')
  for (const spec of catalog) {
    for (const file of spec.resources) {
      if (inputs.includes(file) !== ids.includes(spec.id)) throw Error('Resource closure mismatch: ' + file)
    }
  }
  // esbuild includes embedded image data in the CSS import list. Require both reviewed marks once.
  const marks = new Set([
    '73faf341d6605a465475d40b0a9b850609acb61081ca47740061e3c711b8a18a',
    '97528c0f3bf5b786c7444e23b45fa44f4b57d3d3c7339c280a61fd4122dd8485',
  ])
  let masks = 0
  for (const [name,output] of Object.entries(result.metafile.outputs)) {
    for (const item of output.imports) {
      if (path.basename(name) !== 'main.css' || item.kind !== 'url-token') throw Error('Unresolved package import')
      const hash = sha(item.path)
      if (marks.delete(hash)) continue
      if (hash !== emptyParagraphMask) throw Error('Unresolved package import: ' + hash)
      masks++
    }
  }
  if (marks.size) throw Error('Missing brand assets')
  if (masks !== (ids.includes('paragraph') ? 2 : 0)) throw Error('Unexpected paragraph masks')
  const files = new Map([['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')]])
  for (const item of result.outputFiles) {
    const name = path.basename(item.path)
    if (!['main.js','main.css'].includes(name)) throw Error('Unexpected output: ' + name)
    files.set(name === 'main.css' ? 'style.css' : name, item.contents)
  }
  if (!files.has('main.js') || !files.has('style.css')) throw Error('Missing runtime resource')
  if (uploader) files.set('upload-cli.cjs',uploader.bytes)
  const resources = Object.fromEntries([...files].map(([name, bytes]) => [name, sha(bytes)]))
  const index = { id: manifest.id, version: manifest.version, abi, requested, modules: order, resources, ...ruleReceipt(rules) }
  const bytes = Buffer.from(JSON.stringify(index, null, 2) + '\n')
  const artifacts = path.join(root, 'artifacts')
  await mkdir(artifacts, { recursive: true })
  if (await realpath(artifacts) !== artifacts) throw Error('Unexpected artifacts path')
  const dir = await mkdtemp(path.join(artifacts, 'modules-'))
  const folder = path.join(dir, manifest.id)
  await mkdir(folder)
  for (const [name, data] of files) await writeFile(path.join(folder, name), data, { flag: 'wx' })
  await writeFile(path.join(folder, 'installation.json'), bytes, { flag: 'wx' })
  const report = { folder, ids, digest: sha(bytes), inputs, resources, sizes: Object.fromEntries([...files].map(([name, data]) => [name, data.length])) }
  await writeFile(path.join(dir, 'inputs.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
  return report
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const names = process.argv.slice(2)
  if (!names.length || names.includes('core') && names.length !== 1) throw Error('Select core or one or more feature IDs')
  console.log(JSON.stringify(await buildSelection(names[0] === 'core' ? [] : names)))
}
