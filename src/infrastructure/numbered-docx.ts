import { spawnSync } from 'child_process'
import { styleWordCaptions } from './word-captions'
import { formatWordPackage, wordImagePlan } from './word-layout'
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
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const next = blocks[i + 1]
    const math = block.t === 'Para' && block.c.length === 1 && block.c[0].t === 'Math' ? block.c[0].c : null
    const label = next?.t === 'Para' && next.c.length === 1 && next.c[0].t === 'Str' ? next.c[0].c : null
    const parts = typeof label === 'string' && /^([（(])((?:[A-Z]|[0-9]+)(?:[.-][0-9]+)*[.-])?([1-9][0-9]*)([）)])$/.exec(label)
    if (!Array.isArray(math) || math[0]?.t !== 'DisplayMath' || !parts || (parts[1] === '（') !== (parts[4] === '）')) {
      result.push(block)
      continue
    }
    const [, open, scope = '', value, close] = parts
    const reset = (previousScope !== scope && !!(scope || previousScope)) || Number(value) !== previousValue + 1
    const instruction = ' SEQ eq ' + (reset ? '\\r ' + value + ' ' : '') + '\\* ARABIC '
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

export function renderNumberedDocx(pandoc: string, cwd: string, markdown: string,
  bindings: Parameters<typeof styleWordCaptions>[1] = []): Buffer {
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
  ast.blocks = applyEquationFields(ast.blocks)
  styleWordCaptions(ast.blocks, bindings)
  return formatWordPackage(convert(JSON.stringify(ast), 'json', 'docx'), undefined, undefined,
    wordImagePlan(markdown, cwd + '/document.md'))
}
