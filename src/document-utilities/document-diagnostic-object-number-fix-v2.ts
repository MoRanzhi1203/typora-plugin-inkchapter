/**
 * R10 — REAL repair actions for figure/table/code/formula number diagnostics.
 *
 * Every object-number diagnostic carries its fix target in metadata:
 *   objectNumberingLine     1-based caption line
 *   objectNumberingBefore   the exact current caption line
 *   objectNumberingAfter    the adopt-plan target ('' = no safe rewrite)
 *   duplicateCaptionLines   1-based lines of the redundant captions
 *
 * The fixer replaces/deletes only those lines and refuses when the live text no
 * longer matches (STALE_SOURCE), so a panel click can never corrupt an object
 * whose caption changed after the detection snapshot.
 *
 * Pure contract: no DOM, no host state.
 */

import { createHash } from 'crypto'
import { type ObjectNumberingConfigs, scanMarkdownNumberedObjects } from '../heading-numbering/object-number-persistence'
import {
  splitFixLines,
  type DiagnosticFixPatch,
  type FixBlocker,
  type FixContext,
  type Fixer,
} from './document-diagnostic-fix-v1'
import type { DocumentDiagnostic } from './diagnostics-types'
import {
  FIGURE_CAPTION_UNMANAGED_CODE,
  TABLE_CAPTION_UNMANAGED_CODE,
  CODE_CAPTION_UNMANAGED_CODE,
  FORMULA_CAPTION_UNMANAGED_CODE,
  OBJECT_NUMBER_CHAPTER_MISMATCH_CODE,
  OBJECT_SOURCE_RENDER_CONFLICT_CODE,
  OBJECT_DUPLICATE_CAPTION_CODE,
  OBJECT_NUMBER_SCOPE_MISSING_LEVEL_CODE,
  OBJECT_REFERENCE_STALE_CODE,
} from './document-diagnostics-object-number-v1'

export interface ObjectNumberFixCapability {
  capability: 'AUTO_SAFE' | 'EXPLICIT_ONLY'
  label: string
}

export const OBJECT_NUMBER_FIX_CAPABILITIES: Readonly<Record<string, ObjectNumberFixCapability>> = {
  [OBJECT_REFERENCE_STALE_CODE]: { capability: 'AUTO_SAFE', label: '同步引用' },
  [OBJECT_NUMBER_CHAPTER_MISMATCH_CODE]: { capability: 'AUTO_SAFE', label: '修复编号' },
  [OBJECT_SOURCE_RENDER_CONFLICT_CODE]: { capability: 'EXPLICIT_ONLY', label: '修复编号' },
  [FIGURE_CAPTION_UNMANAGED_CODE]: { capability: 'EXPLICIT_ONLY', label: '接管图题' },
  [TABLE_CAPTION_UNMANAGED_CODE]: { capability: 'EXPLICIT_ONLY', label: '接管表题' },
  [CODE_CAPTION_UNMANAGED_CODE]: { capability: 'EXPLICIT_ONLY', label: '接管代码题注' },
  [FORMULA_CAPTION_UNMANAGED_CODE]: { capability: 'EXPLICIT_ONLY', label: '接管公式编号' },
  [OBJECT_DUPLICATE_CAPTION_CODE]: { capability: 'AUTO_SAFE', label: '删除重复题注' },
  // R12 — the fallback number is still a real, computable caption target.
  [OBJECT_NUMBER_SCOPE_MISSING_LEVEL_CODE]: { capability: 'EXPLICIT_ONLY', label: '同步对象编号' },
}

function buildCaptionLineFix(
  diagnostic: DocumentDiagnostic,
  ctx: FixContext,
): { patches?: DiagnosticFixPatch[]; blockers?: FixBlocker[] } {
  const metadata = diagnostic.metadata ?? {}
  const line = typeof metadata['objectNumberingLine'] === 'number' ? metadata['objectNumberingLine'] : 0
  const before = typeof metadata['objectNumberingBefore'] === 'string' ? metadata['objectNumberingBefore'] : ''
  const after = typeof metadata['objectNumberingAfter'] === 'string' ? metadata['objectNumberingAfter'] : ''

  if (!Number.isInteger(line) || line < 1 || before === '') {
    return { blockers: [{ code: 'INVALID_FACT', message: '该题注诊断缺少可定位的题注行。' }] }
  }
  if (after === '' || after === before) {
    return { blockers: [{ code: 'NOT_APPLICABLE', message: '该题注没有可安全自动写入的编号。' }] }
  }

  const lines = splitFixLines(ctx.markdown)
  const index = line - 1
  const target = lines[index]
  if (!target) {
    return { blockers: [{ code: 'TARGET_NOT_FOUND', message: '诊断对应的题注行已不存在。' }] }
  }
  if (target.text !== before) {
    return { blockers: [{ code: 'STALE_SOURCE', message: '题注内容已变化，请重新检测后再修复。' }] }
  }

  return {
    patches: [{
      start: target.start,
      end: target.start + target.text.length,
      before: target.text,
      after,
      lineStart: index,
      lineEnd: index,
      kind: 'replace-line',
    }],
  }
}

