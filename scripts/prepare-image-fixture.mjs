import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
// Run the production parser, including reference definitions and literal exclusions.
const bundle = buildSync({
  absWorkingDir: root, platform: 'node', bundle: true, write: false, format: 'cjs',
  stdin: { resolveDir: root, contents: `
    export { parseMarkdownImageReferences } from './src/image-management/image-asset-model'
    export { decodeInlineImage, inspectImageBytes } from './src/image-management/image-inline'` },
})
const api = {}
new Function('module', 'require', bundle.outputFiles[0].text)(api, require)
const { parseMarkdownImageReferences, decodeInlineImage, inspectImageBytes } = api.exports
globalThis.DOMParser = new JSDOM().window.DOMParser
const hash = data => createHash('sha256').update(data).digest('hex')

export function prepare(source, destination, allowedRemote = new Set()) {
  const base = fs.realpathSync(path.dirname(source))
  const dir = fs.realpathSync(path.dirname(destination))
  const checked = (file, parent) => {
    const relative = path.relative(parent, file)
    if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..')
      throw Error('outside fixture')
    let current = parent
    for (const segment of relative.split(path.sep)) {
      current = path.join(current, segment)
      if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw Error('fixture link')
    }
    return relative
  }
  checked(source, base)
  checked(destination, dir)
  if (!fs.statSync(source).isFile() || fs.statSync(source).size > 32 * 1024 * 1024) throw Error('invalid fixture document')
  const doc = fs.readFileSync(source)
  let remaining = 128 * 1024 * 1024
  const resources = new Map()
  const refs = parseMarkdownImageReferences(doc.toString('utf8'), source)
  for (const ref of refs) {
    const { kind, fsPath, decoded } = ref.resolved
    if (kind === 'data') {
      remaining -= decodeInlineImage(decoded).bytes.length
      if (remaining < 0) throw Error('fixture budget')
      continue
    }
    if (kind === 'remote' && allowedRemote.has(decoded)) continue
    if (kind !== 'local-relative' || !fsPath || path.isAbsolute(decoded) || /[:\0]/.test(decoded))
      throw Error('unapproved image at line ' + ref.startLine)
    const rel = checked(fsPath, base)
    if (resources.has(rel)) continue
    if (!/\.(png|jpe?g|gif|webp|svg)$/i.test(rel) || !fs.statSync(fsPath).isFile() ||
      fs.statSync(fsPath).size > 8 * 1024 * 1024) throw Error('invalid fixture file')
    remaining -= fs.statSync(fsPath).size
    if (remaining < 0) throw Error('fixture budget')
    const bytes = fs.readFileSync(fsPath)
    const expected = path.extname(rel).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg').replace(/^svg$/, 'svg+xml')
    if (inspectImageBytes(bytes).format !== expected) throw Error('fixture MIME mismatch')
    resources.set(rel, bytes)
  }
  const files = [...resources, [path.basename(destination), doc]]
  for (const [rel, bytes] of files) {
    const target = path.join(dir, rel)
    checked(target, dir)
    if (fs.existsSync(target) && (!fs.statSync(target).isFile() || fs.statSync(target).size !== bytes.length ||
        hash(fs.readFileSync(target)) !== hash(bytes))) throw Error('fixture conflict: ' + rel)
  }
  fs.accessSync(dir, fs.constants.W_OK)
  for (const [rel, bytes] of files) {
    const target = path.join(dir, rel)
    fs.mkdirSync(path.dirname(target), {recursive:true})
    if (!fs.existsSync(target)) fs.writeFileSync(target, bytes, {flag:'wx'})
    if (hash(fs.readFileSync(target)) !== hash(bytes)) throw Error('fixture hash mismatch: ' + rel)
  }
  return { references: refs.length, hashes: Object.fromEntries(files.map(([rel, bytes]) => [rel, hash(bytes)])) }
}
if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(prepare(...process.argv.slice(2, 4).map(p => path.resolve(p))))) }
  catch (e) { console.error('FIXTURE_PREPARATION_FAILED', e.message); process.exitCode = 1 }
}
