import { CapabilityError, type ActionSource, type Binding, type Input } from '../core/capability-registry'
import { object, type Shape } from '../core/contract-schema'
import { isBodyHeading, nativeHeadingText } from '../infrastructure/native-heading-text'
import { parseMarkdownHeadings } from '../infrastructure/markdown-headings'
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

/** Use the position in the complete issued outline, never a text-first lookup. */
function sectionLocation(ready: () => boolean): Binding {
  return { contract:{ id:'section.locate',title:'定位章节',description:'使用当前大纲的 sectionId 定位标题并复核视口，不移动光标或展开折叠。',
      schemaVersion:1,target:'document',permissions:['view.control'],effect:'view',editOwnership:'document-exclusive',
      inputSchema:object({ sectionId:handle }), outputSchema:object({ line:offset,level:{ type:'integer',minimum:1,maximum:6 },visible:{ type:'boolean' } }),
      idempotency:'none',preview:false,rollback:'none' },ready,
    execute(input,source) {
      if (!source) return invalid()
      const sections = source.sections, index = sections.findIndex(h => h.sectionId === input.sectionId)
      if (index < 0) return invalid()
      if (sections.length > 10000) throw new CapabilityError('LIMIT_EXCEEDED')
      const root = document.getElementById('write'), viewport = root?.parentElement
      if (!root || !viewport) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      const clean = (text: string) => text.trim().replace(/\s+/g,' ')
      const resolve = () => {
        if (!ready() || root !== document.getElementById('write') || root.parentElement !== viewport) return
        const live = Array.from(root.querySelectorAll<HTMLHeadingElement>('h1,h2,h3,h4,h5,h6')).filter(isBodyHeading)
        if (live.length !== sections.length || live.some((element,i) => {
          const level = Number(element.tagName[1])
          const text = nativeHeadingText(element,'source')
          return !element.isConnected || level !== sections[i].level || text == null || clean(text) !== clean(sections[i].title)
        })) return
        return live[index]
      }
      const target = resolve()
      if (!target || !target.getClientRects().length || !target.getBoundingClientRect().height) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      target.scrollIntoView({ block:'center',behavior:'instant' })
      const rect = target.getBoundingClientRect(), area = viewport.getBoundingClientRect()
      if (resolve() !== target || rect.width <= 0 || rect.height <= 0 || rect.bottom <= Math.max(area.top,0) ||
          rect.top >= Math.min(area.bottom,innerHeight) || rect.right <= Math.max(area.left,0) || rect.left >= Math.min(area.right,innerWidth))
        throw new CapabilityError('READBACK_FAILED')
      return { line:sections[index].line,level:sections[index].level,visible:true }
    } }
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
    sectionLocation(ready),
    action('section.move','移动章节','把章节及子树移动到同父同级 anchorId 前或后，生成待审预案。',
      object({ sectionId: handle, anchorId: handle, position: { type: 'string', maxLength: 6, enum: ['before','after'] } })),
    action('section.split','拆分章节','在指定正文段落的第一行前插入同级纯文本标题。line 从全文第 1 行计。',
      object({ sectionId: handle, line: { ...offset, minimum: 1 }, title: { type: 'string', minLength: 1, maxLength: 160 } })),
    action('section.merge','合并章节','移除所选章节的纯文本标题，保留正文和子树，合入紧邻的上一同级章节 anchorId。',
      object({ sectionId: handle, anchorId: handle })),
    action('toc.insert','插入正文目录','沿用独立模式插入规则，已有正文目录时拒绝重复插入。',object()),
  ]
}
