import { sourceBlocks } from '../infrastructure/markdown-source-blocks'

/** Explicit command only. Preserve every original byte, including mixed EOLs,
 * and don't treat a literal [TOC] inside code, YAML, math or HTML as a block. */
export function planTocInsertion(markdown: string): string | null {
  const patch = planTocPatch(markdown)
  return patch && markdown.slice(0, patch.start) + patch.after + markdown.slice(patch.end)
}
export function planTocPatch(markdown: string) {
  const bom = markdown.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = markdown.slice(bom.length)
  const eol = text.match(/\r\n|\r|\n/)?.[0] ?? '\n'
  const lines = text.split(/\r\n|\r|\n/)
  const blocks = sourceBlocks(lines)
  const front = blocks.get(0)
  if (front?.kind === 'frontMatter' && !front.closed) return null
  for (let i = 0; i < lines.length; ++i) {
    const block = blocks.get(i)
    if (block) { i = block.end; continue }
    if (/^ {0,3}\[toc\][ \t]*$/i.test(lines[i])) return null
  }
  let index = front?.kind === 'frontMatter' ? front.end + 1 : 0
  while (index < lines.length && !lines[index].trim()) index++
  if (!blocks.has(index) && /^ {0,3}#(?:[ \t]|$)/.test(lines[index] ?? '')) index++
  let offset = 0
  for (let i = 0; i < index; ++i) {
    offset += lines[i].length
    offset += text.startsWith('\r\n', offset) ? 2 : offset < text.length ? 1 : 0
  }
  const before = text.slice(0, offset), after = text.slice(offset)
  const lead = !before || !lines[index - 1]?.trim() ? '' : before.endsWith('\n') || before.endsWith('\r') ? eol : eol + eol
  const tail = !after ? (text.endsWith(eol) ? eol : '') : lines[index]?.trim() ? eol + eol : eol
  const start = bom.length + offset
  return { start, end: start, before: '', after: lead + '[TOC]' + tail }
}
