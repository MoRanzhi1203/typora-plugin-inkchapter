/**
 * Caption DOM Adapter — DOM collection / target resolution / rendering for
 * Caption System V1.
 *
 * All Typora DOM access for table/figure/code captions is concentrated here.
 * Business logic lives in caption-system.ts (pure) and caption-service.ts
 * (orchestration). This adapter is jsdom-testable.
 *
 * Target identity is positional + structural + content-signature corroborated.
 * The target's OWN content is NEVER a sole identity (see resolveCaptionAnchor).
 */

import { isRuntimeAuditConsoleRequested } from '../core/audit-console'
import type {
  CaptionTargetType,
  CaptionTargetAnchor,
  CaptionAnchorDescriptor,
} from './caption-system'
import { hashText } from './paragraph-layout-store'
import { emitRuntimeAudit } from '../core/forensic-log-sink'
import { forensicVerboseEnabled } from './document-open-perf'
import { stampCaretInertPresentation } from '../document-utilities/document-diagnostic-caret-isolation-v1'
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

export interface CaptionTarget {
  type: CaptionTargetType
  /** 0-based ordinal among same-type targets in document order. */
  ordinal: number
  /** Block-level DOM wrapper used for rendering + identity. */
  root: HTMLElement
  /** Hash of the target's own content (non-sole identity component). */
  contentSignature?: string
  /** Structural signature of the previous sibling block. */
  beforeFingerprint?: string
  /** Structural signature of the next sibling block. */
  afterFingerprint?: string
  /** For figures: the raw image source path (URL / relative path). */
  src?: string
  /** For figures: the raw Markdown alt projection (Typora img.alt). */
  alt?: string
}

const CAPTION_CLASS = 'inkchapter-caption'
const CAPTION_ATTR = 'data-inkchapter-caption'
/** Marks a REAL source caption paragraph styled with the shared typography. */
import { parseCaptionLine } from './object-number-persistence'
const SOURCE_CAPTION_ATTR = 'data-inkchapter-source-caption'
/**
 * A DISTINCT class (never CAPTION_CLASS): the adapter matches projections by
 * `data-inkchapter-caption-id`, and treating a real Markdown paragraph as a
 * projection could rewrite the user's source number.
 */
const SOURCE_CAPTION_CLASS = 'inkchapter-source-caption'
const CAPTION_ID_ATTR = 'data-inkchapter-caption-id'
const CAPTION_TYPE_ATTR = 'data-inkchapter-caption-type'
const CAPTION_TITLE_ATTR = 'data-inkchapter-caption-title'
const CAPTION_TARGET_KEY_ATTR = 'data-inkchapter-caption-target-key'
/**
 * P0-1 — CODE captions are rendered as a PRE attribute + CSS ::before, NOT as a
 * sibling DIV. A bare caption DIV directly before `pre.md-fences` makes Typora
 * re-normalise the end block after Enter (SECOND SPLIT_1_TO_2 → one extra blank
 * line). The PRE itself is an element Typora already treats as a block, so the
 * label attribute changes no block structure.
 */
const CODE_CAPTION_LABEL_ATTR = 'data-inkchapter-caption-label'
/** V3 — 代码题注锚定侧（above | below），只影响 PRE 的 ::before 位置。 */
const CAPTION_POSITION_ATTR = 'data-inkchapter-caption-position'

/**
 * V7 §2 — the canonical runtime caption-owner map, shared at MODULE scope so the
 * caption service remains its single writer while other authorities (the
 * block-gap presentation-extent authority) can read the SAME ownership instead
 * of guessing from DOM adjacency / ordinals.
 */
const CAPTION_OWNER_ROOTS = new WeakMap<HTMLElement, HTMLElement>()

/** V7 §2 — canonical owner root of a generated caption (null when unknown). */
export function getCanonicalCaptionOwnerRoot(captionEl: HTMLElement): HTMLElement | null {
  const owner = CAPTION_OWNER_ROOTS.get(captionEl)
  return owner && owner.isConnected ? owner : null
}

/** V7 §2 — the canonical caption kind of a generated caption element. */
export function getCanonicalCaptionKind(captionEl: HTMLElement): string | null {
  return captionEl.getAttribute(CAPTION_TYPE_ATTR)
}

/** Phase G — the caption service's OWN stable id of a caption projection. */
export function getCanonicalCaptionId(captionEl: HTMLElement): string {
  return captionEl.getAttribute(CAPTION_ID_ATTR) ?? ''
}

/** Phase G — the caption projection's canonical title (the user-entered name). */
export function getCanonicalCaptionTitle(captionEl: HTMLElement): string {
  return captionEl.getAttribute(CAPTION_TITLE_ATTR) ?? ''
}

/**
 * Phase G — the ONE canonical caption projection selector. Every caption the
 * service writes carries `data-inkchapter-caption`; this is the SINGLE source of
 * that selector (no second copy of the string, no class/attr drift).
 */
