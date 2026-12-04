/**
 * Phase 7R.3.11 — Document Utilities: shared document context.
 *
 * ONE shared document context (documentKey / active editor root / active
 * scroll container / authority accessors) reused by every utility so they
 * never query DOM or resolve authority facts independently.
 */
import type { DocumentDiagnosticsInput } from './document-diagnostics'
import type {
  DocumentDiagnosticsSnapshot,
  ObjectEffectiveNumberElementFacts,
  ObjectEffectiveNumberFact,
  ObjectEffectiveNumbersSnapshot,
} from './diagnostics-types'
import type { ActiveLeafDocumentFacts } from './document-active-leaf-presence'

/**
 * R10 Closure §2.2 — the result of ONE structural markdown read.
 *
 * `structural=true` — the string came from the editor's SOURCE serializer and
 * is the authoritative structure for this diagnostics transaction.
 * `structural=false` — DEGRADED: the serialization threw / returned empty / the
 * editor root was disconnected, so `markdown` is the incremental mirror. It
 * must never be presented as a verified structure or as “no problems found”.
 */
export interface StructuralMarkdownSnapshot {
  markdown: string | null
  structural: boolean
  /** Why the structural read degraded (forensics only; absent = structural). */
  reason?: 'ROOT_DISCONNECTED' | 'API_THREW' | 'EMPTY_RESULT' | 'API_UNAVAILABLE'
  /**
   * R115/R120 — the read used the EXACT editor source instead of the block
   * serializer for a documented safety reason (a block formula would be wiped by
   * the serializer). The text is the authoritative Markdown, so the transaction
   * may be treated as verified; `structural` stays false so callers can still
   * see that the block serializer was not used.
   */
  sourceVerified?: boolean
}

export interface HeadingPolicyActivationState {
  /** Global heading-numbering feature master switch (enabled ≠ configured). */
  enabled: boolean
  /** User EXPLICITLY configured a heading structure policy (never default). */
  configured: boolean
  /** Effective structure mode resolved by the numbering authority. */
  effectiveMode: 'strict' | 'loose' | 'custom' | null
  /** enabled && configured && effectiveMode === 'strict'. */
  strictPolicyActive: boolean
  // ── Phase 7R.3.11.8B.10 authority fields (full audit; stubs may omit) ──
  /** Stored structure mode (default/legacy seed is JUST a stored value). */
  storedMode?: 'strict' | 'loose' | 'custom' | null
  /** storedMode === 'strict' — still NOT activation. */
  storedStrictRequire?: boolean
  /** Global scope explicitly activated (write-authority bit). */
  globalScopeEnabled?: boolean
  /** Current document carries an explicit override. */
  documentScopeEnabled?: boolean
  documentOverride?: 'strict' | 'loose' | null
  activationSource?: 'none' | 'global-explicit' | 'document-explicit' | 'inherited'
  effectivePolicyActive?: boolean
  effectiveStrictRequire?: boolean
}

export interface DocumentUtilitiesAuthorityContext {
  getActiveFilePath: () => string | null
  getDocumentKey: () => string | null
  /** P0 — editor buffer / active tab binding; a mismatch pauses diagnostics. */
  getDocumentBinding?: () => import('../infrastructure/document-binding').DocumentBinding
  /**
   * V3 — ACTIVE workspace leaf document facts (highest-priority ACTIVE
   * DOCUMENT PRESENCE authority). When supplied, an EXPLICIT EMPTY leaf
   * (known=true + path='') HARD-VETOES every stale `getActiveFilePath()` /
   * `getDocumentKey()` fallback; only when the leaf is unreadable
   * (known=false) may the legacy file/document-key sources participate.
   * Absent in legacy/headless consumers → the leaf is treated as UNKNOWN and
   * the legacy fallback keeps its exact previous behavior.
   */
  getActiveLeafState?: () => ActiveLeafDocumentFacts | null | undefined

