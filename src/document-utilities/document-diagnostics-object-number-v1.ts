/**
 * R10 — Figure / table / code / formula number diagnostics (central panel).
 *
 * Source-level producer. It consumes the SAME `ObjectNumberPersistenceFacts`
 * snapshot the runtime service uses and emits only the defects that the existing
 * DOM rules cannot see:
 *
 *   - an existing caption was never adopted by InkChapter;
 *   - a source caption's chapter prefix no longer matches the heading result;
 *   - the source caption and the render-layer number disagree (render mode);
 *   - the same object carries duplicate caption paragraphs.
 *
 * Every diagnostic carries the exact 1-based source line and the adopt-plan
 * target. Typed numbers and their dependent labels share one repair.
 *
 * Pure contract: no DOM, no host state.
 */

import { createHash } from 'crypto'
import { buildLineSpans } from './document-markdown-literal-exclusion-v1'
import type { DocumentDiagnostic, DiagnosticLocation } from './diagnostics-types'
import { DocumentObjectRegistry } from '../heading-numbering/document-object-registry'
import type { NumberedObjectKind, ObjectNumberPersistenceFacts } from '../heading-numbering/object-number-persistence'

export const FIGURE_CAPTION_UNMANAGED_CODE = 'FIGURE_CAPTION_UNMANAGED'
export const TABLE_CAPTION_UNMANAGED_CODE = 'TABLE_CAPTION_UNMANAGED'
export const CODE_CAPTION_UNMANAGED_CODE = 'CODE_CAPTION_UNMANAGED'
export const FORMULA_CAPTION_UNMANAGED_CODE = 'FORMULA_CAPTION_UNMANAGED'
export const OBJECT_NUMBER_CHAPTER_MISMATCH_CODE = 'OBJECT_NUMBER_CHAPTER_MISMATCH'
export const OBJECT_SOURCE_RENDER_CONFLICT_CODE = 'OBJECT_SOURCE_RENDER_CONFLICT'
export const OBJECT_DUPLICATE_CAPTION_CODE = 'OBJECT_DUPLICATE_CAPTION'
/** R12 — explicit scope requested a heading level that does not exist. */
export const OBJECT_NUMBER_SCOPE_MISSING_LEVEL_CODE = 'OBJECT_NUMBER_SCOPE_MISSING_LEVEL'

export const OBJECT_REFERENCE_STALE_CODE = 'OBJECT_REFERENCE_STALE'
const LINK_ISSUES = {
  invalid: ['OBJECT_METADATA_INVALID','对象链接格式不完整，请检查类型、标识和文字。'],
  type: ['OBJECT_LINK_TYPE_MISMATCH','对象类型与目标标识不一致。'],
  competing: ['OBJECT_CAPTION_COMPETING','相邻题名可能指向同一对象，请先确认归属。'],
  orphan: ['OBJECT_CAPTION_ORPHAN','题名旁没有匹配的独立对象，请检查相邻正文或容器。'],
  duplicate: ['OBJECT_ID_DUPLICATE','多个对象声明了同一标识，请先确认各自的引用归属。'],
  missing: ['OBJECT_REFERENCE_MISSING','引用目标不存在或题名已脱离对象。'],
  ambiguous: ['OBJECT_REFERENCE_AMBIGUOUS','引用目标不唯一，已暂停此引用的更新。'],
  unavailable: ['OBJECT_REFERENCE_UNAVAILABLE','目标没有可供此引用使用的名称或编号。'],
  stale: [OBJECT_REFERENCE_STALE_CODE,'引用文字与目标的当前名称或编号不一致。'],
  'number-conflict': ['OBJECT_FIXED_NUMBER_CONFLICT','固定编号与同类对象的编号重复。'],
} as const

export const OBJECT_NUMBER_DIAGNOSTIC_CODES: readonly string[] = [
  ...Object.values(LINK_ISSUES).map(([code]) => code),
  FIGURE_CAPTION_UNMANAGED_CODE,
  TABLE_CAPTION_UNMANAGED_CODE,
  CODE_CAPTION_UNMANAGED_CODE,
  FORMULA_CAPTION_UNMANAGED_CODE,
  OBJECT_NUMBER_CHAPTER_MISMATCH_CODE,
  OBJECT_SOURCE_RENDER_CONFLICT_CODE,
  OBJECT_DUPLICATE_CAPTION_CODE,
  OBJECT_NUMBER_SCOPE_MISSING_LEVEL_CODE,
]

