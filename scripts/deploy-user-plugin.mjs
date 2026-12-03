/**
 * R265 — deploy the built plugin to the REAL user load path (read the runtime
 * receipt instead of guessing a fixed directory).
 *
 * Guarantees:
 *   - the four build identities are printed separately;
 *   - only the three production artifacts are replaced (manifest / locales /
 *     user settings / documents are never touched);
 *   - every replaced file is backed up first and can be restored with
 *     `--rollback=<backupDir>`;
 *   - the workspace-forbidden community-plugins source copy is refused.
 *
 * Usage:
 *   node scripts/deploy-user-plugin.mjs --dry-run
 *   node scripts/deploy-user-plugin.mjs
 *   node scripts/deploy-user-plugin.mjs --rollback=artifacts/deploy-backup-...
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.join(ROOT, 'dist')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const PRODUCTS = ['main.js', 'style.css', 'upload-cli.cjs']
const RECEIPTS = [
  path.join(os.homedir(), '.typora', 'community-plugins', 'inkchapter-runtime-load.json'),
  path.join(os.homedir(), 'AppData', 'Roaming', 'Typora', 'plugins', 'inkchapter-runtime-load.json'),
]
const FORBIDDEN_DIRS = [
  path.join(os.homedir(), '.typora', 'community-plugins'),
]

function sha256(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase()
  } catch {
    return 'MISSING'
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function isUnder(child, parent) {
  const a = path.resolve(child).toLowerCase()
  const b = path.resolve(parent).toLowerCase()
  return a === b || a.startsWith(b + path.sep)
}

/** Resolve the directory the running Typora actually loaded the plugin from. */
function resolveInstallDir() {
  for (const receipt of RECEIPTS) {
    const data = readJson(receipt)
    const mainJs = typeof data?.mainJsPath === 'string' ? data.mainJsPath : ''
    if (mainJs === '') continue
    const dir = path.dirname(mainJs)
    if (fs.existsSync(dir)) return { dir, source: `receipt:${receipt}` }
  }
  const fallback = path.join(os.homedir(), 'AppData', 'Roaming', 'Typora', 'plugins', 'plugins', 'ranzhi.inkchapter')
  return { dir: fallback, source: 'fallback:appdata' }
}

function argValue(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.slice(2).find(arg => arg.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

function main() {
  const dryRun = process.argv.includes('--dry-run')
  const rollback = argValue('rollback', '')
  const { dir: target, source } = resolveInstallDir()

  if (FORBIDDEN_DIRS.some(parent => isUnder(target, parent))) {
    console.error(`[deploy] REFUSED: ${target} is inside a workspace-forbidden directory.`)
    return 1
  }

  console.log('[deploy] install dir :', target)
  console.log('[deploy] resolved by :', source)

  if (rollback !== '') {
    const backupDir = path.resolve(ROOT, rollback)
    if (!fs.existsSync(backupDir)) {
      console.error('[deploy] rollback dir missing:', backupDir)
      return 1
    }
    for (const name of PRODUCTS) {
      const from = path.join(backupDir, `${name}.old`)
      if (!fs.existsSync(from)) {
        console.error('[deploy] rollback file missing:', from)
        return 1
      }
      fs.copyFileSync(from, path.join(target, name))
      console.log(`[deploy] restored ${name}`)
    }
    return 0
  }

  for (const name of PRODUCTS) {
    const src = path.join(DIST, name)
    if (!fs.existsSync(src)) {
      console.error('[deploy] missing build artifact:', src)
      return 1
    }
  }

  const projectMain = sha256(path.join(DIST, 'main.js'))
  const installedMain = sha256(path.join(target, 'main.js'))
  const loaded = readJson(RECEIPTS.find(f => fs.existsSync(f)) ?? '')
  const loadedMain = typeof loaded?.mainJsSha256 === 'string' ? loaded.mainJsSha256 : 'MISSING'

  console.log('[deploy] PROJECT_BUILD      =', projectMain)
  console.log('[deploy] USER_INSTALLED     =', installedMain)
  console.log('[deploy] USER_LOADED        =', loadedMain, `(loadSource=${loaded?.loadSource ?? 'n/a'})`)

  if (dryRun) {
    console.log('[deploy] dry-run: no file written')
    return 0
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDir = path.join(ARTIFACTS, `deploy-backup-${stamp}`)
  fs.mkdirSync(backupDir, { recursive: true })
  for (const name of PRODUCTS) {
    const current = path.join(target, name)
    if (fs.existsSync(current)) fs.copyFileSync(current, path.join(backupDir, `${name}.old`))
  }
  console.log('[deploy] backup         :', backupDir)

  for (const name of PRODUCTS) {
    fs.copyFileSync(path.join(DIST, name), path.join(target, name))
  }

  let ok = true
  for (const name of PRODUCTS) {
    const deployed = sha256(path.join(target, name))
    const expected = sha256(path.join(DIST, name))
    const match = deployed === expected
    if (!match) ok = false
    console.log(`[deploy] ${match ? 'OK  ' : 'FAIL'} ${name} ${deployed}`)
  }
  console.log(ok ? '[deploy] DONE (restart Typora to load the new build)' : '[deploy] FAILED')
  return ok ? 0 : 1
}

process.exitCode = main()