export function collectCanonicalCaptionProjections(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[${CAPTION_ATTR}]`))
}

/**
 * P0-1 — the canonical caption LABEL for any projection host. A code caption is
 * hosted on its PRE (label attribute); table/figure captions keep their text
 * content. The PRE's text is the CODE, never the caption.
 */
export function getCanonicalCaptionLabel(el: HTMLElement): string {
  return el.getAttribute(CODE_CAPTION_LABEL_ATTR) ?? el.textContent ?? ''
}

/**
 * Phase G (locate-time) — resolve a live caption projection by the caption
 * service's OWN stable id. Attribute-equality over the canonical projection set
 * (never a first-match selector, never DOM adjacency).
 */
export function resolveCanonicalCaptionProjection(root: HTMLElement, captionId: string): HTMLElement | null {
  if (captionId === '') return null
  for (const el of collectCanonicalCaptionProjections(root)) {
    if (el.getAttribute(CAPTION_ID_ATTR) === captionId) return el
  }
  return null
}

const DOCUMENT_POSITION_FOLLOWING = 4

function isInside(el: Element, selector: string): boolean {
  return !!el.closest(selector)
}

/** Structural-only sibling signature (tagName + first child tagName). */
function siblingSignature(sibling: Element | null): string | undefined {
  if (!sibling) return undefined
  if (sibling.classList.contains(CAPTION_CLASS)) return undefined
  const first = sibling.firstElementChild?.tagName?.toLowerCase() ?? ''
  return `${sibling.tagName.toLowerCase()}${first ? '>' + first : ''}`
}

/** Resolve the immediate element sibling, skipping caption projections. */
function previousElementSibling(el: Element): Element | null {
  let s = el.previousElementSibling
  while (s && s.classList.contains(CAPTION_CLASS)) s = s.previousElementSibling
  return s
}

function nextElementSibling(el: Element): Element | null {
  let s = el.nextElementSibling
  while (s && s.classList.contains(CAPTION_CLASS)) s = s.nextElementSibling
  return s
}

// ── Code candidate classification ────────────────────────────────────

export type CodeCandidateDecision =
  | 'ACCEPT_CANONICAL_FENCE'
  | 'REJECT_CODEMIRROR_INTERNAL'
  | 'REJECT_NESTED_PRE'
  | 'REJECT_MATH_INTERNAL'
  | 'REJECT_NON_FENCE_PRE'
  | 'REJECT_DISCONNECTED'
  | 'REJECT_DUPLICATE_HOST'

export interface CodeDiagnostics {
  rawPreCount: number
  rawMdFencesCount: number
  rawCodeMirrorLineCount: number
  rawCodeMirrorCount: number
  rawMathHostCount: number
  preInsideFenceCount: number
  preInsideMathCount: number
  canonicalFenceCount: number
  rejectedCodeMirrorInternalCount: number
  rejectedMathInternalCount: number
  rejectedNestedPreCount: number
  finalCodeTargetCount: number
}

export const MATH_HOST_SELECTOR = [
  '.md-math-block',
  '.mathjax-block',
  '.MathJax',
  'mjx-container',
  '.md-math',
  '.math-block',
  '.math-display',
].join(',')

const CODE_MIRROR_SELECTOR = '.CodeMirror'

function isCanonicalFence(el: Element): boolean {
  return el.tagName === 'PRE' && el.classList.contains('md-fences')
}

function isInsideCodeMirror(el: Element): boolean {
  return !!el.closest(CODE_MIRROR_SELECTOR)
}

function isInsideMath(el: Element): boolean {
  return !!el.closest(MATH_HOST_SELECTOR)
}

/**
 * Classify a code candidate PRE. Only the canonical Typora fenced-code host
 * (PRE.md-fences) may become a type=code target. CodeMirror internal PRE,
 * math editor internal PRE, and non-fence PRE are all rejected.
 */
function classifyCodeCandidate(el: HTMLElement): { decision: CodeCandidateDecision; reason: string } {
  if (!el.isConnected) return { decision: 'REJECT_DISCONNECTED', reason: 'DISCONNECTED' }
  if (isInsideMath(el)) return { decision: 'REJECT_MATH_INTERNAL', reason: 'MATH_EDITOR_INTERNAL' }
  if (isInsideCodeMirror(el) || el.classList.contains('CodeMirror-line')) {
    return { decision: 'REJECT_CODEMIRROR_INTERNAL', reason: 'CODEMIRROR_INTERNAL' }
  }
  if (isCanonicalFence(el)) return { decision: 'ACCEPT_CANONICAL_FENCE', reason: 'CANONICAL_FENCE' }
  // PRE nested inside another PRE (canonical fence) that is not itself the host.
  if (el.closest('pre')) return { decision: 'REJECT_NESTED_PRE', reason: 'NESTED_CODE_EDITOR_INTERNAL' }
  return { decision: 'REJECT_NON_FENCE_PRE', reason: 'NON_FENCE_PRE' }
}

// ── Idempotent caption reconciliation ──────────────────────────────────

export interface ReconcileItem {
  target: CaptionTarget
  label: string
  title: string
  captionId: string
  position: 'above' | 'below'
}

export interface ReconcileStats {
  createCount: number
  updateCount: number
  moveCount: number
  noOpCount: number
  removeDisabledCount: number
  removeStaleCount: number
}

export interface ReconcileResult {
  stats: ReconcileStats
  createdIds: string[]
}

export type ReconcileDecision =
  | 'CREATE'
  | 'UPDATE_TEXT'
  | 'MOVE'
  | 'NO_OP'
  | 'REMOVE_DISABLED'
  | 'REMOVE_STALE'

/** Unified caption placement model — CREATE / MOVE / NO_OP all use this. */
export interface CaptionPlacement {
  /** Parent that hosts the caption (the target's parent wrapper). */
  parent: HTMLElement | null
  /** The business target root (TABLE / P / PRE.md-fences). */
  target: HTMLElement
  /** Caption goes before the target (above) or after it (below). */
  before: boolean
  /** Stable diagnostic key for the placement. */
  placementKey: string
}

export class CaptionDomAdapter {
  private codeDiagnostics: CodeDiagnostics = {
    rawPreCount: 0, rawMdFencesCount: 0, rawCodeMirrorLineCount: 0, rawCodeMirrorCount: 0,
    rawMathHostCount: 0, preInsideFenceCount: 0, preInsideMathCount: 0,
    canonicalFenceCount: 0, rejectedCodeMirrorInternalCount: 0, rejectedMathInternalCount: 0,
    rejectedNestedPreCount: 0, finalCodeTargetCount: 0,
  }
  /** caption DOM element → owner target root (session-only, survives moves). */
  private captionOwnerRoots = CAPTION_OWNER_ROOTS
  /** owner target root → stable target key (rebuilt on collectTargets). */
  private targetKeysByRoot = new Map<HTMLElement, string>()
  // ── V1 §13/§14 — the code-candidate SEMANTIC CACHE. Within ONE semantic state
  // (unchanged documentKey / semanticRevision / editorStructureEpoch / canonical
  // host fingerprint) the whole collectTargets scan is reused, so a single
  // reconcile pass can no longer re-scan 300+ PRE hosts 100+ times.
  private collectTargetsCacheKey: string | null = null
  private collectTargetsCache: CaptionTarget[] | null = null
  private collectTargetsCacheWitness = ''
  /** Root the cached targets were collected from (Typora may rebuild `#write`). */
  private collectTargetsCacheRoot: HTMLElement | null = null
  private codeCandidateCacheHitCount = 0
  private codeCandidateCacheMissCount = 0

  /**
   * V1 §13 — the caption-relevant DOM witness. Identity-level only (never a heavy
   * text extraction), so it stays far cheaper than the full candidate scan while
   * still catching an alt/name or host-structure change.
   */
  private captionHostWitness(root: HTMLElement): string {
    const parts: string[] = []
    root.querySelectorAll<HTMLElement>('img').forEach(img => {
      parts.push(`i|${img.getAttribute('src') ?? ''}|${img.getAttribute('alt') ?? ''}|${img.childElementCount}`)
    })
    root.querySelectorAll<HTMLElement>('table').forEach(t => parts.push(`t|${(t as HTMLTableElement).rows.length}`))
    root.querySelectorAll<HTMLElement>('pre').forEach(p => parts.push(`p|${p.getAttribute('mdtype') ?? ''}|${p.childElementCount}`))
    return parts.join('\n')
  }

  /**
   * V1 §13/§14 — set the semantic cache key for the current pass. A CHANGED key
   * invalidates the cache; the caller owns the key (documentKey + semantic
   * revision + editor structure epoch + canonical host fingerprint).
   */
  setCollectTargetsCacheKey(key: string | null): void {
    if (key !== this.collectTargetsCacheKey) {
      this.collectTargetsCache = null
      this.collectTargetsCacheRoot = null
      this.collectTargetsCacheKey = key
    }
  }

  /** V1 §14 — explicit invalidation (document switch / full reload). */
  invalidateCollectTargetsCache(): void {
    this.collectTargetsCache = null
    this.collectTargetsCacheRoot = null
    this.collectTargetsCacheKey = null
  }

  getCodeCandidateCacheStats(): { hits: number; misses: number; cached: boolean } {
    return {
      hits: this.codeCandidateCacheHitCount,
      misses: this.codeCandidateCacheMissCount,
      cached: this.collectTargetsCache != null,
    }
  }

  constructor(private getEditorRoot: () => HTMLElement | null) {}

  /**
   * Phase 7R.3.11.8B.7.6 — owner root → its rendered caption HOST element.
   * The caption projection carries the target-key attribute; the key is the
   * reverse index (captionOwnerRoots is a WeakMap and cannot be iterated).
   * Returns null when the object is not captioned / the caption is not rendered.
   */
  findCaptionHostForRoot(root: HTMLElement): HTMLElement | null {
    const key = this.targetKeysByRoot.get(root)
    if (!key) return null
    const editorRoot = this.getEditorRoot()
    if (!editorRoot) return null
    return editorRoot.querySelector<HTMLElement>(`[${CAPTION_TARGET_KEY_ATTR}="${key}"]`)
  }

  /** Latest code-scan diagnostics (populated by collectTargets). */
  getCodeDiagnostics(): CodeDiagnostics {
    return { ...this.codeDiagnostics }
  }

  /** Placement diagnostics for each rendered caption (probe evidence). */
  getPlacementDiagnostics(positions?: Record<CaptionTargetType, 'above' | 'below'>): Array<Record<string, unknown>> {
    const root = this.getEditorRoot()
    if (!root) return []
    const out: Array<Record<string, unknown>> = []
    root.querySelectorAll<HTMLElement>(`[${CAPTION_ID_ATTR}]`).forEach(el => {
      const type = (el.getAttribute(CAPTION_TYPE_ATTR) ?? '') as CaptionTargetType | ''
      let desiredPosition: 'above' | 'below' = type === 'figure' ? 'below' : 'above'
      if (type !== '' && positions && positions[type]) {
        desiredPosition = positions[type]
      }
      const owner = this.captionOwnerRoots.get(el) ?? null
      const actualParent = el.parentElement
      const actualPrevious = el.previousElementSibling
      const actualNext = el.nextElementSibling
      let expectedParentTag = 'null'
      let placementMatch = false
      if (owner) {
        const placement = this.resolveCaptionPlacement(
          { type: type as CaptionTargetType, ordinal: 0, root: owner },
          desiredPosition,
        )
        expectedParentTag = placement.parent ? placement.parent.tagName : 'null'
        placementMatch = this.isCorrectlyPlaced(el, placement)
      }
      out.push({
        type,
        desiredPosition,
        actualParentTag: actualParent ? actualParent.tagName : 'null',
        actualPreviousTag: actualPrevious ? actualPrevious.tagName : 'null',
        actualNextTag: actualNext ? actualNext.tagName : 'null',
        expectedParentTag,
        placementMatch,
      })
    })
    return out
  }

  /** Caption owner diagnostics for the probe (evidence of owner mapping). */
  getCaptionOwnerDiagnostics(): Array<Record<string, unknown>> {
    const root = this.getEditorRoot()
    if (!root) return []
    const out: Array<Record<string, unknown>> = []
    root.querySelectorAll<HTMLElement>(`[${CAPTION_ATTR}]`).forEach(el => {
      const owner = this.captionOwnerRoots.get(el) ?? null
      const type = (el.getAttribute(CAPTION_TYPE_ATTR) ?? '') as CaptionTargetType | ''
      out.push({
        text: el.textContent ?? '',
        type,
        targetKey: el.getAttribute(CAPTION_TARGET_KEY_ATTR) ?? '',
        ownerConnected: !!owner && owner.isConnected,
        currentName: el.getAttribute(CAPTION_TITLE_ATTR) ?? '',
      })
    })
    return out
  }

  /**
   * Figure source-edit DOM diagnostics for the image source projection probe.
   * Reports the raw Markdown image token reconstruction and the DOM host that
   * would carry it in edit mode. `canProjectSafely` is conservative: it stays
   * false unless a stable, non-serialized, non-contenteditable projection host
   * is actually detected (never guessed).
   */
  getImageSourceDiagnostics(): Array<Record<string, unknown>> {
    const targets = this.collectTargets().filter(t => t.type === 'figure')
    return targets.map(t => {
      const img = t.root.tagName === 'IMG'
        ? t.root
        : (t.root.querySelector<HTMLElement>('img') ?? null)
      const src = img?.getAttribute('src') ?? t.src ?? ''
      const alt = img?.getAttribute('alt') ?? t.alt ?? ''
      const host = img ?? t.root
      let contentEditable = false
      let node: Element | null = host
      while (node) {
        if (node instanceof HTMLElement && node.getAttribute('contenteditable') === 'true') {
          contentEditable = true
          break
        }
        node = node.parentElement
      }
      return {
        runtimeKey: this.targetKeyForTarget(t, targets),
        rawMarkdownToken: `![${alt}](${src})`,
        rawPath: src,
        sourceHostTag: host.tagName,
        sourceHostClass: String(host.className || '').slice(0, 80),
        contentEditable,
        sourceHostOuterHTMLPreview: host.outerHTML.slice(0, 500),
        canProjectSafely: false,
      }
    })
  }

  /** Collect table / figure / code targets in document order. */
  collectTargets(): CaptionTarget[] {
    const root = this.getEditorRoot()
    if (!root) return []
    // ── V1 §13/§14 — SEMANTIC CACHE (single-scan guard). A cached target list
    // would carry STALE caption metadata (a figure's alt IS its name), so the
    // cache is only reused while the caller proves the very same state key AND
    // the caption-relevant DOM witness is byte-identical. The witness is computed
    // from the live hosts, so an alt/label/style change always misses.
    if (this.collectTargetsCacheKey != null && this.collectTargetsCache != null) {
      const witness = this.captionHostWitness(root)
      // A byte-identical witness is NOT enough after Typora rebuilds `#write`:
      // the cached elements would already be detached. Require the same root and
      // a still-connected target subtree before reusing.
      const sameRoot = this.collectTargetsCacheRoot === root
      const stillConnected = sameRoot && this.collectTargetsCache.every(
        (t) => t.root != null && t.root.isConnected,
      )
      if (stillConnected && witness === this.collectTargetsCacheWitness) {
        this.codeCandidateCacheHitCount++
        emitRuntimeAudit('CODE-CANDIDATE-SUMMARY', {
          rawPreCount: this.codeDiagnostics.rawPreCount,
          canonicalCodeTargetCount: this.codeDiagnostics.finalCodeTargetCount,
          acceptedCanonicalFenceCount: this.codeDiagnostics.canonicalFenceCount,
          rejectedCodeMirrorInternalCount: this.codeDiagnostics.rejectedCodeMirrorInternalCount,
          rejectedMathCount: this.codeDiagnostics.rejectedMathInternalCount,
          rejectedOtherCount: this.codeDiagnostics.rejectedNestedPreCount,
          durationMs: 0,
          cacheKey: this.collectTargetsCacheKey,
          decision: 'REUSE_CACHED_CODE_CANDIDATES',
        })
        return this.collectTargetsCache
      }
      this.collectTargetsCache = null
    }
    const t0 = performance.now()

    interface Raw {
      type: CaptionTargetType
      root: HTMLElement
      contentNode: HTMLElement
    }
    const raw: Raw[] = []

    // Tables (exclude those inside code fences or caption projections).
    root.querySelectorAll<HTMLElement>('table').forEach(t => {
      if (isInside(t, 'pre, code, .md-codeblock')) return
      if (isInside(t, `[${CAPTION_ATTR}]`)) return
      raw.push({ type: 'table', root: t, contentNode: t })
    })

    // Figures (images outside code fences and outside tables).
    root.querySelectorAll<HTMLElement>('img').forEach(img => {
      if (isInside(img, 'pre, code, .md-codeblock, table')) return
      if (isInside(img, `[${CAPTION_ATTR}]`)) return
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

    // Code blocks — canonicalization: only PRE.md-fences is a code target.
    // CodeMirror internal PRE, math editor internal PRE, and nested PRE are rejected.
    const allPres = Array.from(root.querySelectorAll<HTMLElement>('pre'))
    const d = this.codeDiagnostics
    d.rawPreCount = allPres.length
    d.rawMdFencesCount = allPres.filter(p => isCanonicalFence(p)).length
    d.rawCodeMirrorLineCount = allPres.filter(p => p.classList.contains('CodeMirror-line')).length
    d.rawCodeMirrorCount = root.querySelectorAll(CODE_MIRROR_SELECTOR).length
    d.rawMathHostCount = root.querySelectorAll(MATH_HOST_SELECTOR).length
    d.preInsideFenceCount = allPres.filter(p => !isCanonicalFence(p) && !!p.closest('pre.md-fences')).length
    d.preInsideMathCount = allPres.filter(p => isInsideMath(p)).length
    d.canonicalFenceCount = 0
    d.rejectedCodeMirrorInternalCount = 0
    d.rejectedMathInternalCount = 0
    d.rejectedNestedPreCount = 0
    d.finalCodeTargetCount = 0

    const canonicalHosts = new Set<HTMLElement>()
    for (const pre of allPres) {
      // P0-1: a code caption lives ON the PRE itself. Only a PRE nested INSIDE a
      // caption decoration is excluded; the PRE host is still a code target.
      const captionAncestor = pre.closest<HTMLElement>(`[${CAPTION_ATTR}]`)
      if (captionAncestor && captionAncestor !== pre) continue
      const { decision, reason } = classifyCodeCandidate(pre)
      const mdtype = pre.getAttribute('mdtype') ?? ''
      const closestFence = pre.closest<HTMLElement>('pre.md-fences')
      const closestCodeMirror = !!pre.closest(CODE_MIRROR_SELECTOR)
      const closestMath = !!pre.closest(MATH_HOST_SELECTOR)
      const canonicalHost = isCanonicalFence(pre) ? pre : (closestFence ?? null)

      if (forensicVerboseEnabled()) {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter Caption] CODE-CANDIDATE-DECISION tag=${pre.tagName} ` +
          `class=${(pre.className || '').slice(0, 60)} mdtype=${mdtype} connected=${pre.isConnected} ` +
          `closestFence=${closestFence ? closestFence.tagName + '.' + (closestFence.className || '').slice(0, 40) : 'none'} ` +
          `closestCodeMirror=${closestCodeMirror} closestMath=${closestMath} ` +
          `canonicalHost=${canonicalHost ? 'PRE.md-fences' : 'none'} ` +
          `decision=${decision} reason=${reason}`,
        )
      }

      if (decision === 'REJECT_CODEMIRROR_INTERNAL') d.rejectedCodeMirrorInternalCount++
      else if (decision === 'REJECT_MATH_INTERNAL') d.rejectedMathInternalCount++
      else if (decision === 'REJECT_NESTED_PRE') d.rejectedNestedPreCount++

      if (decision !== 'ACCEPT_CANONICAL_FENCE') continue
      if (canonicalHosts.has(pre)) continue
      canonicalHosts.add(pre)
      d.canonicalFenceCount++
      raw.push({ type: 'code', root: pre, contentNode: pre })
    }
    d.finalCodeTargetCount = d.canonicalFenceCount

    // Phase 7R.3.9: ONE CODE-CANDIDATE-SUMMARY per scan in normal mode
    // (per-PRE CODE-CANDIDATE-DECISION detail is verbose/failure-only).
    emitRuntimeAudit('CODE-CANDIDATE-SUMMARY', {
      rawPreCount: d.rawPreCount,
      canonicalCodeTargetCount: d.finalCodeTargetCount,
      acceptedCanonicalFenceCount: d.canonicalFenceCount,
      rejectedCodeMirrorInternalCount: d.rejectedCodeMirrorInternalCount,
      rejectedMathCount: d.rejectedMathInternalCount,
      rejectedOtherCount: d.rejectedNestedPreCount,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
      decision: 'MEASURED',
    })

    // Sort by document order.
    raw.sort((a, b) => {
      if (a.root === b.root) return 0
      const pos = a.root.compareDocumentPosition(b.root)
      if (pos & DOCUMENT_POSITION_FOLLOWING) return -1
      return 1
    })

    // Assign per-type ordinals.
    const counters: Record<CaptionTargetType, number> = { table: 0, figure: 0, code: 0 }
    const targets = raw.map(({ type, root, contentNode }) => {
      const ordinal = counters[type]++
      const isFigure = type === 'figure'
      return {
        type,
        ordinal,
        root,
        contentSignature: this.contentSignature(type, contentNode),
        beforeFingerprint: siblingSignature(previousElementSibling(root)),
        afterFingerprint: siblingSignature(nextElementSibling(root)),
        src: isFigure ? (contentNode.getAttribute('src') ?? '') : undefined,
        alt: isFigure ? (contentNode.getAttribute('alt') ?? '') : undefined,
      }
    })

    // Rebuild the runtime target key registry (root → key) for caption owners.
    this.targetKeysByRoot.clear()
    for (const t of targets) {
      this.targetKeysByRoot.set(t.root, this.targetKeyForTarget(t, targets))
    }

    // ── V1 §13 — store the semantic cache for the CURRENT state key + witness.
    if (this.collectTargetsCacheKey != null) {
      this.collectTargetsCache = targets
      this.collectTargetsCacheWitness = this.captionHostWitness(root)
      this.collectTargetsCacheRoot = root
      this.codeCandidateCacheMissCount++
    }

    return targets
  }

  /** Stable diagnostic target key (NOT a persistence key). */
  private targetKeyForTarget(target: CaptionTarget, targets: CaptionTarget[]): string {
    const anchor = this.computeAnchorForTarget(target, targets)
    // ── V7 §9 — an ANONYMOUS target (no content signature) must STILL get a
    // UNIQUE key. Falling back to the constant `1` made two same-destination
    // figures collide on `figure:anon:1`, so the caption-owner bridge could not
    // tell them apart and a block gap's previous extent absorbed the OTHER
    // figure's caption (→ inverted geometry → no paint). The per-type ordinal is
    // the canonical structural discriminator within that class.
    const discriminator = target.contentSignature
      ? String(anchor.occurrence ?? 1)
      : String(target.ordinal + 1)
    return `${target.type}:${target.contentSignature ?? 'anon'}:${discriminator}`
  }

  private contentSignature(type: CaptionTargetType, contentNode: HTMLElement): string | undefined {
    if (type === 'figure') {
      const src = contentNode.getAttribute('src') ?? contentNode.getAttribute('alt') ?? ''
      return src ? hashText(src) : undefined
    }
    if (type === 'code' || type === 'table') {
      const text = contentNode.textContent ?? ''
      return text.trim() ? hashText(text.trim()) : undefined
    }
    return undefined
  }

  /** Resolve a clicked/right-clicked element to its containing target. */
  resolveTargetForElement(el: Element): CaptionTarget | null {
    const root = this.getEditorRoot()
    if (!root || !root.contains(el)) return null

    // Caption decoration itself → map back to the owner business target.
    const captionEl = el.closest<HTMLElement>(`[${CAPTION_ATTR}]`)
    if (captionEl) {
      const owner = this.captionOwnerRoots.get(captionEl)
      if (owner && owner.isConnected && root.contains(owner)) {
        return this.resolveTargetForCandidate(owner)
      }
      return null
    }

    return this.resolveTargetForCandidate(el)
  }

  /**
   * Resolve a caption DOM element to its owner root via the runtime owner map.
   * Returns null (→ caller BLOCKs) when the owner is unknown or disconnected,
   * never guessing from adjacent DOM.
   */
  resolveCaptionOwnerRoot(captionEl: HTMLElement): { type: CaptionTargetType; targetKey: string; root: HTMLElement } | null {
    const type = (captionEl.getAttribute(CAPTION_TYPE_ATTR) ?? '') as CaptionTargetType | ''
    if (type !== 'table' && type !== 'figure' && type !== 'code') return null
    const targetKey = captionEl.getAttribute(CAPTION_TARGET_KEY_ATTR) ?? ''
    const owner = this.captionOwnerRoots.get(captionEl) ?? null
    if (!owner || !owner.isConnected) return null
    return { type, targetKey, root: owner }
  }

  /** Resolve a real business element (table cell / img / fence) to a target. */
  private resolveTargetForCandidate(el: Element): CaptionTarget | null {
    let type: CaptionTargetType | null = null
    let targetRoot: HTMLElement | null = null
    let contentNode: HTMLElement | null = null

    const table = el.closest<HTMLElement>('table')
    if (table && !isInside(table, 'pre, code, .md-codeblock')) {
      type = 'table'
      targetRoot = table
      contentNode = table
    } else {
      const img = el instanceof HTMLElement && el.tagName === 'IMG' ? el : el.closest<HTMLElement>('img')
      if (img && !isInside(img, 'pre, code, .md-codeblock, table')) {
        type = 'figure'
        targetRoot = img.closest<HTMLElement>('p, figure') ?? img
        contentNode = img
      } else {
        const fence = el.closest<HTMLElement>('pre.md-fences')
        if (fence && !isInside(fence, 'table') && !isInsideMath(fence)) {
          type = 'code'
          targetRoot = fence
          contentNode = fence
        }
      }
    }

    if (!type || !targetRoot || !contentNode) return null

    // Resolve ordinal by re-collecting and matching the root element.
    const targets = this.collectTargets()
    const match = targets.find(t => t.type === type && t.root === targetRoot)
    return match ?? null
  }

  /** Convert current targets into anchor descriptors for resolution. */
  toDescriptors(targets: CaptionTarget[]): CaptionAnchorDescriptor[] {
    return targets.map(t => ({
      type: t.type,
      ordinal: t.ordinal,
      contentSignature: t.contentSignature,
      beforeFingerprint: t.beforeFingerprint,
      afterFingerprint: t.afterFingerprint,
    }))
  }

  /** Build a persistable anchor for a target within the current document. */
  computeAnchorForTarget(target: CaptionTarget, targets: CaptionTarget[]): CaptionTargetAnchor {
    let occurrence = 1
    if (target.contentSignature) {
      for (const t of targets) {
        if (t.type !== target.type) continue
        if (t.ordinal >= target.ordinal) break
        if (t.contentSignature === target.contentSignature) occurrence++
      }
    }
    return {
      type: target.type,
      ordinal: target.ordinal,
      beforeFingerprint: target.beforeFingerprint,
      afterFingerprint: target.afterFingerprint,
      contentSignature: target.contentSignature,
      occurrence: target.contentSignature ? occurrence : undefined,
    }
  }

  /** Resolve the unified placement model for a target + position. */
  resolveCaptionPlacement(target: CaptionTarget, position: 'above' | 'below'): CaptionPlacement {
    const parent = target.root.parentElement
    const before = position === 'above'
    return {
      parent,
      target: target.root,
      before,
      placementKey: `${before ? 'above' : 'below'}:${parent ? parent.tagName : 'null'}:${target.root.tagName}`,
    }
  }

  /** Insert (or move) a caption element to the resolved placement. */
  insertCaption(el: HTMLElement, placement: CaptionPlacement): void {
    if (!placement.parent) {
      // Fallback: place directly relative to the target root.
      if (placement.before) placement.target.insertAdjacentElement('beforebegin', el)
      else placement.target.insertAdjacentElement('afterend', el)
      return
    }
    const anchor = placement.before ? placement.target : placement.target.nextElementSibling
    placement.parent.insertBefore(el, anchor)
  }

  /** Whether a caption element already sits at the resolved placement. */
  isCorrectlyPlaced(el: HTMLElement, placement: CaptionPlacement): boolean {
    if (el.parentElement !== placement.parent) return false
    if (placement.before) return el.nextElementSibling === placement.target
    return el.previousElementSibling === placement.target
  }

  /** Render a caption projection next to its target. */
  renderCaption(
    target: CaptionTarget,
    label: string,
    title: string,
    captionId: string,
    position: 'above' | 'below',
  ): HTMLElement {
    if (target.type === 'code') {
      return this.renderCodeCaptionHost(target, label, title, captionId, position)
    }
    const el = document.createElement('div')
    el.className = `${CAPTION_CLASS} ${CAPTION_CLASS}-${target.type}`
    el.setAttribute(CAPTION_ATTR, 'true')
    el.setAttribute(CAPTION_ID_ATTR, captionId)
    el.setAttribute(CAPTION_TYPE_ATTR, target.type)
    el.setAttribute(CAPTION_TITLE_ATTR, title)
    const ownerKey = this.targetKeysByRoot.get(target.root) ?? ''
    el.setAttribute(CAPTION_TARGET_KEY_ATTR, ownerKey)
    // P0 CARET ISOLATION — 题注是**投影展示文字**，必须标记为光标惰性孤岛
    // （contenteditable=false + tabindex=-1 + user-select:none；保留点击交互）。
    stampCaretInertPresentation(el, true)
    el.textContent = label
    this.captionOwnerRoots.set(el, target.root)
    // ── V7 §2 — the SAME canonical key is stamped on the OWNER ROOT element, so
    // any other authority can match caption↔owner by ATTRIBUTE EQUALITY. This is
    // immune to caption element re-creation and to a duplicated module instance,
    // and it still uses ONLY the caption service's own key (no shared state, no
    // DOM adjacency, no ordinal).
    if (ownerKey !== '') {
      try { target.root.setAttribute('data-inkchapter-caption-owner-key', ownerKey) } catch { /* noop */ }
    }

    this.insertCaption(el, this.resolveCaptionPlacement(target, position))
    return el
  }

  /**
   * P0-1 — code caption lives ON the PRE (attribute + CSS ::before) instead of a
   * sibling DIV, so Enter on the paragraph above keeps Typora's native ONE-split
   * behaviour. The PRE is both the caption host and the owner root.
   */
  private renderCodeCaptionHost(
    target: CaptionTarget,
    label: string,
    title: string,
    captionId: string,
    position: 'above' | 'below' = 'above',
  ): HTMLElement {
    const pre = target.root
    const ownerKey = this.targetKeysByRoot.get(target.root) ?? ''
    pre.setAttribute(CAPTION_ATTR, 'true')
    pre.setAttribute(CAPTION_ID_ATTR, captionId)
    pre.setAttribute(CAPTION_TYPE_ATTR, 'code')
    pre.setAttribute(CAPTION_TITLE_ATTR, title)
    pre.setAttribute(CAPTION_TARGET_KEY_ATTR, ownerKey)
    pre.setAttribute(CODE_CAPTION_LABEL_ATTR, label)
    // V3 — 代码题注位置（above/below）：题注仍是 PRE 的 ::before 投影，
    // 只切换它相对 PRE 的锚定侧，不新增 DOM、不改 Markdown。
    pre.setAttribute(CAPTION_POSITION_ATTR, position)
    if (ownerKey !== '') {
      try { pre.setAttribute('data-inkchapter-caption-owner-key', ownerKey) } catch { /* noop */ }
    }
    this.captionOwnerRoots.set(pre, pre)
    return pre
  }

  /** True when the element is a PRE acting as the code caption host. */
  private isCodeCaptionHost(el: HTMLElement): boolean {
    return el.tagName === 'PRE' && el.getAttribute(CAPTION_TYPE_ATTR) === 'code'
  }

  /** Remove code caption metadata from a PRE host (never removes the PRE itself). */
  private clearCodeCaptionHost(el: HTMLElement): void {
    el.removeAttribute(CAPTION_ATTR)
    el.removeAttribute(CAPTION_ID_ATTR)
    el.removeAttribute(CAPTION_TYPE_ATTR)
    el.removeAttribute(CAPTION_TITLE_ATTR)
    el.removeAttribute(CAPTION_TARGET_KEY_ATTR)
    el.removeAttribute(CODE_CAPTION_LABEL_ATTR)
    el.removeAttribute(CAPTION_POSITION_ATTR)
    this.captionOwnerRoots.delete(el)
  }

  /**
   * Idempotently reconcile existing caption projections against the desired
   * state. Unchanged captions are left in place (NO_OP, DOM identity preserved)
   * instead of being removed and recreated, so a stable document produces no
   * new caption decoration mutations.
   */
  reconcileCaptions(
    items: ReconcileItem[],
    disabledTypes: Set<CaptionTargetType> = new Set(),
  ): ReconcileResult {
    const root = this.getEditorRoot()
    const stats: ReconcileStats = {
      createCount: 0, updateCount: 0, moveCount: 0,
      noOpCount: 0, removeDisabledCount: 0, removeStaleCount: 0,
    }
    const createdIds: string[] = []
    if (!root) return { stats, createdIds }

    const desiredIds = new Set(items.map(i => i.captionId))
    const existing = Array.from(root.querySelectorAll<HTMLElement>(`[${CAPTION_ID_ATTR}]`))
    const existingById = new Map<string, HTMLElement>()
    for (const el of existing) {
      const id = el.getAttribute(CAPTION_ID_ATTR)
      if (id) existingById.set(id, el)
    }

    for (const item of items) {
      const existingEl = existingById.get(item.captionId)
      if (!existingEl || !existingEl.isConnected) {
        this.renderCaption(item.target, item.label, item.title, item.captionId, item.position)
        stats.createCount++
        createdIds.push(item.captionId)
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter Caption] RENDER-RECONCILE type=${item.target.type} captionId=${item.captionId} ` +
          `label=${item.label} labelJson=${JSON.stringify(item.label)} decision=CREATE reason=missing-decoration`,
        )
        continue
      }

      if (item.target.type === 'code') {
        if (!this.isCodeCaptionHost(existingEl)) {
          // Migration from the legacy sibling DIV host.
          existingEl.remove()
          this.renderCodeCaptionHost(item.target, item.label, item.title, item.captionId, item.position)
          stats.createCount++
          createdIds.push(item.captionId)
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter Caption] RENDER-RECONCILE type=code captionId=${item.captionId} ` +
            `label=${item.label} labelJson=${JSON.stringify(item.label)} decision=CREATE reason=host-migrated`,
          )
          continue
        }
        const labelBefore = existingEl.getAttribute(CODE_CAPTION_LABEL_ATTR) ?? ''
        const titleBefore = existingEl.getAttribute(CAPTION_TITLE_ATTR)
        const desiredTargetKey = this.targetKeysByRoot.get(item.target.root) ?? ''
        const keyBefore = existingEl.getAttribute(CAPTION_TARGET_KEY_ATTR) ?? ''
        const positionBefore = existingEl.getAttribute(CAPTION_POSITION_ATTR)
        const changed = labelBefore !== item.label
          || titleBefore !== item.title
          || keyBefore !== desiredTargetKey
          || positionBefore !== item.position
        if (changed) {
          existingEl.setAttribute(CODE_CAPTION_LABEL_ATTR, item.label)
          existingEl.setAttribute(CAPTION_TITLE_ATTR, item.title)
          existingEl.setAttribute(CAPTION_TARGET_KEY_ATTR, desiredTargetKey)
          existingEl.setAttribute(CAPTION_POSITION_ATTR, item.position)
          stats.updateCount++
        } else {
          stats.noOpCount++
        }
        this.captionOwnerRoots.set(existingEl, existingEl)
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter Caption] RENDER-RECONCILE type=code captionId=${item.captionId} ` +
          `label=${item.label} labelJson=${JSON.stringify(item.label)} ` +
          `decision=${changed ? 'UPDATE_TEXT' : 'NO_OP'} reason=${changed ? 'label/title/key changed' : 'state unchanged'}`,
        )
        continue
      }

      const typeChanged = existingEl.getAttribute(CAPTION_TYPE_ATTR) !== item.target.type
      const titleChanged = existingEl.getAttribute(CAPTION_TITLE_ATTR) !== item.title
      const labelChanged = existingEl.textContent !== item.label
      const placement = this.resolveCaptionPlacement(item.target, item.position)
      const positionCorrect = this.isCorrectlyPlaced(existingEl, placement)

      let decision: ReconcileDecision = 'NO_OP'
      let reason = 'state unchanged'
      if (!positionCorrect) {
        decision = 'MOVE'
        reason = 'position changed'
      } else if (labelChanged || typeChanged || titleChanged) {
        decision = 'UPDATE_TEXT'
        reason = 'label/type/title changed'
      }

      if (!positionCorrect) {
        this.insertCaption(existingEl, placement)
      }
      if (labelChanged || titleChanged) {
        existingEl.textContent = item.label
        existingEl.setAttribute(CAPTION_TITLE_ATTR, item.title)
      }
      if (typeChanged) {
        existingEl.setAttribute(CAPTION_TYPE_ATTR, item.target.type)
        existingEl.className = `${CAPTION_CLASS} ${CAPTION_CLASS}-${item.target.type}`
      }
      // Keep owner metadata accurate across reconciliation (target key may shift
      // when a leading object is inserted/deleted even if the caption node is kept).
      const desiredTargetKey = this.targetKeysByRoot.get(item.target.root) ?? ''
      if (existingEl.getAttribute(CAPTION_TARGET_KEY_ATTR) !== desiredTargetKey) {
        existingEl.setAttribute(CAPTION_TARGET_KEY_ATTR, desiredTargetKey)
      }
      this.captionOwnerRoots.set(existingEl, item.target.root)

      if (decision === 'MOVE') stats.moveCount++
      else if (decision === 'UPDATE_TEXT') stats.updateCount++
      else stats.noOpCount++

      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter Caption] RENDER-RECONCILE type=${item.target.type} captionId=${item.captionId} ` +
        `label=${item.label} labelJson=${JSON.stringify(item.label)} decision=${decision} reason=${reason}`,
      )
    }

    for (const el of existing) {
      const id = el.getAttribute(CAPTION_ID_ATTR) ?? ''
      if (desiredIds.has(id)) continue
      const typeAttr = el.getAttribute(CAPTION_TYPE_ATTR)
      const type = (typeAttr ?? '') as CaptionTargetType | ''
      const disabled = type !== '' && disabledTypes.has(type)
      if (this.isCodeCaptionHost(el)) {
        this.clearCodeCaptionHost(el)
      } else {
        el.remove()
      }
      if (disabled) stats.removeDisabledCount++
      else stats.removeStaleCount++
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter Caption] RENDER-RECONCILE type=${type || 'unknown'} captionId=${id} ` +
        `decision=${disabled ? 'REMOVE_DISABLED' : 'REMOVE_STALE'} reason=${disabled ? 'type-disabled' : 'stale-decoration'}`,
      )
    }

    return { stats, createdIds }
  }

  /** Never remove a lookalike HTML node or a native code host on unload. */
  releaseOwnedCaptions(): void {
    this.clearSourceCaptionDecorations()
    for (const el of this.getEditorRoot()?.querySelectorAll<HTMLElement>(`[${CAPTION_ID_ATTR}]`) ?? []) {
      if (!this.captionOwnerRoots.has(el)) continue
      if (this.isCodeCaptionHost(el)) this.clearCodeCaptionHost(el)
      else if (el.classList.contains(CAPTION_CLASS)) { this.captionOwnerRoots.delete(el); el.remove() }
    }
    for (const [owner,key] of this.targetKeysByRoot) {
      if (owner.getAttribute('data-inkchapter-caption-owner-key') === key) owner.removeAttribute('data-inkchapter-caption-owner-key')
    }
    this.targetKeysByRoot.clear()
  }

  /** Remove all caption projections from the editor. */
  clearAllCaptions(): void {
    this.clearSourceCaptionDecorations()
    const root = this.getEditorRoot()
    if (!root) return
    root.querySelectorAll<HTMLElement>(`[${CAPTION_ID_ATTR}]`).forEach(el => {
      if (this.isCodeCaptionHost(el)) this.clearCodeCaptionHost(el)
      else el.remove()
    })
  }

  /** Source caption paragraphs currently carrying the shared typography. */
  private sourceCaptionEls = new Set<HTMLElement>()

  /**
   * ONE typography authority for BOTH kinds of caption: an EXISTING Markdown
   * caption paragraph receives the same classes as a generated caption, so a
   * source `图 9-9 系统架构图` and a generated `图 1-2 处理流程` render with the
   * same font/size/alignment. The text is never changed and no second caption
   * node is created.
   */
  hasHtmlTableCaption(target: CaptionTarget): boolean {
    if (target.type !== 'table') return false
    const block = target.root.closest('.md-htmlblock')
    if (!block || block.querySelectorAll('table').length !== 1) return false
    if (block.querySelector('table > caption')?.textContent?.trim()) return true
    return !!this.findSourceCaptionParagraph(target,'above')
  }

  decorateSourceCaptions(
    items: readonly { target: CaptionTarget; position: 'above' | 'below' }[],
    disabledTypes?: ReadonlySet<CaptionTargetType>,
  ): void {
    const next = new Set<HTMLElement>()
    for (const item of items) {
      if (disabledTypes?.has(item.target.type)) continue
      const el = this.findSourceCaptionParagraph(item.target, item.position)
      if (!el) continue
      el.classList.add(SOURCE_CAPTION_CLASS, `${SOURCE_CAPTION_CLASS}-${item.target.type}`)
      el.setAttribute(SOURCE_CAPTION_ATTR, 'true')
      next.add(el)
    }
    for (const el of this.sourceCaptionEls) {
      if (next.has(el)) continue
      el.classList.remove(SOURCE_CAPTION_CLASS)
      for (const type of ['table', 'figure', 'code'] as const) el.classList.remove(`${SOURCE_CAPTION_CLASS}-${type}`)
      el.removeAttribute(SOURCE_CAPTION_ATTR)
    }
    this.sourceCaptionEls = next
  }

  private clearSourceCaptionDecorations(): void {
    for (const el of this.sourceCaptionEls) {
      el.classList.remove(SOURCE_CAPTION_CLASS)
      for (const type of ['table', 'figure', 'code'] as const) el.classList.remove(`${SOURCE_CAPTION_CLASS}-${type}`)
      el.removeAttribute(SOURCE_CAPTION_ATTR)
    }
    this.sourceCaptionEls = new Set()
  }

  /** Locate the standalone source caption paragraph adjacent to a target. */
  private findSourceCaptionParagraph(target: CaptionTarget, position: 'above' | 'below'): HTMLElement | null {
    const host = target.type === 'figure'
      ? (target.root.closest('p') ?? target.root)
      : (target.root.closest<HTMLElement>('.md-htmlblock') ?? target.root)
    const candidates: Array<Element | null> = position === 'above'
      ? [previousElementSibling(host), host.parentElement ? previousElementSibling(host.parentElement) : null]
      : [nextElementSibling(host), host.parentElement ? nextElementSibling(host.parentElement) : null]
    for (const candidate of candidates) {
      if (!(candidate instanceof HTMLElement) || candidate.tagName !== 'P') continue
      const text = (candidate.textContent ?? '').trim()
      if (!parseCaptionLine(target.type,text)) continue
      return candidate
    }
    return null
  }

  /** Remove a single caption projection by captionId. */
  removeCaption(captionId: string): void {
    const root = this.getEditorRoot()
    if (!root) return
    root.querySelectorAll<HTMLElement>(`[${CAPTION_ID_ATTR}="${captionId}"]`).forEach(el => {
      if (this.isCodeCaptionHost(el)) this.clearCodeCaptionHost(el)
      else el.remove()
    })
  }
}

