/**
 * R137/R139/R153 — REAL user-runtime acceptance launcher (read-only).
 *
 * It does NOT change any plugin setting and does NOT modify the source fixture.
 * By default it creates a RUN COPY of the error document. `--doc=<vault-relative>`
 * observes an ORIGINAL document directly (no copy), which is required for the
 * cross-document comparison matrix (comprehensive / R105 normal / R105 error).
 *
 * Usage:
 *   node scripts/run-user-runtime-acceptance.mjs --label=before
 *   node scripts/run-user-runtime-acceptance.mjs --label=after
 *   node scripts/run-user-runtime-acceptance.mjs --label=doc-error --doc=runtime/acceptance/R105-status-error.md --mode=error
 *   node scripts/run-user-runtime-acceptance.mjs --label=doc-normal --doc=runtime/acceptance/R105-status-normal.md --mode=clean
 *   node scripts/run-user-runtime-acceptance.mjs --label=doc-comprehensive --doc=fixtures/portability/18-comprehensive.md --mode=clean
 */
import * as fs from 'node:fs/promises'
import * as crypto from 'node:crypto'
import * as path from 'node:path'
import * as child_process from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openTestVault, resolveTyporaExe, isTyporaRunning } from './open-test-vault.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VAULT = path.join(ROOT, 'test', 'vault')
const ACCEPTANCE_DIR = path.join(VAULT, 'runtime', 'acceptance')
const FIXTURE = path.join(ACCEPTANCE_DIR, 'R105-status-error.md')
const RUN_COPY = path.join(ACCEPTANCE_DIR, 'R105-status-error.user-runtime.md')
const RUN_COPY_IN_VAULT = 'runtime/acceptance/R105-status-error.user-runtime.md'
const REQUEST = path.join(ACCEPTANCE_DIR, 'user-runtime-request.json')
const REPORT = path.join(ACCEPTANCE_DIR, 'user-runtime-last-run.json')
const GATE = path.join(ACCEPTANCE_DIR, 'user-runtime-gate.json')
const SETTINGS = path.join(VAULT, '.typora', 'data', 'ranzhi.inkchapter.json')
const RUNTIME_LOAD = path.join(VAULT, '.typora', 'inkchapter-runtime-load.json')
const EVIDENCE_ROOT = process.env.INKCHAPTER_EVIDENCE_ROOT
  ? path.resolve(ROOT, process.env.INKCHAPTER_EVIDENCE_ROOT)
  : path.join(ROOT, 'docs', 'audit', 'evidence', 'R127-R138')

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

function settingsFingerprint(raw, omitRelative) {
  if (!raw || typeof raw !== 'object') return null
  const copy = JSON.parse(JSON.stringify(raw))
  const persistence = copy?.settings?.numberingPersistence
  if (omitRelative && persistence && typeof persistence === 'object') {
    delete persistence.ownership?.[omitRelative]
    delete persistence.documentOverrides?.[omitRelative]
  }
  return crypto.createHash('sha256').update(JSON.stringify(copy)).digest('hex').toUpperCase()
}

