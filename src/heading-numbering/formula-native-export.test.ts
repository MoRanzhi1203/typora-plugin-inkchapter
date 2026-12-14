// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { bindFormulaImageExport } from './formula-native-export'

it('adds a text-only label to the image fragment and restores the original method on disposal', () => {
  const math = '<mjx-container><svg></svg></mjx-container>'
  const node = { id: 'n10', get: () => 'x' }
  const original = (_node: unknown, _image?: boolean) => math
  const api = { getSVGForExport: original }
  const dispose = bindFormulaImageExport(api, () => '<b>1</b>')
  expect(api.getSVGForExport(node, false)).toBe(math)
  const result = document.createElement('div')
  result.innerHTML = api.getSVGForExport(node, true)
  expect(result.querySelector('mjx-container')?.outerHTML).toBe(math)
  expect(result.textContent).toBe('<b>1</b>')
  expect(result.querySelector('b')).toBeNull()
  dispose()
  expect(api.getSVGForExport).toBe(original)
})

it('fails closed on an unresolved plan and does not remove another plugin’s later wrapper', () => {
  const math = '<mjx-container></mjx-container>'
  const api = { getSVGForExport: (_node: unknown, _image?: boolean) => math }
  const dispose = bindFormulaImageExport(api, () => { throw new Error('document changed') })
  const wrapped = api.getSVGForExport
  const node = { id: 'n1', get: () => 'x' }
  expect(wrapped(node, true)).toBe(math)
  const other = () => wrapped(node, true)
  api.getSVGForExport = other
  dispose()
  expect(api.getSVGForExport).toBe(other)
  expect(other()).toBe(math)
})
