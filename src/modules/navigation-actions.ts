import { CapabilityError, type ActionSource, type Binding, type Input } from '../core/capability-registry'
import { object, type Shape } from '../core/contract-schema'
import { parseMarkdownHeadings } from '../heading-numbering/heading-number-persistence'
import { sourceBlocks } from '../infrastructure/markdown-source-blocks'
import { planTocPatch } from '../navigation/insert-toc'

const handle = { type: 'string', minLength: 32, maxLength: 32 } as const
const offset = { type: 'integer', minimum: 0, maximum: 512 * 1024 } as const
const text = { type: 'string', maxLength: 512 * 1024 } as const
const outputSchema = object({ summary: { type: 'string', maxLength: 80 }, patches: { type: 'array', minItems: 1, maxItems: 1,
  items: object({ start: offset, end: offset, before: text, after: text }) } })
const invalid = (): never => { throw new CapabilityError('INVALID_REQUEST') }
const protect = (): never => { throw new CapabilityError('PROTECTED_SOURCE') }
const plain = (title: string) => title.trim() === title && !!title && !/[\x00-\x1f\x60~*_\[\]<>|$\\#\u2028\u2029]/.test(title)
const eol = /\r\n|\r|\n/g

/** The authenticated grant supplies the exact outline. Clients never supply source offsets or replacement Markdown. */
function sectionPatch(kind: string, input: Input, { markdown, sections }: ActionSource) {
  const index = sections.findIndex(s => s.sectionId === input.sectionId)
  const first = sections[index]
  if (!first) return invalid()
  if (first.level === 1) return protect()
  const endOf = (start: number) => {
    let i = start + 1
    while (i < sections.length && sections[i].level > sections[start].level) i++
    return i
  }
  const at = (i: number) => sections[i]?.start ?? markdown.length
  const expected = sections.map(h => [h.level, h.title] as const)
  const verify = (start: number, end: number, after: string) => {
    const before = markdown.slice(start, end)
    if (before === after) return invalid()
    const next = markdown.slice(0, start) + after + markdown.slice(end)
    const parsed = parseMarkdownHeadings(next).headings
    if (parsed.length !== expected.length || parsed.some((h,i) => h.level !== expected[i][0] || h.text !== expected[i][1])) return protect()
    return { start, end, before, after }
  }
  if (kind === 'section.split') {
    const line = Number(input.line), title = String(input.title)
    const lines = markdown.split(eol), target = lines[line - 1]
    // Split only at the beginning of a plain paragraph in the section's own body.
    if (line <= first.line + 1 || line >= (sections[index + 1]?.line ?? Infinity) || !target?.trim() || lines[line - 2].trim() ||
        !plain(title) || /^(?:\s|[#>+*=|<~\x60$\[!-]|\d+[.)]\s)/.test(target) || /\||^\s*(?:=+|-+)\s*$/.test(lines[line] ?? '') ||
        /^(?:图|表|代码|公式|fig(?:ure)?\.?|table|listing|code)\s*\d/i.test(target)) return protect()
    for (const block of sourceBlocks(lines).values()) if (block.start <= line - 1 && block.end >= line - 1) return protect()
    const breaks = markdown.match(eol) ?? []
    let start = 0
    for (let i = 0; i < line - 1; i++) start += lines[i].length + breaks[i].length
    expected.splice(index + 1, 0, [first.level, title])
    return verify(start, start, '#'.repeat(first.level) + ' ' + title + breaks[line - 2].repeat(2))
  }
  const anchor = sections.findIndex(s => s.sectionId === input.anchorId)
  const other = sections[anchor]
  if (!other || index === anchor || other.level !== first.level || other.parentId !== first.parentId) return invalid()
  if (kind === 'section.merge') {
    if (endOf(anchor) !== index || !plain(first.title)) return protect()
    const line = markdown.slice(first.start).match(/^[^\r\n]*(?:\r\n|\r|\n|$)/)![0]
    expected.splice(index, 1)
    // Retain a paragraph boundary even in compact Markdown without blank lines.
    const end = first.start + line.length
    const delimiter = line.match(eol)?.[0] ?? ''
    const beforeBlank = markdown.slice(0, first.start).split(eol).at(-2) === ''
    const nextBlank = /^[\r\n]/.test(markdown.slice(end))
    const join = !beforeBlank && !nextBlank && end < markdown.length ? delimiter : ''
    const following = beforeBlank && nextBlank ? markdown.slice(end).match(/^(?:\r\n|\r|\n)/)![0].length : 0
    return verify(first.start, end + following, join)
  }
  const end = endOf(index), destination = input.position === 'before' ? anchor : endOf(anchor)
  if (destination === index || destination === end) return invalid()
  const [lo, mid, hi] = destination < index ? [destination,index,end] : [index,end,destination]
  const left = markdown.slice(at(lo),at(mid)), right = markdown.slice(at(mid),at(hi))
  // Rotate the two contiguous spans, retaining the exact boundary and EOF separators in their original slots.
  const cut = (value: string) => {
    let i = value.length
    while (i && (value[i - 1] === '\r' || value[i - 1] === '\n')) i--
    return value.slice(i)
  }
  const a = cut(left), b = cut(right)
  if (!a) return protect()
  const rotated = expected.slice(mid,hi).concat(expected.slice(lo,mid))
  for (let i = 0; i < rotated.length; i++) expected[lo + i] = rotated[i]
  return verify(at(lo), at(hi), right.slice(0,right.length-b.length) + a + left.slice(0,left.length-a.length) + b)
}

export function navigationActions(ready: () => boolean): Binding[] {
  function action(id: string, title: string, description: string, inputSchema: Shape): Binding {
    return { contract: { id, title, description, inputSchema, outputSchema, schemaVersion: 1, target: 'document',
      permissions: ['document.write'], effect: 'buffer-write', editOwnership: 'document-exclusive', idempotency: 'none', preview: true, rollback: 'undo' },
      ready, execute(input, source) {
        if (!source) return invalid()
        const patch = id === 'toc.insert' ? planTocPatch(source.markdown) : sectionPatch(id,input,source)
        if (!patch) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
        return { summary: title, patches: [patch] }
      } }
  }
  return [
    action('section.move','移动章节','把章节及子树移动到同父同级 anchorId 前或后，生成待审预案。',
      object({ sectionId: handle, anchorId: handle, position: { type: 'string', maxLength: 6, enum: ['before','after'] } })),
    action('section.split','拆分章节','在指定正文段落的第一行前插入同级纯文本标题。line 从全文第 1 行计。',
      object({ sectionId: handle, line: { ...offset, minimum: 1 }, title: { type: 'string', minLength: 1, maxLength: 160 } })),
    action('section.merge','合并章节','移除所选章节的纯文本标题，保留正文和子树，合入紧邻的上一同级章节 anchorId。',
      object({ sectionId: handle, anchorId: handle })),
    action('toc.insert','插入正文目录','沿用独立模式插入规则，已有正文目录时拒绝重复插入。',object()),
  ]
}
