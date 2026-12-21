/**
 * Diagnostic fix controller — the ONE orchestration authority between the
 * detection panel and the editor.
 *
 * Flow (never shortened):
 *   capability → plan (fresh Markdown) → real diff preview → user confirm
 *   → verified editor transaction → authoritative re-diagnosis → report.
 *
 * Invariants:
 *   - nothing is written before the user presses 确认修复;
 *   - plans are RE-BUILT from the live buffer at confirm time, so a patch can
 *     never be applied to a stale base;
 *   - a write is never reported as "fixed": only the NEW diagnostics snapshot
 *     decides `VERIFIED_FIXED` / `CHANGED_BUT_PERSISTS`;
 *   - a document switch / lock / duplicate submit cancels or rejects the plan.
 */
import { boldHeadingMatches } from './heading-redundant-bold'
import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from './diagnostics-types'
import {
  buildFixedMarkdown,
  classifyFixOutcome,
  createEditorFixTransactionAdapter,
  describeFixCapability,
  formatFixOutcome,
  planAllAutoFixesV2,
  planDiagnosticFixV2,
  planFixesForRuleV2,
  selectNonConflictingPlans,
  type EditorFixTransactionAdapter,
  type FixOutcome,
  type FixPlanV2,
} from './document-diagnostic-fix-v2'
import type { FixPanelHandlers, FixPanelPreviewState, FixPanelState } from './document-diagnostic-fix-panel'
import { buildFixPreview, type FixContext, type DiagnosticFixPatch } from './document-diagnostic-fix-v1'
import { buildSourceLineSpans, lineIndexOfOffset } from './document-source-syntax-authority'
import type { SourcePatch } from '../infrastructure/source-patches'

export interface CaptionNameRequest {
  kind: 'code' | 'table'
  targetIdentity: string
  name: string
  element: HTMLElement | null
}

export interface DiagnosticFixEnvironment {
  getMarkdown(): string | null
  /** READBACK only — the EXACT text mirror (absent ⇒ `getMarkdown`). */
  getMarkdownExact?(): string | null
  getSourceVersion?(): string | null
  getDocumentKey(): string | null
  getSnapshot(): DocumentDiagnosticsSnapshot | null
  isLocked(): boolean
  applyMarkdown: import('./document-diagnostic-fix-v2').MarkdownEditPort['applyMarkdown']
  planCaptionName?(request: CaptionNameRequest, markdown:string): readonly SourcePatch[] | undefined
  setCaptionName?(request: CaptionNameRequest): { ok: boolean; reason?: string }
  /**
   * Ledger-only repair: reconcile the heading ownership records with the LIVE
   * source, then let the authoritative recheck publish the real state.
   * Returns false when the reconciliation itself failed.
   */
  repairHeadingOwnership?(): boolean | void
  /** Authoritative diagnostics recompute (uses the live editor structural read). */
  recheck(): void
  notify(message: string, kind: 'info' | 'error'): void
  getCaptionElement?(diagnostic: DocumentDiagnostic): HTMLElement | null
  /**
   * SAFETY — true when the editor's STRUCTURAL Markdown serializer (not the
   * incremental typing mirror) produced the source we plan against. A degraded
   * read can omit blank-line structure, so a whole-document reload would risk
   * dropping content: source-patch fixes are refused instead.
   * Absent = legacy/test caller (treated as verified).
   */
  isSourceVerified?(): boolean
  /** Test hook — defaults to setTimeout. */
  schedule?(fn: () => void, delayMs: number): void
}

export interface DiagnosticFixUi {
  renderFixPanel(state: FixPanelState, handlers: FixPanelHandlers): void
  closeFixPanel(): void
}

export type FixRequest =
  | { kind: 'one'; diagnosticId: string }
  | { kind: 'rule'; code: string }
  | { kind: 'all' }

interface PreparedRequest {
  request: FixRequest
  inputValue: string
  /** Snapshot identity the user started from (documentKey guard). */
  documentKey: string
  markdownAtOpen: string
  revisionAtOpen: number
  sourceVersion: string | undefined
}

const REASON_TEXT: Readonly<Record<string, string>> = {
  NO_CHANGE: '没有可应用的修改。',
  STALE_DOCUMENT: '文档已切换，修复已取消。',
  STALE_SOURCE: '正文已变化，请重新检测后再修复。',
  WRITE_REJECTED: '编辑器拒绝了本次写入。',
  READBACK_MISMATCH: '写回校验失败：编辑器内容与预期不一致。',
}

export class DiagnosticFixController {
  private readonly adapter: EditorFixTransactionAdapter
  private prepared: PreparedRequest | null = null
  private busy = false
  private generation = 0
  /**
   * R07-04 — the accepted plans of the LAST plan pass, keyed by the EXACT source
   * they were built from. Re-planning is only skipped when document, text and
   * snapshot revision are all identical (same input ⇒ same output).
   */
  private plannedFor: {
    documentKey: string
    markdown: string
    revision: number
    plans: readonly FixPlanV2[]
  } | null = null

