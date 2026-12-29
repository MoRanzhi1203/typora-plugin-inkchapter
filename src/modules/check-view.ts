import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import { resolveDiagnosticLocation } from '../document-utilities/document-diagnostic-location'
import { DocumentDiagnosticLocator } from '../document-utilities/document-diagnostic-locator'
import { resolveBusinessContentRoot, resolveEditorScrollContainer } from '../document-utilities/document-utilities-context'
import { defaultPanel, readPanelRows, type PanelOptions, type PanelRequest, type PanelResult } from '../document-utilities/diagnostic-panel'
import { selectDocumentDiagnostics } from '../document-utilities/diagnostic-domain-v1'
import { filterProjectionsBySeverity, flattenDiagnosticsToProjections } from '../document-utilities/document-diagnostic-drawer-order-v514-r1'
import { filterProjectionsByProblemType, groupProjectionsByProblemType, sortProjections } from '../document-utilities/document-diagnostic-view-order-v1'
import { mountDocumentWriteControls } from '../document-utilities/document-write-controls'
import type { DocumentWriteControls } from '../document-utilities/document-write-controls'
import type { RepairActions } from './check-service'

function button(label: string, click: () => void) {
  const el = document.createElement('button')
  el.type = 'button'; el.textContent = label; el.onclick = click
  return el
}

