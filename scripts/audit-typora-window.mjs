/**
 * R156/R157/R176 — READ-ONLY audit of the REAL Typora renderer via CDP.
 *
 * WHY: plugin-side probes can be inactive (e.g. the acceptance runner was
 * installed before the vault root resolved) and therefore report nothing while
 * the user really sees a duplicate number. This tool connects to Typora's own
 * DevTools endpoint and reads the real `#write` DOM, including CSS pseudo
 * elements, without clicking, refreshing or changing settings.
 *
 * Usage:
 *   node scripts/audit-typora-window.mjs --out=docs/audit/evidence/R155-R180/window-runtime/cdp-audit.json
 *   node scripts/audit-typora-window.mjs --url=http://127.0.0.1:9222 --out=...
 *
 * Typora must have been started with `--remote-debugging-port=9222`.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

function argValue(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

async function httpJson(url) {
  const response = await fetch(url)
  return response.json()
}

function cdp(url) {
  const socket = new WebSocket(url)
  let sequence = 0
  const pending = new Map()
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve())
    socket.addEventListener('error', (event) => reject(new Error(`WS_ERROR: ${event?.message ?? 'unknown'}`)))
  })
  socket.addEventListener('message', (event) => {
    let message
    try { message = JSON.parse(String(event.data)) } catch { return }
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)))
    else entry.resolve(message.result)
  })
  return {
    ready,
    send(method, params = {}, sessionId = undefined) {
      const id = ++sequence
      const payload = { id, method, params }
      if (sessionId) payload.sessionId = sessionId
      socket.send(JSON.stringify(payload))
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    },
    close() { try { socket.close() } catch { /* ignore */ } },
  }
}

const AUDIT_EXPRESSION = `(() => {
  const root = document.getElementById('write')
  const headings = root ? Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6')) : []
  const pseudo = (el, which) => {
    try { return getComputedStyle(el, which).content } catch { return null }
  }
  const describe = (el) => ({
    tag: el.tagName,
    text: (el.textContent || '').slice(0, 200),
    className: el.className,
    attrs: Object.fromEntries(Array.from(el.attributes).map(a => [a.name, a.value])),
    pseudoBefore: pseudo(el, '::before'),
    pseudoAfter: pseudo(el, '::after'),
    parentTag: el.parentElement ? el.parentElement.tagName : null,
    parentClassName: el.parentElement ? el.parentElement.className : null,
    parentPseudoBefore: el.parentElement ? pseudo(el.parentElement, '::before') : null,
    innerHTMLHead: (el.innerHTML || '').slice(0, 400),
  })
  const inkNodes = root ? Array.from(root.querySelectorAll('[data-inkchapter-heading-number], .inkchapter-heading-numbered, [class*="inkchapter-heading-number"]')).map(describe) : []
  // Any painted prefix search: elements whose ::before is not empty/none.
  const paintedPseudo = root ? Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(el => ({
    text: (el.textContent || '').slice(0, 80),
    before: pseudo(el, '::before'),
  })).filter(x => x.before && x.before !== 'none' && x.before !== 'normal' && x.before !== '""') : []
  const status = document.querySelector('button.inkchapter-doc-status')
  const square = status ? status.querySelector('.inkchapter-doc-status__square') : null
  return {
    href: location.href,
    title: document.title,
    writeFound: !!root,
    headingCount: headings.length,
    headings: headings.map(describe),
    inkNodes,
    paintedPseudo,
    status: status ? {
      code: status.dataset.status ?? null,
      label: status.getAttribute('aria-label') ?? null,
      errorCount: status.dataset.errorCount ?? null,
      warningCount: status.dataset.warningCount ?? null,
      hintCount: status.dataset.hintCount ?? null,
      squareColor: square ? getComputedStyle(square).backgroundColor : null,
    } : null,
    inkChapterNodeCount: document.querySelectorAll('[class*="inkchapter"], [data-inkchapter-heading-number]').length,
    writeInnerHtmlHead: root ? (root.innerHTML || '').slice(0, 1200) : null,
  }
})()`

async function main() {
  const base = argValue('url', 'http://127.0.0.1:9222')
  const out = argValue('out', 'docs/audit/evidence/R155-R180/window-runtime/cdp-audit.json')
  const version = await httpJson(`${base}/json/version`)
  const client = cdp(version.webSocketDebuggerUrl)
  await client.ready
  // Some Electron builds only enumerate renderers after discovery is enabled.
  await client.send('Target.setDiscoverTargets', { discover: true }).catch(() => null)
  await new Promise(resolve => setTimeout(resolve, 1500))
  const targets = await client.send('Target.getTargets')
  const pages = (targets.targetInfos ?? []).filter(target => target.type === 'page')
  const audits = []
  for (const page of pages) {
    const attached = await client.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })
    const sessionId = attached.sessionId
    const evaluated = await client.send('Runtime.evaluate', {
      expression: AUDIT_EXPRESSION,
      returnByValue: true,
      awaitPromise: false,
    }, sessionId)
    audits.push({
      target: {
        id: page.targetId,
        type: page.type,
        title: page.title,
        url: page.url,
      },
      value: evaluated?.result?.value ?? null,
      exception: evaluated?.exceptionDetails ?? null,
    })
  }
  const result = {
    schema: 'inkchapter.cdp-window-audit/v1',
    capturedAt: new Date().toISOString(),
    endpoint: base,
    browser: version.Browser,
    pageCount: pages.length,
    targets: (targets.targetInfos ?? []).map(t => ({ id: t.targetId, type: t.type, title: t.title, url: t.url })),
    audits,
  }
  await fs.mkdir(path.dirname(out), { recursive: true })
  await fs.writeFile(out, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  client.close()
  console.log(JSON.stringify({ pageCount: result.pageCount, out }, null, 2))
}

main().catch((error) => {
  console.error('[cdp-audit] error:', error)
  process.exitCode = 1
})
