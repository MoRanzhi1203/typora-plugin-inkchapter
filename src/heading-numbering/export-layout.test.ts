import { expect, it, vi } from 'vitest'
import { ExportLayout, layoutDefaults, withLayout } from './export-layout'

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

it('migrates only present layout keys and refuses to let invalid cache data suppress valid YAML',()=>{
  const values = new Map([['inkchapter.layout:a','{"width":960}'],['inkchapter.layout','{"scale":3}']])
  vi.stubGlobal('localStorage',{getItem:(key:string)=>values.get(key) ?? null})
  try {
    const layout = new ExportLayout(()=>'a',undefined,{current:()=>({export:{margin:18}})} as never)
    expect(layout.previousDocument()).toEqual({width:960})
    values.set('inkchapter.layout:a','{bad')
    expect(()=>layout.previousDocument()).toThrow()
    expect(layout.current()).toMatchObject({scale:3,margin:18})
    expect(values.get('inkchapter.layout:a')).toBe('{bad')
    values.set('inkchapter.layout:a','{"gap":14,"group":16}')
    const conflict = new ExportLayout(()=>'a',undefined,{current:()=>({export:{group:10}})} as never)
    expect(conflict.current()).toMatchObject({gap:6,group:10})
  } finally {vi.unstubAllGlobals()}
})
