import { expect, it, vi } from 'vitest'
import type { App, PluginManifest } from '@typora-community-plugin/core'
import { normalizeObjectNumberPersistenceConfig } from '../heading-numbering/object-number-persistence-settings'
import { normalizeNumberingPersistenceConfig } from '../heading-numbering/numbering-persistence-settings'
import { InkChapterPluginSettings } from './inkchapter-plugin-settings'

vi.mock('@typora-community-plugin/core', () => ({
  PluginSettings: class {
    filename = 'data/inkchapter'
    version = 1
    _data = Object.create({ inherited: true })
    get(key: string) { return this._data[key] }
    set(key: string, value: unknown) { this._data[key] = value; this.save() }
    save() { throw Error('unexpected delayed framework save') }
  },
}))

function setup() {
  const writes: Array<{ dir: string; data: string }> = []
  const release: Array<() => void> = []
  const config = {
    configDir: 'first',
    writeConfigJson(_name: string, value: unknown) {
      writes.push({ dir: this.configDir, data: JSON.stringify(value) })
      return new Promise<void>(resolve => release.push(resolve))
    },
  }
  const settings = new InkChapterPluginSettings({ config } as unknown as App, {} as PluginManifest, 1)
  return { settings, config, writes, finish: async () => { release.shift()!(); await Promise.resolve() } }
}

it('allows a workflow to recognize ledger-only revisions without hiding settings or vault changes', () => {
  const { settings, config } = setup()
  const pin = settings.pinPreferences(normalizeNumberingPersistenceConfig)
  settings.set('numberingPersistence',{ schemaVersion: 1, globalOrigin: 'NEW_DEFAULT',
    global: { storageMode: 'source', syncTiming: 'save', existingNumberPolicy: 'adaptive', adaptiveNumberingStyle: 'plugin',
      protectManagedNumbers: true, dedupeProjectedNumbers: true }, documentOverrides: {}, ownership: { doc: {} } })
  expect(pin()).toBe(true)
  const current = settings.get('numberingPersistence')
  settings.set('numberingPersistence',{ ...current, documentOverrides: { doc: { syncTiming: 'manual' } } })
  expect(pin()).toBe(false)
  const other = settings.pinPreferences(normalizeNumberingPersistenceConfig)
  config.configDir = 'another'
  expect(other()).toBe(false)
})

it('accepts only the object ledger under an object workflow pin', () => {
  const { settings } = setup()
  const pin = settings.pinPreferences(value => value,normalizeObjectNumberPersistenceConfig)
  const before = normalizeObjectNumberPersistenceConfig(undefined)
  settings.set('objectNumberingPersistence',{ ...before,ownership:{ doc:{} } })
  expect(pin()).toBe(true)
  const isolated = setup().settings
  const heading = normalizeNumberingPersistenceConfig(undefined)
  isolated.set('numberingPersistence',heading)
  const onlyObjects = isolated.pinPreferences(value => value,normalizeObjectNumberPersistenceConfig)
  isolated.set('numberingPersistence',{ ...heading,ownership:{ doc:{} } })
  expect(onlyObjects()).toBe(false)
  settings.set('objectNumberingPersistence',{ ...before,global:{ ...before.global,codeOnly:false } })
  expect(pin()).toBe(false)
})

it.each(['switch', 'dispose'])('never redirects a pending settings write on %s', async event => {
  const { settings, config, writes, finish } = setup()
  settings.set('schemaVersion', 1)
  settings.set('schemaVersion', 2)
  if (event === 'switch') config.configDir = 'second'
  else settings.dispose()
  await finish()
  settings.set('schemaVersion', 3)
  expect(writes.map(w => w.dir)).toEqual(['first', 'first'])
  expect(writes.map(w => JSON.parse(w.data).settings.schemaVersion)).toEqual([1, 2])
  await finish()
  expect(writes).toHaveLength(2)
})

it('serializes overlapping writes and persists the latest values without inherited defaults', async () => {
  const { settings, writes, finish } = setup()
  settings.set('schemaVersion', 1)
  settings.set('schemaVersion', 2)
  settings.set('schemaVersion', 3)
  expect(writes).toHaveLength(1)
  await finish()
  expect(writes).toHaveLength(2)
  expect(JSON.parse(writes[1].data)).toEqual({ version: 1, settings: { schemaVersion: 3 } })
  await finish()
  expect(writes).toHaveLength(2)
})

it('retains the accepted nested settings when a detached tab mutates the old object', async () => {
  const { settings, config, writes, finish } = setup()
  settings.set('schemaVersion', 1)
  const ui = { docViewMenu: { closeAll: true } } as const
  settings.set('ui', ui)
  config.configDir = 'second'
  settings.dispose()
  Object.assign(ui.docViewMenu, { closeAll: false })
  await finish()
  expect(writes[1]?.dir).toBe('first')
  expect(JSON.parse(writes[1].data).settings.ui.docViewMenu.closeAll).toBe(true)
  await finish()
})

it('reopens a still-writing vault from its latest accepted values, then drains in order', async () => {
  const { settings, config, writes, finish } = setup()
  const reopen = () => new InkChapterPluginSettings({ config } as unknown as App, {} as PluginManifest, 1)
  settings.set('schemaVersion', 1)
  settings.set('schemaVersion', 2)
  settings.dispose()
  config.configDir = 'second'
  const other = reopen()
  expect(other.get('schemaVersion')).toBeUndefined()
  other.dispose()
  config.configDir = 'first'
  const next = reopen()
  expect(next.get('schemaVersion')).toBe(2)
  next.set('ui', { codeBlockPreviewLines: 10 })
  settings.set('schemaVersion', 3)
  expect(writes).toHaveLength(1)
  await finish()
  expect(writes.map(w => w.dir)).toEqual(['first', 'first'])
  expect(JSON.parse(writes[1].data).settings).toEqual({ schemaVersion: 2, ui: { codeBlockPreviewLines: 10 } })
  await finish()
  // Once drained, the next load must use the repository again.
  expect(reopen().get('schemaVersion')).toBeUndefined()
})
