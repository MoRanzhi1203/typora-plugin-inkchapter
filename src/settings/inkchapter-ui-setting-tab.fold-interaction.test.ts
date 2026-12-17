// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { InkChapterUiSettingTab } from './inkchapter-ui-setting-tab'
import { resolveUiSettings } from './default-settings'
import type { InkChapterUiSettings } from './settings-model'

describe('InkChapter folding settings interaction', () => {
  it('offers code preview length and saves only the retained settings', () => {
    let ui = resolveUiSettings(undefined)
    const writes: InkChapterUiSettings[] = []
    const tab = new InkChapterUiSettingTab({
      read: () => ui,
      write: next => {
        ui = next
        writes.push(next)
      },
    })
    tab.onshow()

    expect(tab.containerEl.querySelector('[data-setting-name$="折叠方式"]')).toBeNull()
    const lines = tab.containerEl.querySelector<HTMLSelectElement>(
      '[data-setting-name="代码块折叠预览行数"] select',
    )!
    expect(lines.value).toBe('10')
    lines.value = '5'
    lines.dispatchEvent(new Event('change', { bubbles: true }))
    expect(ui.codeBlockPreviewLines).toBe(5)
    expect(writes).toHaveLength(1)
  })
})