  constructor(
    private readonly env: DiagnosticFixEnvironment,
    private readonly ui: DiagnosticFixUi,
  ) {
    this.adapter = createEditorFixTransactionAdapter({
      readMarkdown: () => this.env.getMarkdown(),
      readMarkdownExact: () => this.env.getMarkdownExact?.() ?? this.env.getMarkdown(),
      getDocumentKey: () => this.env.getDocumentKey(),
      applyMarkdown: (...args) => this.env.applyMarkdown(...args),
    })
  }

  isBusy(): boolean {
    return this.busy
  }

  hasPendingRequest(): boolean {
    return this.prepared != null
  }

  /** Cancel any pending plan (document switch / tab change / Esc). */
  cancel(): void {
    this.generation++
    this.prepared = null
    this.plannedFor = null
    this.busy = false
    this.ui.closeFixPanel()
  }

  startDiagnostic(diagnosticId: string): void {
    this.begin({ kind: 'one', diagnosticId })
  }

  /** 同类修复 — every instance of ONE rule, planned and conflict-checked. */
  startRule(code: string): void {
    this.begin({ kind: 'rule', code })
  }

  /** 一键修复可处理项 — every AUTO_SAFE plan in the current snapshot. */
  startAllAuto(): void {
    this.begin({ kind: 'all' })
  }

  // ── start phase ──────────────────────────────────────────────────────────

  private begin(request: FixRequest): void {
    if (this.busy) return
    if (this.isWriteLocked()) {
      this.env.notify('文档已锁定：请先解锁再修复正文。', 'error')
      return
    }
    const documentKey = this.env.getDocumentKey()
    const markdown = this.env.getMarkdown()
    let snapshot = this.env.getSnapshot()
    if (!documentKey || !snapshot || snapshot.documentKey !== documentKey || markdown == null) {
      this.env.notify('当前没有可修复的文档检测结果。', 'error')
      return
    }
    let effectiveRequest = request
    let targets = this.collectDiagnostics(effectiveRequest, snapshot)
    // R07-02 — the diagnostic id can disappear after a real edit while the
    // document key is unchanged. Re-run detection ONCE against the live document
    // and re-bind the logical target; a first miss is never a dead end.
    if (targets.length === 0) {
      const fresh = this.recheckOnce(documentKey)
      if (fresh != null && fresh !== snapshot) {
        const rebound = this.rebindRequest(request, snapshot, fresh)
        if (rebound != null) {
          effectiveRequest = rebound
          snapshot = fresh
          targets = this.collectDiagnostics(effectiveRequest, snapshot)
        }
      }
    }
    if (targets.length === 0) {
      this.env.notify('文档已更新，未找到原诊断；检测列表已刷新，请按最新结果继续。', 'error')
      return
    }
    const capability = describeFixCapability(targets[0].code, this.captionAvailable())
    if (capability.capability === 'UNAVAILABLE') {
      this.env.notify('该诊断暂不支持自动修复，请使用「定位」查看原因。', 'error')
      return
    }
    const sourceVersion = this.env.getSourceVersion?.()
    if (sourceVersion === null) {
      this.env.notify(REASON_TEXT.STALE_SOURCE, 'error')
      return
    }
    this.generation++
    this.prepared = {
      sourceVersion,
      request: effectiveRequest,
      inputValue: '',
      documentKey,
      markdownAtOpen: markdown,
      revisionAtOpen: snapshot.revision,
    }
    if (capability.requiresInput) {
      this.renderInput(capability.requiresInput.label, capability.requiresInput.placeholder, null)
      return
    }
    // AUTO_SAFE fixes always write the whole document back: refuse when the
    // structural serializer is unavailable (the typing mirror may be missing
    // blank-line structure, so the reload could drop content).
    if (!this.sourceVerified()) {
      this.env.notify('当前文档结构读取未验证，已取消自动修复；请稍后重试。', 'error')
      this.cancel()
      return
    }
    this.planAndPreview()
  }

  private collectDiagnostics(
    request: FixRequest,
    snapshot: DocumentDiagnosticsSnapshot,
  ): DocumentDiagnostic[] {
    if (request.kind === 'one') {
      const found = snapshot.diagnostics.filter(d => d.id === request.diagnosticId)
      return found
    }
    if (request.kind === 'rule') {
      return snapshot.diagnostics.filter(d => d.code === request.code)
    }
    return snapshot.diagnostics.filter(d => describeFixCapability(d.code, this.captionAvailable()).capability === 'AUTO_SAFE')
  }

  private captionAvailable(): boolean {
    try {
      return !!this.env.planCaptionName || typeof this.env.setCaptionName === 'function'
    } catch {
      return false
    }
  }

