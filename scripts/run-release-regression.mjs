/**
 * R125/R126 — release regression launcher.
 *
 * Steps:
 *   1. refuse to run outside `test/vault`;
 *   2. back up the test-vault settings + protected comprehensive fixture;
 *   3. create a RUN COPY and drop a fresh release-regression request token;
 *   4. open the run copy in Typora and wait for the plugin's own continuous
 *      report (it drives the REAL UI entries, never a second implementation);
 *   5. restore settings/fixture, then write the release gate summary.
 *
 * Usage:
 *   node scripts/run-release-regression.mjs
 *   node scripts/run-release-regression.mjs --timeout=240
 *   node scripts/run-release-regression.mjs --with-dedicated
 */
import * as fs from 'node:fs/promises'
import * as crypto from 'node:crypto'
import * as child_process from 'node:child_process'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openTestVault } from './open-test-vault.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VAULT = path.join(ROOT, 'test', 'vault')
const ACCEPTANCE_DIR = path.join(VAULT, 'runtime', 'acceptance')
const DOCUMENT = path.join(ACCEPTANCE_DIR, 'Release-Regression-Run.md')
const REQUEST = path.join(ACCEPTANCE_DIR, 'release-regression-request.json')
const REPORT = path.join(ACCEPTANCE_DIR, 'release-regression-last-run.json')
const GATE = path.join(ACCEPTANCE_DIR, 'release-regression-gate.json')
const SETTINGS = path.join(VAULT, '.typora', 'data', 'ranzhi.inkchapter.json')
const SETTINGS_BACKUP = path.join(VAULT, '.typora', 'data', 'ranzhi.inkchapter.pre-release.json')
const RUNTIME_LOAD = path.join(VAULT, '.typora', 'inkchapter-runtime-load.json')
const PROTECTED_FIXTURE = path.join(VAULT, 'fixtures', 'portability', '18-comprehensive.md')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function argValue(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

const hasFlag = (name) => process.argv.slice(2).includes(`--${name}`)

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

async function hashFile(file) {
  try {
    const data = await fs.readFile(file)
    return crypto.createHash('sha256').update(data).digest('hex').toUpperCase()
  } catch { return null }
}

/**
 * R114 — a stable fingerprint that ignores volatile bookkeeping the test
 * legitimately produces (ownership timestamps / the run document's own
 * ownership + override entries). Any OTHER settings change is a leak.
 */
function settingsFingerprint(raw) {
  if (!raw || typeof raw !== 'object') return null
  const copy = JSON.parse(JSON.stringify(raw))
  const persistence = copy?.settings?.numberingPersistence
  if (persistence && typeof persistence === 'object') {
    delete persistence.ownership?.['runtime/acceptance/Release-Regression-Run.md']
    delete persistence.documentOverrides?.['runtime/acceptance/Release-Regression-Run.md']
    delete persistence.ownership?.['runtime/acceptance/Numbering-R08-Runtime-Acceptance.md']
    delete persistence.documentOverrides?.['runtime/acceptance/Numbering-R08-Runtime-Acceptance.md']
  }
  return crypto.createHash('sha256').update(JSON.stringify(copy)).digest('hex').toUpperCase()
}

async function main() {
  const vault = VAULT.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!vault.endsWith('/test/vault')) {
    console.error('[release-regression] REFUSED: not the repository test vault.')
    return 1
  }

  const timeoutMs = Number(argValue('timeout', '300')) * 1000
  const token = `release-${Date.now()}`

  const settingsBeforeRaw = await readJson(SETTINGS)
  const settingsBeforeHash = await hashFile(SETTINGS)
  const fixtureBeforeHash = await hashFile(PROTECTED_FIXTURE)
  const projectBuildHash = await hashFile(path.join(ROOT, 'dist', 'main.js'))
  const installedHash = await hashFile(path.join(VAULT, '.typora', 'plugins', 'dist', 'main.js'))

  await fs.mkdir(ACCEPTANCE_DIR, { recursive: true })
  try { await fs.copyFile(SETTINGS, SETTINGS_BACKUP) } catch { /* first run */ }

  // The RUN COPY is created from the standard comprehensive fixture when it is
  // available; the runner replaces the content with its deterministic scenario
  // anyway, and restores this baseline afterwards.
  let seed = '# 墨章综合兼容性验收\n\n[TOC]\n\n## 1. 研究背景\n\n正文。\n'
  try { seed = await fs.readFile(PROTECTED_FIXTURE, 'utf8') } catch { /* seed stays */ }
  await fs.writeFile(DOCUMENT, seed, 'utf8')

  await fs.writeFile(REQUEST, `${JSON.stringify({
    token,
    requestedAt: new Date().toISOString(),
    document: path.basename(DOCUMENT),
    purpose: 'R125/R126 continuous cross-feature release regression',
  }, null, 2)}\n`, 'utf8')
  await fs.rm(REPORT, { force: true })

  console.log(`[release-regression] token:    ${token}`)
  console.log(`[release-regression] document: ${DOCUMENT}`)
  const loaded = await openTestVault({ vaultDir: VAULT, docPath: DOCUMENT })
  console.log(`[release-regression] plugin loaded from vault: ${loaded}`)
  // A re-focus of an already-open tab emits no `file:open`, and an early open can
  // land on an empty leaf. Open once more after the vault layout settled.
  await sleep(2500)
  const reopened = await openTestVault({ vaultDir: VAULT, docPath: DOCUMENT })
  console.log(`[release-regression] run copy re-opened: ${reopened}`)

  const deadline = Date.now() + timeoutMs
  let report = null
  while (Date.now() < deadline) {
    await sleep(1500)
    const candidate = await readJson(REPORT)
    if (candidate && candidate.requestToken === token) { report = candidate; break }
  }

  // ── restore the run copy baseline (the runner already restores in-memory) ──
  try {
    const current = await fs.readFile(DOCUMENT, 'utf8')
    if (current !== seed) await fs.writeFile(DOCUMENT, seed, 'utf8')
  } catch { /* best effort */ }

  // ── settings isolation evidence ────────────────────────────────────────────
  const settingsAfterRaw = await readJson(SETTINGS)
  const settingsAfterHash = await hashFile(SETTINGS)
  const fingerprintBefore = settingsFingerprint(settingsBeforeRaw)
  const fingerprintAfter = settingsFingerprint(settingsAfterRaw)
  let settingsLeak = fingerprintBefore !== fingerprintAfter
  let settingsRestoredFromBackup = false
  if (settingsLeak) {
    try {
      await fs.copyFile(SETTINGS_BACKUP, SETTINGS)
      settingsRestoredFromBackup = true
      settingsLeak = settingsFingerprint(await readJson(SETTINGS)) !== fingerprintBefore
    } catch { /* restore failed — keep the leak flag */ }
  }

  const fixtureAfterHash = await hashFile(PROTECTED_FIXTURE)
  const runtimeLoad = await readJson(RUNTIME_LOAD)
  const dedicated = []
  if (hasFlag('with-dedicated')) {
    const suites = [
      ['accept:numbering', 'run-numbering-acceptance.mjs'],
      ['accept:diagnostic-badges', 'run-diagnostic-badge-acceptance.mjs'],
      ['accept:object-numbering', 'run-object-numbering-acceptance.mjs'],
      ['accept:formula-numbering', 'run-formula-numbering-acceptance.mjs'],
      ['accept:blank', 'run-blank-line-acceptance.mjs'],
    ]
    for (const [name, script] of suites) {
      const code = child_process.spawnSync(process.execPath, [path.join(ROOT, 'scripts', script)], {
        cwd: ROOT,
        stdio: 'inherit',
        timeout: timeoutMs,
      }).status
      dedicated.push({ name, verdict: code === 0 ? 'PASS' : 'FAIL', exitCode: code })
    }
  }

  const continuousOk = report?.verdict === 'PASS'
  const isolationOk = !settingsLeak
    && fixtureBeforeHash != null && fixtureBeforeHash === fixtureAfterHash
  const dedicatedOk = dedicated.every(item => item.verdict === 'PASS')
  const verdict = continuousOk && isolationOk && dedicatedOk ? 'PASS' : 'FAIL'

  const gate = {
    schema: 'inkchapter.release-regression-gate/v1',
    token,
    finishedAt: new Date().toISOString(),
    verdict,
    continuous: {
      executed: report != null,
      verdict: report?.verdict ?? 'UNEXECUTED',
      failures: report?.failures ?? [],
      steps: (report?.steps ?? []).map(step => ({
        id: step.id,
        status: step.status,
        failed: (step.assertions ?? []).filter(a => !a.ok).map(a => `${a.id}: ${a.detail}`),
      })),
      settingsIsolation: report?.settingsIsolation ?? null,
    },
    dedicated,
    isolation: {
      settingsHashBefore: settingsBeforeHash,
      settingsHashAfter: settingsAfterHash,
      settingsFingerprintBefore: fingerprintBefore,
      settingsFingerprintAfterRestore: fingerprintAfter,
      settingsLeak,
      settingsRestoredFromBackup,
      protectedFixtureHashBefore: fixtureBeforeHash,
      protectedFixtureHashAfter: fixtureAfterHash,
      protectedFixtureUnchanged: fixtureBeforeHash != null && fixtureBeforeHash === fixtureAfterHash,
    },
    build: {
      projectMainJsSha256: projectBuildHash,
      installedMainJsSha256: installedHash,
      actualLoadedMainJsSha256: runtimeLoad?.mainJsSha256 ?? null,
      buildMatchesInstall: projectBuildHash != null && projectBuildHash === installedHash,
      installMatchesLoaded: installedHash != null && installedHash === runtimeLoad?.mainJsSha256,
    },
    gates: {
      RELEASE_CONTINUOUS_REGRESSION_FAILURES: continuousOk ? 0 : 1,
      TEST_SETTINGS_LEAK_COUNT: settingsLeak ? 1 : 0,
      ORIGINAL_FIXTURE_MUTATION_COUNT: fixtureBeforeHash === fixtureAfterHash ? 0 : 1,
      FINAL_RUNTIME_BUILD_MISMATCH_COUNT:
        projectBuildHash != null && projectBuildHash === installedHash && installedHash === runtimeLoad?.mainJsSha256 ? 0 : 1,
    },
  }
  await fs.writeFile(GATE, `${JSON.stringify(gate, null, 2)}\n`, 'utf8')
  console.log('[release-regression] GATE')
  console.log(JSON.stringify(gate, null, 2))
  return verdict === 'PASS' ? 0 : 1
}

main()
  .then((code) => { process.exitCode = code })
  .catch((error) => {
    console.error('[release-regression] launcher error:', error)
    process.exitCode = 1
  })