async function main() {
  const vault = VAULT.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!vault.endsWith('/test/vault')) {
    console.error('[user-runtime] REFUSED: not the repository test vault.')
    return 1
  }
  const label = argValue('label', 'before')
  const originalRelative = argValue('doc', '').replace(/\\/g, '/').replace(/^\/+/, '')
  const useOriginal = originalRelative !== ''
  const defaultMode = useOriginal && originalRelative.includes('status-error') ? 'error' : (useOriginal ? 'clean' : 'error')
  const mode = argValue('mode', defaultMode) === 'clean' ? 'clean' : 'error'
  const targetRelative = useOriginal ? originalRelative : RUN_COPY_IN_VAULT
  const targetPath = path.join(VAULT, targetRelative)
  const fixturePath = useOriginal ? targetPath : FIXTURE
  // The run copy is a TEST artifact; its own settings override must not count as
  // a leak. An ORIGINAL document is fingerprinted untouched (real user state).
  const omitRelative = useOriginal ? '' : RUN_COPY_IN_VAULT
  const timeoutMs = Number(argValue('timeout', '90')) * 1000
  const token = `user-runtime-${label}-${Date.now()}`

  if (useOriginal) {
    try {
      await fs.access(targetPath)
    } catch {
      console.error(`[user-runtime] REFUSED: document not found: ${targetRelative}`)
      return 1
    }
  }

  const settingsBefore = await readJson(SETTINGS)
  const settingsHashBefore = await hashFile(SETTINGS)
  const fingerprintBefore = settingsFingerprint(settingsBefore, omitRelative)
  const fixtureHashBefore = await hashFile(fixturePath)
  const projectMainJs = await hashFile(path.join(ROOT, 'dist', 'main.js'))
  const projectStyle = await hashFile(path.join(ROOT, 'dist', 'style.css'))

  await fs.mkdir(ACCEPTANCE_DIR, { recursive: true })
  // RUN COPY (default) — the protected fixture is never opened for observation.
  // `--doc=` observes the ORIGINAL in place, still strictly read-only.
  if (!useOriginal) await fs.copyFile(FIXTURE, RUN_COPY)
  await fs.writeFile(REQUEST, `${JSON.stringify({
    token,
    label,
    requestedAt: new Date().toISOString(),
    document: targetRelative,
    mode,
    readOnly: true,
  }, null, 2)}\n`, 'utf8')
  await fs.rm(REPORT, { force: true })

  console.log(`[user-runtime] label: ${label}`)
  console.log(`[user-runtime] document: ${targetRelative} (${useOriginal ? 'original' : 'run-copy'}) mode: ${mode}`)
  console.log(`[user-runtime] token: ${token}`)
  // R262/R264 — start from ONE isolated window. Reusing a restored/extra window
  // can bind the probe to another document's editor mirror (document/markdown
  // cross-talk), which silently invalidates the snapshot.
  if (isTyporaRunning()) {
    console.log('[user-runtime] closing Typora for an isolated probe window...')
    try { child_process.execSync('taskkill /IM Typora.exe /F', { stdio: 'ignore' }) } catch { /* already gone */ }
    await sleep(2500)
  }
  const loaded = await openTestVault({ vaultDir: VAULT, docPath: targetPath })
  console.log(`[user-runtime] plugin loaded from vault: ${loaded}`)

  const deadline = Date.now() + timeoutMs
  const reopenAfterMs = Number(argValue('reopen', '25')) * 1000
  let reopened = false
  let report = null
  while (Date.now() < deadline) {
    await sleep(1200)
    const candidate = await readJson(REPORT)
    if (candidate && candidate.requestToken === token) { report = candidate; break }
    // A running Typora can restore another tab and swallow the first open. Re-open
    // the SAME target once so the probe always observes the requested document.
    if (!reopened && Date.now() - (deadline - timeoutMs) > reopenAfterMs) {
      reopened = true
      const exe = await resolveTyporaExe()
      child_process.spawn(exe, [targetPath], { detached: true, stdio: 'ignore' }).unref()
      console.log(`[user-runtime] no report yet — re-opened ${targetRelative}`)
    }
  }

  const runtimeLoad = await readJson(RUNTIME_LOAD)
  const settingsAfter = await readJson(SETTINGS)
  const settingsHashAfter = await hashFile(SETTINGS)
  const fingerprintAfter = settingsFingerprint(settingsAfter, omitRelative)
  const fixtureHashAfter = await hashFile(fixturePath)
  const installedMainJs = await hashFile(path.join(VAULT, '.typora', 'plugins', 'dist', 'main.js'))

  const buildMatch = projectMainJs != null && projectMainJs === installedMainJs
    && installedMainJs === runtimeLoad?.mainJsSha256
  const settingsUnchanged = fingerprintBefore === fingerprintAfter
  const fixtureUnchanged = fixtureHashBefore != null && fixtureHashBefore === fixtureHashAfter
  const executed = report != null
  const verdict = executed && report.verdict === 'PASS' && buildMatch && settingsUnchanged && fixtureUnchanged
    ? 'PASS'
    : 'FAIL'

  const gate = {
    schema: 'inkchapter.user-runtime-gate/v1',
    label,
    token,
    finishedAt: new Date().toISOString(),
    executed,
    verdict,
    probe: {
      document: targetRelative,
      original: useOriginal,
      mode,
      reportDocument: report?.document ?? null,
      reportMode: report?.mode ?? null,
    },
    build: {
      projectMainJs,
      projectStyle,
      installedMainJs,
      loadedMainJs: runtimeLoad?.mainJsSha256 ?? null,
      loadedAt: runtimeLoad?.loadedAt ?? null,
      buildMatch,
      FINAL_RUNTIME_BUILD_MISMATCH_COUNT: buildMatch ? 0 : 1,
    },
    settings: {
      hashBefore: settingsHashBefore,
      hashAfter: settingsHashAfter,
      fingerprintBefore,
      fingerprintAfter,
      unchanged: settingsUnchanged,
      TEST_SETTINGS_LEAK_COUNT: settingsUnchanged ? 0 : 1,
    },
    fixture: {
      hashBefore: fixtureHashBefore,
      hashAfter: fixtureHashAfter,
      unchanged: fixtureUnchanged,
      ORIGINAL_FIXTURE_MUTATION_COUNT: fixtureUnchanged ? 0 : 1,
    },
    report: report == null ? null : {
      verdict: report.verdict,
      gates: report.gates,
      failures: (report.assertions ?? []).filter(a => !a.ok),
      headings: report.headings,
      settings: report.settings,
      diagnostics: report.diagnostics,
      status: report.status,
      notes: report.notes,
    },
  }

  const outDir = path.join(EVIDENCE_ROOT, label)
  await fs.mkdir(outDir, { recursive: true })
  await fs.writeFile(path.join(outDir, 'user-runtime-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await fs.writeFile(path.join(outDir, 'user-runtime-gate.json'), `${JSON.stringify(gate, null, 2)}\n`, 'utf8')
  await fs.writeFile(GATE, `${JSON.stringify(gate, null, 2)}\n`, 'utf8')
  if (report?.markdown) await fs.writeFile(path.join(outDir, 'editor-markdown.md'), String(report.markdown), 'utf8')

  console.log('[user-runtime] GATE')
  console.log(JSON.stringify(gate, null, 2))
  return verdict === 'PASS' ? 0 : 1
}

main()
  .then((code) => { process.exitCode = code })
  .catch((error) => {
    console.error('[user-runtime] launcher error:', error)
    process.exitCode = 1
  })
