// @vitest-environment jsdom
import type { DocumentPropertiesSession } from '../modules/document-properties-session'
import { describe, expect, it, vi } from 'vitest'
import { typography } from './document-typography'
import { TypographyControl, documentTypography, exportTypography, typographyControlCss } from './typography-control'

describe('typography control style isolation', () => {
  it('keeps professional editor rules out of native HTML exports and direct printing', () => {
    const css = typographyControlCss(typography({
      editorMode: 'professional',
      exportMode: 'native',
    }), false)

    expect(css).toContain('body:not(.typora-export) #write')
    expect(css).toMatch(/^@media screen\{body:not\(\.typora-export\) #write/)
    expect(css).not.toContain('@media print')
  })

  it('adds professional export rules only when the effective export mode requests them', () => {
    const native = typographyControlCss(typography({
      editorMode: 'native',
      exportMode: 'native',
    }), false)
    const professional = typographyControlCss(typography({
      editorMode: 'native',
      exportMode: 'professional',
    }), false)
    const inherited = typographyControlCss(typography({
      editorMode: 'professional',
      exportMode: 'inherit',
    }), false)

    expect(native).toBe('')
    expect(professional).toContain('@media print')
    expect(professional).toContain('body #write')
    expect(inherited).toContain('body:not(.typora-export) #write')
    expect(inherited).toContain('@media print')
  })
})

it('resolves document and folder overrides before choosing native or professional output', () => {
  const key = 'inkchapter.layout.typography'
  const storage = new Map([
    [key, JSON.stringify({editorMode:'professional', exportMode:'professional', size:14})],
    [key+':d:/folder', JSON.stringify({exportMode:'native'})],
    [key+':d:/folder/a.md', JSON.stringify({editorMode:'native', exportMode:'inherit'})],
    [key+':d:/folder/b.md', JSON.stringify({exportMode:'inherit'})],
  ])
  vi.stubGlobal('localStorage', {getItem: (k: string) => storage.get(k)})
  try {
    expect(exportTypography(documentTypography('d:/folder/a.md'))).toBeUndefined()
    expect(exportTypography(documentTypography('d:/folder/b.md'))?.size).toBe(14)
    expect(exportTypography(documentTypography('d:/folder/c.md'))).toBeUndefined()
    expect(exportTypography(documentTypography('d:/other/c.md'))?.size).toBe(14)
  } finally { vi.unstubAllGlobals() }
})

it('resolves a table independently from body presentation and clears custom chrome on native',()=>{
  const key='inkchapter.layout.typography', path='d:/folder/t.md'
  const layers=new Map<string,string>()
  vi.stubGlobal('localStorage',{getItem:(k:string)=>layers.get(k) ?? null})
  try {
    expect(documentTypography(path).tableStyle).toBe('native')
    layers.set(key,JSON.stringify({editorMode:'professional'}))
    expect(documentTypography(path).tableStyle).toBe('grid')
    layers.set(key,JSON.stringify({tableStyle:'grid',exportMode:'native'}))
    layers.set(key+':d:/folder',JSON.stringify({tableStyle:'invalid'}))
    expect(documentTypography(path).tableStyle).toBe('grid')
    layers.set(key+':'+path,JSON.stringify({tableStyle:'three-line'}))
    const t=documentTypography(path)
    expect(t.tableStyle).toBe('three-line')
    const css=typographyControlCss(t,false)
    expect(css).toContain('1.5pt solid currentColor')
    expect(css).not.toContain('> h1{')
    expect(typographyControlCss(typography({editorMode:'professional',tableStyle:'native'}),false)).not.toContain('border-collapse:collapse')
  } finally { vi.unstubAllGlobals() }
})

it.each(['collapsed','expanded','hidden'])('keeps %s global, display changes local and the native node intact',initial=>{
  const area=document.createElement('div'); area.id='write';document.body.append(area)
  const native=document.createElement('pre'); native.className='md-meta-block';native.setAttribute('mdtype','meta_block')
  native.textContent='review: original # keep';area.append(native)
  let key='first'
  const state={managed:true,composing:false}
  const storage='inkchapter.layout.typography.frontMatterDisplay'
  if (initial!=='collapsed') localStorage.setItem(storage,initial)
  const c=new TypographyControl(()=>key,()=>false,state as unknown as DocumentPropertiesSession)
  const bar=()=>area.querySelector<HTMLElement>('.inkchapter-meta-bar')
  const mode=()=>bar()?.dataset.mode
  const click=(index:number)=>(bar()!.children[index] as HTMLButtonElement).click()
  try {
    c.syncMetadata(native); c.syncMetadata(native)
    expect(area.childElementCount).toBe(2);expect(mode()).toBe(initial)
    if (initial==='hidden') c.showProperties()
    if (mode()==='collapsed') click(0)
    expect(mode()).toBe('expanded')
    state.composing=true;click(1);expect(mode()).toBe('expanded');state.composing=false
    click(0); expect(mode()).toBe('collapsed');click(1);expect(mode()).toBe('hidden')
    c.showProperties();expect(mode()).toBe('collapsed');click(0);click(1);expect(mode()).toBe('hidden')
    document.body.classList.add('typora-sourceview-on');c.syncMetadata(null);expect(bar()).toBeNull()
    document.body.classList.remove('typora-sourceview-on');c.syncMetadata(native);expect(mode()).toBe('hidden')
    const replacement=native.cloneNode(true) as Element;native.replaceWith(replacement);c.syncMetadata(replacement)
    expect(mode()).toBe('hidden');expect(area.lastElementChild).toBe(replacement)
    c.showProperties();key='second';c.syncMetadata(replacement);expect(mode()).toBe(initial)
    c.syncMetadata(null);expect(bar()).toBeNull();c.syncMetadata(replacement);expect(mode()).toBe(initial)
    state.managed=false;c.syncMetadata(replacement);expect(bar()).toBeNull()
    expect(replacement.textContent).toBe('review: original # keep')
    expect(localStorage.getItem(storage)).toBe(initial==='collapsed'?null:initial)
    state.managed=true;c.syncMetadata(replacement);c.dispose();expect(bar()).toBeNull()
  } finally { c.dispose();area.remove();document.body.classList.remove('typora-sourceview-on');localStorage.clear() }
})
