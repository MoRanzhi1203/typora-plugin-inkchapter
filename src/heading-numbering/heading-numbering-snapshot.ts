/**
 * Heading Numbering Snapshot — the atomic authority boundary that publishes, in
 * one revision, BOTH the physical numbered headings AND the canonical semantic
 * heading states, computed from the SAME source inputs.
 *
 * Two layers:
 *   - `buildHeadingNumberingSnapshotForRevision` is the PURE builder (accepts an
 *     explicit revision for unit-testing only);
 *   - `HeadingNumberingAuthority` is the production publisher that OWNS the
 *     monotonic revision and the current published snapshot. Callers cannot
 *     choose the revision. It also OWNS document transition invalidation and
 *     snapshot commit/invalidate event publication.
 */

import type {
  HeadingDescriptor,
  HeadingNumberingSettings,
  UnnumberedCounterPolicy,
} from './heading-types'
import { computeHeadingNumbering, type HeadingOverrideMap } from './numbering-engine'
import { resolveHeadingStructure } from './heading-structure'
import { computeSemanticHeadingNumbers, resolveSemanticStartAt, resolvePhysicalStartAt, computePhysicalHeadingPaths } from './semantic-heading-numbering'
import type { HeadingNumberingSnapshot } from './heading-snapshot-contract'
import { appendixMarker } from './heading-number-style-detection'
import { computeHeadingSemanticFingerprint } from './numbering-fast-path'
import { emitRuntimeAudit } from '../core/forensic-log-sink'
import { forensicVerboseEnabled } from './document-open-perf'
import {
  incHeadingSemanticPerf,
} from './heading-semantic-perf'

export type { HeadingNumberingSnapshot } from './heading-snapshot-contract'

export type HeadingSnapshotChangeReason =
  | 'COMMITTED'
  | 'INVALIDATED_DOCUMENT_SWITCH'
  | 'INVALIDATED_DOCUMENT_CLOSED'

export type HeadingSnapshotListener = (
  snapshot: HeadingNumberingSnapshot | null,
  reason: HeadingSnapshotChangeReason,
) => void

/**
 * PURE builder: compute one physical + semantic snapshot for an explicit
 * revision and document key. Intended for unit tests; production must use
 * `HeadingNumberingAuthority.commit`.
 */
export function buildHeadingNumberingSnapshotForRevision(
  headings: readonly HeadingDescriptor[],
  settings: HeadingNumberingSettings,
  overrideMap?: HeadingOverrideMap,
  counterPolicy?: UnnumberedCounterPolicy,
  revision = 1,
  documentKey = '',
): HeadingNumberingSnapshot {
  const numberingStart = resolveHeadingStructure(settings).numberingStart

  const physical = computeHeadingNumbering(headings, settings, overrideMap, counterPolicy)
  const semantic = computeSemanticHeadingNumbers(headings, numberingStart, {
    appendixPreset: settings.preset === 'appendix-hierarchical',
    startAt: resolveSemanticStartAt(settings, numberingStart),
    physicalStartAt: resolvePhysicalStartAt(settings),
    physicalPathsByKey: computePhysicalHeadingPaths(headings, settings, numberingStart, overrideMap, counterPolicy),
    sourceRevision: revision,
    overrideMap,
    counterPolicy,
  })

  return { documentKey, revision, numberingStart, headings, physical, semantic }
}

/**
 * Production heading-numbering authority. Owns the monotonic revision and the
 * current published snapshot, plus document-transition invalidation and
 * snapshot event publication.
 *
 * Lifecycle:
 *   commit(...)        → build + atomically publish, then notify COMMITTED.
 *   invalidate(key)    → clear current snapshot, then notify INVALIDATED.
 *   subscribe(listener)→ receive commit/invalidate events (returns unsubscribe).
 */
export class HeadingNumberingAuthority {
  private revision = 0
  private ruleKey = ''
  private currentSnapshot: HeadingNumberingSnapshot | null = null
  private currentDocumentKey: string | null = null
  private listeners = new Set<HeadingSnapshotListener>()
  /** Phase 7R.3.8-D/E: last committed canonical semantic fingerprint. */
  private lastCommittedSemanticFingerprint: string | null = null

