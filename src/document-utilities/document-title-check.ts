import type { FirstSemanticBlockType } from '../heading-numbering/semantic-block'

// ── Top-line (document-start) validation ──────────────────────────────
//
// STRICT-FIRST-H1 v3: H1 must sit at the document's FIRST PHYSICAL LINE.
// Only a file-level BOM may precede it — no blank line, empty paragraph,
// paragraph, other heading, or any other block.

export type DocumentStartState =
  | 'FIRST_LINE_H1'
  | 'LEADING_EMPTY_LINE'
  | 'LEADING_EMPTY_BLOCK'
  | 'LEADING_PARAGRAPH'
  | 'LEADING_OTHER_HEADING'
  | 'LEADING_OTHER_BLOCK'
  | 'DOCUMENT_EMPTY'
  | 'SOURCE_UNAVAILABLE'

/** Remove only a leading UTF-8 BOM. NEVER trimStart / never skip blank lines. */
export function stripLeadingBom(markdown: string): string {
  let s = markdown
  while (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  return s
}

/**
 * Classify the document's first physical position from raw Markdown source.
 *
 * Reads the editor's LIVE buffer (not disk). BOM is ignored; everything else
 * before an H1 counts as a violation.
 */
export function resolveDocumentStartState(
  markdown: string | null | undefined,
): DocumentStartState {
  if (markdown == null) return 'SOURCE_UNAVAILABLE'

  const text = stripLeadingBom(markdown)
  if (text.length === 0) return 'DOCUMENT_EMPTY'

  const firstLine = text.split('\n', 1)[0].replace(/\r$/, '')

  if (firstLine === '') return 'LEADING_EMPTY_LINE'
  if (/^\s+$/.test(firstLine)) return 'LEADING_EMPTY_BLOCK'

  const h1 = firstLine.match(/^#{1}\s+(.+?)\s*$/)
  if (h1 && h1[1].trim().length > 0) return 'FIRST_LINE_H1'

  if (/^#{2,6}\s+/.test(firstLine)) return 'LEADING_OTHER_HEADING'

  // Quote
  if (/^>/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // List
  if (/^[-*+](\s+|$)/.test(firstLine) || /^\d+[.)](\s+|$)/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // Fenced code
  if (/^(`{3,}|~{3,})/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // Table
  if (/^\|/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // Block math ($$ ... $$)
  if (/^\$\$/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // Image / media
  if (/^!\[/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // Horizontal rule
  if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // YAML front matter
  if (/^(---|\+\+\+)\s*$/.test(firstLine)) return 'LEADING_OTHER_BLOCK'
  // Raw HTML block
  if (/^</.test(firstLine)) return 'LEADING_OTHER_BLOCK'

  return 'LEADING_PARAGRAPH'
}

// ── Top-line validation result ─────────────────────────────────────────

export interface FirstH1ToplineResult {
  ruleId: 'STRICT-FIRST-H1'
  severity: 'error'
  passed: boolean
  skipped: boolean
  decision: 'PASS' | 'FAIL' | 'SKIP'
  reason: string
  message: string
  documentStartState: DocumentStartState
  firstLineRaw?: string
  firstBlockType?: FirstSemanticBlockType | 'empty' | 'other'
  firstHeadingLevel?: number
}

function deriveFirstHeadingLevel(
  state: DocumentStartState,
  markdown: string | null | undefined,
): number | undefined {
  if (state === 'FIRST_LINE_H1') return 1
  if (state === 'LEADING_OTHER_HEADING' && markdown != null) {
    const line = stripLeadingBom(markdown).split('\n', 1)[0]
    const m = line.match(/^(#{2,6})/)
    if (m) return m[1].length
  }
  return undefined
}

function deriveFirstBlockType(
  state: DocumentStartState,
): FirstSemanticBlockType | 'empty' | 'other' | undefined {
  switch (state) {
    case 'FIRST_LINE_H1':
    case 'LEADING_OTHER_HEADING':
      return 'heading'
    case 'LEADING_PARAGRAPH':
      return 'paragraph'
    case 'LEADING_EMPTY_LINE':
    case 'LEADING_EMPTY_BLOCK':
      return 'empty'
    case 'LEADING_OTHER_BLOCK':
      return 'other'
    default:
      return undefined
  }
}

function buildToplineMessage(state: DocumentStartState, headingLevel?: number): string {
  switch (state) {
    case 'LEADING_EMPTY_LINE':
    case 'LEADING_EMPTY_BLOCK':
      return '⚠ 标题结构错误：一级标题必须位于文档首行\n当前 H1 前存在空行或空段落'
    case 'LEADING_PARAGRAPH':
      return '⚠ 标题结构错误：文档必须以一级标题开始\nH1 前存在正文内容'
    case 'LEADING_OTHER_HEADING':
      return `⚠ 标题结构错误：一级标题必须位于文档首行\n当前文档首先出现的是 H${headingLevel ?? ''}`
    case 'LEADING_OTHER_BLOCK':
      return '⚠ 标题结构错误：一级标题必须位于文档首行\nH1 前存在其他 Markdown 内容'
    case 'DOCUMENT_EMPTY':
      return '⚠ 标题结构错误：当前文档没有一级标题\n文档第一行必须是 H1'
    case 'SOURCE_UNAVAILABLE':
      return '⚠ 标题结构错误：无法读取文档源码，无法校验首行 H1'
    default:
      return ''
  }
}

/**
 * Validate STRICT-FIRST-H1 top-line rule from the LIVE editor Markdown buffer.
 * Only FIRST_LINE_H1 → PASS. Anything else → FAIL (strict) or SKIP (non-strict).
 */
export function validateFirstH1Topline(
  markdown: string | null | undefined,
): FirstH1ToplineResult {
  const state = resolveDocumentStartState(markdown)
  const firstLineRaw = markdown != null
    ? stripLeadingBom(markdown).split('\n', 1)[0].replace(/\r$/, '').slice(0, 80)
    : undefined
  const firstHeadingLevel = deriveFirstHeadingLevel(state, markdown)
  const firstBlockType = deriveFirstBlockType(state)

  if (state === 'FIRST_LINE_H1') {
    return {
      ruleId: 'STRICT-FIRST-H1',
      severity: 'error',
      passed: true,
      skipped: false,
      decision: 'PASS',
      reason: 'FIRST_LINE_H1',
      message: '',
      documentStartState: state,
      firstLineRaw,
      firstBlockType: 'heading',
      firstHeadingLevel: 1,
    }
  }

  return {
    ruleId: 'STRICT-FIRST-H1',
    severity: 'error',
    passed: false,
    skipped: false,
    decision: 'FAIL',
    reason: state,
    message: buildToplineMessage(state, firstHeadingLevel),
    documentStartState: state,
    firstLineRaw,
    firstBlockType,
    firstHeadingLevel,
  }
}
