// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { PluginSettings } from '@typora-community-plugin/core'
import type { InkChapterSettings } from './settings-model'
import type { HeadingNumberingSettings } from '../heading-numbering/heading-types'
import { getPresetLevels } from '../heading-numbering/presets'
import {
  NumberingPersistenceService,
  type NumberingPersistenceDeps,
} from '../heading-numbering/numbering-persistence-service'
import { createDefaultNumberingPersistenceConfig } from '../heading-numbering/numbering-persistence-settings'
import { renderNumberingManagementCard } from './numbering-management-card'

it('removes only InkChapter-owned heading numbers from the settings action', () => {
  const store: Record<string, unknown> = {
    numberingPersistence: createDefaultNumberingPersistenceConfig(),
  }
  const settings = {
    get: (key: string) => store[key],
    set: (key: string, value: unknown) => { store[key] = value },
    save: () => Promise.resolve(),
  } as unknown as PluginSettings<InkChapterSettings>

  let markdown = '# 文档\n\n## 墨章管理编号\n\n## 2.5 手工编号\n'
  const headingSettings: HeadingNumberingSettings = {
    enabled: true,
    headingStructureMode: 'strict',
    showLevelOneNumber: false,
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
  const deps: NumberingPersistenceDeps = {
    settings,
    getDocumentKey: () => 'docs/current.md',
    getMarkdown: () => markdown,
    getHeadingSettings: () => headingSettings,
    getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }),
    reloadContentPreservingUndo: next => { markdown = next },
  }
  const persistence = new NumberingPersistenceService(deps)
  persistence.setSettings({ storageMode: 'source', existingNumberPolicy: 'preserve' })
  expect(persistence.resynchronizeAll().status).toBe('APPLIED')
  expect(markdown).toContain('## 1. 墨章管理编号')
  expect(markdown).toContain('## 2.5 手工编号')

  const container = document.createElement('div')
  renderNumberingManagementCard({ container, persistence })
  const remove = Array.from(container.querySelectorAll('button'))
    .find(button => button.textContent === '移除墨章管理的源码编号')
  expect(remove).toBeDefined()

  remove!.click()

  expect(markdown).toContain('## 墨章管理编号')
  expect(markdown).not.toContain('## 1. 墨章管理编号')
  expect(markdown).toContain('## 2.5 手工编号')
  expect(container.textContent).toContain('已移除 1 个墨章管理的编号')
})