  /**
   * Lock state authorizes every repair side effect, including caption metadata
   * and ownership-ledger updates. An unavailable or throwing lock authority
   * cannot prove that the document is editable.
   */
  private isWriteLocked(): boolean {
    try {
      return this.env.isLocked() !== false
    } catch {
      return true
    }
  }

  private sourceVerified(): boolean {
    try {
      return this.env.isSourceVerified?.() !== false
    } catch {
      return false
    }
  }

  private renderInput(label: string, placeholder: string | undefined, error: string | null): void {
    // A replaced input must not change the value already shown in a preview.
    const generation = ++this.generation
    const state: FixPanelState = {
      phase: 'input',
      title: '逐项修复',
      description: `请输入${label}；确认后将先显示真实修改预览，再写回编辑器。`,
      label,
      placeholder,
      value: this.prepared?.inputValue ?? '',
      error,
      note: label.includes('语言')
        ? '只修改代码围栏的语言标识，不修改代码正文。'
        : '名称由现有题注/编号服务接管，不会重复编号。',
    }
    this.ui.renderFixPanel(state, {
      onInput: (value) => {
        if (generation !== this.generation) return
        if (this.prepared) this.prepared.inputValue = value
      },
      onConfirm: (value) => {
        if (generation !== this.generation) return
        const trimmed = String(value ?? '').trim()
        if (trimmed === '') {
          this.renderInput(label, placeholder, `${label}不能为空。`)
          return
        }
        if (this.prepared) this.prepared.inputValue = trimmed
        this.planAndPreview(true)
      },
      onCancel: () => {
        if (generation !== this.generation) return
        this.cancel()
      },
    })
  }

  // ── planning / preview ───────────────────────────────────────────────────

  private buildContext(markdown: string, snapshot: DocumentDiagnosticsSnapshot, documentKey: string): FixContext {
    const capability = this.prepared
      ? describeFixCapability(this.currentCode(), this.captionAvailable())
      : null
    const field = capability?.requiresInput?.field
    return {
      markdown,
      snapshotMarkdown: markdown,
      documentKey,
      snapshot,
      locked: this.isWriteLocked(),
      input: field === 'language'
        ? { language: this.prepared?.inputValue ?? '' }
        : { name: this.prepared?.inputValue ?? '' },
    }
  }

  private currentCode(): string {
    const prepared = this.prepared
    if (!prepared) return ''
    const snapshot = this.env.getSnapshot()
    const request = prepared.request
    if (request.kind === 'one') {
      return snapshot?.diagnostics.find(d => d.id === request.diagnosticId)?.code ?? ''
    }
    if (request.kind === 'rule') return request.code
    return ''
  }

  private planAll(
    markdown: string,
    snapshot: DocumentDiagnosticsSnapshot,
    documentKey: string,
  ): FixPlanV2[] {
    const prepared = this.prepared
    if (!prepared) return []
    const ctx = this.buildContext(markdown, snapshot, documentKey)
    const options = { captionAvailable: this.captionAvailable() }
    const request = prepared.request
    if (request.kind === 'all') return planAllAutoFixesV2(ctx, options)
    const plans = request.kind === 'rule' ? planFixesForRuleV2(request.code, ctx, options)
      : [planDiagnosticFixV2(snapshot.diagnostics.find(d => d.id === request.diagnosticId) ?? null, ctx, options)]
    if (!this.env.planCaptionName || !plans.some(p => p.captionName)) return plans
    const lines = buildSourceLineSpans(markdown)
    return plans.map((plan):FixPlanV2 => {
      if (!plan.ok || !plan.captionName) return plan
      const { targetKind:kind,targetIdentity } = plan.captionName
      const diagnostic = snapshot.diagnostics.find(d => d.id === plan.diagnosticId)
      try {
        const edits = diagnostic && this.env.planCaptionName?.({ kind,targetIdentity,name:prepared.inputValue,
          element:this.env.getCaptionElement?.(diagnostic) ?? null },markdown)
        if (!edits?.length) throw Error('STALE_OBJECT')
        const patches = edits.map(({start,before,after}):DiagnosticFixPatch => {
          const end = start + before.length
          if (start < 0 || end > markdown.length || markdown.slice(start,end) !== before) throw Error('STALE_OBJECT')
          return { start,end,before,after,kind:'replace-block',lineStart:lineIndexOfOffset(lines,start),
            lineEnd:lineIndexOfOffset(lines,Math.max(start,end-1)) }
        })
        return { ...plan,captionName:null,patches,preview:buildFixPreview(markdown,patches) }
      } catch {
        return { ...plan,ok:false,blockers:[{ code:'STALE_SOURCE',message:'无法核对当前题名，请在文档对象中检查绑定。' }] }
      }
    })
  }

