/**
 * V5.0 — 图片设置页「三级作用域」UI 契约（源码级）。
 *
 * 框架的 `SettingTab` 运行时入口只在 Typora 宿主中存在（包本身没有 main），
 * 因此这里锁定设置页与作用域 store 之间的接线契约；作用域解析本身由
 * `image-scope-settings.test.ts` / `image-document-scope-service.test.ts` 做真实执行测试。
 */
import { describe, expect, it, vi } from 'vitest'
import { resolveImageSettings } from '../image-management/image-settings'
import { ImageManagementSettingTab } from './image-management-setting-tab'

vi.mock('@typora-community-plugin/core', () => ({ SettingTab: class {} }))
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = readFileSync(
  resolve(process.cwd(), 'src/settings/image-management-setting-tab.ts'),
  'utf8',
)

describe('IMAGE-SETTINGS-SCOPE contract', () => {
  it('renders a dedicated three-level scope section', () => {
    expect(source).toContain("addSettingTitle('生效范围（全局 → 文件夹 → 当前文档）')")
    expect(source).toContain('renderScopeSection')
    expect(source).toContain('inkchapter-scope-panel')
    expect(source).toContain('inkchapter-scope-row')
    expect(source).toContain('inkchapter-scope-origin')
  })

  it('exposes all overridable fields in the document scope form', () => {
    expect(source).toContain("addRow('文档资源目录'")
    expect(source).toContain("addRow('引用模式'")
    expect(source).toContain("addRow('上传服务'")
    expect(source).toContain("addRow('插入本地图后自动上传'")
    expect(source).toContain("addRow('插入远程图后自动本地化'")
    expect(source).toContain("addRow('图片命名策略'")
  })

  it('writes through the host scope API instead of local-only state', () => {
    expect(source).toContain('this.host.setDocumentScope(next, ctx)')
    expect(source).toContain('this.host.setFolderScope(overrides, ctx)')
    expect(source).toContain('this.host.clearDocumentScope(ctx)')
    expect(source).toContain('this.host.clearFolderScope(ctx)')
    expect(source).toContain('this.host.getScopeContext()')
  })

  it('preserves scroll position across full-page rebuilds', () => {
    expect(source).toContain('preserveSettingsScroll(this.containerEl')
    expect(source).toContain("this.containerEl.classList.add('inkchapter-settings'")
  })

  it('shows the inherited origin for every field instead of a bare value', () => {
    expect(source).toContain('scopeOriginLabel')
    expect(source).toContain("'覆盖：当前文档'")
    expect(source).toContain("'继承：当前文件夹'")
    expect(source).toContain("'继承：全局默认'")
  })
})

it('retires the old scope controls immediately and ignores a late read after switching same-name files', async () => {
  const { window } = new (require('jsdom').JSDOM)('<section></section>')
  vi.stubGlobal('document', window.document)
  vi.stubGlobal('Option', window.Option)
  try {
    const panel = document.querySelector('section')!
    const tab = Object.create(ImageManagementSettingTab.prototype)
    const context = (folder: string) => ({ documentPath: folder + '/same.md', folderPath: folder,
      documentOverride: folder === 'a' ? { documentResourceDirectory: '751' } : null })
    let finish!: (ctx: unknown) => void
    const slow = new Promise(resolve => { finish = resolve })
    Object.assign(tab, { scopePanelEl: panel, scopeRequest: 0, scopeContext: context('a'),
      host: { getScopeContext: vi.fn().mockReturnValueOnce(slow).mockResolvedValue(context('b')) } })
    tab.renderScopePanel()
    const old = panel.querySelector('input')!
    expect(old.value).toBe('751')
    const prior = tab.loadScopeContext()
    tab.documentChanged()
    expect(old.isConnected).toBe(false)
    await Promise.resolve()
    await Promise.resolve()
    finish(context('a'))
    await prior
    expect(panel.querySelector('.inkchapter-scope-meta')!.textContent).toContain('b/same.md')
    expect(panel.querySelector('input')!.value).toBe('')
    expect(panel.querySelector('.inkchapter-scope-origin')!.textContent).toBe('继承：全局默认')
  } finally { vi.unstubAllGlobals(); window.close() }
})