  commit(
    headings: readonly HeadingDescriptor[],
    settings: HeadingNumberingSettings,
    overrideMap?: HeadingOverrideMap,
    counterPolicy?: UnnumberedCounterPolicy,
    documentKey?: string | null,
  ): HeadingNumberingSnapshot {
    const key = documentKey ?? ''
    // Ordinary edits leave ordinal paths intact. A changed appendix marker affects object labels. Keep the
    // binding text fresh for diagnostics, without re-entering the counter engine.
    const { headingNumberingVisible: _visible, ...rules } = settings
    const input = JSON.stringify([rules, counterPolicy, overrideMap ? Array.from(overrideMap) : []])
    const cached = this.currentSnapshot
    if (cached && cached.documentKey === key && input === this.ruleKey && cached.headings.length === headings.length
      && headings.every((h, i) => h.level === cached.headings[i].level && h.key === cached.headings[i].key &&
        (h.text === cached.headings[i].text || appendixMarker(h.text)?.[2] === appendixMarker(cached.headings[i].text)?.[2]))) {
      incHeadingSemanticPerf('semanticCommitUnchangedCount')
      if (headings.every((h, i) => h.text === cached.headings[i].text)) return cached
      const text = new Map(headings.map(h => [h.key, h.text]))
      return this.currentSnapshot = { ...cached, headings, physical: cached.physical.map(h => ({ ...h, text: text.get(h.key) ?? h.text })) }
    }
    incHeadingSemanticPerf('semanticRecomputeAttemptCount')
    const candidate = buildHeadingNumberingSnapshotForRevision(
      headings,
      settings,
      overrideMap,
      counterPolicy,
      this.revision + 1,
      key,
    )
    this.ruleKey = input
    const fingerprint = computeHeadingSemanticFingerprint(candidate)
    const current = this.currentSnapshot
    // A preset or depth change can change visible labels without changing ordinals.
    const unchanged = current !== null
      && this.currentDocumentKey === key
      && this.lastCommittedSemanticFingerprint === fingerprint
      && current.physical.length === candidate.physical.length
      && current.physical.every((old, i) => {
        const next = candidate.physical[i]
        return old.key === next.key && old.label === next.label && old.labelGap === next.labelGap
      })

    if (unchanged) {
      // Phase 7R.3.8-E: semantic NO-OP — do NOT advance the revision, do NOT
      // notify semantic subscribers, do NOT re-emit the boundary audit. The
      // caller may still perform renderer-local repair via the returned
      // snapshot's physical labels.
      incHeadingSemanticPerf('semanticCommitUnchangedCount')
      return current
    }

    this.revision++
    incHeadingSemanticPerf('semanticCommitChangedCount')
    incHeadingSemanticPerf('semanticRevisionAdvanceCount')
    this.currentSnapshot = candidate
    this.currentDocumentKey = key
    this.lastCommittedSemanticFingerprint = fingerprint
    this.emitTitleBoundaryAudit(candidate, fingerprint)
    this.notify(candidate, 'COMMITTED')
    incHeadingSemanticPerf('semanticSubscriberNotifyCount')
    return candidate
  }