  /** R06-02 — a stale target is the ONLY reason a bounded automatic retry runs. */
  private hasStaleTargetBlocker(plans: readonly FixPlanV2[]): boolean {
    const stale = new Set(['TARGET_NOT_FOUND', 'AMBIGUOUS_TARGET', 'STALE_DIAGNOSTIC'])
    return plans.some(p => p.blockers.some(b => stale.has(b.code)))
  }

  /** R07-02 — ONE authoritative re-diagnosis against the live document. */
  private recheckOnce(documentKey: string): DocumentDiagnosticsSnapshot | null {
    try { this.env.recheck() } catch { return null }
    const fresh = this.env.getSnapshot()
    if (fresh == null || fresh.documentKey !== documentKey) return null
    return fresh
  }

  /**
   * Re-bind the user's logical request to the fresh snapshot. `null` means the
   * target cannot be confirmed — the caller must stop, never guess.
   */
  private rebindRequest(
    request: FixRequest,
    previous: DocumentDiagnosticsSnapshot,
    fresh: DocumentDiagnosticsSnapshot,
  ): FixRequest | null {
    // A refreshed image at the same line (or the only remaining image) is not
 // authority to move it out of a heading or complete its Markdown syntax.
    const imageTargets = (snapshot: DocumentDiagnosticsSnapshot) => this.collectDiagnostics(request, snapshot)
      .filter(d => d.metadata?.blockSourceHash != null || d.metadata?.headingSourceHash != null
        || d.code === 'FIGURE_UNCLOSED_DESTINATION' || d.code === 'FIGURE_UNCLOSED_ALT')
    const prior = imageTargets(previous)
    const current = imageTargets(fresh)
    if (prior.length !== current.length || prior.some((d, index) => {
      const next = current[index]
      return d.code !== next.code || d.id !== next.id
        || d.metadata?.sourceStart !== next.metadata?.sourceStart || d.metadata?.sourceEnd !== next.metadata?.sourceEnd
        || d.metadata?.blockSourceHash !== next.metadata?.blockSourceHash
        || d.metadata?.headingSourceHash !== next.metadata?.headingSourceHash || d.metadata?.rawToken !== next.metadata?.rawToken
    })) return null
    if (request.kind === 'one') {
      const old = previous.diagnostics.find(d => d.id === request.diagnosticId)
      // A refreshed row cannot inherit a deletion or user input from an old target.
      if (old == null || describeFixCapability(old.code).capability !== 'AUTO_SAFE') return null
      const match = this.matchFreshDiagnostic(old, fresh.diagnostics)
      return match == null ? null : { kind: 'one', diagnosticId: match.id }
    }
    if (request.kind === 'rule') {
      if (describeFixCapability(request.code).capability !== 'AUTO_SAFE') return null
      return fresh.diagnostics.some(d => d.code === request.code) ? request : null
    }
    return this.collectDiagnostics(request, fresh).length > 0 ? request : null
  }

  /**
   * ONE bounded automatic re-diagnosis. The logical target is re-bound by stable
   * identity, then by the legacy block-identity pair, then by a unique same-rule
   * diagnostic — never by nearest line / array order.
   */
  private recoverSnapshotForStaleTarget(
    previous: DocumentDiagnosticsSnapshot,
    documentKey: string,
  ): DocumentDiagnosticsSnapshot | null {
    const fresh = this.recheckOnce(documentKey)
    if (fresh == null || fresh === previous) return null
    const prepared = this.prepared
    if (prepared == null) return null
    const rebound = this.rebindRequest(prepared.request, previous, fresh)
    if (rebound == null) return null
    this.prepared = { ...prepared, request: rebound }
    return fresh
  }

  private matchFreshDiagnostic(
    old: DocumentDiagnostic,
    diagnostics: readonly DocumentDiagnostic[],
  ): DocumentDiagnostic | null {
    const sameCode = diagnostics.filter(d => d.code === old.code)
    if (sameCode.length === 0) return null
    if (typeof old.targetIdentity === 'string') {
      const hit = sameCode.find(d => d.targetIdentity === old.targetIdentity)
      if (hit) return hit
    }
    const oldMeta = old.metadata ?? {}
    const previousIdentity = typeof oldMeta.previousBlockIdentity === 'string' ? oldMeta.previousBlockIdentity : null
    const nextIdentity = typeof oldMeta.nextBlockIdentity === 'string' ? oldMeta.nextBlockIdentity : null
    if (previousIdentity != null && nextIdentity != null) {
      const hit = sameCode.find(d =>
        d.metadata?.previousBlockIdentity === previousIdentity
        && d.metadata?.nextBlockIdentity === nextIdentity)
      if (hit) return hit
    }
    const previousAnchor = typeof oldMeta.previousBlockAnchorText === 'string' ? oldMeta.previousBlockAnchorText : null
    const nextAnchor = typeof oldMeta.nextBlockAnchorText === 'string' ? oldMeta.nextBlockAnchorText : null
    const anchorHits = sameCode.filter(d =>
      (previousAnchor != null && d.metadata?.previousBlockAnchorText === previousAnchor)
      || (nextAnchor != null && d.metadata?.nextBlockAnchorText === nextAnchor))
    if (anchorHits.length === 1) return anchorHits[0]
    // A single same-rule diagnostic is the only possible target.
    return sameCode.length === 1 ? sameCode[0] : null
  }

