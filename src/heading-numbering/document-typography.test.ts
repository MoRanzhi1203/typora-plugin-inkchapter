import { expect, it } from 'vitest'
import { academic, documentCss, documentStyles, typography } from './document-typography'
import { savedTypography } from './typography-control'

it('preserves partial legacy overrides and lets the theme own screen spacing and colors',()=>{
  const legacy={theme:false,latinBold:true,latin:'Georgia',color:'#203040',cellX:8,custom:'preserved'}
  const saved=savedTypography(legacy,{size:11})
  expect(saved).toEqual({version:2,latin:'Georgia',color:'#203040',cellX:8,custom:'preserved',size:11})
  const t=typography({line:1.8,editorMode:'professional'},legacy,{size:11})
  expect(t.tableStyle).toBe('grid')
  expect(typography({line:1.8},legacy,{size:11}).tableStyle).toBe('native')
  const screen=documentCss(t,'#write',true,true)
  expect(screen).not.toMatch(/background:white|#203040|margin-(top|bottom):|margin:0 0 3pt|opacity:1|break-(inside|after)|caret-color|text-indent:2em|text-decoration:underline|border-bottom:none/)
  expect(screen).toContain('line-height:1.8')
  expect(screen).toContain('currentColor')
  expect(screen).toContain('font-family:"Georgia","仿宋",serif;font-size:11pt')
  const print=documentCss(t,'#write',true)
  expect(print).toContain('background:white;color:#203040')
  expect(print).toContain('margin-top:18pt;margin-bottom:12pt')
  expect(print).toContain('margin-block:4.5pt 12pt')
  expect(print).toContain('text-indent:2em')
})

it('uses a single weight per semantic heading, including a numbered H1',()=>{
  const styles=documentStyles(academic)
  expect([styles.title,...styles.headings].map(s=>[s.size,s.bold])).toEqual([
    [18,true],[16,true],[15,false],[14,false],[12,true],[12,false],[12,false],
  ])
  for (const editing of [true,false]) {
    const css=documentCss(academic,'#write',false,editing)
    expect(css).toMatch(/> h1\{[^}]*font-size:16pt;font-weight:700;text-align:left/)
    expect(css).toMatch(/> h2\{[^}]*font-size:15pt;font-weight:400/)
    expect(css).not.toMatch(/\b(?:strong|em)\s*\{/)
  }
})

it('keeps all six mode combinations independent of the native editor table width',()=>{
  for (const editorMode of ['native','professional']) for (const exportMode of ['inherit','native','professional']) {
    const result=typography({editorMode,exportMode,tableMode:'fixed'})
    expect(result).toMatchObject({editorMode,exportMode})
    expect(documentCss(result,'#write',true,true)).not.toContain('width:300pt')
    expect(documentCss(result,'#write',true)).toContain('width:300pt')
  }
})
