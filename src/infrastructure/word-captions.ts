export const wordCaptionStyle = { figure: 'Image Caption', table: 'Table Caption', code: 'Code Caption' }
export type CaptionKind = keyof typeof wordCaptionStyle

interface Node { t: string; c?: unknown }

/** Write complete paragraphs only for plain captions. Preserve rich runs in the Pandoc AST. */
export function captionOpenXml(kind: CaptionKind, text: string, below: boolean) {
  const id = wordCaptionStyle[kind].replace(/ /g, '')
  const run = (s: string) => `<w:r><w:t xml:space="preserve">${
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }</w:t></w:r>`
  const placement = below === (kind === 'figure') ? '' :
    `<w:keepNext w:val="${below ? 0 : 1}"/><w:spacing w:before="${below ? 90 : 300}" w:after="${below ? 300 : 90}"/>`
  return `<w:p><w:pPr><w:pStyle w:val="${id}"/>${placement}</w:pPr>` +
    run(text) + '</w:p>'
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
