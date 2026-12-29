import { headingNumberingState } from '../heading-numbering/heading-numbering-state'
import { SettingTab } from '@typora-community-plugin/core'
import type { PackageHost } from './package-host'
import { PRESET_LIST, getPresetLevels } from '../heading-numbering/presets'
import { inheritHeadingFormat, resolveEffectiveSettings, saveHeadingSettings, saveHeadingSwitches } from '../heading-numbering/heading-numbering-scope-store'
import { readHeadingStore } from './heading-scope'
import { hasExplicitDocumentHeadingFormat } from '../heading-numbering/heading-display-plan'
import { isAdaptiveNumberingStyleExplicit } from '../heading-numbering/numbering-persistence-settings'
import { planHeadingNumberPersistence } from '../heading-numbering/heading-number-persistence'
import type { SourceSession } from './source-session'
import { reviewHeadings, describeHeadings, ReviewError } from './heading-source-review'
import './heading-preferences.scss'
import type { HeadingNumberingScopeStore } from '../heading-numbering/heading-types'
import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'

type Prefs = PackageHost['settings']
export class HeadingPage extends SettingTab {
  get name() { return '标题编号' }
  private global = false
  private offSettings?: () => void
  private offDocument?: () => void
  constructor(private prefs: Prefs, private key: () => string | null, private persistence: NumberingPersistenceService,
    private signal: AbortSignal, private session: SourceSession,
    private watchDocument?: (listener: () => void) => () => void,
    private commitSwitches?: (store: HeadingNumberingScopeStore, check: () => void) => void) { super() }
  onhide() {
    this.offSettings?.()
    this.offDocument?.()
    this.offSettings = this.offDocument = undefined
    this.containerEl.replaceChildren()
  }
  onshow() {
    this.onhide()
    const { prefs, persistence } = this
    const generation = this.session.generation
    const id = this.key(), scope = id && !this.global ? 'document' : 'global'
    let original = readHeadingStore(prefs)
    const local = scope === 'document' ? id : null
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
      row.addName('自动维护标题编号')
      row.addDescription('生效来源：' + (source === 'document' ? '当前文档' : '全局默认') + '。关闭后保留已有源码编号。')
      row.addCheckbox(el => { enabled = el; el.checked = values.enabled; el.setAttribute('aria-label', '自动维护标题编号') })
    })
    const start = choose('编号起始层级', [['h2','从 H2 开始'],['h1','从 H1 开始']], values.numberingStart ?? 'h2')
    const hidden: readonly string[] = prefs.get('formatLibrary')?.preferences?.hiddenBuiltInPresetIds ?? []
    const options: [string,string][] = PRESET_LIST.filter(p => p.key === values.preset || !hidden.some(k => k === p.key)).map(p => [p.key,p.name])
    if (values.preset === 'custom') options.unshift(['custom','当前自定义格式'])
    const style = choose('编号格式', options, values.preset)
    const fixed = hasExplicitDocumentHeadingFormat(original, local)
    const configured = isAdaptiveNumberingStyleExplicit(persistence.getConfig(), local)
    const algorithm = !configured || saved.adaptiveNumberingStyle === 'document' ? 'document' : 'plugin'
    const adaptive = choose('已有编号', [['document','自动识别文档格式'], ['plugin','按设置格式补齐']], algorithm)
    const visible = choose('显示标题编号', [['yes','显示'], ['no','隐藏']], values.headingNumberingVisible === false ? 'no' : 'yes')
    const switchesChanged = () => ({
      ...(enabled.checked !== values.enabled ? { enabled: enabled.checked } : {}),
      ...(visibilityChanged() ? { headingNumberingVisible: visible.value === 'yes' } : {}),
    })
    const visibilityChanged = () => (visible.value === 'yes') !== (values.headingNumberingVisible !== false)
    const draft = () => {
      const preset = PRESET_LIST.find(p => p.key === style.value && p.key !== values.preset)
      const next = { ...values, enabled: enabled.checked, headingNumberingVisible: visible.value === 'yes' }
      if (start.value !== (values.numberingStart ?? 'h2')) next.numberingStart = start.value === 'h1' ? 'h1' : 'h2'
      if (preset) {
        next.preset = preset.key; next.levels = getPresetLevels(preset.key); next.customDefinition = next.levels
        next.formatSource = { type: 'built-in' as const, presetId: preset.key }
      }
      return { preset, next }
    }
    const preview = document.createElement('div')
    preview.className = 'ic-heading-summary'
    let refresh: HTMLButtonElement | undefined
    const showDraft = () => {
      const { preset, next } = draft()
      const state = headingNumberingState(next)
      enabled.disabled = !state.canShowNumbering
      if (refresh) refresh.disabled = !state.canRefreshNumbering || dirty()
      const example = planHeadingNumberPersistence('# 文档\n## 引言\n### 方法\n## 结论', next, { mode: 'source', policy: 'preserve' })
      const format = next.enabled ? example.headings.map(h => h.after.replace(/^#+\s+/, '')).join('  /  ') : '已关闭'
      const rule = fixed || (local && preset) ? '本稿指定格式优先。' : adaptive.value === 'document' ? '可靠的文档格式优先。' : ''
      preview.textContent = '格式示例：' + format + '。' + rule
    }
    const unchanged = () => !this.session.disposed && this.session.generation === generation && id === this.key() && JSON.stringify(readHeadingStore(prefs)) === JSON.stringify(original)
      && JSON.stringify(readPersistence()) === JSON.stringify(initial)
    const dirty = () => enabled.checked !== values.enabled || style.value !== values.preset || start.value !== (values.numberingStart ?? 'h2')
      || visibilityChanged() || adaptive.value !== algorithm
    const review = document.createElement('div')
    for (const control of [enabled, style, start, visible, adaptive]) control.addEventListener('change', () => {
      review.replaceChildren(); showDraft()
    })
    showDraft()
    this.containerEl.append(preview)
    if (local) {
      const summary = document.createElement('div')
      summary.className = 'ic-heading-summary'
      try {
        const plan = persistence.planCurrent()
        summary.textContent = 'Markdown 源码 · ' + (plan ? describeHeadings(plan) : '当前无法读取标题。')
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
        try { action(); this.onshow() }
        catch { status.textContent = '无法保存配置，请检查配置文件或重新打开文档。' }
      }
      actions.append(b)
      return b
    }
    if (local) {
      refresh = control('刷新标题编号', () => persistence.refreshNumbering())
      showDraft()
    }
    control('应用', () => {
      const { preset, next } = draft()
      if (preset || start.value !== (values.numberingStart ?? 'h2')) {
        prefs.set('headingNumberingScopes', saveHeadingSettings(original, { scope, documentKey: local, settings: next,
          formatSource: preset ? next.formatSource : undefined }))
      } else {
        const changes = switchesChanged()
        if (Object.keys(changes).length) {
          const next = saveHeadingSwitches(original, local, changes)
          if (this.commitSwitches) this.commitSwitches(next, () => {
            if (!unchanged() || this.signal.aborted) throw Error('CONFIG_CONFLICT')
          })
          else prefs.set('headingNumberingScopes', next)
        }
      }
      if (adaptive.value !== algorithm) {
        persistence.setSettings({ existingNumberPolicy: 'adaptive',
          adaptiveNumberingStyle: adaptive.value === 'document' ? 'document' : 'plugin' }, scope)
      }
    })
    if (local) control('恢复继承', () => {
      const inherited = inheritHeadingFormat(original,local)
      if (inherited !== original) prefs.set('headingNumberingScopes',inherited)
      if (persistence.hasDocumentOverride()) persistence.clearDocumentOverride()
    })
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '取消'
    cancel.onclick = () => this.onshow()
    actions.append(cancel)
    this.containerEl.append(status, review)
    this.offSettings = prefs.onChange('headingNumberingScopes', () => {
      if (!this.containerEl.isConnected || this.signal.aborted || id !== this.key()) return
      const latest = readHeadingStore(prefs)
      const { effectiveSettings: saved } = resolveEffectiveSettings(latest, local, prefs.get('formatLibrary'))
      const omitSwitches = ({ enabled, headingNumberingVisible, ...format }: typeof values) => format
      if (JSON.stringify(omitSwitches(saved)) !== JSON.stringify(omitSwitches(values))) {
        if (!dirty()) this.onshow()
        return
      }
      if (enabled.checked === values.enabled) enabled.checked = saved.enabled
      if (!visibilityChanged()) visible.value = saved.headingNumberingVisible === false ? 'no' : 'yes'
      values.enabled = saved.enabled
      values.headingNumberingVisible = saved.headingNumberingVisible
      original = latest
      review.replaceChildren()
      showDraft()
    })
    this.offDocument = this.watchDocument?.(() => {
      if (this.containerEl.isConnected && !this.signal.aborted && (id !== this.key() || generation !== this.session.generation)) this.onshow()
    })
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
          const ok = document.createElement('button'), back = document.createElement('button')
          const selected = action === 'adopt' ? new Set(plan.patches.map(p => p.line)) : undefined
          if (plan.patches.length) {
            const lines = document.createElement('div')
            lines.className = 'ic-heading-changes'
            const selectAll = document.createElement('input')
            const counter = document.createElement('span')
            const update = () => {
              if (!selected) return
              selectAll.checked = selected.size === plan.patches.length
              selectAll.indeterminate = !!selected.size && !selectAll.checked
              ok.disabled = !selected.size
              counter.textContent = '全选（已选 ' + selected.size + ' / ' + plan.patches.length + '）'
            }
            if (selected) {
              const label = document.createElement('label')
              selectAll.type = 'checkbox'
              selectAll.onchange = () => {
                selected.clear()
                if (selectAll.checked) for (const patch of plan.patches) selected.add(patch.line)
                lines.querySelectorAll('input').forEach(el => { el.checked = selectAll.checked })
                update()
              }
              label.append(selectAll, counter); review.append(label); update()
            }
            let cursor = 0
            const more = document.createElement('button')
            more.type = 'button'
            const appendBatch = () => {
              const end = Math.min(cursor + 100, plan.patches.length)
              for (; cursor < end; cursor++) {
                const patch = plan.patches[cursor], line = document.createElement('div')
                const text = '第 ' + patch.line + ' 行：' + patch.before + ' → ' + patch.after
                if (selected) {
                  const label = document.createElement('label'), box = document.createElement('input')
                  box.type = 'checkbox'; box.checked = selected.has(patch.line)
                  box.onchange = () => {
                    if (box.checked) selected.add(patch.line)
                    else selected.delete(patch.line)
                    update()
                  }
                  label.append(box, text); line.append(label)
                } else line.textContent = text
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
          ok.type = back.type = 'button'
          ok.textContent = action === 'adopt' ? '确认修复' : '确认移除'
          back.textContent = '放弃操作'
          back.onclick = () => { review.replaceChildren(); start.focus() }
          ok.onclick = () => {
            if (this.signal.aborted || !ok.isConnected) return
            review.replaceChildren()
            if (!unchanged() || dirty()) { status.textContent = '文档或设置已变化，请重新预览。'; return }
            try {
              const result = plan.apply(selected)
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
    operation('adopt', '检查并修复编号…')
    operation('remove', '移除托管编号…')
  }
}
