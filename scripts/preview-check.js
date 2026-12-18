// Open the outline once in disposable calibration vaults. Never edit the document. Never installed in manual previews.
export default class {
  constructor(app) { this.app = app }
  load() {
    const fs = reqnode('fs'), doc = __DOCUMENT__
    this.timer = setInterval(() => {
      if (File.bundle?.filePath !== doc) return
      const p = this.app.plugins.instances['ranzhi.inkchapter']
      const host = p?.documentUtilities?.host
      const all = selector => Array.from(document.querySelectorAll(selector))
      const visible = el => el.getBoundingClientRect().width > 0
      const tab = document.getElementById('info-panel-tab-outline')
      if (!this.opened && p && tab && visible(tab) && !document.querySelector('#outline-content .outline-label[data-ref]')?.offsetWidth) {
        this.opened = true
        // A clean profile no longer inherits the seed's open sidebar.
        const library = File.editor.library
        if (!library.isSidebarShown()) library.showSidebar()
        tab.click()
      }
      const inline = all('#write .MathJax').filter(e => !e.closest('.md-toc,.md-math-block,code,pre'))
      const blocks = all('#write .md-math-block')
      // Verify labels by native reference. Counting links missed a single rich
      // heading and an entirely undecorated, lazily populated sidebar.
      const headings = all('#write > :is(h1,h2,h3,h4,h5,h6)[cid]')
      const toc = all('#write .md-toc-item[data-ref]')
      const outline = all('#outline-content .outline-label[data-ref]')
      const labels = ['', '1.', '2.', '2.1', '2.1.1', '2.1.1.1', '2.1.1.1.1']
      const editor = File.editor
      if (!editor || !p) return
      const source = editor.getMarkdown().split(/\r?\n/).filter(line => /^#{2,6}\s/.test(line))
      const numbered = (el, i) => !!el && (!i || el.textContent.trimStart().startsWith(labels[i] + ' '))
      const parity = items => items.length === labels.length && items.every((item, i) =>
        item.dataset.ref === headings[i]?.getAttribute('cid') && numbered(item, i) && !item.dataset.inkchapterNumber && !item.querySelector('.inkchapter-toc-number'))
      const checks = {
        inline: File.option.enableInlineMath === true && inline.length === 10 && inline.every(visible),
        nativeNumber: File.option.autoNumberingForMath,
        headings: headings.length === labels.length && headings.every((h,i) =>
          !h.dataset.inkchapterHeadingNumber && numbered(h, i) && (!i || source[i-1]?.replace(/^#+\s+/, '').startsWith(labels[i] + ' '))) &&
          p?.numberingPersistence?.getSettings().storageMode === 'source' &&
          p.numberingPersistence.getSettings().syncTiming === 'save',
        figure: !!document.querySelector('#write .inkchapter-caption-figure'),
        table: !!document.querySelector('#write .inkchapter-caption-table'),
        code: all('#write pre[data-inkchapter-caption-label]').filter(e => e.dataset.inkchapterCaptionLabel).length === 2,
        formula: blocks.length === 2 && blocks.every((b,i) => {
          const tags = b.querySelectorAll('[data-inkchapter-formula-number]')
          return tags.length === 1 && visible(tags[0]) && tags[0].innerText === '(1-'+(i+1)+')' &&
            Array.from(b.querySelectorAll('.MathJax')).some(visible)
        }),
        fold: !!document.querySelector('#write [data-inkchapter-fold-control]'),
        navigation: !!document.querySelector('.inkchapter-doc-navigator') && parity(toc) && outline.every(visible) && parity(outline),
        diagnostics: !!host?.diagnosticFixController?.env.getSnapshot(),
        blankLines: !!host?.internalBlankModeObserver || !!host?.lastInternalBlankLineSourceSignature,
        imageEditor: !!host?.openImageEditor && !!p.activeImageSettings?.enabled,
        protection: (p?.source?.protection ?? p?.protection)?.resources.sessions === 1,
        feedback: !!p?.tasks,
        export: !!editor.export && !!File.option.pandocPath
      }
      if (++this.ticks < 40 && !Object.entries(checks).every(([k,v]) => v === (k !== 'nativeNumber'))) return
      clearInterval(this.timer)
      const proof = doc + '.checks.json'
      fs.writeFileSync(proof + '.tmp', JSON.stringify({checks, native: {inline: File.option.enableInlineMath,
        nativeNumber: File.option.autoNumberingForMath}, clean: editor.getMarkdown().replace(/\r\n/g,'\n').trim() ===
        fs.readFileSync(doc,'utf8').replace(/\r\n/g,'\n').trim()}), {flag:'wx'})
      fs.renameSync(proof + '.tmp', proof)
    }, 250)
    this.ticks = 0
  }
  unload() { clearInterval(this.timer) }
}
