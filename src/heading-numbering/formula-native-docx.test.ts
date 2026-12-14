import { expect, it, vi } from 'vitest'
import { bindFormulaDocxExport, numberNativeDocx } from './formula-native-docx'
import { hashFormulaSource } from './formula-projection-controller'

const plan = { sourceHash: hashFormulaSource('x'), renderedNumber: '(4-1)' }
const native = 'Pandoc (Meta {unMeta = fromList []})\n [Plain [Math DisplayMath "x"]\n,Para [Str "text"]]'

it('uses the Word field layout for both live labels and adjacent source labels', () => {
  const result = numberNativeDocx(native, [plan])
  expect(result).toContain('Math InlineMath "x"')
  expect(result).toContain('SEQ eq')
  expect(result).toContain('Para [Str "text"]')
  const copy = native.replace(',Para', ',Para [Str "（4-1）"]\n,Para')
  const paired = numberNativeDocx(copy, [{ ...plan, sourceNumberPresent: true }])
  expect(paired).toContain('Str "（4-"')
  expect(paired).not.toContain('（4-1）')
  expect(numberNativeDocx(copy, [plan])).toBe(copy)
  expect(numberNativeDocx(native, [plan, plan])).toBe(native)
  expect(numberNativeDocx(native, [{ ...plan, sourceHash: hashFormulaSource('y') }])).toBe(native)
})

it('preserves the callback and options across async document changes and unload', () => {
  let callback: (text: string, opt: unknown) => unknown
  const api = { exportToNative: (_format: string, done: typeof callback) => { callback = done } }
  const original = api.exportToNative
  let current = plan
  const dispose = bindFormulaDocxExport(api, () => [current])
  const done = vi.fn()
  api.exportToNative('docx', done)
  current = { ...plan }
  callback!(native, 42)
  expect(done).toHaveBeenCalledWith(native, 42)
  dispose()
  expect(api.exportToNative).toBe(original)
})