  /**
   * Phase 7R.3.7 + 7R.3.8-F: STRICT boundary audit.
   *
   * Normal mode emits ONE STRICT-NUMBERING-BOUNDARY-SUMMARY per actual semantic
   * commit. Per-heading OPEN/CONTINUE_BOUNDARY detail is emitted ONLY when
   * FORENSIC_VERBOSE=true. On hard boundary failures, targeted per-heading
   * failure records are emitted so diagnostics are never silently lost.
   */
  private emitTitleBoundaryAudit(snapshot: HeadingNumberingSnapshot, fingerprint: string): void {
    if (snapshot.numberingStart !== 'h2') return
    const verbose = forensicVerboseEnabled()
    const boundaryIdentities: string[] = []
    let boundaryCount = 0
    let chapterCount = 0
    let sectionCount = 0
    let invalidTitleParentCount = 0
    let previousBoundaryIdentity: string | null = null
    const failures: Array<{ stableIdentity: string; physicalLevel: number; titleBoundaryIdentity: string | null; previousBoundaryIdentity: string | null; decision: string }> = []

    for (const s of snapshot.semantic) {
      if (s.physicalLevel === 1) {
        boundaryCount++
        boundaryIdentities.push(s.titleBoundaryIdentity ?? s.stableIdentity)
        if (previousBoundaryIdentity !== null && previousBoundaryIdentity === s.titleBoundaryIdentity) {
          failures.push({ stableIdentity: s.stableIdentity, physicalLevel: 1, titleBoundaryIdentity: s.titleBoundaryIdentity, previousBoundaryIdentity, decision: 'BOUNDARY_IDENTITY_NOT_ADVANCED' })
        }
        if (verbose) {
          incHeadingSemanticPerf('titleBoundaryDetailedRecordCount')
          emitRuntimeAudit('STRICT-NUMBERING-BOUNDARY', {
            documentKey: snapshot.documentKey,
            headingStableIdentity: s.stableIdentity,
            physicalLevel: 1,
            titleBoundaryIdentity: s.titleBoundaryIdentity,
            previousBoundaryIdentity,
            decision: 'OPEN_BOUNDARY',
          })
        }
        previousBoundaryIdentity = s.titleBoundaryIdentity
        continue
      }
      if (s.semanticRole === 'chapter') chapterCount++
      if (s.semanticRole === 'section') sectionCount++
      // Strict missing-parent detection (no fabricated zero path): a heading at
      // physical level L>=3 requires ordinalByDepth parents [0..L-3].
      if (s.physicalLevel >= 3) {
        const requiredParents = s.physicalLevel - 2
        let missing = false
        for (let i = 0; i < requiredParents; i++) {
          if (s.ordinalByDepth[i] === null) { missing = true; break }
        }
        if (missing) {
          invalidTitleParentCount++
          failures.push({ stableIdentity: s.stableIdentity, physicalLevel: s.physicalLevel, titleBoundaryIdentity: s.titleBoundaryIdentity, previousBoundaryIdentity, decision: 'INVALID_TITLE_PARENT' })
        }
      }
      if (verbose) {
        incHeadingSemanticPerf('titleBoundaryDetailedRecordCount')
        emitRuntimeAudit('STRICT-NUMBERING-BOUNDARY', {
          documentKey: snapshot.documentKey,
          headingStableIdentity: s.stableIdentity,
          physicalLevel: s.physicalLevel,
          titleBoundaryIdentity: s.titleBoundaryIdentity,
          previousBoundaryIdentity,
          decision: 'CONTINUE_BOUNDARY',
        })
      }
    }

    incHeadingSemanticPerf('titleBoundarySummaryCount')
    emitRuntimeAudit('STRICT-NUMBERING-BOUNDARY-SUMMARY', {
      documentKey: snapshot.documentKey,
      semanticRevision: snapshot.revision,
      semanticFingerprint: fingerprint,
      headingCount: snapshot.semantic.length,
      boundaryCount,
      boundaryIdentities,
      chapterCount,
      sectionCount,
      invalidTitleParentCount,
      zeroFillSuppressedCount: invalidTitleParentCount,
      decision: 'SEMANTIC_CHANGED',
    })

    // Hard failure escalation: emit targeted per-heading failure records so
    // failure diagnostics are available even in normal (non-verbose) mode.
    for (const f of failures) {
      incHeadingSemanticPerf('titleBoundaryDetailedRecordCount')
      emitRuntimeAudit('STRICT-NUMBERING-BOUNDARY', {
        documentKey: snapshot.documentKey,
        headingStableIdentity: f.stableIdentity,
        physicalLevel: f.physicalLevel,
        titleBoundaryIdentity: f.titleBoundaryIdentity,
        previousBoundaryIdentity: f.previousBoundaryIdentity,
        decision: f.decision,
      })
    }
  }

  /**
   * Proactively invalidate the current snapshot on document transition. After
   * this, getCurrent() returns null until the next commit.
   */
  invalidate(nextDocumentKey?: string | null): void {
    const key = nextDocumentKey ?? null
    this.currentSnapshot = null
    this.currentDocumentKey = key
    this.lastCommittedSemanticFingerprint = null
    this.notify(null, 'INVALIDATED_DOCUMENT_SWITCH')
  }

  getCurrent(): HeadingNumberingSnapshot | null {
    return this.currentSnapshot
  }

  getCurrentRevision(): number {
    return this.revision
  }

  getCurrentDocumentKey(): string | null {
    return this.currentDocumentKey
  }

  /** Phase 7R.3.8-D: last committed canonical semantic fingerprint (diagnostics). */
  getLastCommittedSemanticFingerprint(): string | null {
    return this.lastCommittedSemanticFingerprint
  }

  subscribe(listener: HeadingSnapshotListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(snapshot: HeadingNumberingSnapshot | null, reason: HeadingSnapshotChangeReason): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(snapshot, reason)
      } catch {
        // Listener errors must not break the authority publish.
      }
    }
  }
}
