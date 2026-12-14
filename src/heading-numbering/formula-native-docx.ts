import { applyEquationFields } from '../infrastructure/numbered-docx'
import { numberNativeBlocks, type ExportNumbers } from './numbered-native-export'
import { hashFormulaSource, type FormulaNativeRenderPlan } from './formula-projection-controller'

type ExportPlan = Pick<FormulaNativeRenderPlan, 'sourceHash' | 'sourceNumberPresent' | 'renderedNumber'>
type Done = (native: string, ...args: unknown[]) => unknown
interface NativeExporter {
  exportToNative?(format: string, done: Done, ...args: unknown[]): unknown
}

// Typora 1.6.7 sends Pandoc's native representation to the Word writer.
// Match only complete top-level display paragraphs, never embedded strings.
export function numberNativeDocx(native: string, plans: readonly ExportPlan[]): string {
  if (!plans.length || !native.startsWith('Pandoc (Meta ')) return native
  const equation = /(^\s*\[|^\s*,)Plain \[Math DisplayMath ("(?:[^"\\]|\\.)*")\s*\](?:\s*,Para \[Str "([（(][A-Z0-9.\-]+[）)])"\])?/gm
  const matches = Array.from(native.matchAll(equation))
  if (matches.length !== plans.length) return native
  const blocks = []
  for (const [i, match] of matches.entries()) {
    const plan = plans[i]
    const tex: string = JSON.parse(match[2])
    if (hashFormulaSource(tex) !== plan.sourceHash || !!match[3] !== !!plan.sourceNumberPresent) return native
    const label = match[3] ?? plan.renderedNumber
    if (label.replace(/（/g, '(').replace(/）/g, ')') !== plan.renderedNumber.replace(/（/g, '(').replace(/）/g, ')')) return native
    blocks.push({ t: 'Para', c: [{ t: 'Math', c: [{ t: 'DisplayMath' }, tex] }] },
      { t: 'Para', c: [{ t: 'Str', c: label }] })
  }
  const numbered = applyEquationFields(blocks)
  if (numbered.length !== plans.length) return native
  let cursor = 0
  return native.replace(equation, (_, prefix, math) => {
    const inlines = numbered[cursor++].c.map(inline => {
      if (inline.t === 'Math') return `Math InlineMath ${math}`
      if (inline.t === 'Str') return `Str ${JSON.stringify(inline.c)}`
      if (inline.t === 'RawInline' && Array.isArray(inline.c) && inline.c[0] === 'openxml') {
        return `RawInline (Format "openxml") ${JSON.stringify(inline.c[1])}`
      }
      throw Error('Unexpected equation field')
    })
    return `${prefix}Para [${inlines.join(',')}]`
  })
}

export function bindFormulaDocxExport(api: NativeExporter | undefined, resolve: () => ExportPlan[],
  capture?: () => (() => ExportNumbers | null)): () => void {
  const original = api?.exportToNative
  if (!api || typeof original !== 'function') return () => {}
  const own = Object.getOwnPropertyDescriptor(api, 'exportToNative')
  let active = true
  const wrapped: NonNullable<NativeExporter['exportToNative']> = function (this: NativeExporter, format, done, ...args) {
    if (!active || format !== 'docx' || typeof done !== 'function') return original.call(this, format, done, ...args)
    let plans: ExportPlan[]
    let numbers: (() => ExportNumbers | null) | undefined
    try { plans = resolve(); numbers = capture?.() } catch { return original.call(this, format, done, ...args) }
    return original.call(this, format, function (this: unknown, native, ...rest) {
      let output = native
      try {
        const current = active && plans.length ? resolve() : []
        if (current.length === plans.length && current.every((p, i) => p === plans[i])) output = numberNativeDocx(native, plans)
      } catch { /* Unknown host representation or a stale document. */ }
      try {
        const snapshot = active && numbers?.()
        if (snapshot) output = numberNativeBlocks(output, snapshot)
      } catch { /* Leave unknown Pandoc representations intact. */ }
      return done.call(this, output, ...rest)
    }, ...args)
  }
  try { api.exportToNative = wrapped } catch { return () => {} }
  return () => {
    active = false
    if (api.exportToNative !== wrapped) return
    if (own) Object.defineProperty(api, 'exportToNative', own)
    else delete api.exportToNative
  }
}
