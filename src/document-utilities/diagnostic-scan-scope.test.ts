import { expect, it, vi } from 'vitest'
import { withinDiagnosticScan, scanRows } from './diagnostic-scan-scope'

it('isolates nested scans, changed text and mutable results, and releases on exceptions', () => {
  const source = '字'.repeat(5000), other = source.slice(1) + '甲'
  const parse = vi.fn((text: string) => [{ end: text.at(-1) }])
  expect(() => withinDiagnosticScan(() => {
    scanRows(source, parse)[0].end = 'changed'
    withinDiagnosticScan(() => { expect(scanRows(source, parse)[0].end).toBe('字') })
    expect(scanRows(source, parse)[0].end).toBe('字')
    expect(parse).toHaveBeenCalledTimes(2)
    expect(scanRows(other, parse)[0].end).toBe('甲')
    throw Error('cancel')
  })).toThrow('cancel')
  expect(scanRows(other, parse)[0].end).toBe('甲')
  expect(parse).toHaveBeenCalledTimes(4)
})
