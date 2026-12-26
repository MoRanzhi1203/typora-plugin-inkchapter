import { expect, it, vi } from 'vitest'
import { UiConfiguration } from './ui-configuration'
import type { InkChapterUiSettings } from './settings-model'
import { resolveHeadingChecks } from './independent-controls'

const change = (key: string, value: unknown, scope = 'global') => ({ key, scope, value })
function fixture() {
  let generation = 1, key = 'first-vault-note', check = true
  let ui: Partial<InkChapterUiSettings> = { bodyTocOverrides: { 'other-private-note': false },
    headingCheckOverrides: { 'first-vault-note': { requireTitle: true } } }
  const commitUi = vi.fn((next: Partial<InkChapterUiSettings>, validate: () => void) => {
    validate(); ui = next; store.configurationRevision++
  })
  const store = { configurationRevision: 0, storedUi: () => ui, commitUi }
  const host = { store, enabled: (id: string) => id !== 'check' || check,
    generation: () => generation, tocKey: () => key, checkKey: () => key, refresh: vi.fn() }
  const connection = () => new UiConfiguration(host)
  const config = connection()
  const get = (name: string) => config.inspect().items.find(item => item.key === name)
  const write = (...changes: unknown[]) => config.apply(config.inspect().configVersion,changes,false,() => {})
  return { config, store, get, write, connection, read: () => ui, switchDoc: () => { key = 'second' },
    disable: () => { check = false; generation++ }, generation: () => generation++ }
}
it('reports effective UI values, never exposes scope keys, resets inheritance and undoes the whole batch', () => {
  const f = fixture(), initial = f.read(), original = f.config.inspect()
  expect(JSON.stringify(original)).not.toMatch(/private-note|vault-note/)
  expect(f.get('requireTitle')).toMatchObject({ source: 'document', global: false, effective: true })
  const written = f.write(change('requireTitle',null,'document'),change('bodyTocVisible',false,'document'),
    change('codeBlockPreviewLines',5),change('menu.closeAll',false),change('academicCustomWidthPx',1100))
  expect(written.configVersion).not.toBe(original.configVersion)
  expect(f.get('requireTitle')).toMatchObject({ source: 'default', effective: false })
  expect(resolveHeadingChecks(f.read(),'first-vault-note').requireTitle).toBe(false)
  expect(f.get('bodyTocVisible')).toMatchObject({ global: true, effective: false })
  expect(f.get('menu.closeAll')).toMatchObject({ global: false, source: 'global' })
  expect(f.store.commitUi).toHaveBeenCalledTimes(1)
  expect(() => f.connection().apply(written.configVersion,undefined,true,vi.fn())).toThrow('STALE_PLAN')
  expect(f.config.apply(written.configVersion,undefined,true,vi.fn()).canUndo).toBe(false)
  expect(f.read()).toEqual(initial)
})
it.each(['switchDoc','disable','generation','settings'] as const)('invalidates pending version and undo after %s', event => {
  const f = fixture(), result = f.write(change('requireTitle',true))
  if (event === 'settings') f.store.configurationRevision++
  else f[event]()
  expect(() => f.config.apply(result.configVersion,undefined,true,vi.fn())).toThrow('STALE_PLAN')
  if (event === 'disable') expect(f.get('requireTitle')).toBeUndefined()
  expect(f.store.commitUi).toHaveBeenCalledTimes(1)
})
it('rejects the entire batch for unsupported paths, duplicate targets, invalid ranges and wrong scopes', () => {
  const f = fixture(), valid = change('codeBlockPreviewLines',5)
  for (const invalid of [valid,change('codeBlockPreviewLines',7),change('ribbon',true,'document'),change('menu.closeAll','false'),
    change('image.token','x'),change('constructor',true),change('academicCustomWidthPx',1300),{ ...valid, path: 'other' }]) {
    expect(() => f.write(valid,invalid)).toThrow()
  }
  expect(f.store.commitUi).not.toHaveBeenCalled()
})
