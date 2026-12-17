#!/usr/bin/env node
/**
 * Read-only project inventory. Windows reparse points (including pnpm
 * junctions) are reported but never traversed, so external dependency targets
 * are not mistaken for project-owned files or included in project sizes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'buffer' })
const toRelative = (file) => path.relative(root, file).replace(/\\/g, '/')
const splitNul = (buffer) => buffer.toString('utf8').split('\0').filter(Boolean)

const tracked = new Set(splitNul(git('ls-files', '-z')))
const inventory = []
const reparsePoints = []
const directoryCounts = new Map()
const directoryBytes = new Map()
let directoryCount = 0

function walk(dir, { includeGit = false } = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name)
    const relative = toRelative(absolute)
    if (!includeGit && relative === '.git') continue
    const stat = fs.lstatSync(absolute, { bigint: true })
    if (stat.isSymbolicLink()) {
      reparsePoints.push(relative)
      continue
    }
    if (stat.isDirectory()) {
      directoryCount++
      walk(absolute, { includeGit })
      continue
    }
    if (!stat.isFile()) continue
    inventory.push({ path: relative, bytes: Number(stat.size), tracked: tracked.has(relative) })
  }
}

walk(root)
const gitInventory = []
const gitPath = path.join(root, '.git')
if (fs.existsSync(gitPath) && fs.lstatSync(gitPath).isDirectory()) {
  function walkGit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name)
      const stat = fs.lstatSync(absolute, { bigint: true })
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) walkGit(absolute)
      else if (stat.isFile()) gitInventory.push(Number(stat.size))
    }
  }
  walkGit(gitPath)
}

const untrackedPaths = inventory.filter((file) => !file.tracked).map((file) => file.path)
let ignored = new Set()
if (untrackedPaths.length) {
  const result = execFileSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], {
    cwd: root,
    // -z returns a subset of these exact paths, which can exceed Node's 1 MiB default.
    maxBuffer: Math.max(1024 * 1024, Buffer.byteLength(untrackedPaths.join('\0')) + 1),
    input: Buffer.from(`${untrackedPaths.join('\0')}\0`),
    encoding: 'buffer',
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  ignored = new Set(splitNul(result))
}

function category(relative) {
  const first = relative.split('/')[0]
  if (first === 'src') return 'source'
  if (first === 'test') return 'test'
  if (first === 'docs') return 'docs'
  if (first === 'scripts') return 'scripts'
  if (first === 'dist') return 'dist'
  if (first === 'artifacts') return 'artifacts'
  if (first === 'node_modules') return 'dependencies'
  if (first === '.git') return 'git'
  return 'other'
}

const categories = new Map()
const statuses = new Map()
for (const file of inventory) {
  const size = file.bytes
  const categoryName = category(file.path)
  const status = file.tracked ? 'tracked' : ignored.has(file.path) ? 'ignored' : 'untracked'
  const group = categories.get(categoryName) ?? { files: 0, bytes: 0 }
  group.files++
  group.bytes += size
  categories.set(categoryName, group)
  const statusGroup = statuses.get(status) ?? { files: 0, bytes: 0 }
  statusGroup.files++
  statusGroup.bytes += size
  statuses.set(status, statusGroup)
  const parts = file.path.split('/')
  for (let index = 1; index < parts.length; index++) {
    const directory = parts.slice(0, index).join('/')
    directoryCounts.set(directory, (directoryCounts.get(directory) ?? 0) + 1)
    directoryBytes.set(directory, (directoryBytes.get(directory) ?? 0) + size)
  }
}

const result = {
  root,
  traversal: 'recursive without following symbolic links or Windows reparse points',
  files: inventory.length,
  directories: directoryCount,
  bytes: inventory.reduce((sum, file) => sum + file.bytes, 0),
  gitMetadata: {
    files: gitInventory.length,
    bytes: gitInventory.reduce((sum, bytes) => sum + bytes, 0),
  },
  reparsePointCount: reparsePoints.length,
  reparsePointSamples: reparsePoints.slice(0, 20),
  status: Object.fromEntries([...statuses.entries()].sort(([a], [b]) => a.localeCompare(b))),
  categories: Object.fromEntries([...categories.entries()].sort(([a], [b]) => a.localeCompare(b))),
  largestFiles: [...inventory].sort((a, b) => b.bytes - a.bytes).slice(0, 30),
  largestDirectories: [...directoryBytes.entries()]
    .map(([directory, bytes]) => ({ directory, bytes, files: directoryCounts.get(directory) }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 30),
}

if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
else {
  console.log(`root=${result.root}`)
  console.log(`files=${result.files}`)
  console.log(`directories=${result.directories}`)
  console.log(`bytes=${result.bytes}`)
  console.log(`gitMetadata=${result.gitMetadata.files} files, ${result.gitMetadata.bytes} bytes (excluded from project totals)`)
  console.log(`reparsePoints=${result.reparsePointCount}`)
  for (const [name, value] of Object.entries(result.status)) {
    console.log(`status.${name}=${value.files} files, ${value.bytes} bytes`)
  }
  for (const [name, value] of Object.entries(result.categories)) {
    console.log(`category.${name}=${value.files} files, ${value.bytes} bytes`)
  }
  console.log('largest directories:')
  for (const item of result.largestDirectories) console.log(`  ${item.directory}: ${item.files} files, ${item.bytes} bytes`)
  console.log('largest files:')
  for (const item of result.largestFiles) console.log(`  ${item.path}: ${item.bytes} bytes`)
  for (const point of result.reparsePointSamples) console.log(`REPARSE_POINT_SKIPPED: ${point}`)
}
