import { factPages, index, label } from '../core/fact-pages'
import { object } from '../core/contract-schema'
import { hashFormulaSource, scanDisplayFormulas } from '../heading-numbering/display-formula-source'

interface Projection { sourceHash: string; renderedNumber: string; sourceNumberPresent?: boolean }
export function formulaAction(markdown: () => string | undefined, plans: () => readonly Projection[] | undefined) {
  return factPages('formula.facts','独立公式编号','按源码次序列出独立公式。只有完整渲染计划与源码逐项匹配才返回投影编号。',
    object({ ordinal: index, source: label, projected: label, aligned: { type: 'boolean' }, sourceOwnsNumber: { type: 'boolean' } }),
    () => markdown() !== undefined, () => {
      const source = markdown()
      if (source === undefined) return
      const formulas = scanDisplayFormulas(source), current = plans()
      const aligned = !!current && current.length === formulas.length &&
        formulas.every((f,i) => hashFormulaSource(f.tex) === current[i].sourceHash)
      return formulas.map((f,ordinal) => ({ ordinal, source: f.number ?? '', aligned,
        projected: aligned ? current![ordinal].renderedNumber : '',
        sourceOwnsNumber: aligned ? current![ordinal].sourceNumberPresent === true : !!f.number }))
    })
}
