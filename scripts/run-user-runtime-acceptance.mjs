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
import { fileURLToPath } from 'node:url'
import { openTestVault } from './open-test-vault.mjs'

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
  const targetPath = path.resolve(VAULT, targetRelative)
  if (!targetPath.startsWith(VAULT + path.sep) || !/^[a-zA-Z0-9_-]+$/.test(label)) throw Error('INVALID_PROBE_PATH')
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
  if (!useOriginal) {
    try { await fs.copyFile(FIXTURE, RUN_COPY, fs.constants.COPYFILE_EXCL) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    if (await hashFile(RUN_COPY) !== fixtureHashBefore) throw Error('Run copy contains changes; use a fresh fixture')
  }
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
  // Never close unrelated windows. The renderer must prove its own identity.
  const started = Date.now()
  const reuse = process.argv.includes('--reuse')
  if (!reuse) await openTestVault({ vaultDir: VAULT, docPath: targetPath })

  const deadline = Date.now() + timeoutMs
  let report = null
  while (Date.now() < deadline) {
    await sleep(1200)
    const candidate = await readJson(REPORT)
    if (candidate && candidate.requestToken === token) { report = candidate; break }
  }

  const renderer = report?.window?.rendererId
  const runtimeLoad = typeof renderer === 'string' && /^[a-zA-Z0-9-]+$/.test(renderer)
    ? await readJson(path.join(VAULT, '.typora', 'window-runtime', renderer + '.json')) : null
  const settingsAfter = await readJson(SETTINGS)
  const settingsHashAfter = await hashFile(SETTINGS)
  const fingerprintAfter = settingsFingerprint(settingsAfter, omitRelative)
  const fixtureHashAfter = await hashFile(fixturePath)
  const installedMainJs = await hashFile(path.join(VAULT, '.typora', 'plugins', 'dist', 'main.js'))

  const exactWindow = report?.window?.focused === true && report.window.editorInstanceId
    && path.resolve(report.documentPath ?? '').toLowerCase() === targetPath.toLowerCase()
    && renderer === runtimeLoad?.rendererId && runtimeLoad?.loadSource === 'vault'
    && Number.isFinite(Date.parse(runtimeLoad.loadedAt))
    && (!reuse ? Date.parse(runtimeLoad.loadedAt) >= started - 1000 : Date.parse(report.startedAt) >= started - 1000)
    && report?.headings?.length > 0
  const buildMatch = !!exactWindow && projectMainJs != null && projectMainJs === installedMainJs
    && installedMainJs === runtimeLoad?.mainJsSha256 && projectStyle === runtimeLoad.resources?.['style.css']
    && (await Promise.all(['upload-cli.cjs','manifest.json',...((await fs.readdir(path.join(ROOT,'dist','locales'), { recursive:true, withFileTypes:true }))
      .filter(item=>item.isFile()).map(item=>path.relative(path.join(ROOT,'dist'),path.join(item.parentPath,item.name)).split(path.sep).join('/')))]
      .map(async name=> (await hashFile(path.join(ROOT,'dist',name))) === runtimeLoad.resources?.[name]))).every(Boolean)
  const settingsUnchanged = fingerprintBefore != null && fingerprintBefore === fingerprintAfter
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