  /**
   * Input and same-rule requests require the original snapshot. Bold removal
   * also requires confirmation, including when selected by the safe batch.
   */
  private planAndPreview(previewRequired = false): void {
    const prepared = this.prepared
    if (!prepared) return
    const documentKey = this.env.getDocumentKey()
    let snapshot = this.env.getSnapshot()
    const markdown = this.env.getMarkdown()
    if (!documentKey || documentKey !== prepared.documentKey || !snapshot || snapshot.documentKey !== documentKey || markdown == null) {
      this.env.notify('文档已切换，修复已取消。', 'error')
      this.cancel()
      return
    }
    if (this.isWriteLocked()) {
      this.env.notify('文档已锁定：请先解锁再修复正文。', 'error')
      this.cancel()
      return
    }
    if (prepared.sourceVersion !== this.env.getSourceVersion?.() ||
      (previewRequired && (prepared.markdownAtOpen !== markdown || prepared.revisionAtOpen !== snapshot.revision))) {
      this.fail('STALE_SOURCE')
      return
    }
    let plans = this.planAll(markdown, snapshot, documentKey)
    let { accepted, rejected } = selectNonConflictingPlans(plans)
    // R06-02 — ONE automatic re-diagnosis when the snapshot's target is stale.
    // The retry is bounded (exactly one) and the logical target is preserved by
    // stable identity / block identity / a UNIQUE same-rule diagnostic.
    if (accepted.length === 0 && this.hasStaleTargetBlocker(plans)) {
      const fresh = this.recoverSnapshotForStaleTarget(snapshot, documentKey)
      if (fresh != null) {
        snapshot = fresh
        plans = this.planAll(markdown, snapshot, documentKey)
        ;({ accepted, rejected } = selectNonConflictingPlans(plans))
      }
    }
    if (accepted.length === 0) {
      const reason = plans.flatMap(p => p.blockers).map(b => b.message)[0]
        ?? '当前没有可安全应用的修改。'
      const capability = describeFixCapability(this.currentCode(), this.captionAvailable())
      if (capability.requiresInput) {
        this.renderInput(capability.requiresInput.label, capability.requiresInput.placeholder, reason)
      } else {
        this.env.notify(reason, 'error')
        this.cancel()
      }
      return
    }
    // R07-04 — cache the accepted plans so the SAME user action does not parse
    // the document twice. `confirmAndApply` reuses them ONLY when the source and
    // the snapshot revision are still identical; otherwise it re-plans.
    this.plannedFor = { documentKey, markdown, revision: snapshot.revision, plans: accepted }
    if (!previewRequired && !accepted.some(plan => plan.code === 'HEADING_REDUNDANT_BOLD')) {
      // 直接修复 — 点击「修复」立即写回，不再弹出预览中间界面。
      void this.confirmAndApply(accepted, [], false)
      return
    }
    this.renderPreview(accepted, rejected, false, null)
  }

