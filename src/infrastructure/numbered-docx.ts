import { ExportImageError, localImageResolver } from './export-local-image'
import { spawnSync } from 'child_process'
import { styleWordCaptions } from './word-captions'
import { formatWordPackage, wordImagePlan, type WordTheme } from './word-layout'
import { materializeFormulaTagNumbers } from '../heading-numbering/formula-tag-materialization'

interface Inline { t: string; c?: unknown }
interface Block { t: string; c: Inline[] }
const xml = (value: string): Inline => ({ t: 'RawInline', c: ['openxml', value] })
const tab = (alignment: 'center' | 'right') => xml('<w:r><w:ptab w:alignment="' + alignment + '" w:relativeTo="margin" w:leader="none"/></w:r>')

/** Only pair a whole display-math paragraph with its immediately adjacent numeric label.
 * Leave all other blocks, including code, tables and inline equations, in Pandoc's AST. */
export function applyEquationFields(blocks: Block[]): Block[] {
  const result: Block[] = []
  let previousScope: string | undefined
  let previousValue = 0
  const letterChapters = new Map<number, string>()
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const next = blocks[i + 1]
    // Multi-letter labels can also be ordinary text (e.g. “(ABC-1)”).
    // Only pair them in the context of a matching Pandoc heading.
    if (block.t === 'Header') {
      const level = Number(block.c[0])
      for (const rank of letterChapters.keys()) if (rank >= level) letterChapters.delete(rank)
      const inlines = Array.isArray(block.c[2]) ? block.c[2] as Inline[] : []
      const start = inlines.slice(0, 3).map(i => i.t === 'Str' ? i.c : i.t === 'Space' ? ' ' : '').join('')
      const token = /^(?:附录\s*|Appendix\s+)?([A-Z]+)(?:\.[1-9]\d*)*[.、]?(?:\s|$)/.exec(start)?.[1]
      if (token && level >= 1 && level <= 6) letterChapters.set(level, token)
    }
    const math = block.t === 'Para' && block.c.length === 1 && block.c[0].t === 'Math' ? block.c[0].c : null
    const label = next?.t === 'Para' && next.c.length === 1 && next.c[0].t === 'Str' ? next.c[0].c : null
    const parts = typeof label === 'string' && /^([（(])((?:[A-Z]+|[0-9]+)(?:[.－—–-][0-9]+)*[.－—–-])?(0{0,5}[1-9][0-9]*)([）)])$/.exec(label)
    const letters = parts && /^[A-Z]{2,}/.exec(parts[2] ?? '')
    if ((letters && !Array.from(letterChapters.values()).includes(letters[0])) || !Array.isArray(math) || math[0]?.t !== 'DisplayMath' || !parts || (parts[1] === '（') !== (parts[4] === '）')) {
      result.push(block)
      continue
    }
    const [, open, scope = '', value, close] = parts
    const reset = (previousScope !== scope && !!(scope || previousScope)) || Number(value) !== previousValue + 1
    if (!Number.isSafeInteger(Number(value)) || (value.startsWith('0') && value.length > 6)) { result.push(block); continue }
    const format = value.startsWith('0') ? '\\# ' + '0'.repeat(value.length) : '\\* ARABIC'
    const instruction = ' SEQ eq ' + (reset ? '\\r ' + Number(value) + ' ' : '') + format + ' '
    const field = xml('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
      + '<w:r><w:instrText xml:space="preserve">' + instruction + '</w:instrText></w:r>'
      + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
      + '<w:r><w:t>' + value + '</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>')
    result.push({ t:'Para', c:[tab('center'), { t:'Math', c:[{t:'InlineMath'}, math[1]] },
      tab('right'), {t:'Str',c:open + scope}, field, {t:'Str',c:close}] })
    previousScope = scope
    previousValue = Number(value)
    i++
  }
  return result
}

/** Restore image runs in-place, including Pandoc's nested quote and table
 * cells. Never interpret a code string as HTML or let Pandoc fetch an HTML URL. */
