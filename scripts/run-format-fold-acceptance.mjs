/**
 * R221–R236 — launcher for the Chinese-format + native outline-folding
 * acceptance. Creates an isolated RUN COPY, opens it in the real test vault,
 * waits for the in-editor report, and verifies:
 *   - the original fixture is unchanged
 *   - the persisted settings are restored (no document override leak)
 *   - the loaded build equals the deployed build
 *
 * Usage:
 *   node scripts/run-format-fold-acceptance.mjs --label=format-fold
 */
import * as fs from 'node:fs/promises'
import * as crypto from 'node:crypto'
import * as path from 'node:path'
import * as child_process from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openTestVault, resolveTyporaExe, typoraEnv } from './open-test-vault.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VAULT = path.join(ROOT, 'test', 'vault')
const ACCEPTANCE_DIR = path.join(VAULT, 'runtime', 'acceptance')
const TEMPLATE = path.join(ACCEPTANCE_DIR, 'NativeFold-Format-Run.template.md')
const DOCUMENT = path.join(ACCEPTANCE_DIR, 'NativeFold-Format-Run.md')
const REQUEST = path.join(ACCEPTANCE_DIR, 'format-fold-request.json')
const REPORT = path.join(ACCEPTANCE_DIR, 'format-fold-last-run.json')
const SETTINGS = path.join(VAULT, '.typora', 'data', 'ranzhi.inkchapter.json')
const RUNTIME_LOAD = path.join(VAULT, '.typora', 'inkchapter-runtime-load.json')
const EVIDENCE = path.join(ROOT, 'docs', 'audit', 'evidence', 'R181-R236')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function argValue(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

async function hashFile(file) {
  try {
    return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex').toUpperCase()
  } catch { return null }
}

function settingsFingerprint(raw, docRel) {
  if (!raw || typeof raw !== 'object') return null
  const copy = JSON.parse(JSON.stringify(raw))
  delete copy?.settings?.numberingPersistence?.ownership
  delete copy?.settings?.objectNumberingPersistence?.ownership
  const scopes = copy?.settings?.headingNumberingScopes
  if (scopes?.documentOverrides) delete scopes.documentOverrides[docRel]
  return JSON.stringify(copy)
}

/**
 * R262/R271 — isolated test baseline: rendering-only + manual timing, and no
 * ledger/override left by earlier acceptance runs. The original settings file
 * is restored after the probe so the vault keeps the user's/test baseline.
 */
async function applyTestBaseline(settingsPath) {
  const raw = await fs.readFile(settingsPath, 'utf8')
  const json = JSON.parse(raw)
  const persistence = json?.settings?.numberingPersistence
  if (persistence?.global) {
    persistence.global.storageMode = 'render'
    persistence.global.syncTiming = 'manual'
  }
  const isTest = key => String(key).startsWith('runtime/acceptance/')
  for (const key of ['numberingPersistence', 'objectNumberingPersistence']) {
    const block = json?.settings?.[key]
    if (!block) continue
    if (block.ownership) {
      for (const docKey of Object.keys(block.ownership)) if (isTest(docKey)) delete block.ownership[docKey]
    }
    if (block.documentOverrides) {
      for (const docKey of Object.keys(block.documentOverrides)) if (isTest(docKey)) delete block.documentOverrides[docKey]
    }
  }
  const scopes = json?.settings?.headingNumberingScopes
  if (scopes?.documentOverrides) {
    for (const docKey of Object.keys(scopes.documentOverrides)) if (isTest(docKey)) delete scopes.documentOverrides[docKey]
  }
  await fs.writeFile(settingsPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8')
  return raw
}

async function main() {
  const vault = VAULT.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!vault.endsWith('/test/vault')) {
    console.error('[format-fold] REFUSED: not the repository test vault.')
    return 1
  }
  const label = argValue('label', 'format-fold')
  const timeoutMs = Number(argValue('timeout', '120')) * 1000
  const token = `format-fold-${Date.now()}`

  await fs.mkdir(ACCEPTANCE_DIR, { recursive: true })
  if (!(await fs.stat(TEMPLATE).catch(() => null))) {
    await fs.writeFile(TEMPLATE, '# 中文格式与原生折叠验收\n\n## 占位标题\n\n正文。\n', 'utf8')
  }
  await fs.copyFile(TEMPLATE, DOCUMENT)

  const settingsOriginal = await applyTestBaseline(SETTINGS).catch(() => null)
  const settingsBefore = await readJson(SETTINGS)
  const fixtureBefore = await hashFile(TEMPLATE)
  const projectMain = await hashFile(path.join(ROOT, 'dist', 'main.js'))

  const documentKey = path.relative(VAULT, DOCUMENT).replace(/\\/g, '/')
  await fs.writeFile(REQUEST, `${JSON.stringify({
    token,
    label,
    requestedAt: new Date().toISOString(),
    document: documentKey,
    readOnly: false,
  }, null, 2)}\n`, 'utf8')
  await fs.rm(REPORT, { force: true })

  console.log(`[format-fold] token: ${token}`)
  const loaded = await openTestVault({ vaultDir: VAULT, docPath: DOCUMENT, timeoutMs: 60000 })
  console.log(`[format-fold] plugin loaded from vault: ${loaded}`)
  // R237 — Typora is single-instance: when another tab/window is already
  // active, the acceptance runner's `activeFile` binding never matches the
  // fixture, so it silently never starts. Re-open the target document once to
  // activate its tab (same proven step as the numbering acceptance launcher).
  await sleep(4000)
  try {
    const exe = await resolveTyporaExe()
    child_process.spawn(exe, [DOCUMENT], { detached: true, stdio: 'ignore', env: typoraEnv() }).unref()
    console.log('[format-fold] target document re-opened for tab activation')
  } catch { /* activation is best-effort; polling still applies */ }

  const deadline = Date.now() + timeoutMs
  let report = null
  while (Date.now() < deadline) {
    await sleep(1500)
    const candidate = await readJson(REPORT)
    if (candidate && candidate.requestToken === token) { report = candidate; break }
  }

  await fs.copyFile(TEMPLATE, DOCUMENT)
  // Let the runner's finally (restore inherit → reload → restore again) settle.
  await sleep(2500)

  const settingsAfter = await readJson(SETTINGS)
  if (settingsOriginal != null) {
    await fs.writeFile(SETTINGS, settingsOriginal, 'utf8').catch(() => {})
  }
  const fixtureAfter = await hashFile(TEMPLATE)
  const runtimeLoad = await readJson(RUNTIME_LOAD)
  const installedMain = await hashFile(path.join(VAULT, '.typora', 'plugins', 'dist', 'main.js'))

  const settingsUnchanged = settingsFingerprint(settingsBefore, documentKey)
    === settingsFingerprint(settingsAfter, documentKey)
  const formatOverrideLeaked = settingsAfter?.settings?.headingNumberingScopes?.documentOverrides?.[documentKey] != null
  const fixtureUnchanged = fixtureBefore != null && fixtureBefore === fixtureAfter
  const buildMatch = projectMain != null && projectMain === installedMain
    && installedMain === runtimeLoad?.mainJsSha256
  const executed = report != null
  const verdict = executed && report.verdict === 'PASS' && settingsUnchanged && !formatOverrideLeaked
    && fixtureUnchanged && buildMatch
    ? 'PASS'
    : 'FAIL'

  const gate = {
    schema: 'inkchapter.format-fold-gate/v1',
    label,
    token,
    finishedAt: new Date().toISOString(),
    verdict,
    executed,
    build: { projectMain, installedMain, loadedMain: runtimeLoad?.mainJsSha256 ?? null, buildMatch },
    settings: {
      unchanged: settingsUnchanged,
      TEST_SETTINGS_LEAK_COUNT: settingsUnchanged ? 0 : 1,
      FORMAT_OVERRIDE_LEAK_COUNT: formatOverrideLeaked ? 1 : 0,
    },
    fixture: { unchanged: fixtureUnchanged, ORIGINAL_FIXTURE_MUTATION_COUNT: fixtureUnchanged ? 0 : 1 },
    report: report == null ? null : {
      verdict: report.verdict,
      documentPath: report.documentPath,
      documentKey: report.documentKey,
      steps: report.steps,
      failures: report.failures,
    },
  }

  const outDir = path.join(EVIDENCE, label)
  await fs.mkdir(outDir, { recursive: true })
  await fs.writeFile(path.join(outDir, 'format-fold-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await fs.writeFile(path.join(outDir, 'format-fold-gate.json'), `${JSON.stringify(gate, null, 2)}\n`, 'utf8')
  if (report?.steps) {
    const formatSteps = report.steps.filter(step => step.id.startsWith('chinese'))
    const foldSteps = report.steps.filter(step => step.id.startsWith('native-outline'))
    await fs.writeFile(path.join(EVIDENCE, 'format-decisions', 'format-steps.json'), `${JSON.stringify(formatSteps, null, 2)}\n`, 'utf8').catch(() => {})
    await fs.writeFile(path.join(EVIDENCE, 'outline-folding', 'fold-steps.json'), `${JSON.stringify(foldSteps, null, 2)}\n`, 'utf8').catch(() => {})
  }

  console.log('[format-fold] GATE')
  console.log(JSON.stringify(gate, null, 2))
  return verdict === 'PASS' ? 0 : 1
}

main()
  .then((code) => { process.exitCode = code })
  .catch((error) => {
    console.error('[format-fold] launcher error:', error)
    process.exitCode = 1
  })