  private renderPreview(
    accepted: readonly FixPlanV2[],
    rejected: readonly FixPlanV2[],
    busy: boolean,
    error: string | null,
  ): void {
    const prepared = this.prepared
    if (!prepared) return
    const captionPlans = accepted.filter(p => p.captionName != null)
    const ownershipPlans = accepted.filter(p => p.headingOwnership)
    const patchPlans = accepted.filter(p => p.captionName == null && !p.headingOwnership)
    const hunks = patchPlans.flatMap(plan => (plan.preview?.hunks ?? []).map(hunk => ({
      showFullDiff: plan.code === 'HEADING_REDUNDANT_BOLD',
      selectionId: prepared.request.kind === 'rule' && plan.code === 'HEADING_REDUNDANT_BOLD'
        ? plan.diagnosticId : undefined,
      startLine: hunk.startLine,
      endLine: hunk.endLine,
      before: hunk.before,
      after: hunk.after,
    })))
    const parts: string[] = []
    if (patchPlans.length > 0) parts.push(`将修改源码 ${patchPlans.length} 处`)
    // M1-RENDER-COUNT §5 — a blank-line repair must state the PLANNED deletion and
    // its REAL source range (line numbers), so the preview can be verified against
    // the rendered count shown in the row above.
    const deletePatches = patchPlans
      .flatMap(plan => plan.patches.filter(p => p.kind === 'delete-lines'))
    if (deletePatches.length > 0) {
      const removed = deletePatches.reduce((n, p) => n + Math.max(0, p.lineEnd - p.lineStart + 1), 0)
      const ranges = deletePatches.map(p => `${p.lineStart + 1}–${p.lineEnd + 1}`)
      parts.push(`将删除 ${removed} 行空行（源码第 ${ranges.join('、')} 行）`)
    }
    // The EOF repair is a TAIL replacement (`replace-tail`), not a line-delete
    // patch — it must state the same planned deletion + REAL source range.
    const tailPatches = patchPlans.flatMap(plan => plan.patches.filter(p => p.kind === 'replace-tail'))
    if (tailPatches.length > 0) {
      const removed = tailPatches.reduce((n, p) => n + Math.max(0, p.before.split(/\r\n|\r|\n/).length - 1), 0)
      const ranges = tailPatches.map(p => `${p.lineStart + 1}–${p.lineEnd + 1}`)
      parts.push(`将删除 ${removed} 行源码空行（源码第 ${ranges.join('、')} 行）`)
    }
    if (captionPlans.length > 0) parts.push(`将写入名称 ${captionPlans.length} 项`)
    if (ownershipPlans.length > 0) parts.push('将修复编号归属记录并重新检测')
    if (rejected.length > 0) parts.push(`跳过 ${rejected.length} 项（冲突或不可用）`)
    const captionNames = captionPlans
      .filter(plan => plan.captionName != null)
      .map(plan => `${plan.captionName!.targetKind === 'code' ? '代码块' : '表格'} ${plan.captionName!.targetIdentity} → 「${prepared.inputValue}」`)
    const state: FixPanelPreviewState = {
      phase: 'preview',
      title: prepared.request.kind === 'all'
        ? '一键修复可处理项'
        : prepared.request.kind === 'rule' ? '同类修复' : '逐项修复',
      summary: parts.join(' · '),
      hunks,
      metadataOnly: patchPlans.length === 0 && (captionPlans.length > 0 || ownershipPlans.length > 0),
      undoHint: patchPlans.length > 0
        ? '写回后可用 Ctrl+Z 一次撤销本批修改。'
        : ownershipPlans.length > 0
          ? '只修正编号归属记录并重新检测；Markdown 正文不变。'
          : '题注名称保存在墨章题注服务中；Markdown 正文不变。',
      busy,
      error,
      sameRule: prepared.request.kind === 'one' ? { count: this.sameRuleCount() } : null,
    }
    const generation = busy ? this.generation : ++this.generation
    this.ui.renderFixPanel(state, {
      onConfirm: (_, selection) => {
        if (generation !== this.generation || this.busy) return
        const selected = selection ? accepted.filter(plan => selection.has(plan.diagnosticId)) : accepted
        if (selected.length) void this.confirmAndApply(selected, captionNames)
      },
      onCancel: () => {
        if (generation !== this.generation) return
        this.cancel()
      },
      onSameRule: () => {
        if (generation !== this.generation || this.busy) return
        this.switchToSameRule()
      },
    })
  }

  /** How many diagnostics of the CURRENT rule exist in the live snapshot. */
  private sameRuleCount(): number {
    const code = this.currentCode()
    if (code === '') return 0
    const snapshot = this.env.getSnapshot()
    return snapshot?.diagnostics.filter(d => d.code === code).length ?? 0
  }

  /**
   * 同类修复 — switch the prepared request from ONE diagnostic to its whole rule,
   * then re-plan/re-preview. Only rules with >1 instance ever expose the entry.
   */
  private switchToSameRule(): void {
    const prepared = this.prepared
    if (!prepared || prepared.request.kind !== 'one') return
    const code = this.currentCode()
    if (code === '' || this.sameRuleCount() < 2) return
    this.prepared = { ...prepared, request: { kind: 'rule', code } }
    this.planAndPreview(true)
  }

  // ── apply phase ──────────────────────────────────────────────────────────

