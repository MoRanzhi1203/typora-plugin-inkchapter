import { expect, it, vi } from 'vitest'
import { SettingTemplates } from './setting-templates'
import { UiConfiguration } from './ui-configuration'
import type { InkChapterUiSettings } from './settings-model'

const settings = { schema: 1, changes: [{ key: 'codeBlockPreviewLines', scope: 'global', value: 5 },
  { key: 'requireTitle', scope: 'document', value: true }] }
function fixture() {
  let key = 'private-doc', enabled = true, version = '1.0.0', data: unknown
  let ui: Partial<InkChapterUiSettings> = { codeBlockPreviewLines: 10 }
  const store = { configurationRevision: 0, storedTemplates: () => data, storedUi: () => ui,
    commitUi(next: Partial<InkChapterUiSettings>, check: () => void) { check(); ui = next; store.configurationRevision++ },
    commitTemplates: vi.fn((next: unknown, check: () => void) => { check(); data = next; store.configurationRevision++ }) }
  const open = () => new UiConfiguration({ store, generation: () => 1, enabled: () => enabled, moduleVersion: () => version,
    tocKey: () => key, checkKey: () => key, refresh: vi.fn() })
  const config = open(), book = new SettingTemplates(config)
  const write = (method: string, value?: unknown) => book.write(method,'paper',config.inspect().configVersion,value,vi.fn())
  return { book, config, write, store, reopen: () => new SettingTemplates(open()), current: () => ui,
    change: () => { key = 'another' }, disable: () => { enabled = false }, update: () => { version = '1.1.0' },
    replace: (next: unknown) => { data = next } }
}
it('persists a portable definition, previews document overrides, applies once, and undoes as one batch', () => {
  const f = fixture()
  expect(f.write('create',settings).status).toBe('TEMPLATES_VERIFIED')
  const exported = f.reopen().read('inspect','paper')
  expect(exported).toMatchObject({ definition: { ...settings, requires: [{ id: 'check', version: '1.0.0' },{ id: 'code-fold', version: '1.0.0' }] } })
  expect(JSON.stringify(exported)).not.toContain('private-doc')
  expect(f.book.read('preview','paper')).toMatchObject({ diff: [{ before: 10, value: 5 },{ before: null, value: true }] })
  expect(f.current()).toEqual({ codeBlockPreviewLines: 10 })
  expect(f.write('apply').status).toBe('SETTINGS_VERIFIED')
  expect(f.current()).toMatchObject({ headingCheckOverrides: { 'private-doc': { requireTitle: true } } })
  expect(f.write('apply').status).toBe('UNCHANGED')
  f.config.apply(f.config.inspect().configVersion,undefined,true,vi.fn())
  expect(f.current()).toEqual({ codeBlockPreviewLines: 10 })
  expect(f.write('update',settings).status).toBe('UNCHANGED')
  expect(f.write('update',{ ...settings, changes: settings.changes.slice(0,1) }).status).toBe('TEMPLATES_VERIFIED')
  expect(f.write('delete').status).toBe('TEMPLATES_VERIFIED')
  expect(f.reopen().read('list')).toMatchObject({ items: [] })
})
it.each(['change','disable','update'] as const)('rejects an obsolete template preview after %s', event => {
  const f = fixture()
  f.write('create',settings)
  const { configVersion } = f.book.read('preview','paper')
  f[event]()
  expect(() => f.book.write('apply','paper',configVersion,undefined,vi.fn())).toThrow(event === 'update' ? 'CAPABILITY_UNAVAILABLE' : 'STALE_PLAN')
  expect(f.current()).toEqual({ codeBlockPreviewLines: 10 })
})
it('rejects malformed imports, revoked authority and damaged on-disk templates without leaking stored fields', () => {
  const f = fixture()
  for (const data of [{ ...settings, path: 'x' },{ ...settings, changes: [{ key: 'token', scope: 'global', value: true }] },
    { ...settings, requires: [] },{ ...settings, schema: 2 }]) expect(() => f.write('create',data)).toThrow()
  expect(() => f.book.write('create','paper',f.config.inspect().configVersion,settings,() => { throw Error('revoked') })).toThrow('revoked')
  expect(f.store.commitTemplates).not.toHaveBeenCalled()
  f.replace({ schema: 1, items: [{ name: 'broken', definition: { ...settings, secret: 'private' } }] })
  expect(() => f.book.read('inspect','broken')).toThrow('INVALID_REQUEST')
  expect(() => f.write('create',settings)).toThrow()
})
