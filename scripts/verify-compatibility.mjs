/**
 * Real-host compatibility verification for InkChapter.
 *
 * Three suites, each producing its own machine-readable report:
 *   --suite=export      PDF / DOCX / PNG / HTML real export checks
 *   --suite=no-plugin   isolated host profile WITHOUT InkChapter
 *   --suite=ime         real Chinese IME interaction (pinyin composition)
 *
 * Design rules:
 *   - never touch the user's real documents or profile;
 *   - export uses the real host dialog. The script watches the output folder for
 *     a short window; if nothing is produced it reports BLOCKED (never PASS);
 *   - no-plugin uses an isolated Electron profile (`--user-data-dir`). If the
 *     host ignores it, the suite reports BLOCKED instead of pretending;
 *   - IME records the FINAL text only. Intermediate composition frames cannot be
 *     observed from outside the host, so the suite is PARTIAL by design.
 *
 * Usage:
 *   node scripts/verify-compatibility.mjs --suite=export
 *   node scripts/verify-compatibility.mjs --suite=no-plugin
 *   node scripts/verify-compatibility.mjs --suite=ime
 *   node scripts/verify-compatibility.mjs --suite=all --dry-run
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolveTyporaExe } from './open-test-vault.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'artifacts', 'verify-compatibility')
const EXE = '<TYPORA_HOME>\\Typora.exe'
const sleep = ms => new Promise(r => setTimeout(r, ms))

const ICON_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function args() {
  const list = process.argv.slice(2)
  const value = name => {
    const hit = list.find(a => a.startsWith(`--${name}=`))
    return hit ? hit.slice(name.length + 3) : ''
  }
  return {
    suite: value('suite') || 'all',
    dryRun: list.includes('--dry-run'),
    waitSeconds: Number(value('wait') || 120),
  }
}

function sanitize(title) {
  return String(title).replace(/[<>:"/\\|?*]/g, '_')
}

function activate(title) {
  const ps = `$ws = New-Object -ComObject WScript.Shell; $ws.AppActivate('${title}') | Out-Null`
  spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
}

function sendKeys(keys) {
  const ps = `$ws = New-Object -ComObject WScript.Shell; $ws.SendKeys('${keys.replace(/'/g, "''")}')`
  spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
}

function requireIsolatedHost() {
  const probe = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Typora.exe', '/NH'], { encoding: 'utf8', windowsHide: true })
  if (probe.status !== 0 || !probe.stdout?.trim() || /Typora\.exe/i.test(probe.stdout)) {
    throw new Error('BLOCKED: cannot confirm an isolated desktop without existing Typora windows')
  }
}

function launch(filePath, extra = []) {
  spawn(EXE, [...extra, filePath], { detached: true, stdio: 'ignore' }).unref()
}

function writeReport(suite, report) {
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, `${suite}-report.json`)
  fs.writeFileSync(file, JSON.stringify({ suite, generatedAt: new Date().toISOString(), ...report }, null, 2), 'utf8')
  console.log(`[verify] report: ${file}`)
  return file
}

function sha(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase() } catch { return 'MISSING' }
}

function buildFixture(dir, name, markdown) {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, markdown, 'utf8')
  return file
}

/* ───────────────────────────── export ───────────────────────────── */

function exportFixtureMarkdown() {
  return [
    '# 导出验收',
    '',
    '[TOC]',
    '',
    '## 第一章 研究背景',
    '',
    '行内公式 $a+b=c$，用于检查行内公式是否正常渲染。',
    '',
    '$$\nE = mc^2\n$$',
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '![图1](icon.png)',
    '',
    '```ts',
    'const answer = 42',
    '```',
    '',
    '## 第二章 数据说明',
    '',
    '正文段落。',
    '',
  ].join('\n')
}

