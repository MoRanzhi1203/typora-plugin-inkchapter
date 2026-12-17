import type { CaptionCollector } from './caption-projection'
import { isRuntimeAuditConsoleRequested } from '../core/audit-console'
import { emitRuntimeAudit } from '../core/forensic-log-sink'
import { forensicVerboseEnabled } from './document-open-perf'
import { MATH_HOST_SELECTOR } from '../infrastructure/math-host'
import type { CodeCandidateDecision } from './caption-projection'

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

export const collectCodeFences: CaptionCollector = (root, raw, d) => {
  const t0 = performance.now()
  // Code blocks — canonicalization: only PRE.md-fences is a code target.
  // CodeMirror internal PRE, math editor internal PRE, and nested PRE are rejected.
  const allPres = Array.from(root.querySelectorAll<HTMLElement>('pre'))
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
    const captionAncestor = pre.closest<HTMLElement>('[data-inkchapter-caption]')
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
}