const UNMANAGED_CODE: Readonly<Record<NumberedObjectKind, string>> = {
  figure: FIGURE_CAPTION_UNMANAGED_CODE,
  table: TABLE_CAPTION_UNMANAGED_CODE,
  code: CODE_CAPTION_UNMANAGED_CODE,
  formula: FORMULA_CAPTION_UNMANAGED_CODE,
}

const KIND_LABEL: Readonly<Record<NumberedObjectKind, string>> = {
  figure: '图片',
  table: '表格',
  code: '代码块',
  formula: '公式',
}

export interface ObjectNumberDiagnosticsInput {
  markdown: string
  documentKey: string | null
  sourceRevision?: number | null
  facts: ObjectNumberPersistenceFacts
}

/**
 * Build the source-level object-number diagnostics. One issue per object and
 * per root cause: a chapter mismatch suppresses the generic source/render
 * conflict (same number-difference root cause).
 */
export function computeObjectNumberDiagnosticFacts(
  input: ObjectNumberDiagnosticsInput,
): DocumentDiagnostic[] {
  const { markdown, facts } = input
  if (!facts?.configs) return []

  const registry = new DocumentObjectRegistry(input, facts)
  const out: DocumentDiagnostic[] = []
  const revision = createHash('sha256').update(markdown).digest('hex')
  const sourceLines = buildLineSpans(markdown)
  const stale = new Map(registry.references.filter(ref => ref.state === 'stale').map(ref => [ref.range.start, ref]))
  for (const { code: reason, range } of registry.issues) {
    const ref = reason === 'stale' && stale.get(range.start)
    const repair = ref && registry.referenceRepair(ref)
    // A pending number repair already owns this label. Never offer a competing edit to the old number.
    if (ref && !repair) continue
    const [code, message] = LINK_ISSUES[reason]
    const start = range.start
    const startColumn = start - sourceLines[range.startLine].start
    out.push(makeDiagnostic(input, {
      code, kind: 'link', identity: 'object-link:' + start, message, detail: message,
      location: { kind: 'source-range', startLine: range.startLine, startColumn, rawText: markdown.slice(start, range.end) },
      metadata: { reason, objectSourceHash: revision, ...(repair && { objectEdits:[repair] }) }, severity: reason === 'stale' ? 'warning' : 'error',
    }))
  }
  for (const item of registry.objects) {
    const { numbering: object, proposedCaption, mode, binding } = item
    if (mode !== 'auto' || (binding === 'ambiguous' && !object.duplicateCaptionLines.length)) continue
    // Object numbering switched OFF for this kind: there is no computable plan,
    // so a literal source number is plain text and must never be diagnosed.
    if (facts.configs[object.kind]?.enabled !== true) continue
    if (object.captionLine == null) continue
    const before = object.before ?? ''
    const after = proposedCaption ?? ''
    const canFix = after !== '' && after !== before
    const line = object.captionLine
    const location: DiagnosticLocation = {
      kind: 'source-range',
      startLine: line - 1,
      startColumn: 0,
      rawText: before,
    }
    const baseMetadata = {
      objectSourceHash: revision,
      objectKind: object.kind,
      objectOrdinal: object.ordinal,
      objectSourceIdentity: object.identity,
      captionLine: line,
      detectedNumber: object.detectedNumber,
      expectedNumber: object.expected?.numberText ?? '',
      objectNumberingLine: line,
      objectNumberingBefore: before,
      objectNumberingAfter: canFix ? after : '',
      ...(canFix && item.numberRange && { objectEdits:registry.numberRepair(item) }),
    }

    if (object.duplicateCaptionLines.length > 0) {
      out.push(makeDiagnostic(input, {
        code: OBJECT_DUPLICATE_CAPTION_CODE,
        kind: object.kind,
        identity: object.identity,
        message: `${KIND_LABEL[object.kind]}存在重复题注`,
        detail: `同一个${KIND_LABEL[object.kind]}对象绑定了 ${object.duplicateCaptionLines.length + 1} 条题注，请保留唯一一条。`,
        location,
        metadata: {
          ...baseMetadata,
          reason: 'OBJECT_DUPLICATE_CAPTION',
          duplicateCaptionLines: object.duplicateCaptionLines,
          duplicateRaw: object.duplicateCaptionLines.map(line => sourceLines[line - 1].text),
          duplicateConfigs: facts.configs,
        },
        severity: 'warning',
      }))
      continue
    }

    if (object.chapterMismatch) {
      out.push(makeDiagnostic(input, {
        code: OBJECT_NUMBER_CHAPTER_MISMATCH_CODE,
        kind: object.kind,
        identity: object.identity,
        message: `${KIND_LABEL[object.kind]}编号与所在章节不一致：${object.detectedNumber}`,
        detail: `当前章节应使用编号“${object.expected?.numberText ?? ''}”，源码题注仍为“${object.detectedNumber}”。`,
        location,
        metadata: { ...baseMetadata, reason: 'OBJECT_NUMBER_CHAPTER_MISMATCH' },
        severity: 'error',
      }))
      continue
    }

    // ANY existing source number that differs from the computed plan is a real
    // number error — in EVERY storage mode. Recognising an existing number is
    // never proof that it is correct (a stale `adopted` ledger record must not
    // suppress the validation). A wrong number is preserved and diagnosed; only
    // an explicit repair rewrites the caption.
    if (object.detectedNumber !== '' && object.expected != null
      && object.detectedNumber !== object.expected.numberText) {
      out.push(makeDiagnostic(input, {
        code: OBJECT_SOURCE_RENDER_CONFLICT_CODE,
        kind: object.kind,
        identity: object.identity,
        message: `${KIND_LABEL[object.kind]}编号不一致：${object.detectedNumber}（应为 ${object.expected.numberText}）`,
        detail: `源码题注仍为“${object.detectedNumber}”，当前编号方案为“${object.expected.numberText}”。`,
        location,
        metadata: { ...baseMetadata, reason: 'OBJECT_NUMBER_MISMATCH' },
        severity: 'error',
      }))
      continue
    }

    if (object.ownership !== 'inkchapter' && object.ownership !== 'adopted') {
      // A caption whose number is already correct needs no source patch; the
      // adoption itself is a runtime ownership update, not a diagnostic repair.
      // Never offer a button that would answer NOT_APPLICABLE.
      if (canFix) {
        out.push(makeDiagnostic(input, {
          code: UNMANAGED_CODE[object.kind],
          kind: object.kind,
          identity: object.identity,
          message: `${KIND_LABEL[object.kind]}题注尚未接管：${object.detectedNumber}`,
          detail: '源码中已有题注编号，但墨章尚未接管，后续章节变化不会同步该编号。',
          location,
          metadata: { ...baseMetadata, reason: 'CAPTION_UNMANAGED' },
          severity: 'warning',
        }))
      }
    }

    // R12: the configured scope requests a heading level that this object's
    // ancestor chain does not provide, and the user asked for a diagnostic.
    // Only emitted when a real caption patch exists, so the fix button is live.
    const scopePolicy = facts.configs[object.kind]?.scope?.missingLevelPolicy
    if (scopePolicy === 'diagnostic' && object.expected?.missingScopeLevel === true && canFix) {
      out.push(makeDiagnostic(input, {
        code: OBJECT_NUMBER_SCOPE_MISSING_LEVEL_CODE,
        kind: object.kind,
        identity: object.identity,
        message: `${KIND_LABEL[object.kind]}编号作用域缺少标题层级`,
        detail: `配置的前缀层级缺少对应标题，当前按“${object.expected.numberText}”回退显示。`,
        location,
        metadata: {
          ...baseMetadata,
          reason: 'OBJECT_NUMBER_SCOPE_MISSING_LEVEL',
          scopeFallback: object.expected.scopeFallback ?? 'document',
          requestedPrefixLevel: object.expected.requestedPrefixLevel ?? null,
        },
        severity: 'warning',
      }))
    }
  }

  return out.sort((a, b) => sourceLine(a) - sourceLine(b))
}

function sourceLine(diagnostic: DocumentDiagnostic): number {
  return diagnostic.location?.kind === 'source-range' ? diagnostic.location.startLine : 0
}

interface DiagnosticSpec {
  code: string
  kind: NumberedObjectKind | 'link'
  identity: string
  message: string
  detail: string
  location: DiagnosticLocation
  metadata: Record<string, unknown>
  severity: 'error' | 'warning'
}

function makeDiagnostic(input: ObjectNumberDiagnosticsInput, spec: DiagnosticSpec): DocumentDiagnostic {
  const documentKey = input.documentKey ?? ''
  return {
    domain: 'document',
    id: `${documentKey}::${spec.code}::${spec.identity}`,
    documentKey,
    severity: spec.severity,
    category: spec.kind,
    code: spec.code,
    message: spec.message,
    detail: spec.detail,
    stableIdentity: spec.identity,
    targetIdentity: `${spec.code}:${spec.identity}`,
    metadata: { ...spec.metadata, sourceRevision: input.sourceRevision ?? null },
    location: spec.location,
  }
}
