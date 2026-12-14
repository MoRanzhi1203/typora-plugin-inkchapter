import { expect, it } from 'vitest'
import { layoutDefaults, withLayout } from './export-layout'

it('keeps PDF typography, content width and paper independent', () => {
  const narrow = withLayout({type:'pdf'}, {...layoutDefaults,bodyWidth:140,bodyFont:11})
  const inherited = withLayout({type:'pdf'}, layoutDefaults)
  expect(narrow['paper.custom']).toEqual(inherited['paper.custom'])
  expect(narrow.extraCss).toContain('max-width:140mm')
  expect(narrow.extraCss).toContain('font-size:11pt')
  expect(inherited.extraCss).not.toMatch(/font-size:\d+pt/)
})

it('keeps layout independent from capture density and leaves the host settings untouched', () => {
  const original = { type: 'image', imageWidth: 640, extraCss: '.sample{}' }
  const updated = withLayout(original, { ...layoutDefaults, width: 1370 })
  expect(updated.imageWidth).toBe(2740)
  expect(updated.extraCss).toContain('width:1370px')
  expect(updated.extraCss).toContain('zoom:2')
  expect(updated.extraCss).toContain('.sample{}')
  expect(updated.extraCss).toContain('40px 48px')
  expect(original.imageWidth).toBe(640)
  expect(() => withLayout(original, { ...layoutDefaults, width: NaN })).toThrow()
})

it('rotates custom physical paper without changing the print area of unrelated formats', () => {
  const pdf = withLayout({type:'pdf'}, { ...layoutDefaults, paper: 'A3', landscape: true, margin: 15 })
  expect(pdf['paper.custom']).toEqual([420, 297])
  expect(pdf.extraCss).toContain('margin:15mm')
  const other = {type:'docx'}
  expect(withLayout(other, layoutDefaults)).toBe(other)
})