  getMarkdown: () => string | null
  /**
   * R10 Closure §2.2 — the ONE immutable STRUCTURAL markdown snapshot for a
   * diagnostics transaction.
   *
   * WHY IT EXISTS: in this Typora build `getMarkdown()` is an incremental text
   * mirror — typed characters land in it but blank-line / block structure never
   * updates. It is consumed by ~18 call sites (not only blank-gap), so forcing
   * it to serialize globally would tax every consumer.
   *
   * CONTRACT: diagnostic-input building calls THIS exactly once per reconcile.
   * `structural=false` means the structural read failed/returned empty and the
   * caller received the incremental mirror — that is a DEGRADED fact and must
   * never be reported as structure-verified.
   */
  getStructuralMarkdown?: () => StructuralMarkdownSnapshot
  /** Strict heading structure mode (numbering authority). */
  isStrictMode: () => boolean
  /** B2d — sync image evidence for a raw Markdown destination (no IO). */
  getImageEvidenceForDestination?: (destination: string) => {
    format: string | null
    sha256: string
    sizeBytes: number
  } | null
  /** B3 — resolved diagnostic profile provider (general when absent). */
  getDiagnosticProfile?: () => import('./document-diagnostic-profile-v1').ResolvedDiagnosticProfile
  /**
   * Phase 7R.3.11.8B.9 — CONDITIONAL strict-policy activation. Only when this
   * reports strictPolicyActive === true may Document Diagnostics emit
   * strict-policy rules (must exist H1 / single H1 / start-with-H1 / no pre-H1
   * body). Optional so pure tests that never exercise the settings pipeline
   * keep the legacy strictMode boolean semantics.
   */
  getHeadingPolicyState?: () => HeadingPolicyActivationState
  /**
   * Phase 7R.3.11.8B.7.1 — effective-mode transition revision (increments on
   * REAL strict<->loose transitions only; idempotent/shielded writes do not).
   * Optional so tests that never exercise the mode pipeline need no stub.
   */
  getEffectiveHeadingModeRevision?: () => number
  /** Phase 7R.3.11.8B.7.1 — latest PUBLISHED diagnostic snapshot (invariant). */
  getDiagnosticSnapshot?: () => DocumentDiagnosticsSnapshot | null
  vaultRoot: string | null
  /** Optional canonical heading frame duplicate identities. */
  getCanonicalDuplicateIdentities: () => string[]
  /** Caption-service-provided duplicate names across figure/table/code. */
  getCaptionDuplicateNames: () => string[]
  /**
   * VNext §24 — which OBJECT auto-numbering systems are ON (figure/table/code/
   * formula). Optional: without it the manual-number rules stay OFF (a literal
   * `1.` prefix is then plain text and must never be reported).
   */
  getObjectNumberingEnabled?: () => { figure?: boolean; table?: boolean; code?: boolean; formula?: boolean }
  /**
   * Heading Auto-Number Conflict V1 §2/§4 — the ONE per-heading heading
   * auto-numbering EFFECTIVENESS authority, owned by the heading numbering
   * service. `isEffectiveForElement` answers "will the plugin paint an automatic
   * number on THIS heading?" for the CURRENT effective settings (strict/loose H1
   * · per-level enabled · maxDepth · overrides). Optional: absent (pure/legacy
   * consumers) means the conflict rule never runs.
   */
  getHeadingAutoNumberingEffectiveFacts?: () => {
    enabled: boolean
    h1NumberingEnabled: boolean
    /** Heading Auto-Number Conflict V1.2 §13 — the effective STYLE identity. */
    styleKey?: string
    isEffectiveForElement: (element: HTMLElement | null) => boolean
  }
  /**
   * Numbering Integrity V2 (spec §9/§21) — the ONE canonical effective-number
   * fact provider (owned by the caption service / formula planner), keyed by the
   * object's DOM element. The diagnostics layer joins each of ITS object facts
   * (element + canonical `block:<kind>:<ordinal>` identity) to this map, so the
   * identity authority stays here and the NUMBER authority stays there.
   * Optional: absent ⇒ every number rule stays silent.
   */
  getObjectEffectiveNumberElementFacts?: () => ObjectEffectiveNumberElementFacts | null
}

export interface DocumentUtilitiesContext {
  authority: DocumentUtilitiesAuthorityContext
  /** True when the given documentKey currently has an active business document. */
  hasActiveDocument: () => boolean
}

/**
 * Resolve the Markdown business content root (Typora `#write` writing area).
 * Forensic: Typora creates `#write` as the contenteditable writing area and
 * `editor.writingArea` is the SAME element — so `#write` is authoritative and
 * keeps this module free of a hard `typora` module dependency (test-safe).
 */
export function resolveBusinessContentRoot(): HTMLElement | null {
  return document.getElementById('write') as HTMLElement | null
}

/**
 * Resolve the active Markdown editor scroll container.
 *
 * Forensic (Typora): the writing area `#write` is centered inside its parent,
 * and the parent element is the scroll viewport (the community framework's
 * MdEditorMode uses `editor.writingArea.parentElement.scrollTop` for
 * getScroll/applyScroll). `#write` itself is NOT the scroll container, and
 * `window` must not be assumed either.
 */