  private async confirmAndApply(
    previewedPlans: readonly FixPlanV2[],
    captionNames: readonly string[],
    showPreview = true,
  ): Promise<void> {
    const prepared = this.prepared
    if (!prepared || this.busy) return
    this.busy = true
    const generation = this.generation
    const beforeSnapshot = this.env.getSnapshot()
    const requestedIds = previewedPlans.map(p => p.diagnosticId)

    // Re-plan from the LIVE buffer: a stale base can never be written.
    const documentKey = this.env.getDocumentKey()
    const markdown = this.env.getMarkdown()
    const snapshot = this.env.getSnapshot()
    if (!documentKey || documentKey !== prepared.documentKey) {
      this.fail('STALE_DOCUMENT')
      return
    }
    if (this.isWriteLocked()) {
      this.busy = false
      this.env.notify('文档已锁定：修复已取消。', 'error')
      this.cancel()
      return
    }
    if (!markdown || !snapshot || snapshot.documentKey !== documentKey) {
      this.fail('STALE_SOURCE')
      return
    }
    // Re-plan from the LIVE buffer: a stale base can never be written. The ONLY
    // shortcut is a byte-identical source + identical snapshot revision, i.e. the
    // exact input the accepted plans were built from (R07-04).
    const cached = this.plannedFor
    const reusable = cached != null
      && cached.documentKey === documentKey
      && cached.markdown === markdown
      && cached.revision === snapshot.revision
    // An ordinal can now refer to a different object. Never silently authorize
    // a replacement plan with the previous object's confirmation.
    if (!reusable && (showPreview || previewedPlans.some(p => p.capability !== 'AUTO_SAFE'))) {
      this.fail('STALE_SOURCE')
      return
    }
    const plans = reusable ? null : this.planAll(markdown, snapshot, documentKey)
    let accepted: FixPlanV2[]
    if (reusable && cached != null) {
      const ids = new Set(requestedIds)
      accepted = cached.plans.filter(plan => ids.has(plan.diagnosticId))
      // A theme switch can change weight without changing the Markdown revision.
      for (const plan of accepted) {
        if (plan.code !== 'HEADING_REDUNDANT_BOLD') continue
        const item = snapshot.diagnostics.find(d => d.id === plan.diagnosticId)
        if (!boldHeadingMatches(item?.locator?.targetElement ?? null, Number(item?.metadata?.boldCount))) {
          this.fail('STALE_SOURCE')
          return
        }
      }
    } else {
      accepted = selectNonConflictingPlans(plans ?? []).accepted
    }
    if (accepted.length === 0) {
      const reason = (plans ?? []).flatMap(p => p.blockers).map(b => b.message)[0] ?? '修复计划已失效，请重新检测。'
      this.reportApplyFailure(reason, previewedPlans, showPreview)
      return
    }
    if (showPreview) this.renderPreview(accepted, [], true, null)
    if (generation !== this.generation || prepared !== this.prepared) return
    if (prepared.sourceVersion !== this.env.getSourceVersion?.()) {
      this.fail('STALE_SOURCE')
      return
    }

    const captionPlans = accepted.filter(p => p.captionName != null)
    const ownershipPlans = accepted.filter(p => p.headingOwnership)
    const patchPlans = accepted.filter(p => p.captionName == null && !p.headingOwnership)
    let sourceApplied = false

    if (patchPlans.length > 0 && !this.sourceVerified()) {
      this.reportApplyFailure('当前文档结构读取未验证，已取消修复；请稍后重试。', accepted, showPreview)
      return
    }

    if (patchPlans.length > 0) {
      const { next, patches } = buildFixedMarkdown(markdown, patchPlans)
      const languageOnly = showPreview && patchPlans.every(plan => plan.code === 'CODE_MISSING_LANGUAGE') &&
        patches.every(p => p.kind === 'insert-language' && p.start === p.end && p.after === prepared.inputValue.trim())
      const result = this.adapter.apply({
        documentKey,
        beforeMarkdown: markdown,
        afterMarkdown: next,
        fenceLanguages: languageOnly ? patches : undefined,
      })
      if (!result.ok) {
        this.reportApplyFailure(REASON_TEXT[result.reason] ?? '修复未能写回编辑器。', accepted, showPreview)
        return
      }
      sourceApplied = true
      // The verified transaction itself can synchronously advance the editor revision.
      const writtenVersion = this.env.getSourceVersion?.()
      if (writtenVersion === null) { this.cancel(); return }
      prepared.sourceVersion = writtenVersion
    }

    let captionApplied = false
    for (const plan of captionPlans) {
      const action = plan.captionName
      if (!action) continue
      const diagnostic = snapshot.diagnostics.find(d => d.id === plan.diagnosticId) ?? null
      const element = diagnostic ? (this.env.getCaptionElement?.(diagnostic) ?? null) : null
      if (!this.env.setCaptionName) {
        this.reportApplyFailure('题注服务不可用，请重新检查文档。', accepted, showPreview)
        return
      }
      const outcome = this.env.setCaptionName({
        kind: action.targetKind,
        targetIdentity: action.targetIdentity,
        name: prepared.inputValue,
        element,
      })
      if (outcome.ok) captionApplied = true
      else if (!outcome.reason?.startsWith('NO_')) {
        this.reportApplyFailure(`题注名称写入失败：${outcome.reason ?? 'UNKNOWN'}`, accepted, showPreview)
        return
      }
    }

    // Ledger-only repair: reconcile stale ownership records against the LIVE
    // source. It NEVER edits the Markdown; the authoritative recheck decides
    // whether the conflict is really gone.
    let ownershipApplied = false
    if (ownershipPlans.length > 0) {
      try {
        ownershipApplied = typeof this.env.repairHeadingOwnership === 'function'
          && this.env.repairHeadingOwnership() !== false
      } catch {
        ownershipApplied = false
      }
      if (!ownershipApplied) {
        this.reportApplyFailure('编号归属记录修复失败，请重新检测后重试。', accepted, showPreview)
        return
      }
    }

    if (!sourceApplied && !captionApplied && !ownershipApplied) {
      this.reportApplyFailure('没有任何修复被实际应用。', accepted, showPreview)
      return
    }

    this.env.recheck()
    // R108/R110 — a source transaction can temporarily leave the structural
    // read degraded (the editor reload is still settling). A degraded snapshot
    // is intentionally painted GRAY, which must never survive a successful
    // fix. ONE frame-bounded recheck repairs the real lifecycle state.
    if (sourceApplied || ownershipApplied) {
      const afterSource = this.env.getSnapshot()
      if (afterSource == null || afterSource.structuralVerified === false) {
        await this.waitFrame()
        if (!this.isCurrentFinish(generation, documentKey)) return
        this.env.recheck()
      }
    }
    if (captionNames.length > 0) {
      // Caption projection refresh may commit on the next frame.
      await this.waitFrame()
      if (!this.isCurrentFinish(generation, documentKey)) return
      this.env.recheck()
    }
    if (generation !== this.generation) return
    this.finish(requestedIds, beforeSnapshot, sourceApplied, 0, generation)
  }

