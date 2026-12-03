/**
 * V5.1 / R148–R151 — 右上角文档状态方块（纯判定，无 DOM / 无 IO）。
 *
 * 颜色语义（R148 正式产品需求，取代旧的“蓝色=正常”）：
 *   GRAY     未检测 / 检测已关闭 / 已有结果待重新检测 / 无文档
 *   CHECKING 正在检测 / 正在复检 —— 蓝色过程状态
 *   GREEN    检测完成且 0 error / 0 warning —— **绿色检测通过**
 *   HINT     仅提示级诊断 —— 仍为绿色检测通过，并显示提示数量
 *   YELLOW   有 warning 且无 error —— 黄色
 *   RED      至少一个 error —— 红色（优先级最高）
 *
 * 蓝色仅用于真实执行中的检测/复检，不得表示“已完成且无异常”。
 * 锁定是**独立状态**：不改变检测颜色，只在外围加一圈外框。
 */

export type DocumentStatusCode = 'GREEN' | 'YELLOW' | 'RED' | 'HINT' | 'CHECKING' | 'GRAY'

export interface DocumentStatusFacts {
  /** 是否有活动文档（已保存的 Markdown 才参与文档管理）。 */
  hasDocument: boolean
  /** 诊断功能是否启用。 */
  diagnosticsEnabled: boolean
  /** 是否正在检测（检测中不得显示 GREEN）。 */
  checking: boolean
  /** 快照结构是否已验证（未验证不得声称健康）。 */
  structuralVerified: boolean
  /** 是否存在有效的诊断投影。 */
  hasProjection: boolean
  errorCount: number
  warningCount: number
  hintCount: number
}

export interface DocumentStatusView {
  code: DocumentStatusCode
  color: string
  locked: boolean
  /** 非颜色提示：无障碍名称 / tooltip。 */
  label: string
  errorCount: number
  warningCount: number
  hintCount: number
}

/** R148 — the ONE product palette (R148 §14.2). */
export const DOCUMENT_STATUS_CHECKING_BLUE = '#4f7cac'
export const DOCUMENT_STATUS_PASSED_GREEN = '#40906b'

export const DOCUMENT_STATUS_COLORS: Readonly<Record<DocumentStatusCode, string>> = {
  GREEN: DOCUMENT_STATUS_PASSED_GREEN,
  YELLOW: '#d49c24',
  RED: '#c7535e',
  HINT: DOCUMENT_STATUS_PASSED_GREEN,
  CHECKING: DOCUMENT_STATUS_CHECKING_BLUE,
  GRAY: '#969da7',
}

/**
 * 纯状态判定。优先级（与列表计数共用同一快照）：
 *   1. 无文档 / 检测关闭 → GRAY（未检测 / 检测已关闭）
 *   2. 正在检测或复检 → CHECKING（蓝色过程状态）
 *   3. 无投影 → GRAY（未检测）
 *   4. error > 0 → RED
 *   5. warning > 0 → YELLOW（即使结构未验证，已知警告也绝不被灰色吞掉）
 *   6. hint > 0 → HINT（仍是绿色检测通过，只额外保留提示数量）
 *   7. 0/0/0：结构已验证 → GREEN；未验证 → GRAY（待重新检测，不冒充通过）
 */
export function resolveDocumentStatusCode(facts: DocumentStatusFacts): DocumentStatusCode {
  if (!facts.hasDocument) return 'GRAY'
  if (!facts.diagnosticsEnabled) return 'GRAY'
  if (facts.checking) return 'CHECKING'
  if (!facts.hasProjection) return 'GRAY'
  if (facts.errorCount > 0) return 'RED'
  if (facts.warningCount > 0) return 'YELLOW'
  if (facts.hintCount > 0) return 'HINT'
  if (!facts.structuralVerified) return 'GRAY'
  return 'GREEN'
}

/** R149 — user-visible text. Counts replace the old generic "存在问题" copy. */
function resolveStatusLabel(code: DocumentStatusCode, facts: DocumentStatusFacts): string {
  if (!facts.hasDocument) return '未检测'
  if (!facts.diagnosticsEnabled) return '检测已关闭'
  if (code === 'CHECKING') return '检测中…'
  if (code === 'GRAY') return facts.hasProjection ? '待重新检测' : '未检测'
  if (code === 'RED') {
    const errors = `${facts.errorCount} 项错误`
    return facts.warningCount > 0 ? `${errors} · ${facts.warningCount} 项警告` : errors
  }
  if (code === 'YELLOW') return `${facts.warningCount} 项警告`
  if (code === 'HINT') return `检测通过 · ${facts.hintCount} 项提示`
  return '检测通过'
}

/**
 * 组合状态视图。`locked` 只影响外框与提示，**绝不**覆盖检测颜色。
 */
export function buildDocumentStatusView(
  facts: DocumentStatusFacts,
  locked: boolean,
): DocumentStatusView {
  const code = resolveDocumentStatusCode(facts)
  const base = resolveStatusLabel(code, facts)
  return {
    code,
    color: DOCUMENT_STATUS_COLORS[code],
    locked,
    label: `${base}${locked ? '；当前文档已锁定' : ''}`,
    errorCount: facts.errorCount,
    warningCount: facts.warningCount,
    hintCount: facts.hintCount,
  }
}

/** 锁定只读：只读检查、浏览资产、复制链接允许；改写 Markdown 的操作必须解锁。 */
export function canRunMarkdownWrite(locked: boolean): boolean {
  return !locked
}

/** 批量图片操作分类：上传/下载/补链不写 Markdown 时锁定不阻塞；引用改写才需要解锁。 */
export function canRunImageBatch(locked: boolean, action: 'upload' | 'download' | 'dual-link' | 'rewrite-reference'): boolean {
  if (!locked) return true
  return action !== 'rewrite-reference'
}

/** 首次启用 / 状态变化的一次性提示键（文档身份 + 配置版本 + 提示类型）。 */
export function buildNoticeKey(input: {
  documentKey: string
  configRevision: string
  referenceRevision: string
  kind: string
}): string {
  return [input.documentKey, input.configRevision, input.referenceRevision, input.kind].join('|')
}

export interface NoticeState {
  /** 已提示过的 key；同一 key 不再重复提示。 */
  seen: ReadonlySet<string>
}

export function shouldShowNotice(state: NoticeState, key: string): boolean {
  return !state.seen.has(key)
}

export function markNoticeSeen(state: NoticeState, key: string): NoticeState {
  const seen = new Set(state.seen)
  seen.add(key)
  return { seen }
}