async function suiteExport(opts) {
  fs.mkdirSync(OUT, { recursive: true })
  const dir = fs.mkdtempSync(path.join(OUT, 'export-'))
  const outDir = path.join(dir, 'out')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'icon.png'), ICON_PNG)
  const doc = buildFixture(dir, 'Export-Fixture.md', exportFixtureMarkdown())

  if (opts.dryRun) {
    console.log('[export] dry-run fixture:', doc)
    return { status: 'DRY_RUN', fixture: doc, outDir }
  }

  requireIsolatedHost()
  launch(doc)
  await sleep(16000)
  activate('Export-Fixture.md - Typora')
  await sleep(600)
  sendKeys('^s')
  await sleep(4000)

  const persisted = fs.readFileSync(doc, 'utf8')
  // Chapter-style source numbers are ALSO valid source numbering (adaptive
  // takeover keeps `## 第一章`), so accept either form instead of demanding `1.`.
  const numberingOk = /##\s+(1\.\s+)?第一章/.test(persisted) && /##\s+(2\.\s+)?第二章/.test(persisted)

  console.log('[export] === 请在 Typora 中完成导出（本轮脚本等待文件出现）===')
  console.log('[export] 文件 → 导出 → PDF / DOCX / PNG / HTML，保存到：')
  console.log(`[export]   ${outDir}`)
  console.log(`[export] 等待 ${opts.waitSeconds} 秒；不操作则记为 BLOCKED。`)

  const deadline = Date.now() + opts.waitSeconds * 1000
  let files = []
  while (Date.now() < deadline) {
    files = fs.readdirSync(outDir).filter(name => /\.(pdf|docx|png|html?)$/i.test(name))
    if (files.length >= 4) break
    await sleep(2000)
  }

  const results = []
  const has = ext => files.find(name => name.toLowerCase().endsWith(ext))
  const inspect = (kind, file) => {
    if (!file) return { kind, status: 'MISSING', file: null }
    const full = path.join(outDir, file)
    const size = fs.statSync(full).size
    if (kind === 'html') {
      const text = fs.readFileSync(full, 'utf8')
      return {
        kind,
        status: size > 500
          && text.includes('第一章')
          && /1\.\s*第一章/.test(text)
          && !/inkchapter-doc-status|inkchapter-badge|inkchapter-status/i.test(text)
          ? 'PASS' : 'FAIL',
        file,
        sizeBytes: size,
        checks: {
          headingText: text.includes('第一章'),
          headingNumber: /1\.\s*第一章/.test(text),
          noPluginUi: !/inkchapter-doc-status|inkchapter-badge|inkchapter-status/i.test(text),
          hasToc: /toc|目录/i.test(text),
        },
      }
    }
    if (kind === 'pdf') {
      const head = fs.readFileSync(full).subarray(0, 8).toString('latin1')
      const buffer = fs.readFileSync(full)
      const pages = buffer.toString('latin1').match(/\/Type\s*\/Page[^s]/g)?.length ?? 0
      return { kind, status: head.startsWith('%PDF-') && pages > 0 ? 'PASS' : 'FAIL', file, sizeBytes: size, pages }
    }
    if (kind === 'png') {
      const buffer = fs.readFileSync(full)
      const ok = buffer.subarray(1, 4).toString('latin1') === 'PNG'
      const width = ok ? buffer.readUInt32BE(16) : 0
      const height = ok ? buffer.readUInt32BE(20) : 0
      return { kind, status: ok && width > 0 && size > 1000 ? 'PASS' : 'FAIL', file, sizeBytes: size, width, height }
    }
    if (kind === 'docx') {
      const buffer = fs.readFileSync(full)
      const ok = buffer[0] === 0x50 && buffer[1] === 0x4b
      const hasDocumentXml = buffer.includes(Buffer.from('word/document.xml'))
      return { kind, status: ok && hasDocumentXml ? 'PASS' : 'FAIL', file, sizeBytes: size, hasDocumentXml }
    }
    return { kind, status: 'FAIL', file, sizeBytes: size }
  }

  results.push(inspect('html', has('.html') || has('.htm')))
  results.push(inspect('pdf', has('.pdf')))
  results.push(inspect('png', has('.png') && has('.png') !== 'icon.png' ? has('.png') : null))
  results.push(inspect('docx', has('.docx')))

  const produced = results.filter(r => r.status !== 'MISSING').length
  const verdict = produced === 0
    ? 'BLOCKED'
    : (results.every(r => r.status === 'PASS') ? 'PASS' : 'PARTIAL')
  return { verdict, numberingPersistedBeforeExport: numberingOk, results }
}

/* ─────────────────────────── no-plugin ─────────────────────────── */