function remoteTab() {
  const { window } = new (require('jsdom').JSDOM)('<section></section>')
  vi.stubGlobal('Option', window.Option)
  const panel = window.document.querySelector('section') as HTMLElement
  const tab = Object.create(ImageManagementSettingTab.prototype)
  const shared = 'inkchapter.github.shared-fixture'
  let settings = resolveImageSettings({ defaultRemoteProfileId: 'one', remoteProfiles: ['one','two'].map(id => ({
    remoteProfileId: id, owner: 'local-test', repository: id, credentialReferenceId: shared, enabled: true,
    provider: 'github', branch: '', remoteDirectory: '', urlStrategy: 'raw', customUrlBase: '',
  })) })
  const control = (type: string, setup: (el: HTMLElement) => void) => {
    const el = window.document.createElement(type)
    panel.append(el)
    setup(el)
  }
  const host = { read: () => settings, write: (next: typeof settings) => { settings = next }, notify: vi.fn(),
    getCredentialStatus: vi.fn().mockResolvedValue({ configured: false }), deleteCredential: vi.fn() }
  Object.assign(tab, { host, remoteInputs: {}, selectedRemoteProfileId: null, addSettingTitle: vi.fn(),
    addSetting: (build: (s: unknown) => void) => build({ addName: vi.fn(), addBadge: vi.fn(),
      addDescription: (value: unknown) => { if (typeof value === 'function') value(window.document.createElement('div')) },
      addSelect: control.bind(null,'select'), addButton: control.bind(null,'button'),
      addInput: (_type: string, setup: (el: HTMLElement) => void) => control('input',setup),
    }),
    render: () => { panel.replaceChildren(); tab.renderRemoteSection(settings) },
  })
  tab.render()
  return { tab, host, shared, click: (name: string) => Array.from(panel.querySelectorAll('button')).find(b => b.textContent === name)!.click(),
    close: () => { vi.unstubAllGlobals(); window.close() } }
}

it('starts a blank remote profile without inheriting a saved credential or overwriting the default', () => {
  const ui = remoteTab()
  try {
    const before = ui.host.read().remoteProfiles
    ui.click('新增配置')
    expect(ui.tab.remoteInputs.owner.value).toBe('')
    expect(ui.tab.currentRemoteProfile(ui.host.read())).toBeNull()
    ui.tab.remoteInputs.owner.value = 'local-test'
    ui.tab.remoteInputs.repository.value = 'three'
    ui.click('保存远程配置')
    const next = ui.host.read()
    expect(next.remoteProfiles.slice(0,2)).toEqual(before)
    expect(next.remoteProfiles[2].credentialReferenceId).not.toBe(ui.shared)
    expect(next.defaultRemoteProfileId).toBe(next.remoteProfiles[2].remoteProfileId)
  } finally { ui.close() }
})

it('clears only the selected profile and leaves another profile sharing the credential intact', () => {
  const ui = remoteTab()
  try {
    const survivor = ui.host.read().remoteProfiles[1]
    ui.click('清除远程配置')
    expect(ui.host.read().remoteProfiles).toEqual([survivor])
    expect(ui.host.read().defaultRemoteProfileId).toBe('two')
    expect(ui.host.deleteCredential).not.toHaveBeenCalled()
  } finally { ui.close() }
})

it('checks the selected upload target and discards a late approval after a profile change', async () => {
  const ui = remoteTab()
  try {
    const panel = ui.tab.remoteInputs.owner.parentElement as HTMLElement
    const settings = ui.host.read()
    settings.remoteProfiles[1].credentialReferenceId = 'inkchapter.github.second-fixture'
    settings.defaultRemoteProfileId = 'two'
    const select = panel.ownerDocument.createElement('select')
    panel.append(select)
    let release!: (status: {configured: boolean}) => void
    ui.host.getCredentialStatus.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    select.add(new panel.ownerDocument.defaultView!.Option('GitHub', 'github'))
    const pending = ui.tab.changeUploadService(select)
    const requested = ui.host.getCredentialStatus.mock.calls.at(-1)?.[0]
    ui.host.write({ ...settings, defaultRemoteProfileId: 'one' })
    release({ configured: true })
    await pending
    expect(requested).toBe('inkchapter.github.second-fixture')
    expect(ui.host.read()).toMatchObject({ defaultRemoteProfileId: 'one', uploadService: 'none' })
  } finally { ui.close() }
})

it('retains the saved gallery name, visibility and explicit shared credential without copying a secret', async () => {
  const ui = remoteTab()
  try {
    const original = ui.host.read().remoteProfiles[0]
    ui.click('新增配置')
    ui.tab.profileName.value = '插图备份'
    expect(ui.tab.profileVisibility).toBeUndefined()
    ui.tab.remoteInputs.owner.value = 'local-test'
    ui.tab.remoteInputs.repository.value = 'archive'
    ui.click('保存远程配置')
    const saved = ui.host.read().remoteProfiles[2]
    expect(saved).toMatchObject({ name: '插图备份', visibility: 'public', urlStrategy: 'raw' })
    expect(saved.credentialReferenceId).not.toBe(ui.shared)
    const panel = ui.tab.remoteInputs.owner.parentElement as HTMLElement
    const picker = Array.from(panel.querySelectorAll('select')).find(el => el.options[0].textContent?.includes('凭据'))!
    ui.host.getCredentialStatus.mockResolvedValue({ configured: true })
    Object.assign(ui.host, { confirm: () => true })
    picker.value = original.remoteProfileId
    await picker.onchange!.call(picker, new panel.ownerDocument.defaultView!.Event('change'))
    expect(ui.host.read().remoteProfiles[2]).toEqual({ ...saved, credentialReferenceId: ui.shared })
    expect(ui.host.read().remoteProfiles[0]).toEqual(original)
    expect(ui.host.deleteCredential).not.toHaveBeenCalled()
  } finally { ui.close() }
})