export class CheckView {
  private shell = document.createElement('div')
  private panel = document.createElement('section')
  private list = document.createElement('div')
  private note = document.createElement('div')
  private previewBox = document.createElement('div')
  private controlsEl = document.createElement('div')
  private stopControls?: () => void
  private chip = button('文档检查', () => this.panel.hidden ? this.open() : this.close())
  private locator = new DocumentDiagnosticLocator({ getContainer: resolveEditorScrollContainer })
  constructor(private snapshot: () => DocumentDiagnosticsSnapshot | null,
    private actions: () => RepairActions | undefined, private recheck: () => void,
    private headings: Map<string, HTMLElement>, private controls?: DocumentWriteControls) {
    this.shell.className = 'ic-check inkchapter-doc-toolbar-ui'
    this.panel.hidden = this.shell.hidden = true
    this.panel.setAttribute('aria-label', '文档检查')
    this.note.setAttribute('role', 'status')
    this.note.setAttribute('aria-live', 'polite')
    this.shell.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); this.chip.focus() } }
    this.panel.append(this.controlsEl, this.note, this.previewBox, this.list)
    this.shell.append(this.panel, this.chip)
    document.body.append(this.shell)
  }
  private options: PanelOptions = defaultPanel
  private rows(frame: DocumentDiagnosticsSnapshot) {
    const { sort,type,severity } = this.options
    const flat = flattenDiagnosticsToProjections(selectDocumentDiagnostics(frame.diagnostics),{
      lineOfStableIdentity:id => {
        const line = this.headings.get(id)?.getAttribute('data-line')
        return line && /^\d+$/.test(line) ? Number(line) : null
      },
    })
    return filterProjectionsByProblemType(filterProjectionsBySeverity(sortProjections(flat,sort),severity),type)
  }
  setDiagnosticPanel(next: PanelRequest): PanelResult | undefined {
    const frame = this.snapshot()
    if (!frame || !this.shell.isConnected || this.previewBox.childElementCount || this.list.hidden) return
    if (next.open) {
      const { severity,sort,type,grouped } = next
      this.options = { severity,sort,type,grouped }
      this.open()
    } else if (!this.panel.hidden) this.close()
    if (this.snapshot() !== frame || this.shell.hidden || this.panel.hidden === next.open ||
        this.chip.getAttribute('aria-expanded') !== String(next.open)) return
    return readPanelRows({ ...this.options,open:next.open },this.list,next.open ? this.rows(frame) : [],50)
  }
  open() {
    this.panel.hidden = false
    if (this.controls && !this.stopControls) this.stopControls = mountDocumentWriteControls(this.controlsEl, this.controls)
    this.render(this.snapshot())
  }
  private close() { this.stopControls?.(); this.stopControls = undefined; this.panel.hidden = true; this.chip.setAttribute('aria-expanded', 'false'); this.actions()?.cancel(); this.list.replaceChildren(); this.message('') }
  reset() { this.options = defaultPanel; this.close(); this.shell.hidden = true; this.locator.clearHighlight() }
  dispose() { this.reset(); this.shell.remove() }
  private messageRevision?: number
  message(text: string) {
    this.note.textContent = text
    this.messageRevision = this.snapshot()?.sourceRevision
  }
  preview(panel: HTMLElement | null) {
    this.previewBox.replaceChildren()
    this.list.hidden = !!panel
    if (panel) { this.panel.hidden = false; this.message(''); this.previewBox.append(panel) }
  }
  render(frame: DocumentDiagnosticsSnapshot | null) {
    const available = this.controls?.state()?.available === true
    this.shell.hidden = !frame && !available
    if (!frame) {
      this.chip.textContent = '文档控制'
      this.chip.dataset.level = 'off'
      this.chip.setAttribute('aria-expanded', String(!this.panel.hidden))
      this.list.replaceChildren()
      return
    }
    if (this.messageRevision != null && this.messageRevision !== frame.sourceRevision) this.message('')
    const items = selectDocumentDiagnostics(frame.diagnostics), actions = this.actions()
    this.chip.textContent = items.length ? '文档检查 · ' + items.length : frame.statusVerified === false ? '检查待复核' : '文档检查 · 无问题'
    this.chip.dataset.level = frame.errorCount ? 'error' : frame.warningCount ? 'warning' : 'info'
    this.chip.setAttribute('aria-expanded', String(!this.panel.hidden))
    if (this.panel.hidden) return
    const head = document.createElement('div')
    head.className = 'ic-check-actions'
    head.append(button('重新检查', this.recheck))
    const projected = this.rows(frame), byId = new Map(items.map(d => [d.id,d]))
    const filtered = this.options.severity !== 'all' || this.options.type !== 'all'
    if (filtered || this.options.grouped || this.options.sort !== 'document') {
      head.append(button('恢复全部',() => { this.options = defaultPanel; this.render(this.snapshot()) }))
    }
    if (!filtered && actions && items.some(d => actions.available(d, true))) head.append(button('一键修复', () => { if (this.snapshot() === frame) actions.all() }))
    head.append(button('关闭', () => this.close()))
    this.list.replaceChildren(head)
    const rows = this.options.grouped ? groupProjectionsByProblemType(projected).flatMap(group => group.items.map((p,i) => ({ p,heading:i ? '' : group.label }))) :
      projected.map(p => ({ p,heading:'' }))
    if (!rows.length) this.list.append(document.createTextNode(items.length ? '当前筛选下没有问题' : '检测通过'))
    let start = 0
    const more = button('显示更多', () => append())
    const append = () => {
      more.remove()
      for (const { p,heading } of rows.slice(start, start + 50)) {
        const d = byId.get(p.diagnosticId)!
        if (heading) { const label = document.createElement('strong'); label.textContent = heading; this.list.append(label) }
        const row = document.createElement('div'), title = document.createElement('span')
        row.dataset.diagnosticId = d.id; row.dataset.targetIndex = String(p.targetIndex)
        row.dataset.rule = d.code; row.dataset.level = d.severity
        title.textContent = d.code === 'HEADING_REDUNDANT_BOLD' && d.detail ? d.message + ' · ' + d.detail : d.message
        title.title = d.detail ?? ''
        row.append(title)
        if (p.targetCount > 1) title.append(' · ' + (p.targetIndex + 1) + '/' + p.targetCount)
        if (!d.nonLocatableNotice) row.append(button('定位', () => this.locate(d, frame,p.targetIndex)))
        if (actions?.available(d)) row.append(button('修复', () => {
          if (this.snapshot() === frame) actions.one(d.id)
          else this.message('正文已变化，请重新检查。')
        }))
        this.list.append(row)
      }
      start += 50
      if (start < rows.length) this.list.append(more)
    }
    append()
  }
  resolveCheckedLocation(item: DocumentDiagnostic, frame: DocumentDiagnosticsSnapshot, targetIndex: number) {
    const area = resolveBusinessContentRoot()
    if (!area) return
    const targets = (kind: string) => Array.from(area.querySelectorAll<HTMLElement>(
      kind === 'figure' ? 'img' : kind === 'table' ? 'table' : kind === 'code' ? 'pre.md-fences' : kind === 'formula' ? '.md-math-block' : 'a[href]'))
    return resolveDiagnosticLocation(item, item.location, {
      documentKey: frame.documentKey, getRoot: resolveBusinessContentRoot, getSourceRevision: () => frame.sourceRevision,
      resolveHeadingIdentity: id => this.headings.get(id) ?? null,
      resolveSourceLine: line => area.querySelector('[data-line="' + line + '"]'),
      resolveBlockIdentity: (kind, id) => targets(kind).find((_, i) => id === 'block:' + kind + ':' + i) ?? null,
      resolveCanonicalBlockIdentity: (kind, el) => {
        const i = targets(kind).indexOf(el)
        return i < 0 ? null : 'block:' + kind + ':' + i
      },
    },targetIndex)
  }
  get diagnosticLocator() { return this.locator }
  private locate(item: DocumentDiagnostic, frame: DocumentDiagnosticsSnapshot, targetIndex: number) {
    this.locator.clearHighlight()
    if (this.snapshot() !== frame) { this.recheck(); this.message('正文已更新，请重新选择。'); return }
    const area = resolveBusinessContentRoot()
    if (!area) return
    const hit = this.resolveCheckedLocation(item,frame,targetIndex)
    this.message('')
    if (hit?.decision === 'RESOLVED') {
      if (hit.scrollAction) {
        const container = resolveEditorScrollContainer()
        if (container) { container.scrollTop = hit.scrollAction === 'GO_TOP' ? 0 : container.scrollHeight; return }
      }
      if (hit.element && area.contains(hit.element) && this.locator.locate(hit.element).located) return
    }
    this.message('无法确认当前位置，请重新检查。')
  }
}