function buildDuplicateCaptionFix(
  diagnostic: DocumentDiagnostic,
  ctx: FixContext,
): { patches?: DiagnosticFixPatch[]; blockers?: FixBlocker[] } {
  const metadata = diagnostic.metadata ?? {}
  const raw = metadata['duplicateCaptionLines']
  const duplicateLines = Array.isArray(raw)
    ? raw.filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1)
    : []
  if (duplicateLines.length === 0) {
    return { blockers: [{ code: 'INVALID_FACT', message: '该诊断没有可删除的重复题注行。' }] }
  }

  const lines = splitFixLines(ctx.markdown)
  const expected = metadata['duplicateRaw']
  const configs = metadata['duplicateConfigs'] as ObjectNumberingConfigs | undefined
  const stale = { blockers: [{ code: 'STALE_SOURCE' as const, message: '题注或关联对象已变化，请重新检测。' }] }
  if (!configs || !Array.isArray(expected) || expected.length !== duplicateLines.length) return stale
  const object = scanMarkdownNumberedObjects(ctx.markdown, configs).objects.find(o =>
    o.kind === metadata.objectKind && o.ordinal === metadata.objectOrdinal && o.identity === diagnostic.stableIdentity)
  if (!object || object.caption?.line !== metadata.captionLine || object.duplicateCaptions.length !== duplicateLines.length
    || object.duplicateCaptions.some((item, index) => item.line !== duplicateLines[index] || item.raw !== expected[index])) return stale
  const patches: DiagnosticFixPatch[] = []
  for (const line of duplicateLines) {
    const target = lines[line - 1]
    if (!target) {
      return { blockers: [{ code: 'TARGET_NOT_FOUND', message: '重复题注行已不存在。' }] }
    }
    if (target.text !== expected[patches.length] || target.text !== metadata.objectNumberingBefore) return stale
    patches.push({
      start: target.start,
      end: target.end,
      before: ctx.markdown.slice(target.start, target.end),
      after: '',
      lineStart: line - 1,
      lineEnd: line - 1,
      kind: 'delete-lines',
    })
  }
  return { patches }
}

function buildObjectNumberFix(
  diagnostic: DocumentDiagnostic,
  ctx: FixContext,
): { patches?: DiagnosticFixPatch[]; blockers?: FixBlocker[] } {
  const hash = diagnostic.metadata?.objectSourceHash
  if (diagnostic.documentKey !== ctx.documentKey || !hash || hash !== createHash('sha256').update(ctx.markdown).digest('hex')) {
    return { blockers: [{ code: 'STALE_SOURCE', message: '文档或源码已变化，请重新检测。' }] }
  }
  if (diagnostic.code === OBJECT_DUPLICATE_CAPTION_CODE) {
    return buildDuplicateCaptionFix(diagnostic, ctx)
  }
  const edits = diagnostic.metadata?.objectEdits
  if (edits !== undefined || diagnostic.code === OBJECT_REFERENCE_STALE_CODE) {
    const invalid = { blockers:[{ code:'INVALID_FACT' as const, message:'无法核实题注和引用范围，请重新检测。' }] }
    if (!Array.isArray(edits) || !edits.length) return invalid
    const patches: DiagnosticFixPatch[] = []
    const lines = splitFixLines(ctx.markdown)
    for (const edit of edits) {
      if (!edit || !Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.line)
          || typeof edit.before !== 'string' || !edit.before || typeof edit.after !== 'string' || !edit.after
          || /[\r\n]/.test(edit.after)) return invalid
      const { start, before, after, line } = edit
      const end = start + before.length, row = lines[line]
      if (!row || start < row.start || end > row.start + row.text.length || ctx.markdown.slice(start, end) !== before) return invalid
      patches.push({ start, end, before, after, lineStart:line, lineEnd:line, kind:'replace-block' })
    }
    return { patches:patches.sort((a, b) => a.start - b.start) }
  }
  return buildCaptionLineFix(diagnostic, ctx)
}

/** ONE fixer per R10 code; all share the metadata-driven caption repair. */
export const OBJECT_NUMBER_FIXERS: Readonly<Record<string, Fixer>> = Object.fromEntries(
  Object.entries(OBJECT_NUMBER_FIX_CAPABILITIES).map(([code, capability]) => [
    code,
    {
      code,
      support: capability.capability === 'AUTO_SAFE' ? 'AUTO' : 'MANUAL',
      label: capability.label,
      build: buildObjectNumberFix,
    } satisfies Fixer,
  ]),
)
