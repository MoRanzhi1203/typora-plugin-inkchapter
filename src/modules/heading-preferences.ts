import { SettingTab } from '@typora-community-plugin/core'
import type { PackageHost } from './package-host'
import { PRESET_LIST, getPresetLevels } from '../heading-numbering/presets'
import { deriveModeMirror, resolveHeadingStructure } from '../heading-numbering/heading-structure'
import { resolveEffectiveSettings, saveHeadingSettings } from '../heading-numbering/heading-numbering-scope-store'
import { readHeadingStore } from './heading-scope'
import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'

type Prefs = PackageHost['settings']
export class HeadingPage extends SettingTab {
  get name() { return '标题编号' }
  private global = false
  constructor(private prefs: Prefs, private key: () => string | null, private persistence: NumberingPersistenceService,
    private signal: AbortSignal) { super() }
  onhide() { this.containerEl.replaceChildren() }
  onshow() {
    this.onhide()
    const { prefs, persistence } = this
    const id = this.key(), scope = id && !this.global ? 'document' : 'global'
    const original = readHeadingStore(prefs), local = scope === 'document' ? id : null
    const { effectiveSettings: values, source } = resolveEffectiveSettings(original, local, prefs.get('formatLibrary'))
    const readPersistence = () => {
      const config = persistence.getConfig()
      return { global: config.global, local: local ? config.documentOverrides[local] : undefined }
    }
    const initial = readPersistence()
    const saved = local ? persistence.getSettings() : initial.global
    const choose = (name: string, choices: [string,string][], initial: string, change?: (next: string) => void) => {
      let menu!: HTMLSelectElement
      this.addSetting(row => { row.addName(name); row.addSelect(el => {
        menu = el; el.setAttribute('aria-label', name)
        for (const [key, text] of choices) el.add(new Option(text, key))
        el.value = initial
        el.onchange = () => change?.(el.value)
      }) })
      return menu
    }
    choose('设置范围', [...(id ? [['document','当前文档'] as [string,string]] : []), ['global','全局默认']], scope,
      value => { this.global = value === 'global'; this.onshow() })
    let enabled!: HTMLInputElement
    this.addSetting(row => {
      row.addName('标题自动编号')
      row.addDescription('生效来源：' + (source === 'document' ? '当前文档' : '全局默认') + '。关闭后保留已有源码编号。')
      row.addCheckbox(el => { enabled = el; el.checked = values.enabled; el.setAttribute('aria-label', '标题自动编号') })
    })
    const mode = choose('标题结构', [['strict','严格 · 从 H2 开始'],['loose','宽松 · 从 H1 开始']], resolveHeadingStructure(values).mode)
    const options: [string,string][] = PRESET_LIST.map(p => [p.key,p.name])
    if (values.preset === 'custom') options.unshift(['custom','当前自定义格式'])
    const style = choose('编号格式', options, values.preset)
    const timing = saved.storageMode === 'render' ? 'render' : saved.syncTiming
    const write = choose('写入 Markdown', [['render','仅显示'],['save','保存时写入'],['manual','手动写入'],['edit','编辑时同步']], timing)
    const protectedBy = local ? initial.local?.protectManagedNumbers : initial.global.protectManagedNumbers
    const protection = protectedBy == null ? 'inherit' : protectedBy ? 'on' : 'off'
    const protect = choose('保护已托管的标题编号', [
      ...(local ? [['inherit', '继承全局（' + (initial.global.protectManagedNumbers ? '开启' : '关闭') + '）'] as [string,string]] : []),
      ['on', '开启'], ['off', '关闭'],
    ], protection)
    const status = document.createElement('div')
    status.setAttribute('role','status')
    const control = (text: string, action: () => void) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = text
      b.onclick = () => {
        if (this.signal.aborted || !b.isConnected) return
        if (id !== this.key() || JSON.stringify(readHeadingStore(prefs)) !== JSON.stringify(original)
            || JSON.stringify(readPersistence()) !== JSON.stringify(initial)) {
          status.textContent = '文档或设置已变化，请取消后重新确认。'; return
        }
        action(); this.onshow()
      }
      this.containerEl.append(b)
    }
    control('应用', () => {
      const preset = PRESET_LIST.find(p => p.key === style.value && p.key !== values.preset)
      const next = { ...values, enabled: enabled.checked }
      if (mode.value !== resolveHeadingStructure(values).mode) Object.assign(next, deriveModeMirror(mode.value === 'loose' ? 'loose' : 'strict'), { headingStructureConfigured: true })
      if (preset) {
        next.preset = preset.key; next.levels = getPresetLevels(preset.key); next.customDefinition = next.levels
        next.formatSource = { type: 'built-in', presetId: preset.key }
      }
      if (preset || enabled.checked !== values.enabled || mode.value !== resolveHeadingStructure(values).mode) {
        prefs.set('headingNumberingScopes', saveHeadingSettings(original, { scope, documentKey: local, settings: next,
          formatSource: preset ? next.formatSource : undefined }))
      }
      if (write.value !== timing || protect.value !== protection) {
        persistence.setSettings({
          ...(write.value === timing ? {} : write.value === 'render'
            ? { storageMode: 'render', syncTiming: 'manual' }
            : { storageMode: 'source', syncTiming: write.value === 'save' ? 'save' : write.value === 'edit' ? 'edit' : 'manual' }),
          ...(protect.value === protection ? {} : { protectManagedNumbers: protect.value === 'inherit' ? undefined : protect.value === 'on' }),
        }, scope)
      }
    })
    if (local) control('恢复继承', () => {
      const current = original.documentOverrides[local]
      if (current) {
        const { settings, formatSource, ...rest } = current
        const overrides = { ...original.documentOverrides }
        if (settings?._overrides && !rest.headingOverrides) rest.headingOverrides = settings._overrides
        if (Object.keys(rest).some(k => k !== 'updatedAt')) overrides[local] = rest
        else delete overrides[local]
        prefs.set('headingNumberingScopes', { ...original, documentOverrides: overrides })
      }
      if (persistence.hasDocumentOverride()) persistence.clearDocumentOverride()
    })
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '取消'
    cancel.onclick = () => this.onshow()
    this.containerEl.append(cancel, status)
  }
}