async function suiteNoPlugin(opts) {
  fs.mkdirSync(OUT, { recursive: true })
  const dir = fs.mkdtempSync(path.join(OUT, 'no-plugin-'))
  const profile = path.join(dir, 'profile')
  fs.mkdirSync(profile, { recursive: true })
  const doc = buildFixture(dir, 'NoPlugin.md', '# 无插件验收\n\n## 1. 仅源码编号\n\n原始正文。\n')
  fs.writeFileSync(path.join(dir, 'icon.png'), ICON_PNG)

  if (opts.dryRun) {
    console.log('[no-plugin] dry-run fixture:', doc, 'profile:', profile)
    return { status: 'DRY_RUN', fixture: doc, profile }
  }

  const before = fs.readFileSync(doc, 'utf8')
  requireIsolatedHost()
  launch(doc, [`--user-data-dir=${profile}`])
  await sleep(16000)
  activate('NoPlugin.md - Typora')
  await sleep(800)
  sendKeys('^{END}')
  await sleep(400)
  // Digits on purpose: this suite verifies host editing WITHOUT the plugin and
  // must not depend on the active IME (Chinese IMEs commit digits directly).
  sendKeys('{ENTER}{ENTER}12345')
  await sleep(1500)
  sendKeys('^s')
  await sleep(4000)

  const after = fs.readFileSync(doc, 'utf8')
  const isolated = fs.existsSync(path.join(profile, 'Typora'))
    || fs.existsSync(path.join(profile, 'Default'))
    || fs.existsSync(path.join(profile, 'Preferences'))
  const pluginReceipt = [
    path.join(profile, 'inkchapter-runtime-load.json'),
    path.join(profile, 'Typora', 'inkchapter-runtime-load.json'),
  ].some(p => fs.existsSync(p))

  const numberingKept = /^##\s+1\.\s+仅源码编号\s*$/m.test(after)
  const bodyEdited = after.includes('12345')
  const noSecondNumber = !/^##\s+1\.\s+1\./m.test(after)

  let verdict = 'FAIL'
  if (!isolated) verdict = 'BLOCKED'
  else if (pluginReceipt) verdict = 'BLOCKED'
  else if (numberingKept && bodyEdited && noSecondNumber) verdict = 'PASS'

  return {
    verdict,
    fixture: doc,
    profile,
    isolatedProfileCreated: isolated,
    pluginReceiptFoundInProfile: pluginReceipt,
    checks: { numberingKept, bodyEdited, noSecondNumber },
    before,
    after,
  }
}

/* ────────────────────────────── IME ───────────────────────────── */

async function suiteIme(opts) {
  fs.mkdirSync(OUT, { recursive: true })
  const dir = fs.mkdtempSync(path.join(OUT, 'ime-'))
  const doc = buildFixture(dir, 'IME.md', '# 中文输入验收\n\n## 测试标题\n\n正文。\n')

  if (opts.dryRun) {
    console.log('[ime] dry-run fixture:', doc)
    return { status: 'DRY_RUN', fixture: doc }
  }

  requireIsolatedHost()
  launch(doc)
  await sleep(16000)
  activate('IME.md - Typora')
  await sleep(800)
  // caret → end of the H2 title line: Ctrl+Home, Down, End
  sendKeys('^{HOME}')
  await sleep(300)
  sendKeys('{DOWN}')
  await sleep(300)
  sendKeys('{END}')
  await sleep(300)
  // Pinyin composition (real IME path): type pinyin, then Space to commit a candidate.
  sendKeys('shurufa')
  await sleep(1200)
  sendKeys(' ')
  await sleep(1200)
  sendKeys('^s')
  await sleep(4000)

  const after = fs.readFileSync(doc, 'utf8')
  const headingLines = after.split(/\r?\n/).filter(line => line.startsWith('## '))
  const numberedExactlyOnce = headingLines.length === 1 && /^##\s+1\.\s+/.test(headingLines[0])
  const noDoubleNumber = !/^##\s+1\.\s+1\./.test(headingLines[0] ?? '')
  const imeTextCommitted = /[\u4e00-\u9fa5]/.test((headingLines[0] ?? '').replace('1.', '').replace('测试标题', ''))
  const rawPinyinKept = (headingLines[0] ?? '').includes('shurufa')

  return {
    verdict: numberedExactlyOnce && noDoubleNumber ? (imeTextCommitted ? 'PASS' : 'PARTIAL') : 'FAIL',
    fixture: doc,
    headingLine: headingLines[0] ?? null,
    checks: { numberedExactlyOnce, noDoubleNumber, imeTextCommitted, rawPinyinKept },
    note: 'Intermediate composition frames cannot be observed from outside the host; PARTIAL means the final text did not commit Chinese but numbering stayed correct.',
    after,
  }
}

/* ────────────────────────────── main ───────────────────────────── */

async function main() {
  const opts = args()
  const all = {
    export: suiteExport,
    'no-plugin': suiteNoPlugin,
    ime: suiteIme,
  }
  const selected = opts.suite === 'all' ? Object.keys(all) : [opts.suite]
  const reports = {}
  for (const name of selected) {
    const run = all[name]
    if (!run) {
      console.error(`[verify] unknown suite: ${name}`)
      return 2
    }
    console.log(`[verify] === suite: ${name} ===`)
    try {
      reports[name] = await run(opts)
      writeReport(name, reports[name])
    } catch (error) {
      reports[name] = { verdict: 'BLOCKED', error: error instanceof Error ? error.message : String(error) }
      writeReport(name, reports[name])
    }
  }
  const summary = Object.fromEntries(Object.entries(reports).map(([k, v]) => [k, v.verdict ?? v.status]))
  console.log('[verify] summary:', JSON.stringify(summary))
  if (opts.dryRun) return 0
  return Object.values(summary).every(v => v === 'PASS') ? 0 : 2
}

process.exitCode = await main()
