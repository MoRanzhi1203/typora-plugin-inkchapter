import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const target = path.join(root, 'test/vault/.typora/plugins/dist')
const products = ['main.js', 'style.css', 'upload-cli.cjs', 'manifest.json', 'locales']
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase()
function inventory(base) {
  const result = {}
  function visit(name) {
    const file = path.join(base, name)
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink()) throw Error('Link refused: ' + name)
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) visit(name + '/' + child)
    } else if (stat.isFile()) result[name] = hash(file)
    else throw Error('Not a build resource: ' + name)
  }
  for (const name of products) visit(name)
  return result
}
if (fs.realpathSync(target).toLowerCase() !== target.toLowerCase()) throw Error('Redirected Vault path')
const project = inventory(dist)
if (project['manifest.json'] !== hash(path.join(root,'src/manifest.json'))) throw Error('Stale manifest')
const before = inventory(target)
fs.mkdirSync(path.join(root, 'artifacts'), {recursive:true})
const backup = fs.mkdtempSync(path.join(root, 'artifacts/vault-backup-'))
const changed = []
try {
  for (const name of products) {
    const dest = path.join(target,name)
    fs.renameSync(dest, path.join(backup,name))
    changed.push(name)
    fs.cpSync(path.join(dist,name),dest,{recursive:true,force:false,errorOnExist:true})
  }
  const vault = inventory(target)
  if (JSON.stringify(project) !== JSON.stringify(vault)) throw Error('Resource mismatch')
  const git = args => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const record = { head:git(['rev-parse','HEAD']), dirty:!!git(['status','--porcelain']),
    timestamp:new Date().toISOString(), project, before, vault }
  fs.writeFileSync(path.join(backup,'deployment.json'),JSON.stringify(record,null,2),{flag:'wx'})
  console.log(backup, JSON.stringify(record))
} catch (error) {
  for (const name of changed.reverse()) {
    const dest = path.join(target,name)
    if (fs.existsSync(dest)) fs.renameSync(dest,path.join(backup,name+'.failed'))
    fs.renameSync(path.join(backup,name),dest)
  }
  throw error
}