  private finish(
    requestedIds: readonly string[],
    beforeSnapshot: DocumentDiagnosticsSnapshot | null,
    sourceApplied: boolean,
    attempt: number,
    generation: number,
  ): void {
    const documentKey = beforeSnapshot?.documentKey ?? this.prepared?.documentKey ?? null
    // A delayed retry belongs to the request that performed the write. A new
    // request may already be open by the time its timer fires; never let the
    // old retry recheck or close that newer panel.
    if (documentKey == null || !this.isCurrentFinish(generation, documentKey)) return
    const after = this.env.getSnapshot()
    // R106/R110 — a NULL/degraded snapshot is NOT a completed check. Retry the
    // authoritative recheck (bounded) instead of leaving the square GRAY.
    if ((after == null || after.structuralVerified === false) && attempt < 2) {
      const schedule = this.env.schedule ?? ((fn: () => void, ms: number) => { setTimeout(fn, ms) })
      schedule(() => {
        if (!this.isCurrentFinish(generation, documentKey)) return
        this.env.recheck()
        this.finish(requestedIds, beforeSnapshot, sourceApplied, attempt + 1, generation)
      }, 60)
      return
    }
    const outcome: FixOutcome = classifyFixOutcome({ requestedIds, before: beforeSnapshot, after })
    if (outcome.status === 'CHANGED_BUT_PERSISTS' && attempt < 3) {
      const schedule = this.env.schedule ?? ((fn: () => void, ms: number) => { setTimeout(fn, ms) })
      schedule(() => {
        if (!this.isCurrentFinish(generation, documentKey)) return
        this.env.recheck()
        this.finish(requestedIds, beforeSnapshot, sourceApplied, attempt + 1, generation)
      }, 60)
      return
    }
    this.busy = false
    const report = formatFixOutcome(outcome)
    this.env.notify(
      outcome.status === 'VERIFIED_FIXED' && sourceApplied
        ? `${report}（Ctrl+Z 可撤销）`
        : report,
      outcome.status === 'VERIFIED_FIXED' ? 'info' : 'error',
    )
    this.cancel()
  }

  private isCurrentFinish(generation: number, documentKey: string): boolean {
    if (generation !== this.generation || this.prepared == null) return false
    if (this.prepared.documentKey === documentKey && this.env.getDocumentKey() === documentKey &&
      this.prepared.sourceVersion === this.env.getSourceVersion?.()) return true
    this.cancel()
    return false
  }

  /**
   * 写回失败 — the preview flow keeps the panel and shows the reason in place;
   * the DIRECT flow (no intermediate panel) only notifies and closes, otherwise
   * the user would suddenly see the panel the direct flow is meant to skip.
   */
  private reportApplyFailure(
    message: string,
    accepted: readonly FixPlanV2[],
    showPreview: boolean,
  ): void {
    this.busy = false
    this.env.notify(message, 'error')
    if (showPreview) {
      this.renderPreview(accepted, [], false, message)
      return
    }
    this.cancel()
  }

  private fail(reason: 'STALE_DOCUMENT' | 'STALE_SOURCE'): void {
    this.busy = false
    const message = REASON_TEXT[reason] ?? '修复失败。'
    this.env.notify(message, 'error')
    this.cancel()
  }

  private waitFrame(): Promise<void> {
    return new Promise(resolve => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
      else setTimeout(resolve, 0)
    })
  }
}
