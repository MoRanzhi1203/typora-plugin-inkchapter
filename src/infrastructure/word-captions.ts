export const wordCaptionStyle = { figure: 'Image Caption', table: 'Table Caption', code: 'Code Caption' }
export type CaptionKind = keyof typeof wordCaptionStyle

interface Node { t: string; c?: unknown }

/** Write complete paragraphs only for plain captions. Preserve rich runs in the Pandoc AST. */
export function captionOpenXml(kind: CaptionKind, text: string, below: boolean) {
  const id = wordCaptionStyle[kind].replace(/ /g, '')
  const run = (s: string, number: boolean) => `<w:r><w:rPr>${number ? '<w:b/>' : '<w:b w:val="0"/>'}<w:i w:val="0"/><w:iCs w:val="0"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">${
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }</w:t></w:r>`
  const label = /^(?:图|表|代码|Figure|Table|Code)\s*[\dA-Z]+(?:[.-]\d+)*/i.exec(text)?.[0] ?? ''
  return `<w:p><w:pPr><w:pStyle w:val="${id}"/>${below ? '' : '<w:keepNext/>'}<w:keepLines/>` +
    `<w:spacing w:before="${below ? 90 : 300}" w:after="${below ? 300 : 90}"/><w:ind w:firstLine="0"/>` +
    `<w:jc w:val="${kind === 'code' ? 'left' : 'center'}"/></w:pPr>` +
    (label ? run(label, true) : '') + (text.length > label.length ? run(text.slice(label.length), false) : '') + '</w:p>'
}

/** Bind only adjacent paragraphs whose complete text agrees with the source plan. */
export function styleWordCaptions(blocks: Node[], bindings: readonly {
  kind: string; before: string | null; captionPlacement: string | null; duplicateCaptionLines: number[]
}[]) {
  for (const kind of ['figure', 'table', 'code'] as const) {
    const items = bindings.filter(o => o.kind === kind)
    const positions = blocks.flatMap((block, i) => {
      const match = kind === 'figure' ? block.t === 'Figure' ||
        (block.t === 'Para' && Array.isArray(block.c) && block.c.length === 1 && block.c[0].t === 'Image')
        : block.t === (kind === 'code' ? 'CodeBlock' : 'Table')
      return match ? [i] : []
    })
    if (items.length !== positions.length) continue
    items.forEach((item, i) => {
      if (!item.before || item.duplicateCaptionLines.length || !item.captionPlacement) return
      const index = positions[i] + (item.captionPlacement === 'below' ? 1 : -1)
      const p = blocks[index]
      if (p?.t !== 'Para' || !Array.isArray(p.c)) return
      const text = p.c.map((x: Node) => x.t === 'Str' ? x.c : x.t === 'Space' ? ' ' : '\0').join('')
      if (text.trim() !== item.before.trim()) return
      blocks[index] = kind === 'code'
        ? { t: 'Div', c: [['', [], [['custom-style', wordCaptionStyle[kind]]]], [p]] }
        : { t: 'RawBlock', c: ['openxml', captionOpenXml(kind, text, item.captionPlacement === 'below')] }
    })
  }
}
