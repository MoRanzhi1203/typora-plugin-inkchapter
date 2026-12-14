interface MathNode { id?: string; refcid?: string; get?(name: string): unknown }
interface SvgExporter {
  getSVGForExport?(node: MathNode, forImage?: boolean, ...args: unknown[]): string
}

// Typora 1.6.7 clones only mjx-container for images. Add the sibling to
// the serialized export fragment, never to MathJax, its input or the editor.
export function bindFormulaImageExport(api: SvgExporter | undefined, resolve: (cid: string, tex: string) => string | null): () => void {
  const original = api?.getSVGForExport
  if (!api || typeof original !== 'function') return () => {}
  const own = Object.getOwnPropertyDescriptor(api, 'getSVGForExport')
  let active = true
  const wrapped: NonNullable<SvgExporter['getSVGForExport']> = function (this: SvgExporter, node, forImage, ...args) {
    const html = original.call(this, node, forImage, ...args)
    if (!active || !forImage || !node?.id || typeof html !== 'string' || !/^\s*<mjx-container\b/i.test(html)) return html
    try {
      const tex = node.get?.('text')
      if (typeof tex !== 'string') return html
      const label = resolve(node.id, tex)
      if (!label) return html
      const span = document.createElement('span')
      span.textContent = label
      span.setAttribute('data-inkchapter-image-equation', 'true')
      span.style.cssText = 'white-space:nowrap;line-height:1;text-align:right'
      return '<div class="md-math-block" style="display:grid;align-items:center;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr)"><span></span>'
        + html + span.outerHTML + '</div>'
    } catch { return html }
  }
  try { api.getSVGForExport = wrapped } catch { return () => {} }
  return () => {
    active = false
    if (api.getSVGForExport !== wrapped) return
    if (own) Object.defineProperty(api, 'getSVGForExport', own)
    else delete api.getSVGForExport
  }
}
