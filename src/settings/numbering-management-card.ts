/**
 * R08 — 编号写入与同步（设置页卡片）。
 *
 * One compact card inside the existing 「文档规则」 workbench panel. It owns:
 *   - 存储模式 / 已有编号处理 / 同步时机 / 投影去重;
 *   - the six commands (写入源码、接管、重新同步、移除、冲突检查、导出);
 *   - a live source preview (current line → planned line).
 *
 * Visual language: the existing black/white/grey settings surface. No wizard.
 */

import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import type { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import type {
  ObjectCaptionPolicy,
  ObjectNumberStorageMode,
  ObjectNumberSyncTiming,
} from '../heading-numbering/object-number-persistence'
import {
  formatNumberingConflictSummary,
  type NumberingConflictReport,
} from '../heading-numbering/heading-number-conflict-check'
import type {
  AdaptiveNumberingStyle,
  ExistingHeadingNumberPolicy,
  HeadingNumberStorageMode,
  HeadingNumberSyncTiming,
  NumberingPersistenceSettings,
} from '../heading-numbering/heading-number-persistence'

export interface NumberingManagementCardDeps {
  container: HTMLElement
  persistence: NumberingPersistenceService
  /** R10 — figure/table/code/formula caption source persistence. */
  objectPersistence?: ObjectNumberPersistenceService
  /** Re-render the whole settings tab after a settings change. */
  rerender?: () => void
  notify?: (kind: 'info' | 'warning' | 'error', message: string) => void
}

const STORAGE_OPTIONS: Array<{ value: HeadingNumberStorageMode; label: string; hint: string }> = [
  { value: 'render', label: '渲染层编号', hint: '只在正文与大纲显示，不写入 Markdown' },
  { value: 'source', label: '源码持久化', hint: '同步并保存后，直接分享 Markdown 即可看到编号' },
  { value: 'export', label: '导出时固化', hint: '编辑时不写入，导出副本带编号' },
]

const POLICY_OPTIONS: Array<{ value: ExistingHeadingNumberPolicy; label: string; hint: string }> = [
  { value: 'adaptive', label: '自适应编号（推荐）', hint: '识别已有编号，补全缺号；接管前保留原编号' },
  { value: 'adopt', label: '接管并同步', hint: '确认的旧编号纳入墨章管理并重算' },
  { value: 'replace', label: '移除并重新生成', hint: '移除已确认旧编号，按当前方案重算' },
  { value: 'preserve', label: '保留且不叠加', hint: '保留已有编号，墨章不再投影' },
  { value: 'detect-only', label: '只检测', hint: '不修改源码，只报告冲突' },
]

const TIMING_OPTIONS: Array<{ value: HeadingNumberSyncTiming; label: string; hint: string }> = [
  { value: 'manual', label: '手动同步', hint: '只在执行命令时写入' },
  { value: 'edit', label: '编辑后自动同步', hint: '标题结构变化时自动同步' },
  { value: 'save', label: '保存时同步', hint: '保存文档前统一写入' },
]

const STORAGE_LABEL: Record<HeadingNumberStorageMode, string> = {
  render: '渲染层编号',
  source: '源码持久化',
  export: '导出时固化',
}

const ADAPTIVE_STYLE_OPTIONS: Array<{ value: AdaptiveNumberingStyle; label: string; hint: string }> = [
  { value: 'plugin', label: '跟随墨章配置', hint: '按当前标题编号配置统一显示编号' },
  { value: 'document', label: '跟随文档已有样式', hint: '识别文档原有编号格式，补全缺失编号' },
]

const POLICY_LABEL: Record<ExistingHeadingNumberPolicy, string> = {
  adaptive: '自适应编号',
  adopt: '接管并同步',
  replace: '移除并重新生成',
  preserve: '保留且不叠加',
  'detect-only': '只检测',
}

const TIMING_LABEL: Record<HeadingNumberSyncTiming, string> = {
  manual: '手动同步',
  edit: '编辑后自动同步',
  save: '保存时同步',
}

export function renderNumberingManagementCard(deps: NumberingManagementCardDeps): void {
  const { container, persistence } = deps
  const settings = persistence.getSettings()

  const card = document.createElement('div')
  card.className = 'inkchapter-card'
  container.appendChild(card)

  const header = document.createElement('div')
  header.className = 'inkchapter-card-header'
  card.appendChild(header)
  const title = document.createElement('div')
  title.className = 'inkchapter-card-title'
  title.textContent = '标题编号 · 高级设置'
  header.appendChild(title)

  const body = document.createElement('div')
  body.style.cssText = 'padding:12px 14px;display:flex;flex-direction:column;gap:12px;'
  card.appendChild(body)

  const note = document.createElement('div')
  note.style.cssText = 'font-size:12px;color:#777;line-height:1.6;'
  note.textContent = settings.storageMode === 'source' && settings.syncTiming === 'save'
    ? '正常保存后，标题编号随 Markdown 文件保存，可直接分享。'
    : currentHint(settings)
  body.appendChild(note)
  const config = persistence.getConfig()
  const documentKey = persistence.getDocumentKey()
  const origin = documentKey ? config.documentOrigins?.[documentKey] : undefined
  const override = documentKey ? config.documentOverrides[documentKey] : undefined
  if (documentKey && (origin === 'UNKNOWN_ORIGIN' || (config.globalOrigin === 'UNKNOWN_ORIGIN'
    && (!override?.storageMode || !override.syncTiming) && settings.storageMode !== 'export'))) {
    const choice = document.createElement('div')
    choice.textContent = '旧版保存偏好来源不明。仅对当前文档：'
    body.appendChild(choice)
    addButton(choice, '保存时写入标题编号', () => {
      persistence.setSettings({ storageMode: 'source', syncTiming: 'save' }, 'document')
      deps.rerender?.()
    })
    addButton(choice, '保留当前方式', () => {
      persistence.setSettings({ storageMode: settings.storageMode, syncTiming: settings.syncTiming }, 'document')
      deps.rerender?.()
    })
  }

  // ── controls ────────────────────────────────────────
  const controls = document.createElement('div')
  controls.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px 16px;'
  body.appendChild(controls)

  addSelect(controls, '编号存储模式', STORAGE_OPTIONS, settings.storageMode, value => {
    persistence.setSettings({ storageMode: value as HeadingNumberStorageMode }, 'document')
    deps.rerender?.()
  })
  addSelect(controls, '已有编号处理', POLICY_OPTIONS, settings.existingNumberPolicy, value => {
    persistence.setSettings({ existingNumberPolicy: value as ExistingHeadingNumberPolicy }, 'document')
    deps.rerender?.()
  })
  addSelect(controls, '编号显示样式', ADAPTIVE_STYLE_OPTIONS, settings.adaptiveNumberingStyle, value => {
    persistence.setSettings({ adaptiveNumberingStyle: value as AdaptiveNumberingStyle }, 'document')
    deps.rerender?.()
  })
  addSelect(controls, '同步时机', TIMING_OPTIONS, settings.syncTiming, value => {
    persistence.setSettings({ syncTiming: value as HeadingNumberSyncTiming }, 'document')
    deps.rerender?.()
  })
  // R132 — adaptive already adopts a reliable source number by contract; this
  // switch only coordinates legacy / external number sources.
  addCheckbox(controls, '全局默认：保护已托管的标题编号', config.global.protectManagedNumbers !== false, checked => {
    persistence.setSettings({ protectManagedNumbers: checked }, 'global')
    deps.rerender?.()
  })
  if (documentKey) addSelect(controls, '当前文档自动编号保护', [
    { value: 'inherit', label: '跟随全局设置', hint: '只保护由墨章生成或明确接管的编号' },
    { value: 'on', label: '保护', hint: '防止在正文误删或改写编号，不限制源码编辑' },
    { value: 'off', label: '不保护', hint: '允许在正文直接编辑编号' },
  ], override?.protectManagedNumbers == null ? 'inherit' : override.protectManagedNumbers ? 'on' : 'off', value => {
    if (documentKey === persistence.getDocumentKey()) {
      persistence.setSettings({ protectManagedNumbers: value === 'inherit' ? undefined : value === 'on' }, 'document')
    }
    deps.rerender?.()
  })
  addCheckbox(controls, '与外部和历史编号去重', settings.dedupeProjectedNumbers, checked => {
    persistence.setSettings({ dedupeProjectedNumbers: checked }, 'document')
    deps.rerender?.()
  })


  // R09 — current state at a glance (mode / policy / managed / conflicts).
  const summaryEl = document.createElement('div')
  summaryEl.style.cssText = 'font-size:12px;color:#333;background:#fafafa;border:1px solid #eee;border-radius:4px;padding:6px 8px;line-height:1.6;'
  body.appendChild(summaryEl)

  function refreshStatus(): void {
    try {
      const summary = persistence.getStatusSummary()
      const mode = STORAGE_LABEL[summary.storageMode]
      const policy = POLICY_LABEL[summary.policy]
      const timing = TIMING_LABEL[summary.syncTiming]
      const conflict = summary.hasConflicts
        ? `冲突 ${summary.conflictCount}（错误 ${summary.errorCount}）`
        : '无编号冲突'
      summaryEl.textContent = `${mode} · ${policy} · ${timing} · 已接管 ${summary.adoptedCount} · 墨章管理 ${summary.managedCount} · ${conflict}`
    } catch {
      summaryEl.textContent = ''
    }
  }
  refreshStatus()

  // ── actions ─────────────────────────────────────────
  const actions = document.createElement('div')
  actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;'
  body.appendChild(actions)

  const status = document.createElement('div')
  status.style.cssText = 'font-size:12px;color:#555;white-space:pre-wrap;line-height:1.6;'
  body.appendChild(status)

  const conflictList = document.createElement('div')
  conflictList.style.cssText = 'font-size:12px;color:#444;white-space:pre-wrap;line-height:1.6;'
  body.appendChild(conflictList)

  addButton(actions, '将编号写入源码', () => {
    const result = persistence.writeNumbersToSource()
    status.textContent = describeResult(result.status, result.detail)
    refresh()
  })
  addButton(actions, '补齐缺失编号', () => {
    const result = persistence.fillMissingNumbers()
    status.textContent = describeResult(result.status, result.detail)
    refresh()
  })
  addButton(actions, '接管已有编号', () => {
    const result = persistence.adoptExistingNumbers()
    status.textContent = describeResult(result.status, result.detail)
    refresh()
  })
  addButton(actions, '重新同步全部编号', () => {
    const result = persistence.resynchronizeAll()
    status.textContent = describeResult(result.status, result.detail)
    refresh()
  })
  addButton(actions, '移除墨章管理的源码编号', () => {
    const result = persistence.removeManagedNumbers()
    status.textContent = describeResult(result.status, result.detail)
    refresh()
  })
  addButton(actions, '检查编号冲突', () => {
    const report = persistence.checkConflicts()
    if (!report) {
      status.textContent = '无法读取当前文档'
      return
    }
    renderConflicts(conflictList, report)
    refreshStatus()
  })
  addButton(actions, '导出带编号的 Markdown', () => {
    const result = (deps.objectPersistence ?? persistence).exportNumberedMarkdown()
    status.textContent = result.ok
      ? (result.detail ?? '已导出编号副本')
      : (result.detail ?? '导出失败')
    refreshStatus()
  })

  // ── live preview ────────────────────────────────────
  const preview = document.createElement('div')
  preview.style.cssText = 'border-top:1px solid #eee;padding-top:10px;display:flex;flex-direction:column;gap:6px;'
  body.appendChild(preview)

  function refresh(): void {
    const data = persistence.getPreview()
    conflictList.textContent = ''
    renderPreview(preview, data.before, data.changed, data.stats)
    refreshStatus()
  }

  refresh()

  function renderConflicts(target: HTMLElement, report: NumberingConflictReport): void {
    if (!report.hasConflict) {
      target.textContent = '未发现编号冲突'
      return
    }
    const head = `${formatNumberingConflictSummary(report)}\n`
    const lines = report.issues.slice(0, 12).map(i => `L${i.line}  ${i.code}  ${i.message}  → ${i.fix}`)
    target.textContent = head + lines.join('\n')
  }

  if (deps.objectPersistence) renderObjectNumberSection(deps, container, deps.objectPersistence)
}

const OBJECT_STORAGE_OPTIONS: Array<{ value: ObjectNumberStorageMode; label: string; hint: string }> = [
  { value: 'render', label: '渲染层编号', hint: '题注只由墨章显示，不写入 Markdown' },
  { value: 'source', label: '源码持久化', hint: '图表与代码题注写入 Markdown，可脱离插件阅读' },
  { value: 'export', label: '导出时固化', hint: '编辑时不写入，导出副本带完整编号' },
]

const OBJECT_POLICY_OPTIONS: Array<{ value: ObjectCaptionPolicy; label: string; hint: string }> = [
  { value: 'adopt', label: '接管并同步', hint: '确认的旧题注纳入墨章管理并重算编号' },
  { value: 'replace', label: '移除并重新生成', hint: '移除已确认旧编号，按当前方案重算' },
  { value: 'preserve', label: '保留且不叠加', hint: '保留已有题注，墨章不再覆盖' },
  { value: 'detect-only', label: '只检测', hint: '不修改源码，只报告冲突' },
]

const OBJECT_TIMING_OPTIONS: Array<{ value: ObjectNumberSyncTiming; label: string; hint: string }> = [
  { value: 'manual', label: '手动同步', hint: '只在执行命令时写入' },
  { value: 'edit', label: '编辑后自动同步', hint: '图表与代码结构变化时自动同步' },
  { value: 'save', label: '保存时同步', hint: '保存文档前统一写入' },
]

const OBJECT_STORAGE_LABEL: Record<ObjectNumberStorageMode, string> = {
  render: '渲染层编号',
  source: '源码持久化',
  export: '导出时固化',
}

const OBJECT_POLICY_LABEL: Record<ObjectCaptionPolicy, string> = {
  adopt: '接管并同步',
  replace: '移除并重新生成',
  preserve: '保留且不叠加',
  'detect-only': '只检测',
}

const OBJECT_TIMING_LABEL: Record<ObjectNumberSyncTiming, string> = {
  manual: '手动同步',
  edit: '编辑后自动同步',
  save: '保存时同步',
}

function renderObjectNumberSection(
  deps: NumberingManagementCardDeps,
  container: HTMLElement,
  service: ObjectNumberPersistenceService,
): void {
  const card = document.createElement('div')
  card.className = 'inkchapter-card'
  container.appendChild(card)

  const header = document.createElement('div')
  header.className = 'inkchapter-card-header'
  card.appendChild(header)
  const title = document.createElement('div')
  title.className = 'inkchapter-card-title'
  title.textContent = '图表与代码编号 · 高级设置'
  header.appendChild(title)

  const body = document.createElement('div')
  body.style.cssText = 'padding:12px 14px;display:flex;flex-direction:column;gap:12px;'
  card.appendChild(body)

  const note = document.createElement('div')
  note.style.cssText = 'font-size:12px;color:#777;line-height:1.6;'
  note.textContent = '图片、表格和代码块分别计数。源码题注随 Markdown 保存，可直接分享。'
  body.appendChild(note)

  const settings = service.getSettings()
  const controls = document.createElement('div')
  controls.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px 16px;'
  body.appendChild(controls)

  addSelect(controls, '编号存储模式', OBJECT_STORAGE_OPTIONS, settings.storageMode, value => {
    service.setSettings({ storageMode: value as ObjectNumberStorageMode }, 'document')
    deps.rerender?.()
  })
  addSelect(controls, '已有题注处理', OBJECT_POLICY_OPTIONS, settings.existingCaptionPolicy, value => {
    service.setSettings({ existingCaptionPolicy: value as ObjectCaptionPolicy }, 'document')
    deps.rerender?.()
  })
  addCheckbox(controls, '仅同步代码块题注', settings.codeOnly === true, checked => {
    service.setSettings({ codeOnly: checked }, 'document')
    deps.rerender?.()
  })
  addSelect(controls, '同步时机', OBJECT_TIMING_OPTIONS, settings.syncTiming, value => {
    service.setSettings({ syncTiming: value as ObjectNumberSyncTiming }, 'document')
    deps.rerender?.()
  })

  const summaryEl = document.createElement('div')
  summaryEl.style.cssText = 'font-size:12px;color:#333;background:#fafafa;border:1px solid #eee;border-radius:4px;padding:6px 8px;line-height:1.6;'
  body.appendChild(summaryEl)

  function refreshStatus(): void {
    try {
      const summary = service.getStatusSummary()
      const mode = OBJECT_STORAGE_LABEL[summary.storageMode]
      const policy = OBJECT_POLICY_LABEL[summary.policy]
      const timing = OBJECT_TIMING_LABEL[summary.syncTiming]
      const unmanaged = Math.max(0, summary.captionedCount - summary.managedCount)
      summaryEl.textContent = `${mode} · ${policy} · ${timing} · 图 ${summary.objectsByKind.figure} / 表 ${summary.objectsByKind.table} / 代码 ${summary.objectsByKind.code} · 已写题注 ${summary.captionedCount} · 未接管 ${unmanaged} · 章节不一致 ${summary.chapterMismatchCount} · 重复题注 ${summary.duplicateCaptionCount}`
    } catch {
      summaryEl.textContent = ''
    }
  }
  refreshStatus()

  const actions = document.createElement('div')
  actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;'
  body.appendChild(actions)

  const status = document.createElement('div')
  status.style.cssText = 'font-size:12px;color:#555;white-space:pre-wrap;line-height:1.6;'
  body.appendChild(status)

  const describe = (result: { status: string; detail?: string }): string => {
    const clean = (result.detail ?? '').replace(/^[A-Z_]+:/, '')
    if (result.status === 'APPLIED') return clean || '已写入源码'
    if (result.status === 'UNCHANGED') return '编号已是最新，无需修改'
    if (result.status === 'SKIPPED') return clean || '已跳过'
    return clean || '操作失败'
  }

  addButton(actions, '将编号写入源码', () => {
    status.textContent = describe(service.writeObjectNumbersToSource())
    refreshStatus()
  })
  addButton(actions, '接管已有题注', () => {
    status.textContent = describe(service.adoptExistingCaptions())
    refreshStatus()
  })
  addButton(actions, '重新同步编号', () => {
    status.textContent = describe(service.resynchronizeAll())
    refreshStatus()
  })
  addButton(actions, '移除墨章编号', () => {
    status.textContent = describe(service.removeManagedCaptions())
    refreshStatus()
  })
}

function addSelect(
  parent: HTMLElement,
  label: string,
  options: Array<{ value: string; label: string; hint: string }>,
  current: string,
  onChange: (value: string) => void,
): void {
  const wrap = document.createElement('label')
  wrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:12px;color:#444;'
  const text = document.createElement('span')
  text.textContent = label
  wrap.appendChild(text)

  const select = document.createElement('select')
  select.style.cssText = 'padding:5px 6px;font-size:12px;border:1px solid #ddd;border-radius:4px;background:#fff;color:#222;'
  for (const option of options) {
    const el = document.createElement('option')
    el.value = option.value
    el.textContent = option.label
    el.title = option.hint
    select.appendChild(el)
  }
  select.value = current
  select.addEventListener('change', () => onChange(select.value))
  wrap.appendChild(select)

  const currentOption = options.find(o => o.value === current)
  if (currentOption) {
    const hint = document.createElement('span')
    hint.style.cssText = 'font-size:11px;color:#999;'
    hint.textContent = currentOption.hint
    wrap.appendChild(hint)
  }
  parent.appendChild(wrap)
}

function addCheckbox(
  parent: HTMLElement,
  label: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
): void {
  const wrap = document.createElement('label')
  wrap.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;color:#444;'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = checked
  input.addEventListener('change', () => onChange(input.checked))
  wrap.appendChild(input)
  const text = document.createElement('span')
  text.textContent = label
  wrap.appendChild(text)
  parent.appendChild(wrap)
}

function addButton(parent: HTMLElement, label: string, onClick: () => void): void {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.style.cssText = 'padding:6px 10px;font-size:12px;border:1px solid #d5d5d5;border-radius:4px;background:#fff;color:#222;cursor:pointer;'
  button.addEventListener('mouseenter', () => { button.style.background = '#f5f5f5' })
  button.addEventListener('mouseleave', () => { button.style.background = '#fff' })
  button.addEventListener('click', onClick)
  parent.appendChild(button)
}

function renderPreview(
  target: HTMLElement,
  headings: Array<{ line: number; level: number; title: string; label: string; after: string }>,
  changed: boolean,
  stats: { written: number; updated: number; removed: number; preserved: number; unresolved: number } | null,
): void {
  target.textContent = ''
  const header = document.createElement('div')
  header.style.cssText = 'font-size:12px;color:#555;'
  header.textContent = stats
    ? `预览：${changed ? '有待写入变更' : '无需修改'} · 新写入 ${stats.written} · 更新 ${stats.updated} · 移除 ${stats.removed} · 保留 ${stats.preserved} · 待确认 ${stats.unresolved}`
    : '预览：无标题'
  target.appendChild(header)

  for (const heading of headings) {
    const row = document.createElement('div')
    row.style.cssText = 'font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#333;white-space:pre-wrap;'
    row.textContent = `L${heading.line}  ${'#'.repeat(heading.level)} ${heading.after}`
    target.appendChild(row)
  }
}

function currentHint(settings: NumberingPersistenceSettings): string {
  if (settings.storageMode === 'render') {
    return '当前：渲染层编号。源码保持原样；已有手工编号会被识别并抑制重复投影。'
  }
  if (settings.storageMode === 'export') {
    return '当前：导出时固化。编辑阶段继续使用渲染层编号，导出命令生成带编号副本。'
  }
  if (settings.existingNumberPolicy === 'detect-only') return '只检测：不会自动写入编号。'
  return settings.syncTiming === 'save' ? '正常保存和自动保存时写入编号，保存后可直接分享 Markdown。'
    : settings.syncTiming === 'edit' ? '编辑稳定后更新源码，保存后可直接分享。' : '仅主动同步时写入编号，随后请保存文件。'
}

function describeResult(status: string, detail: string | undefined): string {
  const clean = (detail ?? '').replace(/^[A-Z_]+:/, '')
  if (status === 'APPLIED') return clean || '已写入源码'
  if (status === 'UNCHANGED') return '编号已是最新，无需修改'
  if (status === 'SKIPPED') return clean || '已跳过'
  return clean || '操作失败'
}
