import { expect, it, vi } from 'vitest'
import { UiConfiguration } from './ui-configuration'
import { WorkflowLibrary } from './workflow-library'

it('isolates future versions without executing, leaking or overwriting them when editing a compatible workflow', () => {
  const future = { name: 'future', definition: { schema: 2, extra: 'unrecognized-data' } }
  let data: unknown = { schema: 1, items: [future] }
  const store = { configurationRevision: 0, storedUi: () => ({}), commitUi: vi.fn(), storedWorkflows: () => data,
    commitWorkflows(next: unknown, check: () => void) { check(); data = next; this.configurationRevision++ } }
  const book = new WorkflowLibrary(new UiConfiguration({ store, enabled: () => true, generation: () => 1,
    tocKey: () => 'doc', checkKey: () => 'doc', refresh: vi.fn() }))
  const list = book.list()
  expect(list.items).toEqual([{ name: 'future', unavailable: 'VERSION_INCOMPATIBLE' }])
  expect(() => book.inspect('future')).toThrow('VERSION_INCOMPATIBLE')
  const definition = { schema: 1, steps: [{ id: 'read', action: 'document.read', input: {}, schemaVersion: 1 }] }
  const next = book.write('create','paper',list.configVersion,definition,vi.fn())
  expect(book.inspect('paper').definition).toEqual(definition)
  expect(() => book.write('update','future',next.configVersion,definition,vi.fn())).toThrow('VERSION_INCOMPATIBLE')
  expect(() => book.write('delete','paper',list.configVersion,undefined,vi.fn())).toThrow('STALE_PLAN')
  expect(data).toEqual({ schema: 1, items: [future,{ name: 'paper', definition }] })
})
