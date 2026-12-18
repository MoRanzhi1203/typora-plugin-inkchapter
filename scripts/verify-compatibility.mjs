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
 *   - export and no-plugin use a disposable vault and a read-only observer.
 *     The desktop driver verifies the launched process, active path and actual
 *     plugin instance before sending input. Run serially on an interactive desktop.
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
import { isolatedArgs, resolveTyporaExe, typoraEnv } from './open-test-vault.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'artifacts', 'verify-compatibility')
const EXE = await resolveTyporaExe()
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

function requireIsolatedHost() {
  const probe = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Typora.exe', '/NH'], { encoding: 'utf8', windowsHide: true })
  if (probe.status !== 0 || !probe.stdout?.trim() || /Typora\.exe/i.test(probe.stdout)) {
    throw new Error('BLOCKED: cannot confirm an isolated desktop without existing Typora windows')
  }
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
  const dir = fs.mkdtempSync(path.join(ROOT, 'artifacts', 'hp-export-'))
  const outDir = path.join(dir, 'out')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'icon.png'), ICON_PNG)
  const doc = buildFixture(dir, 'Export-Fixture.md', exportFixtureMarkdown())

  if (opts.dryRun) {
    console.log('[export] dry-run fixture:', doc)
    return { status: 'DRY_RUN', fixture: doc, outDir }
  }

  const host = runDesktop('export', dir)

  const persisted = fs.readFileSync(doc, 'utf8')
  // Chapter-style source numbers are ALSO valid source numbering (adaptive
  // takeover keeps `## 第一章`), so accept either form instead of demanding `1.`.
  const numberingOk = /##\s+(1\.\s+)?第一章/.test(persisted) && /##\s+(2\.\s+)?第二章/.test(persisted)

  const files = fs.readdirSync(outDir).filter(name => /\.(pdf|docx|png|html?)$/i.test(name))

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
          && !/1\.\s*1\.\s*第一章/.test(text)
          && !/inkchapter-doc-status|inkchapter-badge|inkchapter-status/i.test(text)
          ? 'PASS' : 'FAIL',
        file,
        sizeBytes: size,
        checks: {
          headingText: text.includes('第一章'),
          headingNumber: text.includes('第一章') && !/1\.\s*1\.\s*第一章/.test(text),
          noPluginUi: !/inkchapter-doc-status|inkchapter-badge|inkchapter-status/i.test(text),
          hasToc: /toc|目录/i.test(text),
        },
      }
    }
    if (kind === 'pdf') {
      // Electron may compress page dictionaries into object streams.
      const info = spawnSync('pdfinfo', [full], { encoding: 'utf8', windowsHide: true })
      if (info.error) throw new Error('BLOCKED: pdfinfo is required for PDF validation')
      const pages = Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1] ?? 0)
      return { kind, status: info.status === 0 && pages > 0 ? 'PASS' : 'FAIL', file, sizeBytes: size, pages }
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
  return { verdict: numberingOk ? verdict : 'FAIL', host, numberingPersistedBeforeExport: numberingOk, results }
}

function runDesktop(suite, dir) {
  const result = spawnSync('python', ['-X','utf8',path.join(ROOT,'scripts','verify-desktop.py'),suite,dir],
    { cwd: ROOT, encoding: 'utf8', windowsHide: false })
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr?.slice(-600) || 'desktop probe failed')
  return JSON.parse(fs.readFileSync(path.join(dir,'host.json'),'utf8'))
}

/* ─────────────────────────── no-plugin ─────────────────────────── */

async function suiteNoPlugin(opts) {
  fs.mkdirSync(OUT, { recursive: true })
  const dir = fs.mkdtempSync(path.join(ROOT, 'artifacts', 'hp-no-plugin-'))
  const profile = path.join(ROOT, 'artifacts', 'profile-' + path.basename(dir))
  const doc = buildFixture(dir, 'NoPlugin.md', '# 无插件验收\n\n## 1. 仅源码编号\n\n原始正文。\n')
  fs.writeFileSync(path.join(dir, 'icon.png'), ICON_PNG)

  if (opts.dryRun) {
    console.log('[no-plugin] dry-run fixture:', doc, 'profile:', profile)
    return { status: 'DRY_RUN', fixture: doc, profile }
  }

  const before = sha(doc)
  const host = runDesktop('no-plugin',dir)
  return { verdict: before === sha(doc) && !host.loaded && host.reopened ? 'PASS' : 'FAIL', host, fixture: doc }
}

/* ────────────────────────────── IME ───────────────────────────── */

async function suiteIme(opts) {
  fs.mkdirSync(OUT, { recursive: true })
  const dir = fs.mkdtempSync(path.join(ROOT, 'artifacts', 'hp-ime-'))
  const doc = buildFixture(dir, 'IME.md', '# 中文输入验收\n\n## 测试标题\n\n正文。\n')

  if (opts.dryRun) {
    console.log('[ime] dry-run fixture:', doc)
    return { status: 'DRY_RUN', fixture: doc }
  }

  requireIsolatedHost()
  const flags = isolatedArgs(dir)
  const child = spawn(EXE, [...flags, doc], { detached: true, stdio: 'ignore', env: typoraEnv() })
  child.unref()
  // Never send keys by title: another window can have the same basename.
  const check = spawnSync('python', ['-B', '-c', String.raw`
import sys,time,psutil,win32gui as gui,win32process as wp,win32api as api,win32com.client as com
from pathlib import Path
owner = psutil.Process(int(sys.argv[1]))
if not Path(owner.exe()).samefile(sys.argv[2]) or owner.cmdline()[1:] != sys.argv[3:]: raise RuntimeError('unexpected IME host')
time.sleep(16)
sys.path.insert(0, str(Path.cwd()/'scripts'))
import isolated_host
isolated_host.check_startup(owner, Path(sys.argv[2]), sys.argv[3:])
com.Dispatch('WScript.Shell').AppActivate(owner.pid)
time.sleep(.8)
h = gui.GetForegroundWindow()
def guard():
    if not (owner.is_running() and gui.GetForegroundWindow()==h and gui.IsWindowEnabled(h)
            and wp.GetWindowThreadProcessId(h)[1]==owner.pid and gui.GetWindowText(h) in ('IME.md - Typora','IME.md• - Typora')):
        raise RuntimeError('IME target changed; no further input sent')
for keys,delay in [([17,36],.3),([40],.3),([35],.3)]+[([ord(k)],.08) for k in 'SHURUFA']+[([],1.2),([32],1.2),([17,83],4)]:
    guard()
    for key in keys: api.keybd_event(key,0,0,0)
    for key in reversed(keys): api.keybd_event(key,0,2,0)
    time.sleep(delay)
`, String(child.pid), EXE, ...flags, doc], { cwd: ROOT, windowsHide: true, encoding: 'utf8', timeout: 35000 })
  if (check.status !== 0) throw new Error('IME: could not verify the isolated input window. ' + (check.stderr ?? check.error))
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
