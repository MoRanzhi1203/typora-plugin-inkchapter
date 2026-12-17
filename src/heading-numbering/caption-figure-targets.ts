import type { CaptionCollector } from './caption-projection'
import { emitRuntimeAudit } from '../core/forensic-log-sink'
// V5.15 — Standalone Object Block Invariant: ONE business object = ONE
// standalone owning block = ONE canonical target. A structurally invalid image
// block is excluded HERE, before any ordinal / caption is produced.
import {
  analyzeFigureBlockStructureDom,
  noteFigureBlockAdmission,
  FIGURE_BLOCK_STRUCTURE_AUDIT,
} from '../document-utilities/document-standalone-object-block-invariant-v515'

/**
 * V2 §10 — Typora's UNFINISHED image editor state (`![]()`, `![alt]()`) renders a
 * real `<img>` plus an empty path control. It is a resource error, NOT a picture
 * object: it must never take a figure number / caption, otherwise one empty
 * placeholder silently shifts every following figure (the reported “编号错乱”).
 *
 * Only Typora's own wrapper is trusted; a plain `<img src="">` produced by other
 * callers keeps the legacy anonymous-figure behaviour.
 */
function isUnfinishedImagePlaceholder(img: HTMLElement): boolean {
  const wrapper = img.closest<HTMLElement>('.md-image')
  if (wrapper == null) return false
  if (wrapper.querySelector('.md-image-input-src-btn') != null) return true
  const src = (img.getAttribute('src') ?? '').trim()
  const dataSrc = (img.getAttribute('data-src') ?? '').trim()
  if (src === '' && dataSrc === '') return true
  const srcSpan = wrapper.querySelector('.md-image-src-span')
  return srcSpan != null && (srcSpan.textContent ?? '').trim() === ''
}

export const collectFigures: CaptionCollector = (root, raw) => {
  // Figures (images outside code fences and outside tables).
  root.querySelectorAll<HTMLElement>('img').forEach(img => {
    if (img.closest('pre, code, .md-codeblock, table')) return
    if (img.closest('[data-inkchapter-caption]')) return
    // V2 §10 — an unfinished `![]()` editor placeholder is a resource error,
    // never a numbered/captioned figure.
    if (isUnfinishedImagePlaceholder(img)) return
    // ── V5.15 §6/§9/§10/§24 — STANDALONE OBJECT BLOCK GATE ──────────────
    // An invalid image owning block is never admitted as a normal figure
    // target: it is excluded BEFORE the per-type ordinal assignment below, so
    // it can never be numbered / captioned and the surviving valid figures
    // renumber consecutively. The structure ERROR is published by the document
    // diagnostics authority (source authority), never here.
    const structure = analyzeFigureBlockStructureDom(img)
    if (structure.decision !== 'VALID_STANDALONE_FIGURE') {
      noteFigureBlockAdmission(structure, false)
      emitRuntimeAudit(FIGURE_BLOCK_STRUCTURE_AUDIT, {
        documentKey: null,
        owningBlockIdentity: structure.owningBlockIdentity,
        imageOccurrenceCount: structure.imageOccurrenceCount,
        hasNonImageSemanticContent: structure.hasNonImageSemanticContent,
        nonImageContentSummary: structure.nonImageContentSummary,
        containerKind: structure.containerKind,
        decision: structure.decision,
        violations: structure.violationCodes.join('|'),
        figureCanonicalTargetCount: 0,
        figureCaptionTargetCount: 0,
        figureStructureDiagnosticCount: 0,
        normalBusinessTargetAdmitted: false,
        structuralDiagnosticPublished: false,
        reason: 'FIGURE_STRUCTURE_GATE_EXCLUDED_FROM_NORMAL_TARGETS',
      })
      return
    }
    noteFigureBlockAdmission(structure, true)
    const block = img.closest<HTMLElement>('p, figure') ?? img
    raw.push({ type: 'figure', root: block, contentNode: img })
  })
}