export function resolveEditorScrollContainer(): HTMLElement | null {
  const root = resolveBusinessContentRoot()
  if (!root) return null
  const parent = root.parentElement
  return parent instanceof HTMLElement ? parent : root
}

/**
 * Numbering Integrity V2 (spec §9/§21) — join the numbering authority's
 * element-keyed effective-number facts to the diagnostics layer's OWN canonical
 * object facts (`block:<kind>:<ordinal>`). Returns null when the provider is
 * absent / disabled / empty so every number rule stays silent.
 */
function buildObjectEffectiveNumbersSnapshot(
  elementFacts: ObjectEffectiveNumberElementFacts | null,
  structural: {
    figures: DocumentDiagnosticsInput['figures']
    tables: DocumentDiagnosticsInput['tables']
    codes: DocumentDiagnosticsInput['codes']
    formulas: DocumentDiagnosticsInput['formulas']
  },
): ObjectEffectiveNumbersSnapshot | null {
  if (!elementFacts || !elementFacts.numberingEnabled || elementFacts.byElement.size === 0) return null
  const bySourceIdentity = new Map<string, ObjectEffectiveNumberFact>()
  const add = (facts: readonly { element: HTMLElement | null; targetIdentity?: string }[]): void => {
    for (const f of facts) {
      const id = f.targetIdentity
      if (!id || !f.element) continue
      const fact = elementFacts.byElement.get(f.element)
      if (fact) bySourceIdentity.set(id, fact)
    }
  }
  add(structural.figures)
  add(structural.tables)
  add(structural.codes)
  add(structural.formulas)
  if (bySourceIdentity.size === 0) return null
  return {
    numberingEnabled: elementFacts.numberingEnabled,
    sectionNumberingEnabled: elementFacts.sectionNumberingEnabled,
    bySourceIdentity,
  }
}

/**
 * Build a diagnostics input from the shared context + structural DOM facts.
 * The structural facts are collected read-only here so the pure compute stays
 * authority-driven (it consumes heading levels/text, caption records and
 * formula projection output — it never derives numbering semantics).
 */
