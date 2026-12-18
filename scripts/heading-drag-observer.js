// Passive probe: only the explicitly bound copy of the drag fixture.
export default class {
  constructor(app) { this.app = app }
  load() {
    const fs = reqnode('fs'), path = reqnode('path'), dir = __DRAG_VAULT__
    const file = path.join(dir, 'Drag.md'), log = path.join(dir, 'drag.jsonl')
    const events = ['mousedown', 'mouseup', 'dragstart', 'dragover', 'drop', 'dragend', 'keydown']
    const pending = []
    const onEvent = e => {
      if (File.bundle?.filePath !== file || !e.isTrusted) return
      if (e.type === 'keydown' && !(e.ctrlKey && ['KeyZ', 'KeyY', 'KeyS'].includes(e.code))) return
      const target = e.target.closest?.('.outline-item-wrapper, .outline-label, #write [cid]')
      if (!target && e.type !== 'keydown') return
      if (e.type === 'dragover' && pending.at(-1)?.[1] === 'dragover') return
      pending.push([Date.now(), e.type, e.code, target?.getAttribute('cid'), e.clientX, e.clientY])
    }
    let last = ''
    const sample = () => {
      const ed = File.editor
      if (!ed || File.bundle?.filePath !== file || fs.realpathSync.native(file) !== file) return
      const rows = q => [...document.querySelectorAll(q)].map(el => [el.innerText, !!el.offsetHeight, el.draggable])
      const plugin = this.app.plugins.instances['ranzhi.inkchapter']
      const snapshot = { loaded: !!plugin, auto: plugin?.numberingService?.getEffectiveSettings().enabled,
        md: ed.getMarkdown(), disk: fs.readFileSync(file, 'utf8'), history: [ed.undo.index, ed.undo.commandStack.length],
        body: rows('#write > :is(h1,h2,h3,h4,h5,h6)'), outline: rows('#outline-content .outline-label'),
        toc: rows('#write .md-toc-inner'), dirty: File.changeCounter.isDocumentEdited() }
      const key = JSON.stringify(snapshot)
      if (last === key && !pending.length) return
      fs.appendFileSync(log, JSON.stringify({ time: Date.now(), events: pending.splice(0), ...snapshot }) + '\n')
      last = key
    }
    for (const t of events) document.addEventListener(t, onEvent, true)
    const timer = setInterval(() => {
      try { sample() } catch (e) {
        clearInterval(timer)
        fs.appendFileSync(log, JSON.stringify({ time: Date.now(), error: String(e) }) + '\n')
      }
    }, 250)
    this.stop = () => {
      clearInterval(timer)
      for (const t of events) document.removeEventListener(t, onEvent, true)
    }
  }
  unload() { this.stop?.() }
}
