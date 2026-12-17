import { legacyTag } from './formula-source-identity'
import { applyEquationFields } from '../infrastructure/word-equation-fields'
import type { ExportNumbers } from './numbered-native-export'
import { numberNativeBlocks } from './native-word-blocks'
import type { FormulaNativeRenderPlan } from './formula-projection-controller'
import { hashFormulaSource } from './display-formula-source'

type ExportPlan = Pick<FormulaNativeRenderPlan, 'sourceHash' | 'sourceNumberPresent' | 'renderedNumber'>
type Done = (native: string, ...args: unknown[]) => unknown
interface NativeExporter {
  exportToNative?(format: string, done: Done, ...args: unknown[]): unknown
}

// Typora 1.6.7 sends Pandoc's native representation to the Word writer.
// Match only complete top-level display paragraphs, never embedded strings.
export function numberNativeDocx(native: string, plans: readonly ExportPlan[]): string {
  if (!plans.length || !native.startsWith('Pandoc (Meta ')) return native
  const equation = /(^\s*\[|^\s*,)Plain \[Math DisplayMath ("(?:[^"\\]|\\.)*")\s*\](?:\s*,Para \[Str "([（(][A-Z0-9.\-－—–]+[）)])"\])?/gm
  const matches = Array.from(native.matchAll(equation))
  if (matches.length !== plans.length) return native
  const blocks = []
  const authored = new Map<number, string>()
  const comparable = (value: string) => value.replace(/（/g, '(').replace(/）/g, ')').replace(/[－—–]/g, '-')
  for (const [i, match] of matches.entries()) {
    const plan = plans[i]
    const tex: string = JSON.parse(match[2])
    if (hashFormulaSource(tex) !== plan.sourceHash) return native
    const tag = legacyTag(tex)
    if (tag) {
      if (!plan.sourceNumberPresent) return native
      // Pandoc drops TeX tags in OMML. Keep simple labels literal, never SEQ;
      // leave complex TeX and existing paragraphs in their native representation.
      const plain = /^[\p{L}\p{N}.:－–—-]+$/u.test(tag.value)
      const label = tex.startsWith('\\tag*', tag.start) ? tag.value : '(' + tag.value + ')'
      authored.set(i, !match[3] && plain ? '\n,Para [Str ' + JSON.stringify(label) + ']' : '')
      continue
    }
    if (!!match[3] !== !!plan.sourceNumberPresent) return native
    const label = match[3] ?? plan.renderedNumber
    if (comparable(label) !== comparable(plan.renderedNumber)) return native
    blocks.push({ t: 'Para', c: [{ t: 'Math', c: [{ t: 'DisplayMath' }, tex] }] },
      { t: 'Para', c: [{ t: 'Str', c: label }] })
  }
  const numbered = applyEquationFields(blocks)
  if (numbered.length + authored.size !== plans.length) return native
  let cursor = 0, ordinal = 0
  return native.replace(equation, (original, prefix, math) => {
    const literal = authored.get(ordinal++)
    if (literal !== undefined) return original + literal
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
