// Read-only observer for disposable calibration vaults. Never installed in manual previews.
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
      const inline = all('#write .MathJax').filter(e => !e.closest('.md-toc,.md-math-block,code,pre'))
      const blocks = all('#write .md-math-block')
      const checks = {
        inline: File.option.enableInlineMath === true && inline.length === 10 && inline.every(visible),
        nativeNumber: File.option.autoNumberingForMath,
        headings: !!document.querySelector('#write h2[data-inkchapter-heading-number]'),
        figure: !!document.querySelector('#write .inkchapter-caption-figure'),
        table: !!document.querySelector('#write .inkchapter-caption-table'),
        code: all('#write pre[data-inkchapter-caption-label]').filter(e => e.dataset.inkchapterCaptionLabel).length === 2,
        formula: blocks.length === 2 && blocks.every((b,i) => {
          const tags = b.querySelectorAll('[data-inkchapter-formula-number]')
          return tags.length === 1 && visible(tags[0]) && tags[0].innerText === '(1-'+(i+1)+')' &&
            Array.from(b.querySelectorAll('.MathJax')).some(visible)
        }),
        fold: !!document.querySelector('#write [data-inkchapter-fold-control]'),
        navigation: !!document.querySelector('.inkchapter-doc-navigator') && all('.md-toc-content a').length === 7,
        diagnostics: !!host?.diagnosticFixController?.env.getSnapshot(),
        blankLines: !!host?.internalBlankModeObserver || !!host?.lastInternalBlankLineSourceSignature,
        imageEditor: !!host?.openImageEditor && !!p.activeImageSettings?.enabled,
        protection: p?.protection?.resources.sessions === 1,
        feedback: !!p?.tasks,
        export: !!editor.export && !!File.option.pandocPath
      }
      if (++this.ticks < 40 && !Object.entries(checks).every(([k,v]) => v === (k !== 'nativeNumber'))) return
      clearInterval(this.timer)
      fs.writeFileSync(doc + '.checks.json', JSON.stringify({checks, native: {inline: File.option.enableInlineMath,
        nativeNumber: File.option.autoNumberingForMath}, clean: editor.getMarkdown().replace(/\r\n/g,'\n').trim() ===
        fs.readFileSync(doc,'utf8').replace(/\r\n/g,'\n').trim()}), {flag:'wx'})
    }, 250)
    this.ticks = 0
  }
  unload() { clearInterval(this.timer) }
}
