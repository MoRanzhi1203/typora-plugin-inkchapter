/**
 * R139/R153 — CROSS-DOCUMENT acceptance orchestrator (read-only probes).
 *
 * WHY: a single fixture can pass while the SAME build behaves differently in
 * another directory, another document shape, or another historical document.
 * This launcher runs the REAL user-runtime probe (no settings writes, no source
 * edits) on several documents in the SAME build and compares the results:
 *
 *   - fixtures/portability/18-comprehensive.md  (comprehensive structure)
 *   - runtime/acceptance/R105-status-normal.md  (clean historical doc)
 *   - runtime/acceptance/R105-status-error.md   (ORIGINAL error doc, in place)
 *   - runtime/acceptance/R105-status-error.user-runtime.md (same content, different path)
 *
 * The original error document is opened DIRECTLY (never a copy), which is the
 * decisive R139 requirement. It must show the real diagnostic, not a hidden or
 * duplicate projection.
 *
 * Usage:
 *   node scripts/run-cross-document-acceptance.mjs
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as child_process from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isTyporaRunning } from './open-test-vault.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VAULT = path.join(ROOT, 'test', 'vault')
const RUNNER = path.join(ROOT, 'scripts', 'run-user-runtime-acceptance.mjs')
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'audit', 'evidence', 'R139-R154', 'document-comparison')
const EVIDENCE_RELATIVE = path.relative(ROOT, EVIDENCE_DIR).replace(/\\/g, '/')

const MATRIX = [
  { label: 'doc-comprehensive', doc: 'fixtures/portability/18-comprehensive.md', mode: 'clean' },
  { label: 'doc-normal', doc: 'runtime/acceptance/R105-status-normal.md', mode: 'clean' },
  { label: 'doc-error-original', doc: 'runtime/acceptance/R105-status-error.md', mode: 'error' },
  { label: 'doc-error-copy', doc: '', mode: 'error' },
]

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

function signature(report) {
  return {
    headings: report?.headings?.length ?? null,
    duplicates: (report?.headings ?? []).filter(h => h.duplicateVisible).length,
    numberingLines: report?.diagnostics?.numberingLines ?? null,
    statusCode: report?.status?.code ?? null,
    colorMatches: (report?.gates?.FINAL_USER_RUNTIME_COLOR_MISMATCH_COUNT ?? 1) === 0,
    fixAvailable: report?.diagnostics?.badHeadingFixAvailable ?? null,
    titles: report?.diagnostics?.titlesByCode ?? {},
  }
}

function sameSignature(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

async function main() {
  const vault = VAULT.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!vault.endsWith('/test/vault')) {
    console.error('[cross-document] REFUSED: not the repository test vault.')
    return 1
  }
  await fs.mkdir(EVIDENCE_DIR, { recursive: true })

  const probes = []
  for (const entry of MATRIX) {
    const args = [RUNNER, `--label=${entry.label}`, `--mode=${entry.mode}`, '--timeout=120']
    if (entry.doc !== '') args.push(`--doc=${entry.doc}`)
    // Every probe needs ONE window whose vault context (and thus the runner) is
    // really initialized. Reusing a running instance can open a second window
    // without it, which produces NO REPORT. Start from a clean app state.
    if (isTyporaRunning()) {
      console.log('[cross-document] closing Typora for an isolated probe window...')
      try { child_process.execSync('taskkill /IM Typora.exe /F', { stdio: 'ignore' }) } catch { /* already gone */ }
      await new Promise(resolve => setTimeout(resolve, 2500))
    }
    console.log(`[cross-document] probe ${entry.label} doc=${entry.doc || '(run-copy)'} mode=${entry.mode}`)
    const result = child_process.spawnSync(process.execPath, args, {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, INKCHAPTER_EVIDENCE_ROOT: EVIDENCE_RELATIVE },
    })
    const gate = await readJson(path.join(EVIDENCE_DIR, entry.label, 'user-runtime-gate.json'))
    const report = await readJson(path.join(EVIDENCE_DIR, entry.label, 'user-runtime-report.json'))
    probes.push({
      label: entry.label,
      requestedDocument: entry.doc || 'runtime/acceptance/R105-status-error.user-runtime.md',
      mode: entry.mode,
      exitCode: result.status,
      verdict: gate?.verdict ?? 'FAIL',
      signature: signature(report),
      reportDocument: report?.document ?? null,
      reportMode: report?.mode ?? null,
      failures: (report?.assertions ?? []).filter(a => !a.ok).map(a => `${a.id}: ${a.detail}`),
      gates: report?.gates ?? {},
    })
  }

  const byLabel = Object.fromEntries(probes.map(p => [p.label, p]))
  const errorOriginal = byLabel['doc-error-original']
  const errorCopy = byLabel['doc-error-copy']

  const cleanDocs = probes.filter(p => p.mode === 'clean')
  const crossDocumentNumberingErrors = cleanDocs.reduce((sum, probe) => {
    const lines = probe.signature.numberingLines?.length ?? 1
    const duplicates = probe.signature.duplicates ?? 1
    return sum + lines + duplicates
  }, 0)

  const gates = {
    // R153 §19.2/19.3 — cross-document consistency counters.
    CROSS_DOCUMENT_PROBE_COUNT: probes.length,
    CROSS_DOCUMENT_PROBE_FAILED_COUNT: probes.filter(p => p.exitCode !== 0 || p.verdict !== 'PASS').length,
    CROSS_DOCUMENT_CLEAN_NUMBERING_ERROR_COUNT: crossDocumentNumberingErrors,
    CROSS_DOCUMENT_SOURCE_NUMBER_DUPLICATE_COUNT: probes.reduce(
      (sum, p) => sum + (p.gates.SOURCE_NUMBER_DUPLICATE_PROJECTION_COUNT ?? 1), 0,
    ),
    CROSS_DOCUMENT_STATUS_COLOR_MISMATCH_COUNT: probes.reduce(
      (sum, p) => sum + (p.gates.FINAL_USER_RUNTIME_COLOR_MISMATCH_COUNT ?? 1), 0,
    ),
    // Same content, different path (original vs run copy): behaviour must match.
    SAME_CONTENT_DIFFERENT_PATH_BEHAVIOR_MISMATCH_COUNT:
      errorOriginal && errorCopy && sameSignature(errorOriginal.signature, errorCopy.signature) ? 0 : 1,
    // The decisive R139 gate: the ORIGINAL R105 error document itself.
    ORIGINAL_R105_ERROR_DOCUMENT_FAILURE_COUNT:
      errorOriginal != null
        && errorOriginal.exitCode === 0
        && errorOriginal.verdict === 'PASS'
        && errorOriginal.signature.duplicates === 0
        && (errorOriginal.signature.numberingLines?.length ?? 0) === 1
        ? 0 : 1,
  }
  const nonzero = Object.entries(gates).filter(([key, value]) =>
    key !== 'CROSS_DOCUMENT_PROBE_COUNT' && value !== 0,
  )
  const verdict = nonzero.length === 0 ? 'PASS' : 'FAIL'

  const gate = {
    schema: 'inkchapter.cross-document-gate/v1',
    finishedAt: new Date().toISOString(),
    evidenceDir: EVIDENCE_RELATIVE,
    verdict,
    gates,
    probes,
  }
  await fs.writeFile(
    path.join(EVIDENCE_DIR, 'cross-document-gate.json'),
    `${JSON.stringify(gate, null, 2)}\n`,
    'utf8',
  )

  console.log('[cross-document] GATE')
  console.log(JSON.stringify({ verdict, gates }, null, 2))
  return verdict === 'PASS' ? 0 : 1
}

main()
  .then((code) => { process.exitCode = code })
  .catch((error) => {
    console.error('[cross-document] launcher error:', error)
    process.exitCode = 1
  })