/** Typora positions the native editing strip above the active table. Reserve
 * only its measured overlap, outside the editable DOM and only while visible. */
export function bindTableCaptionGap() {
  let active: HTMLElement | null = null
  let frame = 0
  let settle = 0
  const clear = () => {
    active?.style.removeProperty('--ic-table-gap')
    active = null
  }
  const measure = () => {
    frame = 0
    const cell = window.getSelection()?.anchorNode
    const anchor = cell instanceof Element ? cell : cell?.parentElement
    const table = anchor?.closest<HTMLElement>('#write > .table-figure')
    const bar = table?.querySelector<HTMLElement>('.md-table-edit')
    // Live captions precede the TABLE inside Typora's figure; source captions precede the figure.
    const caption = table?.querySelector('.inkchapter-caption-table[data-inkchapter-caption]:has(~ table)')
      ?? table?.previousElementSibling
    if (table !== active) clear()
    if (!table || !bar || !caption?.matches('.inkchapter-source-caption-table,.inkchapter-caption-table') ||
        !bar.offsetHeight || getComputedStyle(bar).visibility === 'hidden') return clear()
    const gap = parseFloat(table.style.getPropertyValue('--ic-table-gap')) || 0
    const needed = Math.ceil(caption.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + gap)
    if (needed<=0) return clear()
    active = table
    const next = Math.min(bar.offsetHeight+8,needed+4)
    if (next!==gap) table.style.setProperty('--ic-table-gap',next+'px')
  }
  const schedule = () => {
    if (!frame) frame=requestAnimationFrame(measure)
    clearTimeout(settle)
    // Typora mounts its strip asynchronously after entering a cell.
    settle=window.setTimeout(measure,180)
  }
  for (const event of ['selectionchange','pointerup','keyup','focusin','resize','scroll']) window.addEventListener(event,schedule,true)
  window.addEventListener('blur',clear)
  return () => {
    for (const event of ['selectionchange','pointerup','keyup','focusin','resize','scroll']) window.removeEventListener(event,schedule,true)
    window.removeEventListener('blur',clear)
    cancelAnimationFrame(frame)
    clearTimeout(settle)
    clear()
  }
}