export function collectDiagnosticsInput(
  ctx: DocumentUtilitiesContext,
  structural: {
    headings: DocumentDiagnosticsInput['headings']
    /** Phase 7R.3.11.8-B — canonical H1 facts (null = frame not ready). */
    h1Facts: DocumentDiagnosticsInput['h1Facts']
    /** Phase 7R.3.11.8B.4 — canonical heading authority invariant. */
    headingAuthority: DocumentDiagnosticsInput['headingAuthority']
    /** Phase 7R.3.11.8B.4.1 — latent ATX source-syntax facts (isolated). */
    latentAtxMarkers: DocumentDiagnosticsInput['latentAtxMarkers']
    figures: DocumentDiagnosticsInput['figures']
    /** V5.12-R8 §4 — unified figure source occurrences (optional). */
    figureSourceOccurrences?: DocumentDiagnosticsInput['figureSourceOccurrences']
    tables: DocumentDiagnosticsInput['tables']
    codes: DocumentDiagnosticsInput['codes']
    formulas: DocumentDiagnosticsInput['formulas']
    /** B2 §B2-06 — DOM-measured formula render facts (optional). */
    formulaRenderFacts?: DocumentDiagnosticsInput['formulaRenderFacts']
    links: DocumentDiagnosticsInput['links']
    /**
     * Heading Auto-Number Conflict V1 §2/§4 — the numbering authority's global
     * effectiveness facts (the PER-HEADING verdict travels on each heading fact).
     */
    headingAutoNumbering?: DocumentDiagnosticsInput['headingAutoNumbering']
    /** R09 — the R08 number-persistence authority snapshot (optional). */
    headingNumberPersistence?: DocumentDiagnosticsInput['headingNumberPersistence']
    /** R10 — object caption persistence authority snapshot (optional). */
    objectNumberPersistence?: DocumentDiagnosticsInput['objectNumberPersistence']
  },
): DocumentDiagnosticsInput {
  // Phase 7R.3.11.8B.9 — conditional strict-policy activation. When the
  // provider exists, its three-state policy decides strict-policy rule gating;
  // without it (pure/legacy consumers) strictMode keeps its old semantics.
  const policy = ctx.authority.getHeadingPolicyState?.()
  // R10 Closure §2.2 — ONE structural snapshot per diagnostics transaction.
  // Never falls back silently: when the structural read is unavailable the
  // incremental mirror is used, and that degraded fact is recorded on the input
  // (`structuralVerified=false`) so no downstream stage may present it as a
  // verified structure or as “no problems found”.
  let transactionMarkdown: string | null = null
  let structuralVerified: boolean | undefined
  let structuralDegradedReason: string | null = null
  let statusVerified: boolean | undefined
  const structuralReader = ctx.authority.getStructuralMarkdown
  if (structuralReader != null) {
    try {
      const structuralSnapshot = structuralReader()
      const freshSource = typeof structuralSnapshot.markdown === 'string'
        && structuralSnapshot.markdown !== ''
      // R115/R120 — the math safety valve uses the EXACT editor source instead of
      // the block serializer. That source is authoritative for the STATUS
      // (checked, zero-diagnostic document → normal blue), while the rule
      // provenance stays `structural=false` exactly as before (no rule change).
      const exactSourceVerified = structuralSnapshot.sourceVerified === true && freshSource
      structuralVerified = structuralSnapshot.structural === true && freshSource
      statusVerified = structuralVerified || exactSourceVerified
      if (structuralVerified) {
        transactionMarkdown = structuralSnapshot.markdown
      } else {
        structuralDegradedReason = structuralSnapshot.reason ?? 'EMPTY_RESULT'
      }
    } catch {
      structuralVerified = false
      structuralDegradedReason = 'API_THREW'
    }
  }
  if (transactionMarkdown == null) transactionMarkdown = ctx.authority.getMarkdown()
  // B2d — ONE sync evidence snapshot per diagnostics transaction. The async
  // provider warms outside this function; a miss is simply absent (UNKNOWN).
  const imageEvidenceByDestination = new Map<string, {
    format: string | null
    sha256: string
    sizeBytes: number
  }>()
  for (const occurrence of structural.figureSourceOccurrences ?? []) {
    const evidence = ctx.authority.getImageEvidenceForDestination?.(occurrence.rawDestination)
    if (evidence) imageEvidenceByDestination.set(occurrence.rawDestination, evidence)
  }
  return {
    documentKey: ctx.authority.getDocumentKey(),
    markdown: transactionMarkdown,
    // ROOT_EOF_TEXT_SOURCE — EOF facts are TEXT-level: the block-level structural
    // serializer drops (WYSIWYG) or adds (source view) a terminal line break, so
    // the policy must read the editor mirror. Structure/gap rules keep `markdown`.
    eofMarkdown: ctx.authority.getMarkdown(),
    ...(structuralVerified === undefined
      ? {}
      : { structuralVerified, structuralDegradedReason }),
    ...(statusVerified === undefined ? {} : { statusVerified }),
    strictMode: ctx.authority.isStrictMode(),
    headingPolicyEnabled: policy?.enabled,
    headingPolicyConfigured: policy?.configured,
    strictPolicyActive: policy?.strictPolicyActive,
    vaultRoot: ctx.authority.vaultRoot,
    headings: structural.headings,
    h1Facts: structural.h1Facts,
    headingAuthority: structural.headingAuthority,
    latentAtxMarkers: structural.latentAtxMarkers,
    figures: structural.figures,
    figureSourceOccurrences: structural.figureSourceOccurrences,
    imageEvidenceByDestination,
    tables: structural.tables,
    codes: structural.codes,
    formulas: structural.formulas,
    formulaRenderFacts: structural.formulaRenderFacts,
    diagnosticProfile: ctx.authority.getDiagnosticProfile?.(),
    links: structural.links,
    canonicalDuplicateIdentities: ctx.authority.getCanonicalDuplicateIdentities(),
    captionDuplicateNames: ctx.authority.getCaptionDuplicateNames(),
    // VNext §24 — manual-number rules run ONLY while the matching automatic
    // numbering is ON (heading policy + object numbering service).
    numberingEnabled: {
      heading: policy?.enabled === true,
      ...(ctx.authority.getObjectNumberingEnabled?.() ?? {}),
    },
    headingAutoNumbering: structural.headingAutoNumbering,
    headingNumberPersistence: structural.headingNumberPersistence,
    // R10 — the object caption persistence snapshot MUST travel with the SAME
    // input; without it the figure/table/code/formula number rules never run
    // (the field was accepted on the structural facts but dropped here).
    objectNumberPersistence: structural.objectNumberPersistence,
    // Numbering Integrity V2 (spec §9/§21) — the canonical effective-number
    // snapshot (joined to the diagnostics' OWN `block:<kind>:<ordinal>`
    // identity). Absent/empty ⇒ the number rules stay silent.
    objectEffectiveNumbers: buildObjectEffectiveNumbersSnapshot(
      ctx.authority.getObjectEffectiveNumberElementFacts?.() ?? null,
      structural,
    ),
  }
}
