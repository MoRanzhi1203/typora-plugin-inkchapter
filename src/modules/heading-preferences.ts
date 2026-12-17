import { SettingTab } from '@typora-community-plugin/core'
import type { PackageHost } from './package-host'
import { PRESET_LIST, getPresetLevels } from '../heading-numbering/presets'
import { deriveModeMirror, resolveHeadingStructure } from '../heading-numbering/heading-structure'
import { resolveEffectiveSettings, saveHeadingSettings } from '../heading-numbering/heading-numbering-scope-store'
import { readHeadingStore } from './heading-scope'
import { hasExplicitDocumentHeadingFormat } from '../heading-numbering/heading-display-plan'
import { isAdaptiveNumberingStyleExplicit } from '../heading-numbering/numbering-persistence-settings'
import { planHeadingNumberPersistence } from '../heading-numbering/heading-number-persistence'
import type { SourceSession } from './source-session'
import { reviewHeadings, describeHeadings, ReviewError } from './heading-source-review'
import './heading-preferences.scss'
import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'

type Prefs = PackageHost['settings']
export class HeadingPage extends SettingTab {
  get name() { return '标题编号' }
  private global = false
  constructor(private prefs: Prefs, private key: () => string | null, private persistence: NumberingPersistenceService,
    private signal: AbortSignal, private session: SourceSession) { super() }
  onhide() { this.containerEl.replaceChildren() }
  onshow() {
    this.onhide()
    const { prefs, persistence } = this
    const generation = this.session.generation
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
    const fixed = hasExplicitDocumentHeadingFormat(original, local)
    const configured = isAdaptiveNumberingStyleExplicit(persistence.getConfig(), local)
    const algorithm = saved.existingNumberPolicy !== 'adaptive' ? 'legacy'
      : !configured || saved.adaptiveNumberingStyle === 'document' ? 'document' : 'plugin'
    const choices: [string,string][] = [['document','自动识别文档格式'], ['plugin','按设置格式补齐']]
    if (algorithm === 'legacy') {
      const names = { adopt: '接管', replace: '替换', preserve: '保留', 'detect-only': '仅检测', adaptive: '自适应' }
      choices.unshift(['legacy', '沿用原策略 · ' + names[saved.existingNumberPolicy]])
    }
    const adaptive = choose('已有编号', choices, algorithm)
    const timing = saved.storageMode === 'render' ? 'render' : saved.storageMode === 'export' ? 'export' : saved.syncTiming
    const timings: [string,string][] = [['render','仅显示'],['save','保存时写入'],['manual','手动写入'],['edit','编辑时同步']]
    if (timing === 'export') timings.unshift(['export', '仅导出副本'])
    const write = choose('写入 Markdown', timings, timing)
    const protectedBy = local ? initial.local?.protectManagedNumbers : initial.global.protectManagedNumbers
    const protection = protectedBy == null ? 'inherit' : protectedBy ? 'on' : 'off'
    const protect = choose('保护已托管的标题编号', [
      ...(local ? [['inherit', '继承全局（' + (initial.global.protectManagedNumbers ? '开启' : '关闭') + '）'] as [string,string]] : []),
      ['on', '开启'], ['off', '关闭'],
    ], protection)
    const draft = () => {
      const preset = PRESET_LIST.find(p => p.key === style.value && p.key !== values.preset)
      const next = { ...values, enabled: enabled.checked }
      if (mode.value !== resolveHeadingStructure(values).mode) Object.assign(next,
        deriveModeMirror(mode.value === 'loose' ? 'loose' : 'strict'), { headingStructureConfigured: true })
      if (preset) {
        next.preset = preset.key; next.levels = getPresetLevels(preset.key); next.customDefinition = next.levels
        next.formatSource = { type: 'built-in' as const, presetId: preset.key }
      }
      return { preset, next }
    }
    const preview = document.createElement('div')
    preview.className = 'ic-heading-summary'
    const showDraft = () => {
      const { preset, next } = draft()
      const example = planHeadingNumberPersistence('# 文档\n## 引言\n### 方法\n## 结论', next, { mode: 'source', policy: 'preserve' })
      const format = next.enabled ? example.headings.map(h => h.after.replace(/^#+\s+/, '')).join('  /  ') : '已关闭'
      const rule = fixed || (local && preset) ? '本稿指定格式优先。' : adaptive.value === 'document' ? '可靠的文档格式优先。' : ''
      preview.textContent = '格式示例：' + format + '。' + rule + (write.value === 'render' ? '仅显示模式不会把新编号写入原稿。' : '')
    }
    const unchanged = () => !this.session.disposed && this.session.generation === generation && id === this.key() && JSON.stringify(readHeadingStore(prefs)) === JSON.stringify(original)
      && JSON.stringify(readPersistence()) === JSON.stringify(initial)
    const dirty = () => enabled.checked !== values.enabled || style.value !== values.preset || mode.value !== resolveHeadingStructure(values).mode
      || write.value !== timing || protect.value !== protection || adaptive.value !== algorithm
    const review = document.createElement('div')
    for (const control of [enabled, style, mode, write, protect, adaptive]) control.addEventListener('change', () => {
      review.replaceChildren(); showDraft()
    })
    showDraft()
    this.containerEl.append(preview)
    if (local) {
      const summary = document.createElement('div')
      summary.className = 'ic-heading-summary'
      const origin = initial.local?.storageMode !== undefined || initial.local?.syncTiming !== undefined ? '当前文档' : '全局默认'
      try {
        const plan = persistence.planCurrent()
        summary.textContent = '写入来源：' + origin + '。' + (plan ? describeHeadings(plan) : '当前无法读取标题。')
      } catch { summary.textContent = '文档正在切换，请稍后重新打开设置。' }
      this.containerEl.append(summary)
    }
    const actions = document.createElement('div')
    actions.className = 'ic-heading-actions'
    this.containerEl.append(actions)
    const status = document.createElement('div')
    status.setAttribute('role','status')
    const control = (text: string, action: () => void) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = text
      b.onclick = () => {
        if (this.signal.aborted || !b.isConnected) return
        if (!unchanged()) {
          status.textContent = '文档或设置已变化，请取消后重新确认。'; return
        }
        action(); this.onshow()
      }
      actions.append(b)
    }
    control('应用', () => {
      const { preset, next } = draft()
      if (preset || enabled.checked !== values.enabled || mode.value !== resolveHeadingStructure(values).mode) {
        prefs.set('headingNumberingScopes', saveHeadingSettings(original, { scope, documentKey: local, settings: next,
          formatSource: preset ? next.formatSource : undefined }))
      }
      if (write.value !== timing || protect.value !== protection || adaptive.value !== algorithm) {
        persistence.setSettings({
          ...(adaptive.value === algorithm ? {} : { existingNumberPolicy: 'adaptive',
            adaptiveNumberingStyle: adaptive.value === 'document' ? 'document' : 'plugin' }),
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
    actions.append(cancel)
    this.containerEl.append(status, review)
    if (!local) return
    const operation = (action: 'adopt' | 'remove', title: string) => {
      const start = document.createElement('button')
      start.type = 'button'; start.textContent = title
      start.onclick = () => {
        if (this.signal.aborted || !start.isConnected) return
        review.replaceChildren(); status.textContent = ''
        if (!unchanged()) { status.textContent = '文档或设置已变化，请取消后重新确认。'; return }
        if (dirty()) { status.textContent = '请先应用或取消设置更改。'; return }
        try {
          const plan = reviewHeadings(action, this.session, persistence)
          const message = document.createElement('p')
          message.textContent = plan.summary
          review.append(message)
          if (plan.patches.length) {
            const lines = document.createElement('div')
            lines.className = 'ic-heading-changes'
            let cursor = 0
            const more = document.createElement('button')
            more.type = 'button'
            const appendBatch = () => {
              const end = Math.min(cursor + 100, plan.patches.length)
              for (; cursor < end; cursor++) {
                const patch = plan.patches[cursor], line = document.createElement('div')
                line.textContent = '第 ' + patch.line + ' 行：' + patch.before + ' → ' + patch.after
                lines.append(line)
              }
              if (cursor === plan.patches.length) more.remove()
              else more.textContent = '查看更多（还剩 ' + (plan.patches.length - cursor) + ' 处）'
            }
            more.onclick = appendBatch
            review.append(lines, more); appendBatch()
          }
          const buttons = document.createElement('div')
          buttons.className = 'ic-heading-actions'
          const ok = document.createElement('button'), back = document.createElement('button')
          ok.type = back.type = 'button'
          ok.textContent = action === 'adopt' ? '确认接管' : '确认移除'
          back.textContent = '放弃操作'
          back.onclick = () => { review.replaceChildren(); start.focus() }
          ok.onclick = () => {
            if (this.signal.aborted || !ok.isConnected) return
            review.replaceChildren()
            if (!unchanged() || dirty()) { status.textContent = '文档或设置已变化，请重新预览。'; return }
            try {
              const result = plan.apply()
              if (!result.ok) { status.textContent = '未完成操作，请检查文档和写入状态。'; return }
              this.onshow()
              this.session.tasks.info(result.detail ?? '已更新标题编号归属。')
            } catch (error) { status.textContent = error instanceof ReviewError ? error.message : '无法核对文档，请重新预览。' }
          }
          buttons.append(back, ok); review.append(buttons); back.focus()
        } catch (error) { status.textContent = error instanceof ReviewError ? error.message : '无法读取当前文档，请稍后再试。' }
      }
      actions.append(start)
    }
    operation('adopt', '接管已有编号…')
    operation('remove', '移除托管编号…')
  }
}
