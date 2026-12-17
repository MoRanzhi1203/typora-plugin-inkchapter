import { expect, it, vi } from 'vitest'
import type { App } from '@typora-community-plugin/core'
import { documentKeyReader } from './document-context'

const live = vi.hoisted(() => ({ filePath: '' }))
vi.mock('typora', () => ({ File: { bundle: live } }))

it('shares the full heading scope without changing the normalized lock key or borrowing a stale editor path', () => {
  const app = { workspace: { activeFile: 'C:/Notes/论文/Study.MD' }, vault: { path: 'C:/Notes' } } as App
  live.filePath = 'c:/notes/论文/study.md'
  const saved = new Set<string>()
  const id = documentKeyReader(app, key => saved.has(key))
  expect(documentKeyReader(app)()).toBe('论文/study.md')
  expect(id()).toBe('论文/Study.MD')
  saved.add('论文/study.md')
  expect(id()).toBe('论文/study.md')
  saved.add('论文/Study.MD')
  expect(id()).toBe('论文/Study.MD')
  live.filePath = 'C:/Elsewhere/论文/Study.MD'
  expect(id()).toBeNull()
  live.filePath = ''
  expect(id()).toBeNull()
})
