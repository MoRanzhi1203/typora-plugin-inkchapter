// Installed only in the disposable vault made by heading-soak.py.
export default class {
  constructor(app) { this.app = app }
  load() {
    const fs = reqnode('fs'), path = reqnode('path'), dir = __SOAK_VAULT__
    const all = selector => Array.from(document.querySelectorAll(selector))
    const refs = []
    let ack, opened = false
    const listeners = element => Object.values(window.jQuery?._data?.(element, 'events') || {})
      .reduce((n, handlers) => n + handlers.length, 0)
    this.timer = setInterval(() => {
      try {
        const file = File.bundle?.filePath, ed = File.editor
        if (!file || path.dirname(file) !== dir || !ed) return
        const name = path.basename(file), large = name === 'HN.md'
        if (!large && name !== 'Second.md') return
        const p = this.app.plugins.instances['ranzhi.inkchapter']
        if (!p?.source?.protection || !p.numberingPersistence) return
        if (!opened) {
          if (!ed.library.isSidebarShown()) ed.library.showSidebar()
          document.getElementById('info-panel-tab-outline').click()
          opened = true
        }
        const heads = all('#write > :is(h1,h2,h3,h4,h5,h6)')
        const command = path.join(dir, 'step.json')
        if (fs.existsSync(command)) {
          const { id, action, value, expected } = JSON.parse(fs.readFileSync(command))
          if (ack !== id) {
            if (name !== expected) throw Error('Active file changed')
            ack = id
            if (action === 'switch') {
              if (File.changeCounter.isDocumentEdited()) throw Error('Dirty switch')
              if (large) refs.push(new WeakRef(heads[0]))
              this.app.workspace.activeEditor.openFile(path.join(dir, large ? 'Second.md' : 'HN.md'))
              return
            } else if (!large && action === 'focus') {
              const text = document.createTreeWalker(heads[1], NodeFilter.SHOW_TEXT).nextNode()
              if (!text?.data.endsWith('Return')) throw Error('Unexpected edit target')
              heads[1].focus()
              getSelection().collapse(text, text.length)
            } else if (!large && action === 'checks') {
              p.settings.set('ui', { ...p.settings.get('ui'), diagnosticsEnabled: value })
            } else if (!large && action === 'numbering') p.numberingService.toggle()
            else throw Error('Unknown action')
          }
        }
        const source = p.source, view = p.numberingPersistence.view
        const text = nodes => nodes.map(n => n.innerText)
        const body = JSON.stringify(text(heads)), md = ed.getMarkdown()
        const state = {
          ack, name, md, clean: !File.changeCounter.isDocumentEdited() && md.replace(/\r/g, '') === fs.readFileSync(file, 'utf8').replace(/\r/g, ''),
          synced: body === JSON.stringify(text(all('#outline-content .outline-label'))) &&
            (!large || body === JSON.stringify(text(all('#write .md-toc-inner')))),
          enabled: p.numberingService.getEffectiveSettings().enabled,
          checks: !!p.documentUtilities?.getSnapshot(), blocked: source.protection.blocked,
          metrics: {
            heap: performance.memory?.usedJSHeapSize, detached: refs.filter(ref => ref.deref()?.isConnected === false).length,
            jquery: [document, window, document.body, document.getElementById('write')].map(listeners),
            dom: all('*').length, menus: all('.inkchapter-outline-menu-trigger').length,
            cache: ed.nodeMap.toc.headers.length, history: ed.undo.commandStack.length,
            protection: source.protection.resources, waiting: source.waiting.size, pending: !!source.pendingSave,
            viewObserver: !!view?.observer, themeObserver: !!view?.theme, autoTimer: p.numberingPersistence.autoTimer != null,
          },
        }
        fs.writeFileSync(dir + '/view.tmp', JSON.stringify(state))
        try { fs.renameSync(dir + '/view.tmp', dir + '/view.json') }
        catch (e) { if (e.code !== 'EPERM') throw e }
      } catch (e) {
        clearInterval(this.timer)
        fs.writeFileSync(dir + '/observer-error.txt', String(e.stack))
      }
    }, 250)
  }
  unload() { clearInterval(this.timer) }
}