function embedWordImages(blocks: Block[], plan: ReturnType<typeof wordImagePlan>, resolve: ReturnType<typeof localImageResolver>) {
  const allowed = new Set(plan.map(item => item?.htmlSource).filter(Boolean))
  const restored = new Map<string,string>()
  const image = (el: Element): Inline => {
    const src = el.getAttribute('src') ?? ''
    if (!allowed.has(src)) throw new ExportImageError('无法确认 HTML 图片引用，请检查图片来源')
    const data = restored.get(src) ?? resolve(src)
    if (!data) throw new ExportImageError('请先将远程 HTML 图片下载到本地再导出 Word')
    restored.set(src,data)
    const alt = el.getAttribute('alt') ?? ''
    return { t:'Image', c:[['',[],[]], alt ? [{t:'Str',c:alt}] : [], [data,'']] }
  }
  const runs = (parent: ParentNode): Inline[] => Array.from(parent.childNodes).flatMap((node): Inline[] => {
    if (node.nodeType === 8) return []
    if (node.nodeType === 3) return (node.textContent ?? '').split(/(\s+)/).filter(Boolean)
      .map(text => /^\s/.test(text) ? {t:'Space'} : {t:'Str',c:text})
    const el = node as Element
    switch (el.localName) {
      case 'img': return [image(el)]
      case 'br': return [{t:'LineBreak'}]
      case 'span': return runs(el)
      case 'strong': case 'b': return [{t:'Strong',c:runs(el)}]
      case 'em': case 'i': return [{t:'Emph',c:runs(el)}]
      default: throw new ExportImageError('图片所在 HTML 结构过于复杂，请改用普通图片段落')
    }
  })
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (!value || typeof value !== 'object') return
    const node = value as Inline
    if (node.t === 'Image') {
      // Only pass checked bytes to the DOCX writer. Pandoc otherwise reads
      // Markdown destinations itself, bypassing the gallery consent dialog.
      if (!Array.isArray(node.c)) throw new ExportImageError('无法确认 Markdown 图片引用')
      const target = node.c[2]
      if (!Array.isArray(target) || typeof target[0] !== 'string') throw new ExportImageError('无法确认 Markdown 图片引用')
      const data = resolve(target[0])
      if (!data) throw new ExportImageError('请先将远程图片下载到本地再导出 Word')
      restored.set(target[0], data)
      target[0] = data
      visit(node.c[1])
      return
    }
    if (node.t !== 'RawBlock' && node.t !== 'RawInline') { if (node.c) visit(node.c); return }
    if (!Array.isArray(node.c) || node.c[0] !== 'html' || typeof node.c[1] !== 'string' || !/<img\b/i.test(node.c[1])) return
    const template = document.createElement('template')
    template.innerHTML = node.c[1].trim()
    const content = template.content
    if (!content.querySelector('img')) return
    const only = content.childNodes.length === 1 ? content.firstElementChild : null
    if (node.t === 'RawInline') {
      if (only?.localName === 'img') Object.assign(node,image(only))
      return
    }
    const parent = only && ['p','div'].includes(only.localName) ? only : content
    node.t = 'Para'
    node.c = runs(parent)
  }
  visit(blocks)
  for (const item of plan) {
    if (!item) continue
    if (item.htmlSource) item.embedded = restored.get(item.htmlSource)
    else if (item.markdownSource) item.embedded = restored.get(item.markdownSource)
    // Two verified paths may contain identical bytes. Pandoc then reuses a single medium.
    if (item.embedded) item.asset = item.embedded
  }
}

export function renderNumberedDocx(pandoc: string, cwd: string, markdown: string,
  bindings: Parameters<typeof styleWordCaptions>[1], theme: WordTheme,
  images?: Parameters<typeof localImageResolver>[2]): Buffer {
  const convert = (input: string, from: string, to: string) => {
    const result = spawnSync(pandoc, ['--from=' + from, '--to=' + to, '-o', '-'], {
      input, cwd, windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: 90000,
    })
    if (result.error || result.status !== 0 || !result.stdout?.length) {
      throw result.error ?? Error(String(result.stderr).trim().slice(-320) || 'PANDOC_EMPTY_OUTPUT')
    }
    return result.stdout
  }
  const ast = JSON.parse(convert(materializeFormulaTagNumbers(markdown), 'gfm+tex_math_dollars', 'json').toString('utf8'))
  const file = cwd + '/document.md'
  const plan = wordImagePlan(markdown, file)
  embedWordImages(ast.blocks, plan, localImageResolver(file, markdown, images))
  ast.blocks = applyEquationFields(ast.blocks)
  styleWordCaptions(ast.blocks, bindings)
  return formatWordPackage(convert(JSON.stringify(ast), 'json', 'docx'), undefined, undefined,
    plan, theme)
}
